import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const answer = [
  "## What I found", "", "See [the docs](https://example.com/docs) for the rule.", "",
  "| File | Problem |", "| --- | --- |", "| `src/schedule.js` | Counted twice |", "",
  "1. Open the file", "   - remove the second call", "2. Run the tests", "", "- [x] Fixed", "",
  "```js", "const once = true; // enough", "```", "", "Done.",
].join("\n");

// Only this stand-in is on PATH, so nothing can reach a signed-in CLI.
const script = `#!${process.execPath}
const say = (event) => console.log(JSON.stringify({ type: "stream_event", parent_tool_use_id: null, event }));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const write = (text) => {
  say({ type: "message_start" });
  for (let i = 0; i < text.length; i += 12) say({ type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 12) } });
};
const tool = (name) => say({ type: "content_block_start", content_block: { type: "tool_use", id: name, name } });
process.stdin.resume().on("end", async () => {
  write("I will read the **schedule** first.");
  await wait(150); tool("Read"); tool("Bash");
  await wait(1300); write(${JSON.stringify(answer)});
  while (!require("node:fs").existsSync(__dirname + "/finish")) await wait(50);
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: ${JSON.stringify(answer)} }));
});`;

async function exercise(width) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-replies-")));
  const bin = join(dir, "bin"), project = join(dir, "Garden");
  let app;
  try {
    await Promise.all([mkdir(bin), mkdir(project)]);
    await writeFile(join(bin, "claude"), script, { mode: 0o700 });
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)("electron"), timeout: 15000,
      args: ["--user-data-dir=" + join(dir, "profile"), join(import.meta.dirname, "main.mjs")],
      env: { HOME: dir, TMPDIR: dir, PATH: bin, LANG: "en_US.UTF-8" },
    });
    const page = await app.firstWindow(), errors = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    const find = (selector) => page.locator(selector), input = find("#compose textarea");
    await input.waitFor();
    await app.evaluate(({ BrowserWindow, dialog, shell }, [folder, size]) => {
      BrowserWindow.getAllWindows()[0].setContentSize(size, 780);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      globalThis.opened = [];
      shell.openExternal = async (url) => { globalThis.opened.push(url); };
    }, [project, width]);
    const opened = () => app.evaluate(() => globalThis.opened);
    await input.fill("Why does it run twice?");
    await find("#feed [data-action=projects]").click();
    await find("[data-view=open]").click();
    await find("#project-picker .confirm").click();
    await find("[data-action=models]").click();
    await find('[data-provider="Claude Code"]').click();
    await find('[data-model="opus"]:enabled').click();
    await input.press("Enter");

    await find(".partial table").waitFor();
    assert.equal(await find(".work-notes strong").innerText(), "schedule");
    assert.equal(await find(".working small").innerText(), "Claude Code · Writing");
    assert.match(await find(".elapsed").innerText(), /^2 steps · [1-9]\d*s$/);
    console.log(width, "While working, the earlier message, a formatted answer, the step count and the time were all visible.");
    await writeFile(join(bin, "finish"), "");
    const reply = find(".response");
    await reply.waitFor();
    const counts = await reply.evaluate((node) => Object.fromEntries(["table td", "ol > li", "li li", ".task-box", ".code-word"]
      .map((selector) => [selector, node.querySelectorAll(":scope > .markdown " + selector).length])));
    assert.deepEqual(counts, { "table td": 2, "ol > li": 2, "li li": 1, ".task-box": 1, ".code-word": 2 });
    assert.match(await find(".work-log summary").innerText(), /^Worked for \d+s · 2 steps$/);
    await find(".work-log summary").click();
    assert.equal(await find(".work-log .markdown").innerText(), "I will read the schedule first.");
    console.log(width, "The finished reply kept its table, nested steps, checklist and code. The earlier message opened on request.");

    await reply.locator(".web-link").click();
    // Playwright counts evaluate as a click for a few seconds. Wait for that to lapse.
    assert.equal(await page.evaluate(async () => {
      while (navigator.userActivation.isActive) await new Promise((done) => setTimeout(done, 100));
      return window.sylWeb.open("https://example.com/no-click");
    }), false);
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://me:secret@example.com/"])
      assert.equal(await page.evaluate((value) => window.sylWeb.open(value), url), false, url);
    assert.deepEqual(await opened(), ["https://example.com/docs"]);
    console.log(width, "One click opened one web page. A page script, a local file and a link with a password opened nothing.");

    // Capture the text in the page. The real clipboard belongs to whoever runs this.
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await reply.locator(".copy-reply").click();
    await find('.copy-reply[data-label="Copied"]').waitFor();
    assert.equal(await page.evaluate(() => window.copied), answer);
    assert.doesNotMatch(await reply.innerText(), /Copied/);
    const wide = await page.evaluate(() => [...document.querySelectorAll("#feed, main, body")]
      .filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.id || node.tagName));
    assert.deepEqual([wide, errors], [[], []]);
    console.log(width, "Copy returned the whole reply as written. Nothing overflowed and there were no page errors.");
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
