import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile, watch } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { offlineEnv } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-agents-")));
const profile = join(dir, "profile");
const project = join(dir, "Studio");
const bin = join(dir, "test-tools");
const errors = [];
let app;
try {
  await mkdir(project);
  await writeFile(join(project, "test-marker"), "fixture");
  app = await electron.launch({
    executablePath: require("electron"),
    args: ["--user-data-dir=" + profile, join(import.meta.dirname, "main.mjs")],
    env: await offlineEnv(dir),
    timeout: 15000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const click = (selector) => page.locator(selector).click();
  const draft = page.locator("textarea");
  async function send(text) {
    await draft.fill(text);
    await click(".send");
  }
  async function waitForProvider(text, marker) {
    const events = watch(bin, { signal: AbortSignal.timeout(7000) });
    try {
      const ready = (async () => {
        for await (const event of events) if (event.filename === marker) return;
      })();
      await send(text);
      await ready;
    } finally {
      await events.return();
    }
  }

  await send("PRIVATE_TEXT");
  await page.locator(".response").waitFor();
  assert.equal(
    await page.locator(".response p").innerText(),
    "Codex in No project <strong>text</strong>",
  );
  assert.equal(await page.locator(".response strong").count(), 0);
  await click("[data-action=models]");
  await click('[data-provider="Claude Code"]');
  await click('[data-model=""]');
  await send("Follow up");
  await page.locator(".response").waitFor();
  assert.equal(await page.locator(".response p").innerText(), "Claude in No project <strong>text</strong>");
  await page.reload();
  assert.deepEqual(await page.locator(".byline small").allInnerTexts(), ["Claude Code"]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(390, 760));
  await page.waitForFunction(() => window.innerWidth === 390);
  assert.ok(
    await page.locator(".controls").evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  );
  if (process.env.SYL_SCREENSHOTS)
    await page.screenshot({
      path: join(process.env.SYL_SCREENSHOTS, "narrow-agents.png"),
      scale: "css",
    });
  await send("Simulate failure");
  await page.locator("#compose .notice:not(:empty)").waitFor();
  assert.doesNotMatch(await page.locator("#compose .notice").innerText(), /Hidden provider error/);
  assert.equal(await draft.inputValue(), "Simulate failure");
  assert.equal(await page.locator(".response").count(), 1);
  await waitForProvider("Wait for stop", "waiting");
  await click('[aria-label="Stop"]');
  await page
    .locator("#compose .notice")
    .getByText(/Stopped/)
    .waitFor();
  assert.equal(await draft.inputValue(), "Wait for stop");
  await waitForProvider("Wait for stop on reload", "waiting");
  await click("header .host");
  await page
    .locator("#remote-error")
    .getByText(/configure/i)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".working").waitFor();
  await page.reload();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Wait for stop on reload");
  assert.equal(await page.locator(".working").count(), 0);
  assert.equal(await page.locator(".response").count(), 1);
  assert.ok(await draft.isEnabled());
  console.log("Reload interrupted a pending request and restored the draft without resubmitting.");
  console.log(
    "Codex and Claude fixtures received text via stdin with separate chat histories, the reply rendered as text and reloaded. Failed and cancelled requests kept the draft.",
  );

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1170, 778));
  await page.waitForFunction(() => window.innerWidth === 1170);
  await click("#new");
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, project);
  await click("[data-action=projects]");
  await click("[data-view=open]");
  await click("#project-picker .confirm");
  await send("Inspect the selected project");
  await page.locator(".response").waitFor();
  assert.match(await page.locator(".response p").innerText(), /Codex in Project/);
  await waitForProvider("Wait for release", "ready");
  await click("#new");
  await draft.fill("Other chat");
  await writeFile(join(bin, "release"), "go");
  await page
    .locator(".row")
    .filter({ hasText: "Inspect the selected project" })
    .locator(".turn-status")
    .filter({ hasText: "Finished" })
    .waitFor();
  assert.equal(await draft.inputValue(), "Other chat");
  assert.equal(await page.locator(".response").count(), 0);
  await page
    .locator(".row")
    .filter({ hasText: "Inspect the selected project" })
    .locator("[data-action=open]")
    .click();
  assert.equal(await page.locator(".response p").last().innerText(), "Background answer");
  await rename(project, project + "-old");
  await mkdir(project);
  await send("Check the new project");
  await page
    .locator("#compose .notice")
    .getByText(/folder has changed/)
    .waitFor();
  assert.equal(await draft.inputValue(), "Check the new project");
  assert.equal(await page.locator(".response").count(), 2);
  assert.equal(await page.locator("#saving").innerText(), "");
  assert.deepEqual(errors, []);
  console.log(
    "The agent ran inside the approved project. Background work stayed in its chat. Replacing the directory blocked the next turn without changing the draft.",
  );
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
