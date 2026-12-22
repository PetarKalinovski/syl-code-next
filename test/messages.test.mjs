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
  const table = compact("| File | Lines |\n| :-- | --: |\n| a \\| b | 12 |\n| `x|y` | 3 |\nAfter");
  assert.match(table, /<thead><tr><th>File<\/th><th class="right">Lines<\/th><\/tr><\/thead>/);
  assert.match(table, /<td>a \| b<\/td><td class="right">12<\/td>/);
  assert.match(table, /<td><code>x\|y<\/code><\/td><td class="right">3<\/td>/);
  assert.match(table, /<\/table><\/div><p>After<\/p>/);
  // A row with too many cells keeps all its text in the last column.
  assert.match(compact("| a | b |\n| - | - |\n| 1 | 2 | 3 |\n| `c \\| d` | |\n| ` | 4 |"), new RegExp("<tr><td>1</td><td>2 \\| 3</td></tr>" +
    "<tr><td><code>c \\| d</code></td><td></td></tr><tr><td>`</td><td>4</td></tr>"));
  assert.doesNotMatch(compact("a | b\nplain words"), /<table>/);
  assert.equal(compact("1. Open\n   - find\n   - remove\n\n2. Run\n\n   Twice\n3. Done"),
    '<div class="markdown" dir="auto"><ol><li>Open<ul><li>find</li><li>remove</li></ul></li>' +
    "<li><p>Run</p><p>Twice</p></li><li>Done</li></ol></div>");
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

test("web links open only plain pages and never hide where they go", () => {
  assert.deepEqual(webLink("https://date-fns.org/docs"), { href: "https://date-fns.org/docs", host: "date-fns.org" });
  assert.equal(webLink("http://localhost:5173/a").host, "localhost:5173");
  for (const unsafe of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pass@example.com/", "https://me@example.com",
    "syl-media://x", "//example.com", "example.com", "https://a.b/\u202eexe", "https://a.b/ c", "https://a.b\\@c.d/", "https://a.b/" + "x".repeat(2048), null, {}])
    assert.equal(webLink(unsafe), undefined, String(unsafe));
  const markup = compact("[docs](https://date-fns.org/a) and https://example.com/a_(b).");
  assert.match(markup, /data-url="https:\/\/date-fns.org\/a" title="https:\/\/date-fns.org\/a">docs<\/button> and /);
  assert.match(markup, /data-url="https:\/\/example.com\/a_\(b\)"[^>]*>https:\/\/example.com\/a_\(b\)<\/button>\.<\/p>/);
  assert.match(compact("[apple.com](https://evil.invalid/x)"), /<span class="link-host">\(evil.invalid\)<\/span>/);
  for (const label of ["https://apple.com", "http://localhost:5173", "localhost", "192.0.2.1", "[::1]/a", "mybox:8080", "http://intranet",
    "http://3232235777", "apple\u3002com", "apple\uff0ecom", "apple\u2024com", "apple.\u200bcom", "\u202emoc.elppa", "date-fns.org.evil", "date-fns.org@evil", "d\u0430te-fns.org"])
    assert.match(compact("[" + label.replace(/^\[(.*?)\]/, "$1") + "](https://date-fns.org/a)"), /\(date-fns.org\)<\/span>/, label);
  // Any script, with or without combining marks, and dots or letters that only look right.
  for (const label of ["example.भारत", "उदाहरण.परीक्षा", "пример.рф", "例え.jp", "مثال.إختبار", "example.co\u0301m", "apple\u00b7com", "apple\ua4f8com", "apple\u0660com", "p\u0430ypal",
    "127.1/docs", "//intranet/docs", "intranet/docs", "2130706433", "0x7f000001", "::", "me@example.org", "https:\\\\a.b", "example%2ecom", "apple\u200acom", "apple\uff61com", "\u043f\u0440\ua4f8\u0440\u0444", "example.orgs"])
    assert.match(compact("[" + label + "](https://example.org)"), /\(example.org\)<\/span>/, label);
  for (const label of ["Read more...", "What\u2019s new", "\u201cQuoted\u201d (R&D)", "Caf\u00e9 menu", "भाषा", "日本語", "Документација", "第3章", "٢٠٢٦", "Issue #12", "two-step file_name", "C++", "\ud83d\ude80 Next \u2192", "date-fns.org", "date-fns.org/a", "https://date-fns.org/b", "Step 2: read"])
    assert.doesNotMatch(compact("[" + label + "](https://date-fns.org/a)"), /link-host/, label);
  assert.match(compact("https://\u0430pple.com/a"), /\(xn--pple-43d.com\)/);
  assert.match(compact('[x](https://a.b/"onclick=alert(1))'), /data-url="https:\/\/a.b\/%22onclick=alert\(1\)" title=/);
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
    "_see https://example.org/file__": "https://example.org/file_",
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
  for (const long of ["https://example.org/" + "\u00e9".repeat(400), "https://example.org/" + "a".repeat(2_010) + "))))))))))))))))))))))))))))))"]) {
    assert.equal(webLink(long), undefined);
    assert.doesNotMatch(compact("See " + long + " now"), /data-url/);
  }
  assert.equal(compact("<https://example.org/a>").replace(/<[^>]*>/g, ""), "https://example.org/a");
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
