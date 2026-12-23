import assert from "node:assert/strict";
import test from "node:test";
import { markdown, toolDetails } from "../prototype/messages.mjs";
import { rememberWork, workLog } from "../prototype/work-log.mjs";
import { fileReference, projectText } from "../src/file-links.mjs";
import { webLink } from "../src/web-links.mjs";

const root = "/work/notes";

test("Markdown is inert. Fences preserve code and tool output never becomes markup", () => {
  const text = [
    "# Title", "- **bold** and _emphasis_", "- ~~strike~~ and `inline`", "> quote", "1. first",
    "<script>alert(1)</script>", "[okay](javascript:alert(1))", "[go](https://outside.invalid/)",
    "![tracker](https://outside.invalid/pixel.png)", "<img src=/pixel>", "~~~js",
    "  if (i < 2) return '**strong**';", "~~~",
  ].join("\n");
  const result = markdown(text, root);
  for (const tag of ["h2", "strong", "em", "s", "code", "ol", "ul", "blockquote"])
    assert.ok(result.includes("<" + tag + ">"));
  assert.doesNotMatch(result, /<(?:script|img|a|link|style|object|iframe)\b|data-file=|href=/i);
  assert.match(result, /data-copy-code/);
  assert.match(result.replace(/<\/?span[^>]*>/g, ""), /  if \(i &lt; 2\) return .*\*\*strong\*\*/);
  for (const tag of ["<br>", "<br/>", "<br />", "<BR>", "<b>", "<!-- x -->"])
    assert.equal(markdown("Use " + tag + " here.").replace(/^<div[^>]*>/, ""), "<p>Use " + tag.replace("<", "&lt;").replace(">", "&gt;") + " here.</p></div>");
  const tool = toolDetails([{ label: "<script>", output: "</pre><img src='tracking'>" }]);
  assert.doesNotMatch(tool, /<(?:script|img)\b/);
  assert.match(tool, /&lt;img/);
});

test("file references show the real target and line, only inside the selected project", () => {
  for (const raw of ["src/main.mjs:7", "src/main.mjs:7:12", "./src/main.mjs#L7", root + "/src/main.mjs#L7-L9"]) {
    assert.deepEqual(fileReference(raw, root), { path: "src/main.mjs", line: 7 });
    assert.equal(fileReference(raw), undefined);
  }
  for (const unsafe of [
    "/etc/passwd:3", "/work/notes2/main.js:1", "src/a/../secrets.txt:7", "foo\\bar.ts:1",
    "src/%2e%2e/a.js:3", "src/%252e%252e/a.js:3", "a/.env:1", "src/id_rsa:1", "keys/pair.pem",
    "file:///work/notes/a.js", "https://outside.invalid/pixel.png", "README:0", "12:34", "src/bad\u202ec.js",
  ]) assert.equal(fileReference(unsafe, root), undefined, unsafe);
  const markup = markdown("[README.md](src/other.js#L42), then `src/count.ts:4` or src/a.ts:8.", root);
  assert.match(markup, />src\/other.js:42<\/button>/);
  assert.doesNotMatch(markup, /README/);
  assert.equal(markup.match(/data-file=/g).length, 3);
  assert.doesNotMatch(markdown("src/main.js:1"), /data-file=/);
  assert.doesNotMatch(markdown("[video](coast.webm)", root), /data-file=/);
  assert.doesNotMatch(markdown("[link](src/a.js)".repeat(20000), root), /data-file=/);
});


test("only matching complete, bounded project text is previewed", () => {
  const result = { relativePath: "one.js", contents: "a\nb", truncated: false };
  assert.deepEqual(projectText(result, "one.js", "Fedora"), { contents: "a\nb", label: "Fedora" });
  for (const patch of [
    { exists: false }, { truncated: true }, { relativePath: "elsewhere" }, { contents: "\0" },
    { contents: "😀".repeat(65537) },
  ]) assert.ok(projectText({ ...result, ...patch }, "one.js", "Fedora").error);
});

const compact = (text, project = root) => markdown(text, project).replace(/<svg.*?<\/svg>/gs, "").replace(/>\s+</g, "><");

test("tables, nested steps and checklists keep the structure the agent wrote", () => {
  const table = compact("| File | Lines |\n| :-- | --: |\n| a \\| b | 12 |\n| `x|y` | 3 |\n\nAfter");
  assert.match(table, /<thead><tr><th>File<\/th><th class="right">Lines<\/th><\/tr><\/thead>/);
  assert.match(table, /<td>a \| b<\/td><td class="right">12<\/td>/);
  assert.match(table, /<td><code>x\|y<\/code><\/td><td class="right">3<\/td>/);
  assert.match(table, /<\/table><\/div><p>After<\/p>/);
  // A row with too many cells keeps all its text in the last column.
  assert.match(compact("| a | b |\n| - | - |\n| 1 | 2 | 3 |\n| `c \\| d` | |\n| ` | 4 |"), new RegExp("<tr><td>1</td><td>2 \\| 3</td></tr>" +
    "<tr><td><code>c \\| d</code></td><td></td></tr><tr><td>`</td><td>4</td></tr>"));
  // Inline code can use any number of backticks. A run without its pair is text.
  const row = (text) => compact("| a | b |\n| - | - |\n" + text).match(/<tbody><tr>(.*)<\/tr><\/tbody>/)[1];
  assert.equal(row("| ``a`|b`` | 42 |"), "<td><code>a`|b</code></td><td>42</td>");
  assert.equal(row("| ```x|``|y``` | `z|` |"), "<td><code>x|``|y</code></td><td><code>z|</code></td>");
  assert.equal(row("| ``a | b` |"), "<td>``a</td><td>b`</td>");
  assert.equal(row("| \\`a | b` |"), "<td>`a</td><td>b`</td>");
  const heading = (text, rule = "| - | - |") => compact(text + "\n" + rule + "\n| 1 | 2 |").match(/<thead><tr>(.*)<\/tr><\/thead>/)?.[1];
  assert.equal(heading("| `a|b` | c |"), "<th><code>a|b</code></th><th>c</th>");
  assert.equal(heading("``a`|b`` | `c\\|d`", "--|--"), "<th><code>a`|b</code></th><th><code>c|d</code></th>");
  for (const start of ["> ", "- ", "1. "])
    assert.equal(heading(start + "| `a|b` | c |", start.replace(/[^>]/g, " ") + "| - | - |"), "<th><code>a|b</code></th><th>c</th>");
  assert.equal(heading("| x `a|b` |"), "<th>x `a</th><th>b`</th>", "As on GitHub, a heading with too few cells splits at every pipe.");
  assert.match(compact("```\n| `a|b` | c |\n| - | - |\n```"), /\| `a\|b` \| c \|\n\| - \| - \|/);
  assert.doesNotMatch(compact("a | b\nplain words"), /<table>/);
  // Code keeps every character, also when it looks like a table or starts beside one.
  const code = (text) => [...compact(text).matchAll(/<code>([^]*?)<\/code><\/pre>/g)].map((match) => match[1]);
  for (const start of ["", "> ", "- ", "1. "]) {
    const next = start.replace(/[^> ]/g, " ");
    assert.deepEqual(code([start + "```md", next + "| `a\\|b` | `c|d` |", next + "| - | - |", next + "```"].join("\n")), ["| `a\\|b` | `c|d` |\n| - | - |"], start);
    assert.deepEqual(code([start + "~~~ a|`b|c`", next + "--|--", next + "~~~"].join("\n")), ["--|--"], start);
  }
  assert.deepEqual(code("    | `a\\|b` | c |\n    | - | - |"), ["| `a\\|b` | c |\n| - | - |"]);
  assert.match(compact("- a | b\n  --|--"), /<ul><li>.*<table><thead><tr><th>a<\/th><th>b<\/th>/);
  assert.equal(compact("1. Open\n   - find\n   - remove\n\n2. Run\n\n   Twice\n3. Done"),
    '<div class="markdown" dir="auto"><ol><li><p>Open</p><ul><li>find</li><li>remove</li></ul></li>' +
    "<li><p>Run</p><p>Twice</p></li><li><p>Done</p></li></ol></div>");
  assert.match(compact("1. Open\n   - find\n2. Run"), /<ol><li>Open<ul><li>find<\/li><\/ul><\/li><li>Run<\/li><\/ol>/);
  assert.match(compact("Intro\n\n```sh\nrun\n```\n2. Second"), /<ol start="2"><li>Second<\/li><\/ol>/);
  assert.match(compact("- ```js\n  let a = 1;\n\n    b()\n  ```\n- next"), /<pre tabindex="0"><code><span class="code-word">let<\/span> a = <span class="code-number">1<\/span>;\n\n  b\(\)<\/code><\/pre>.*<li>next<\/li>/s);
  assert.match(compact("```js src/<a>.js\nlet a\n```"), /<span>js src\/&lt;a&gt;.js<\/span>.*code-word/);
  assert.equal(compact("1. One\n2. Two\n\n1) First\n2) Second\n- Dash\n* Star").replace(/^<div[^>]*>|<\/div>$/g, ""),
    "<ol><li>One</li><li>Two</li></ol><ol><li>First</li><li>Second</li></ol><ul><li>Dash</li></ul><ul><li>Star</li></ul>");
  const tasks = compact("- [x] Fixed\n- [ ] Docs");
  assert.match(tasks, /aria-label="Done">✓<\/span>Fixed/);
  assert.match(tasks, /aria-label="Not done"><\/span>Docs/);
  assert.match(compact("It shipped in\n2024. Then nothing."), /<p>It shipped in\n2024. Then nothing.<\/p>/);
});

test("an address opens the same page however the agent writes it", () => {
  const opened = (text) => [...markdown(text).matchAll(/data-url="([^"]*)"/g)].map((match) => match[1]);
  for (const address of ["https://example\u3002org/a", "https://site\uff11\uff12\uff13.example/docs", "https://\u4f8b\u3048.jp/\u3001x",
    "https://example.org/a\uff08b\uff09", "https://example.org/\u6771\u4eac\u3002\u5730\u56f3", "https://example.org/\u300ca\u300d",
    "https://example.org/a|b", "https://\ud83c\udf55.example/a", "https://example.org/a(b)?c=[d]",
    "https://example.org/data?q=[[1,2],[3,4]]", "https://example.org/?q={active}", 'https://example.org/?q={"a":["b",{"c":1}]}',
    "https://example.org/a[b", "https://example.org/a]b", "https://example.org/?q='x'", 'https://example.org/?q="x"',
    "https://example.org/a`b", "https://example.org/{a}/(b)/[c]", "http://[::1]:3000/a", "https://example.org/\u201ca\u201d"])
    for (const text of ["See " + address + " now", "[here](" + address + ")", "<" + address + ">"])
      assert.deepEqual(opened(text), [webLink(address).href.replaceAll("&", "&amp;")], text);
  // Whatever came before it and has ended doesn't change where it goes.
  for (const before of ["`[`", "`[[` and `]`", "``a`[``", "\\[", "[a [b] c]", "[x](https://other.example/[)", "<https://other.example/[>", "https://other.example/[", "![`[`](https://other.example/a)"])
    for (const address of ["https://example.org/a]b?q=1", "https://example.org/a`b", "https://example.org/a[b", "https://example.org/a"])
      assert.equal(opened(before + " at " + address + " now").at(-1), address.replace("`", "%60"), before + " " + address);
  assert.deepEqual(opened("[see `]` https://example.org/a]b"), ["https://example.org/a"]);
});

test("web links open only plain pages and never hide where they go", () => {
  assert.deepEqual(webLink("https://date-fns.org/docs"), { href: "https://date-fns.org/docs", host: "date-fns.org" });
  assert.equal(webLink("http://localhost:5173/a").host, "localhost:5173");
  for (const unsafe of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pass@example.com/", "https://me@example.com",
    "syl-media://x", "//example.com", "example.com", "https://a.b/\u202eexe", "https://a.b/ c", "https://a.b\\@c.d/", "https://a.b/" + "x".repeat(2048), null, {}])
    assert.equal(webLink(unsafe), undefined, String(unsafe));
  const markup = compact("[docs](https://date-fns.org/a) and https://example.com/a_(b).");
  assert.match(markup, /data-url="https:\/\/date-fns.org\/a" title="https:\/\/date-fns.org\/a">docs<\/button><bdi class="link-host">\(date-fns.org\)<\/bdi> and /);
  assert.match(markup, /data-url="https:\/\/example.com\/a_\(b\)"[^>]*>https:\/\/example.com\/a_\(b\)<\/button>\.<\/p>/);
  // The real site follows every label. No label can talk its way out of that.
  for (const label of ["docs", "Read more...", "date-fns.org", "date-fns.org/a", "https://apple.com", "https://date-fns.org/b", "https://date-fns.org.evil/a",
    "https://date-fns.org@evil", "https://d\u0430te-fns.org/a", "HTTPS://DATE-FNS.ORG/a", "127.1/docs", "//intranet/docs", "example.\ud83c\udf55", "example.भारत", "apple\u3002com", "\u202emoc.elppa", "`code`", "**bold**", "![x](https://a.b/c)", " "])
    assert.match(compact("[" + label + "](https://date-fns.org/a)"), /<\/button><bdi class="link-host">\(date-fns.org\)<\/bdi><\/p>/, label);
  // Only the address itself needs no site after it.
  for (const text of ["https://date-fns.org/a", "<https://date-fns.org/a>", "[https://date-fns.org/a](https://date-fns.org/a)", "https://date-fns.org", "http://[::1]:80/a", "https://date-fns.org/\u00e9"])
    assert.match(compact(text), /^<div[^>]*><p><button[^>]*>http[^<]*<\/button><\/p><\/div>$/, text);
  assert.match(compact("https://\u0430pple.com/xn--pple-43d.com"), /\(xn--pple-43d.com\)/);
  assert.match(compact('[x](https://a.b/"onclick=alert(1))'), /data-url="https:\/\/a.b\/%22onclick=alert\(1\)" title=/);
  assert.match(compact("![shot](https://a.b/c.png) and ![local](c.png)"), />shot<\/button><bdi class="link-host">\(a.b\)<\/bdi> and !\[local\]\(c.png\)<\/p>/);
  // Only the address itself, letter for letter, can stand without its site.
  const shown = (text) => /class="link-host">\(([^<]*)\)</.exec(markdown(text))?.[1];
  for (const label of ["https://example.org/archive/%2e%2e/current", "https://example.org:443/current", "https://example.org/./current",
    "https://example.org/%63urrent", "https://example.org/current ", "https://EXAMPLE.org/current", "https://example.org/current#"])
    assert.equal(shown("[" + label + "](https://example.org/current)"), "example.org", label);
  for (const text of ["[https://example.org/a_(b)](https://example.org/a_(b))", "<https://example.org/%C3%A9>", "https://example.org/a/../b"])
    assert.equal(shown(text), undefined, text);
  assert.match(compact("[label]() ![shot]()"), /<p>\[label\]\(\) !\[shot\]\(\)<\/p>/);
  assert.match(compact("See [the docs][1].\n\n[1]: https://a.b/c"), /data-url="https:\/\/a.b\/c"[^>]*>the docs<\/button><bdi class="link-host">\(a.b\)/);
  assert.doesNotMatch(compact("[go](javascript:alert(1)) [in](https://a:b@c.d/)"), /data-url/);
});

test("a link in a reply opens exactly the address the agent wrote", () => {
  const cases = {
    "_Open [guide](https://example.org/foo_.html)_": "https://example.org/foo_.html",
    "Open [guide](https://example.org/foo_.html)": "https://example.org/foo_.html",
    "**See [a](https://example.org/a**b) and <https://example.org/c**.>**": ["https://example.org/a**b", "https://example.org/c**."],
    "*See `a*` and [b](https://example.org/*b*)*": "https://example.org/*b*",
    "~~Not [this](https://example.org/~~a)~~": "https://example.org/~~a",
    "***[Both](https://example.org/_a_)* ok**": "https://example.org/_a_",
    "_https://example.org/a_b_": "https://example.org/a_b",
    "https://example.org/file_name_": "https://example.org/file_name_",
    "https://example.org/~": "https://example.org/~",
    "https://example.org/a* now": "https://example.org/a*",
    "https://example.org/it's' now": "https://example.org/it's'",
    "https://example.org/a_(b)": "https://example.org/a_(b)",
    "(see https://example.org/a_(b)).": "https://example.org/a_(b)",
    "[https://example.org/a].": "https://example.org/a",
    "'https://example.org/a', and": "https://example.org/a",
    "'https://example.org/it's' and 'see https://example.org/a'": ["https://example.org/it's", "https://example.org/a"],
    '"https://example.org/a","https://example.org/b" and "see https://example.org/c".': ["https://example.org/a", "https://example.org/b", "https://example.org/c"],
    "[see [this] https://example.org/a](https://example.org/b) and {https://example.org/c}.": ["https://example.org/b", "https://example.org/c"],
    "https://example.org/a`code`": "https://example.org/a",
    "[x](https://example.org/a),https://example.org/b and <https://example.org/c>;https://example.org/d":
      ["https://example.org/a", "https://example.org/b", "https://example.org/c", "https://example.org/d"],
    "![x](https://example.org/a)(https://example.org/b)": ["https://example.org/a", "https://example.org/b"],
    "https://me:pass@example.org/?next=(https://example.org/a)": [],
    "https://example.org/a>b and [x](https://example.org/a>b)": ["https://example.org/a%3Eb", "https://example.org/a%3Eb"],
    "Is it https://example.org/a?b=1?": "https://example.org/a?b=1",
    "**See https://example.org/a_**": "https://example.org/a_",
    "**See *this* https://example.org/a.**": "https://example.org/a",
    "_see https://example.org/file_name_": "https://example.org/file_name",
    "~~Old *page* https://example.org/a~~": "https://example.org/a",
    "~5 pages at https://example.org/~": "https://example.org/~",
    "Read _this_ then https://example.org/file_name_": "https://example.org/file_name_",
    "Read *this* then https://example.org/a*": "https://example.org/a*",
    "Not a_b_ or 2 * 3, https://example.org/a_": "https://example.org/a_",
    "_a_b_ then https://example.org/a_": "https://example.org/a_",
    "`_code` and \\_text then https://example.org/a_": "https://example.org/a_",
    "https://example.org/a_ then https://example.org/b_": ["https://example.org/a_", "https://example.org/b_"],
    // CommonMark ends the emphasis at the first underscore, and the label shows it.
    "_see https://example.org/file__": "https://example.org/file",
    "https://example.org/search?q=red|blue": "https://example.org/search?q=red|blue",
    "[x](https://example.org/search?q=red|blue)": "https://example.org/search?q=red|blue",
    "<https://example.org/search?q=red|blue>": "https://example.org/search?q=red|blue",
    "| a |\n| - |\n| `x|y` https://example.org/a |": "https://example.org/a",
    "https://example.org/?a=1&amp;b=2": "https://example.org/?a=1&amp;b=2",
    "&lt;https://example.org/a&gt;": "https://example.org/a",
    "HTTPS://EXAMPLE.ORG/a": "https://example.org/a",
    "[HTTPS://EXAMPLE.ORG/a](HTTPS://EXAMPLE.ORG/a)": "https://example.org/a",
    "<HTTPS://EXAMPLE.ORG/a>": "https://example.org/a",
    "https://example.org/a._": "https://example.org/a._",
    "(https://example.org/a)*": "https://example.org/a",
    "https://example.org/~_*_": "https://example.org/~_*_",
    "**https://example.org/_?_** and https://example.org/*,* *b*": ["https://example.org/_?_", "https://example.org/*,*"],
    "\u201chttps://example.org/a\u201d and \u2018https://example.org/b\u2019": ["https://example.org/a", "https://example.org/b"],
    "\u300chttps://example.org/a\u300d\u3002 \uff08https://example.org/b\uff09": ["https://example.org/a", "https://example.org/b"],
    "https://example.org/a_.": "https://example.org/a_",
    "[see https://example.org/a](https://example.org/b)": "https://example.org/b",
    "[https://example.org/a_b_](https://example.org/b)": "https://example.org/b",
    "**Bold *both https://example.org/a***": "https://example.org/a",
    "https://example.org/a~~": "https://example.org/a~~",
    "<https://example.org/a.>": "https://example.org/a.",
    "https://example.org/a\\_b": "https://example.org/a_b",
    "[page](https://example.org/a\\_b_)": "https://example.org/a_b_",
    "[a\\_b](https://example.org/a)": "https://example.org/a",
  };
  for (const [text, target] of Object.entries(cases))
    assert.deepEqual([...compact(text).matchAll(/data-url="([^"]*)"/g)].map((match) => match[1]), [target].flat(), text);
  assert.match(compact("[a\\_b](https://example.org/a)"), />a_b<\/button>/);
  // What the interface offers, the process that opens it accepts unchanged.
  for (const raw of ["https://example.org/" + "\u00e9".repeat(300), "https://b\u00fccher.example/?q=\u00e9 ".trim(), "HTTPS://Example.org:443/a/../b"])
    assert.deepEqual(webLink(webLink(raw).href), webLink(raw), raw);
  for (const long of ["https://example.org/" + "\u00e9".repeat(400), "https://example.org/" + "a".repeat(2_100)]) {
    assert.equal(webLink(long), undefined);
    assert.doesNotMatch(compact("See " + long + " now"), /data-url/);
  }
  const near = "https://example.org/" + "a".repeat(2_010);
  assert.ok(compact("(See " + near + ")))))))))))))))))))))))))))))))").includes(`data-url="${near}"`));
  assert.equal(compact("<https://example.org/a>").replace(/<[^>]*>/g, ""), "https://example.org/a");
});

test("an encoded character in an address reads like the character itself", () => {
  const opened = (text) => [...markdown(text).matchAll(/data-url="([^"]*)"[^>]*>([^<]*)</g)].map(([, ...link]) => link);
  for (const [text, url, label] of [["https://example.or&#103;", "https://example.org/", "https://example.org"],
    ["https://ex&#x61;mple.org/a", "https://example.org/a", "https://example.org/a"],
    ["https://example.org/caf&eacute;", "https://example.org/caf%C3%A9", "https://example.org/caf\u00e9"],
    ["https://example.org/caf&eacute;s.", "https://example.org/caf%C3%A9s", "https://example.org/caf\u00e9s"],
    ["https://example.org/a&#49;, then", "https://example.org/a1", "https://example.org/a1"],
    ["https://example.org/?a&#61;", "https://example.org/?a=", "https://example.org/?a="],
    ["https://example.org/a&#95;", "https://example.org/a_", "https://example.org/a_"], ["*See https://example.org/a&ast;.*", "https://example.org/a*", "https://example.org/a*"],
    ["https://example.org/a%&#63;_.", "https://example.org/a%?_", "https://example.org/a%?_"], ["https://example.org/a?&#95;", "https://example.org/a?_", "https://example.org/a?_"]])
    assert.deepEqual(opened(text), [[url, label]], text);
  // Punctuation, brackets and quotes around it stay outside, and a space or "<" ends it.
  for (const text of ["&lt;https://example.org/a&gt;", "(https://example.org/a&#41;", "&#40;https://example.org/a&rpar;.", "https://example.org/a&period;", "https://example.org/a&hellip;",
    "&quot;https://example.org/a&quot;", '"https://example.org/a&quot;b"', "&#39;https://example.org/a&#39;", "https://example.org/a&nbsp;b", "https://example.org/a&lt;b"])
    assert.deepEqual(opened(text), [["https://example.org/a", "https://example.org/a"]], text);
  assert.deepEqual(opened("https://example.org/a_&#40;b&#41;"), [["https://example.org/a_(b)", "https://example.org/a_(b)"]]);
});

test("a link that can't open stays text, with nothing in it to open", () => {
  const text = (html) => html.replace(/^<div[^>]*>|<\/div>$/g, "").replace(/<\/?(?:strong|code)>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"');
  const targets = ["file:///tmp/test", "ftp://files.example/a", "https://user:pass@label.example/", "https://label.example\\@evil.example/", "javascript:alert(1)", "data:text/html,a", "mailto:a@b.example",
    "//label.example", "#part", "/etc/passwd", "../up.md", "https://a.example/\u202e", 'ftp://files.example/a "https://title.example"'];
  const labels = ["https://label.example", "<https://label.example>", "see <https://label.example>, https://b.example", "**https://label.example**", "`src/a.mjs:12`", "src/a.mjs:12", "![shot](https://label.example/a.png)"];
  for (const target of targets)
    for (const label of labels) {
      const shown = label.replace(/[*`]/g, "");
      for (const mark of ["", "!"]) {
        const html = markdown("Go " + mark + "[" + label + "](" + target + ") now", root);
        assert.doesNotMatch(html, /<button/, target);
        if (!mark) assert.equal(text(html), "<p>Go [" + shown + "](" + target.replace("\\", "") + ") now</p>");
      }
      // The definition of a link can stand apart. It stays readable too.
      const [use, definition] = markdown("[" + label + "][r]\n\n[r]: " + target, root).split("</p><p>");
      assert.doesNotMatch(use, /<button/, target);
      assert.match(definition, /^\[r\]: /);
    }
  for (const plain of ["<ftp://files.example/a>", "<see:(https://label.example)>", "<a@b.example>", "std::vector<std::string>"])
    assert.equal(text(markdown(plain, root)), "<p>" + plain + "</p>");
  // Definitions that follow one another each count, whichever of them can open.
  const good = "https://real.example/", bad = ["file:///tmp/a", "ftp://files.example/b"];
  for (const [one, two, three] of [[bad[0], good, bad[1]], [bad[0], bad[1], good], [good, bad[0], bad[1]], [bad[0], bad[1], bad[0]]]) {
    const html = markdown(`[https://label.example][two]\n\n[one]: ${one}\n[two]: ${two} "Title"\n[three]: ${three}\nThen text.`, root);
    assert.deepEqual([...html.matchAll(/data-url="([^"]*)"/g)].map(([, url]) => url), two === good ? [good] : []);
    const rest = [["one", one], ["two", two, ' "Title"'], ["three", three]].filter(([, url]) => url !== good).map(([name, url, title = ""]) => `[${name}]: ${url}${title}`);
    assert.equal(text(html).replace(/^.*?<\/p>/, "").replace(/<\/p><p>/g, "\n"), "<p>" + [...rest, "Then text."].join("\n") + "</p>");
  }
  assert.match(markdown("- [a]: ftp://b.example\n  [c]: https://d.example\n- [c]", root), /<ul><li>\[a\]: ftp:\/\/b.example<\/li><li><button[^>]*data-url="https:\/\/d.example\/"/);
  // What stands beside it still opens, and a definition that can open still works.
  assert.match(compact("[a](ftp://b.example) https://c.example"), /<p>\[a\]\(ftp:\/\/b.example\) <button[^>]*data-url="https:\/\/c.example\/"/);
  assert.match(compact("[a][r]\n\n[r]: https://b.example"), /^<div[^>]*><p><button[^>]*data-url="https:\/\/b.example\/"[^>]*>a<\/button><bdi[^>]*>\(b.example\)<\/bdi><\/p><\/div>$/);
});

test("a link is one button, whatever its label holds", () => {
  for (const [label, shown] of [["see <https://one.example> then <https://two.example>", "see https://one.example then https://two.example"],
    ["<https://one.example><https://two.example>", "https://one.examplehttps://two.example"], ["**a** <https://one.example> `b` ![c](https://img.example/c.png)", "a https://one.example b c"]])
    assert.match(compact("[" + label + "](https://target.example) after"), new RegExp('^<div[^>]*><p><button[^>]*data-url="https://target.example/"[^>]*>' + shown +
      '</button><bdi class="link-host">\\(target.example\\)</bdi> after</p></div>$'), label);
});

test("emphasis pairs up as CommonMark describes, around links, code and file paths", () => {
  const cases = {
    "*(*foo*)*": "<em>(<em>foo</em>)</em>", "**foo \"*bar*\" foo**": "<strong>foo &quot;<em>bar</em>&quot; foo</strong>",
    "***foo** bar*": "<em><strong>foo</strong> bar</em>", "*foo **bar***": "<em>foo <strong>bar</strong></em>",
    "*foo**bar*": "<em>foo**bar</em>", "**foo*": "*<em>foo</em>", "*foo _bar* baz_": "<em>foo _bar</em> baz_",
    "foo_bar_baz and a * b * c": "foo_bar_baz and a * b * c", "** not **": "** not **", "**भाषा**में": "<strong>भाषा</strong>में",
    "**over\ntwo lines**": "<strong>over\ntwo lines</strong>", "~~a **b** c~~ ~d~": "<s>a <strong>b</strong> c</s> ~d~",
    "_a `b_` c_": "<em>a <code>b_</code> c</em>", "*a \\* b*": "<em>a * b</em>", "`*`*`": "<code>*</code>*`",
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(compact(text), '<div class="markdown" dir="auto"><p>' + want + "</p></div>", text);
  const files = { "_see src/foo_.js:3_": "src/foo_.js", "_src/a.js:3 is wrong_": "src/a.js", "pkg/__init__.py:3": "pkg/__init__.py",
    "**__init__.py:3**": "__init__.py", "_config.yml:3 is wrong": "_config.yml" };
  for (const [text, file] of Object.entries(files)) assert.match(compact(text), new RegExp('data-file="' + file + '" data-line="3"'), text);
});

test("an unfinished or hostile reply still renders quickly", () => {
  const inputs = ["- a" + "\n".repeat(200_000) + "  b", "[".repeat(200_000), "> ".repeat(100_000), "```\n".repeat(50_000),
    "# a" + " ".repeat(200_000) + "x", "- ".repeat(100_000), "**a".repeat(60_000),
    "| a | b |\n| - | - |\n" + "`|".repeat(100_000), ("**x https://a.b/" + "*_~".repeat(600) + " ").repeat(100),
    ("https://a.b/" + ")".repeat(2_000) + " ").repeat(100), "https://a.b/~ ".repeat(15_000), "https://a.b/_".repeat(15_000),
    "```js\n" + "/*".repeat(9_000), "*a ".repeat(80_000) + "b*".repeat(80_000), "_".repeat(250_000), "x" + "_".repeat(200_000) + "a:1", "x" + "_".repeat(250_000) + " a.js:1", "_".repeat(250_000) + "a.js:1",
    ("__ a.js:1 ").repeat(25_000), ("[x" + "\u0301".repeat(500) + "/](https://a.b) ").repeat(480), ("[" + "(".repeat(500) + "/](https://a.b) ").repeat(480),
    "~".repeat(250_000) + "\u2028end", "![".repeat(80_000) + "a](https://a.b)", "![".repeat(15_000) + "a" + "](https://a.b)".repeat(15_000),
    "https://a.b/" + "[".repeat(100_000) + "]".repeat(100_000), "[a]: https://a.b/" + "x".repeat(1_000) + "\n\n" + "[a] ".repeat(50_000), "| a |\n| - |\n" + "| `x|y` |\n".repeat(20_000),
    "*a_b~~".repeat(40_000), "*a **b ".repeat(10_000) + "[x](https://a.b/_) ".repeat(9_000)];
  const start = performance.now();
  for (const text of inputs) assert.ok(markdown(text, root).endsWith("</div>"));
  assert.ok(performance.now() - start < 5_000);
  // Tags never nest deeper than a browser will build.
  let depth = 0, deepest = 0;
  for (const [, end] of markdown("********a ".repeat(500) + " b********".repeat(500)).matchAll(/<(\/?)(?:em|strong)>/g))
    deepest = Math.max(deepest, depth += end ? -1 : 1);
  assert.ok(depth === 0 && deepest > 0 && deepest <= 128, String(deepest));
  assert.match(compact("| a | b |\n| -"), /<p>\| a \| b \|\n\| -<\/p>/);
  assert.match(compact("```js\nconst a"), /<code><span class="code-word">const<\/span> a<\/code>/);
});

test("a finished reply keeps the earlier messages, steps and time", () => {
  const log = (work) => {
    const reply = {};
    rememberWork(reply, work);
    return workLog(reply, root);
  };
  assert.equal(workLog({}, root), "");
  assert.equal(log(undefined), "");
  assert.equal(log({ notes: [], steps: 1, time: 9_999 }), "");
  assert.equal(log({ notes: [], steps: 1, time: 14_000 }), '<div class="work-summary">Worked for 14s · 1 step</div>');
  assert.match(log({ notes: ["<b>Looking</b>"], steps: 2, time: 134_000 }),
    /^<details class="work-log"><summary>Worked for 2m 14s · 2 steps<\/summary>.*&lt;b&gt;Looking/s);
});
