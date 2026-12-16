import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rename, rm, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { phoneBrowser, phoneShots } from "../phone/engine.mjs";
import { offlineEnv } from "./fixture.mjs";
import { decodeHandoff } from "../src/handoff.mjs";

const require = createRequire(import.meta.url);
const dir = await mkdtemp(join(tmpdir(), "syl-handoff-"));
const first = join(dir, "one");
const second = join(dir, "two");
const exported = join(dir, "Desktop.sylchat");
const mobile = join(dir, "Phone.sylchat");
const invalid = join(dir, "Invalid.sylchat");
const errors = [];
let app, page;
const locate = (selector) => page.locator(selector);
const click = (selector) => locate(selector).click();
const field = () => locate("textarea");
const workspace = async (profile = first) =>
  JSON.parse(await readFile(join(profile, "workspace.json"), "utf8"));
async function screenshot(name) {
  if (process.env.SYL_SCREENSHOTS) {
    await mkdir(process.env.SYL_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.SYL_SCREENSHOTS, name + ".png"), scale: "css" });
  }
}
function observe() {
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
}
async function fits() {
  assert.ok(
    await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "dialog[open], .copy-history, .copy-actions, .remote-footer, .chat-files",
        ),
      ].every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
    "copy controls overflow",
  );
}
async function phoneFile() {
  const browser = await phoneBrowser.launch();
  try {
    for (const [width, height] of [
      [320, 640],
      [640, 320],
      [390, 812],
    ]) {
      page = await browser.newPage({
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      observe();
      await page.route("**/*", (route) => {
        if (route.request().url().startsWith("file:")) return route.continue();
        errors.push("Unexpected phone request");
        return route.abort();
      });
      if (width === 320)
        await page.addInitScript(() => {
          window.attempts = 0;
          Object.defineProperty(navigator, "canShare", {
            value: ({ files }) => files[0].name.endsWith(".sylchat"),
          });
          Object.defineProperty(navigator, "share", {
            value: async ({ files }) => {
              if (++window.attempts === 1) throw new DOMException("Canceled", "AbortError");
              window.shared = await files[0].text();
            },
          });
        });
      await page.goto(new URL("../dist/phone-demo.html", import.meta.url).href);
      await locate(".chat").first().tap();
      await locate("article .assistant").first().waitFor();
      await field().fill("private phone draft");
      await locate("#download").tap();
      const preview = locate("dialog.handoff");
      await preview.waitFor();
      await fits();
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      assert.equal(await field().inputValue(), "private phone draft");
      assert.ok(await locate("#reader").isVisible());
      await locate("#download").tap();
      await preview.waitFor();
      await page.goBack();
      await preview.waitFor({ state: "detached" });
      assert.ok(await locate("#reader").isVisible(), "Back should dismiss the preview first");
      assert.equal(await field().inputValue(), "private phone draft");
      await page.goForward();
      await preview.waitFor();
      await locate(".copy-options button").first().tap();
      if (width === 390 && phoneShots) await screenshot("phone-copy");
      if (width === 320) {
        const share = locate(".handoff [data-share]");
        await share.tap();
        assert.ok(await preview.isVisible());
        assert.equal(await page.evaluate(() => window.attempts), 1);
        await share.tap();
        await preview.waitFor({ state: "detached" });
        await locate("#download").tap();
        await locate(".copy-options button").first().tap();
      }
      const messages = await locate(".copy-history p span").allTextContents();
      assert.equal(messages.length, 2);
      await fits();
      const download = page.waitForEvent("download");
      await locate(".handoff [data-confirm]").tap();
      const file = await download;
      assert.equal(file.suggestedFilename(), "Conversation.sylchat");
      await file.saveAs(mobile);
      const actual = decodeHandoff(await readFile(mobile));
      assert.deepEqual(
        actual.messages.map((m) => m.text),
        messages,
      );
      assert.doesNotMatch(JSON.stringify(actual), /private phone draft/);
      if (width === 320) assert.deepEqual(JSON.parse(await page.evaluate(() => window.shared)), actual);
      assert.equal(await field().inputValue(), "private phone draft");
      await page.close();
    }
    console.log(
      "Downloaded two selected messages from the offline phone build at three sizes. Cancel kept the reader and draft. Files matched the preview and simulated phone sharing.",
    );
  } finally {
    await browser.close();
  }
}

async function launch(profile) {
  app = await electron.launch({
    executablePath: require("electron"),
    args: ["--user-data-dir=" + profile, join(import.meta.dirname, "main.mjs")],
    env: await offlineEnv(dir, { recordPrompts: true }),
    timeout: 15000,
  });
  page = await app.firstWindow();
  observe();
  await field().waitFor();
  await app.evaluate(({ dialog }, destination) => {
    const state = (globalThis.fixture = { calls: [], source: null, destination });
    dialog.showOpenDialog = async () =>
      state.source ? { filePaths: [state.source] } : { canceled: true };
    dialog.showSaveDialog = async () => ({ filePath: state.destination });
    globalThis.fetch = async (url) => {
      const api = "https://gateway.example.ts.net:8894/syl-phone/api/";
      state.calls.push(url);
      if (url === api + "machines")
        return Response.json({
          machines: [
            { id: "pi", chats: [{ id: "chat-1", title: "Pi chat" }] },
            {
              id: "fedora-1",
              origin: "https://gateway.example.ts.net:8897",
              connected: false,
              chats: [
                ...Array.from({ length: 5 }, (_, i) => ({
                  id: "older-" + i,
                  title: "Earlier chat " + (i + 1),
                })),
                { id: "chat-1", title: "Smooth out video playback", project: "Remote project" },
              ],
            },
          ],
        });
      if (url === api + "chat?machine=fedora-1&chat=chat-1")
        return Response.json({
          messages: [
            { role: "system", text: "private system note" },
            { role: "user", createdBy: "agent", text: "automated task" },
            {
              role: "user",
              text: "Why does playback stop when I skip ahead?",
              attachments: ["private attachment"],
            },
            {
              role: "assistant",
              text: "Each seek starts a new download, even for video already buffered.",
            },
            { role: "user", text: "Can we keep the original quality?" },
            {
              role: "assistant",
              text: "Yes. We can ask Fedora for just the missing part of the video.",
            },
            { role: "assistant", notification: true, text: "notification only" },
          ],
        });
      throw new Error("Unexpected network request");
    };
  }, exported);
}

async function quit() {
  await app.close();
  app = undefined;
}
async function selectFile(path) {
  await app.evaluate(({}, path) => {
    globalThis.fixture.source = path;
  }, path);
  await click("[data-import]");
}
const preview = () => locate("dialog.handoff");
async function confirm() {
  await click(".handoff [data-confirm]");
  await preview().waitFor({ state: "detached" });
}
async function prompts() {
  const lines = await readFile(join(dir, "test-tools", "prompts"), "utf8");
  return lines
    .trimEnd()
    .split("\n")
    .map((line) => {
      const input = JSON.parse(line);
      return JSON.parse(input.slice(input.indexOf("\n") + 1));
    });
}
async function copyFedora() {
  await mkdir(first);
  await writeFile(join(first, "syl-connect-host"), "gateway.example.ts.net\n");
  await launch(first);
  await field().fill("Organize the image library");
  await click(".send");
  await locate(".response").waitFor();
  await click("[data-action=close]");
  await click("#new");
  await field().fill("Notes for the next release");
  await page.reload();
  await field().waitFor();
  const before = await workspace();
  assert.equal(before.rows.length, 2);
  await click("header .host");
  await click("[data-chat=chat-1]");
  await locate(".remote-history").waitFor();
  assert.ok(await locate("[data-live]").isDisabled());
  await screenshot("handoff-fedora");
  await click("[data-copy]");
  await preview().waitFor();
  assert.equal(await locate(".copy-history p").count(), 4);
  assert.doesNotMatch(
    await preview().innerText(),
    /private|automated task|notification only|Remote project/,
  );
  assert.match(await locate(".copy-route").innerText(), /Fedora/);
  await fits();
  await screenshot("handoff-review");
  await click(".handoff [data-cancel]");
  await preview().waitFor({ state: "detached" });
  assert.deepEqual(await workspace(), before);
  assert.equal(await field().inputValue(), "Notes for the next release");
  await click("[data-copy]");
  await click(".copy-options button:first-child");
  const selected = await locate(".copy-history span").allTextContents();
  assert.equal(selected.length, 2);
  // Simulate an unwritable destination, leaving the original file untouched.
  const profileFile = join(first, "workspace.json");
  const backup = join(first, "old.json");
  await rename(profileFile, backup);
  await mkdir(profileFile);
  await click(".handoff [data-confirm]");
  await locate(".copy-error:not(:empty)").waitFor();
  assert.equal(await locate("nav .row").count(), 1);
  assert.equal(await field().inputValue(), "Notes for the next release");
  await rm(profileFile, { recursive: true });
  await rename(backup, profileFile);
  assert.deepEqual(await workspace(), before);
  await confirm();
  await locate("#computers").waitFor({ state: "detached" });
  assert.equal(await field().inputValue(), "");
  assert.equal(await locate("header .project-link").innerText(), "No project");
  const after = await workspace();
  const local = after.rows.find((row) => row.chat.id === after.selected).chat;
  assert.equal(local.machineId, "local");
  assert.equal(local.project, null);
  assert.equal(local.model, undefined);
  assert.deepEqual(
    local.history.map((m) => m.text),
    selected,
  );
  assert.notEqual(local.id, "chat-1");
  assert.deepEqual(
    after.rows.filter((r) => r.chat.id !== local.id),
    before.rows,
  );
  assert.equal((await prompts()).length, 1);
  await screenshot("handoff-local");
  const requests = await app.evaluate(() => globalThis.fixture.calls);
  assert.equal(requests.length, 2);
  assert.ok(requests[1].endsWith("chat?machine=fedora-1&chat=chat-1"));
  await field().fill("How should we test that?");
  await click(".send");
  await locate(".response").nth(1).waitFor();
  const calls = await prompts();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [...local.history, { role: "user", text: "How should we test that?" }]);
  assert.match(await locate(".response p").last().innerText(), /Codex in No project/);
  assert.deepEqual(await app.evaluate(() => globalThis.fixture.calls), requests);
  await field().fill("Keep this draft on the first computer.");
  await click("header .host");
  await click("[data-export]");
  await preview().waitFor();
  await confirm();
  await locate(".file-status:not(:empty)").waitFor();
  const saved = decodeHandoff(await readFile(exported));
  assert.equal(saved.messages.length, 4);
  assert.doesNotMatch(JSON.stringify(saved), /first computer|Notes for|provider|machineId|chat-1/);
  await click("[data-export]");
  await click(".handoff [data-confirm]");
  await locate(".copy-error:not(:empty)").waitFor();
  assert.deepEqual(decodeHandoff(await readFile(exported)), saved);
  await page.keyboard.press("Escape");
  await preview().waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await locate("#computers").waitFor({ state: "detached" });
  await click("[data-action=close]");
  await click("[data-action=closed]");
  await locate("[data-action=reopen]").first().click();
  await page.reload();
  await field().waitFor();
  assert.equal(await field().inputValue(), "Keep this draft on the first computer.");
  assert.equal((await workspace()).selected, local.id);
  assert.equal((await workspace()).rows.find((r) => r.chat.id === local.id).settled, false);
  await quit();
  console.log(
    "Offline Fedora copy survived a failed save, retry, explicit local follow-up, close and reopen. The original closed chat and draft were unchanged. The system save dialog wrote only reviewed text.",
  );
}

async function openCopies() {
  await launch(second);
  await click("header .host");
  await locate("#remote-error:not(:empty)").waitFor();
  const before = await workspace(second);
  await selectFile(null);
  assert.deepEqual(await workspace(second), before);
  const saved = decodeHandoff(await readFile(exported));
  await writeFile(invalid, JSON.stringify({ ...saved, project: "private" }));
  await selectFile(invalid);
  await locate(".file-status:not(:empty)").waitFor();
  assert.doesNotMatch(await locate(".file-status").innerText(), /private/);
  assert.deepEqual(await workspace(second), before);
  await selectFile(exported);
  await preview().waitFor();
  assert.equal(await locate(".copy-history strong").count(), 0);
  assert.match(await preview().innerText(), /<strong>text<\/strong>/);
  await confirm();
  await locate("#computers").waitFor({ state: "detached" });
  const imported = await workspace(second);
  assert.equal(imported.rows.length, 1);
  assert.equal(imported.rows[0].draft, "");
  assert.deepEqual(imported.rows[0].chat.history, saved.messages);
  assert.equal(await locate(".response strong").count(), 0);
  assert.equal((await prompts()).length, 2);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 701));
  await page.waitForFunction(() => innerWidth === 390);
  await click("header .host");
  await selectFile(mobile);
  await preview().waitFor();
  await fits();
  await screenshot("handoff-import");
  await confirm();
  await locate("#computers").waitFor({ state: "detached" });
  const fromPhone = decodeHandoff(await readFile(mobile));
  const after = await workspace(second);
  assert.equal(after.rows.length, 2);
  assert.equal(after.rows[0].chat.machineId, "local");
  assert.deepEqual(after.rows[0].chat.history, fromPhone.messages);
  assert.notEqual(after.selected, imported.selected);
  assert.equal((await prompts()).length, 2);
  assert.deepEqual(await app.evaluate(() => globalThis.fixture.calls), []);
  await quit();
  await launch(second);
  assert.deepEqual(await workspace(second), after);
  assert.equal(await locate("header h1").innerText(), fromPhone.title);
  assert.equal((await prompts()).length, 2);
  await quit();
  console.log(
    "The second desktop profile opened both real files without a configured gateway. Invalid data and cancellation changed nothing. Restart kept both new chats without additional agent calls.",
  );
}

async function shortWindows() {
  for (const height of [390, 430]) {
    await app.evaluate(
      ({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(390, h),
      height,
    );
    await page.waitForFunction((h) => innerHeight === h && innerWidth === 390, height);
    await click("header .host");
    const row = locate("[data-chat=chat-1]");
    await row.waitFor({ state: "attached" });
    await fits();
    const listHeight = await locate(".remote-list").evaluate((el) => el.clientHeight);
    assert.ok(listHeight >= 60, "Only " + listHeight + " pixels left for a chat row at " + height);
    await row.scrollIntoViewIfNeeded();
    await click("[data-chat=chat-1]");
    const feed = locate(".remote-history");
    await feed.waitFor();
    assert.ok(await feed.evaluate((el) => el.clientHeight >= 60));
    await screenshot("handoff-short-" + height);
    assert.ok(
      await locate("[data-copy]").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
    );
    await click("[data-copy]");
    await preview().waitFor();
    await fits();
    await click(".handoff [data-cancel]");
    await preview().waitFor({ state: "detached" });
    await click("#computers .heading [data-cancel]");
    await locate("#computers").waitFor({ state: "detached" });
  }
  console.log(
    "At 390 × 390 and 390 × 430 a complete row and saved text stayed readable. The last row opened and could be copied or canceled.",
  );
}

async function delayedReplies() {
  const bin = join(dir, "test-tools");
  for (const turn of [1, 2, 3]) {
    const events = watch(bin, { signal: AbortSignal.timeout(8000) });
    const ready = (async () => {
      for await (const event of events) if (event.filename === "ready-" + turn) return;
    })();
    await field().fill("Wait for release-" + turn);
    await click(".send");
    await ready;
    await click("header .host");
    await locate("[data-chat=chat-1]").waitFor();
    if (turn === 1) assert.ok(await locate("[data-export]").isDisabled());
    if (turn === 3) await click("[data-export]");
    await writeFile(join(bin, "release-" + turn), "done");
    await locate("#feed .response")
      .nth(turn - 1)
      .waitFor();
    if (turn === 1)
      assert.ok(await locate("[data-export]").isEnabled(), "first reply did not enable save");
    if (turn === 3) {
      assert.equal(await locate(".copy-history p").count(), 4, "new reply changed an open preview");
      await click(".handoff [data-cancel]");
      await preview().waitFor({ state: "detached" });
    }
    await click("[data-export]");
    await preview().waitFor();
    assert.equal(
      await locate(".copy-history p").count(),
      turn * 2,
      "missed a reply received before opening the preview",
    );
    await click(".handoff [data-cancel]");
    await preview().waitFor({ state: "detached" });
    await click("#computers .heading [data-cancel]");
    await locate("#computers").waitFor({ state: "detached" });
  }
  console.log(
    "Selecting Save after a delayed first or second reply included the answer. An open preview stayed frozen until reopened.",
  );
}

try {
  await phoneFile();
  await copyFedora();
  await openCopies();
  const delayed = join(dir, "delayed");
  await mkdir(delayed);
  await writeFile(join(delayed, "syl-connect-host"), "gateway.example.ts.net\n");
  await launch(delayed);
  await delayedReplies();
  await shortWindows();
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
