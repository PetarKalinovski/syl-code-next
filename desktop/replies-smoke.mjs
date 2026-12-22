import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const answer = [
  "## What I found", "", "See [the docs](https://example.com/docs) for the rule.", "",
  "| File | Problem |", "| --- | --- |", "| `src/schedule.js` | Counted twice |", "",
  "1. Open the file", "   - remove the second call", "2. Run the tests", "", "- [x] Fixed", "",
  "```js src/garden/schedule-that-waters-every-plant-exactly-once.js", "const once = true; // enough", "```", "", "Done.",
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
    const saved = () => readFile(join(dir, "profile", "workspace.json"), "utf8");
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
    const during = await saved();
    assert.match(during, /"inFlight":\s*"Why does it run twice\?"/);
    assert.doesNotMatch(during, /schedule/);
    console.log(width, "While working, the earlier message, a formatted answer, the step count and the time were all visible.");
    await writeFile(join(bin, "finish"), "");
    const reply = find(".response");
    await reply.waitFor();
    const counts = await reply.evaluate((node) => Object.fromEntries(["table td", "ol > li", "li li", ".task-box", ".code-word"]
      .map((selector) => [selector, node.querySelectorAll(":scope > .markdown " + selector).length])));
    assert.deepEqual(counts, { "table td": 2, "ol > li": 2, "li li": 1, ".task-box": 1, ".code-word": 2 });
    const label = await reply.locator(".code-block > div").evaluate((node) => {
      const [text, button] = [...node.children].map((child) => child.getBoundingClientRect());
      return [node.firstElementChild.textContent, text.right <= button.left, button.right <= node.getBoundingClientRect().right];
    });
    assert.deepEqual(label, ["js src/garden/schedule-that-waters-every-plant-exactly-once.js", true, true]);
    assert.match(await find(".work-log summary").innerText(), /^Worked for \d+s · 2 steps$/);
    await find(".work-log summary").click();
    assert.equal(await find(".work-log .markdown").innerText(), "I will read the schedule first.");
    const [{ chat }] = JSON.parse(await saved()).rows.filter((row) => row.chat.history.length);
    assert.deepEqual(chat.history.map(({ role, text }) => [role, text]), [["user", "Why does it run twice?"], ["assistant", answer]]);
    assert.doesNotMatch(await saved(), /read the \*\*schedule/);
    console.log(width, "The finished reply kept its table, nested steps, checklist and code. The earlier message opened on request.");
    console.log(width, "The saved workspace held the question and the answer, and never the earlier message.");

    const link = reply.locator(".web-link");
    await link.click();
    assert.deepEqual(await opened(), ["https://example.com/docs"]);
    // The browser still counts the click as recent, so only the link's own click can decide.
    assert.deepEqual(await page.evaluate(async () => {
      const link = document.querySelector(".response .web-link");
      const results = [await window.sylWeb.open("https://example.com/other"), await window.sylWeb.open(link.dataset.url)];
      link.click();
      link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return [navigator.userActivation.isActive, ...results];
    }), [true, false, false]);
    // A real click on a link that asks for something else gets stopped by the main process.
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://me:secret@example.com/"]) {
      await link.evaluate((node, value) => { node.dataset.url = value; }, url);
      await link.click();
      await page.waitForFunction((value) => document.querySelector(".response .web-link").title.endsWith(value), url);
    }
    assert.deepEqual(await opened(), ["https://example.com/docs"]);
    await link.evaluate((node) => { node.dataset.url = "https://example.com/keyboard"; node.focus(); });
    await page.keyboard.press("Enter");
    for (const end = Date.now() + 8000; (await opened()).length < 2 && Date.now() < end;) await page.waitForTimeout(20);
    assert.deepEqual(await opened(), ["https://example.com/docs", "https://example.com/keyboard"]);
    console.log(width, "A click and the Enter key each opened one web page. Scripts right after a click, local files and a link with a password opened nothing.");

    // Capture the text in the page. The real clipboard belongs to whoever runs this.
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("Denied"); }; });
    await reply.locator(".copy-reply").click();
    await find('.copy-reply[data-label="Select and copy"]').waitFor();
    const selection = await page.evaluate(() => String(window.getSelection()));
    assert.match(selection, /^What I found[^]*Done\.\s*$/);
    assert.doesNotMatch(selection, /schedule first/);
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await reply.locator(".copy-reply").click();
    await find('.copy-reply[data-label="Copied"]').waitFor();
    assert.equal(await page.evaluate(() => window.copied), answer);
    assert.doesNotMatch(await reply.innerText(), /Copied/);
    const wide = await page.evaluate(() => [...document.querySelectorAll("#feed, main, body")]
      .filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.id || node.tagName));
    assert.deepEqual([wide, errors], [[], []]);
    console.log(width, "Copy returned the whole reply as written. When copying was refused, it selected the answer and not the earlier message. Nothing overflowed and there were no page errors.");
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
