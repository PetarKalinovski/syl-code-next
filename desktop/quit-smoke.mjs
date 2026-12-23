import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { offlineEnv } from "./fixture.mjs";
import { launchApp } from "./hidden-app.mjs";
import { signInAnswer } from "./sign-in-fixture.mjs";

// The real app with its window hidden: closing the window and quitting while an agent works.
const agent = `#!${process.execPath}
${signInAnswer}if (process.argv.includes("--setting-sources")) process.exit(1);
const fs = require("node:fs"), say = (value) => console.log(JSON.stringify(value));
fs.readFileSync(0);
say({ type: "thread.started", thread_id: "1657dc53-2040-489a-9d79-e66dcd6bc002" });
say({ type: "item.completed", item: { type: "agent_message", text: "The path starts at the footbridge." } });
const timer = setInterval(() => {
  if (!fs.existsSync(__dirname + "/release")) return;
  clearInterval(timer);
  say({ type: "item.completed", item: { type: "agent_message", text: "It ends at the mill.", phase: "final_answer" } });
  say({ type: "turn.completed", usage: {} });
}, 25);
`;

const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-quit-")));
const profile = join(dir, "profile"), project = join(dir, "Walks"), bin = join(dir, "test-tools");
let app, page;
const errors = [];
const find = (selector) => page.locator(selector);
async function launch() {
  const env = await offlineEnv(dir);
  await writeFile(join(bin, "codex"), agent, { mode: 0o700 });
  app = await launchApp(profile, env);
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await find("#compose textarea").waitFor();
}
async function ask(text) {
  await find("#compose textarea").fill(text);
  await find(".send").click();
  await find(".byline.working").waitFor();
  await find("#feed").getByText("The path starts at the footbridge.").last().waitFor();
}
// What the question about quitting gets as its answer: a button, or nothing.
const answer = (response) => app.evaluate(({ dialog }, response) => {
  globalThis.questions ??= [];
  dialog.showMessageBox = async (_, { message, detail }) => {
    globalThis.questions.push([message, detail]);
    if (response === null) throw new Error("No window to ask in");
    return { response };
  };
}, response);
const quit = () => app.evaluate(({ app }) => { setTimeout(() => app.quit()); });
const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => win.isVisible()));

try {
  await mkdir(project);
  await launch();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, project);
  await find("[data-action=projects]").click();
  await find("[data-view=open]").click();
  await find("#project-picker").waitFor({ state: "detached" });

  await ask("Where does the path go?");
  if (process.platform === "darwin") {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.deepEqual(await visible(), [false]);
    await writeFile(join(bin, "release"), "");
    await find("#feed").getByText("It ends at the mill.").waitFor({ state: "attached" });
    await app.evaluate(({ app }) => { app.emit("activate"); });
    assert.deepEqual(await visible(), [true]);
    await rm(join(bin, "release"));
    await ask("And the other one?");
  }

  for (const response of [0, null]) {
    await answer(response);
    await quit();
    await page.waitForTimeout(300);
    assert.equal(app.process().exitCode, null, "The app must stay open");
    assert.equal(await find(".byline.working").count(), 1, "The agent must go on");
  }
  assert.deepEqual((await app.evaluate(() => globalThis.questions)).map(([message]) => message),
    ["Quit while an agent is working?", "Quit while an agent is working?"]);
  await answer(1);
  // Its window is gone. The connection of this check can keep the process itself from ending.
  const child = app.process(), ended = once(child, "exit");
  const gone = page.waitForEvent("close", { timeout: 5_000 });
  await quit();
  await gone;
  await Promise.race([ended, wait(1_000)]);
  child.kill("SIGKILL");
  await ended;
  app = undefined;

  const saved = JSON.parse(await readFile(join(profile, "workspace.json"), "utf8"));
  const row = saved.rows.find(({ chat }) => chat.id === saved.selected);
  assert.deepEqual([row.inFlight, row.draft, row.chat.history.at(-1).ended, row.chat.history.at(-1).text],
    [undefined, "", "Stopped", "The path starts at the footbridge."]);
  await launch();
  await find(".ended").waitFor();
  assert.equal(await find("#feed").getByText("The path starts at the footbridge.").last().isVisible(), true);
  await writeFile(join(bin, "release"), "");
  await find("[data-action=try-again]").click();
  await find("#feed").getByText("It ends at the mill.").last().waitFor();
  // Until it's done, closing the app would ask.
  await find(".byline.working").waitFor({ state: "detached" });
  await app.close();
  app = undefined;
  assert.deepEqual(errors, []);
  console.log("A closed window kept the reply going. Cancel, or no answer, kept the app open. After Quit the unfinished reply was in the chat and could be tried again.");
} finally {
  app?.process().kill("SIGKILL");
  await rm(dir, { recursive: true, force: true });
}
