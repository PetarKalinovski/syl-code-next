import assert from "node:assert/strict";
import test from "node:test";
import { markdown, toolDetails } from "../prototype/messages.mjs";
import { fileReference, projectText } from "../src/file-links.mjs";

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
  assert.match(result, /  if \(i &lt; 2\) return .*\*\*strong\*\*/);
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
