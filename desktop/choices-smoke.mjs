import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readStatus } from "../src/agent-status.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { agentStatus } from "./agent-status.mjs";
import { headlessDesktop } from "./headless.mjs";
import { installStatusClis, sampleStatus } from "./status-fixture.mjs";
import { git, taskFixture } from "./task-fixture.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

// Answers a prompt and records what it was started with.
const agent = `const args = process.argv.slice(2);
const fs = require("node:fs");
const claude = args.includes("--output-format"), input = fs.readFileSync(0, "utf8");
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ claude, args, input }) + "\\n");
const say = (value) => console.log(JSON.stringify(value));
const id = "1657dc53-2040-489a-9d79-e66dcd6bc002", text = "Answer " + fs.readFileSync(__dirname + "/calls", "utf8").trim().split("\\n").length;
if (claude) {
  say({ type: "system", subtype: "init", session_id: id });
  say({ type: "result", subtype: "success", is_error: false, result: text, session_id: id });
} else {
  say({ type: "thread.started", thread_id: id });
  say({ type: "item.completed", item: { id: "a", type: "agent_message", text } });
  say({ type: "turn.completed", usage: {} });
}
`;

async function exercise(width) {
  const { project, profile, cleanup } = await taskFixture();
  const dir = dirname(profile), bin = join(dir, "bin"), garden = join(dir, "Garden");
  for (const name of ["bin", "work", "Garden", ".claude", ".codex"]) await mkdir(join(dir, name));
  await git(garden, "init", "-b", "main");
  await symlink(gitPath, join(bin, "git"));
  await writeFile(join(bin, "agent.cjs"), agent);
  await writeFile(join(dir, ".codex/auth.json"), "synthetic fixture");
  await installStatusClis(bin, { codex: join(bin, "agent.cjs"), claude: join(bin, "agent.cjs") });
  const report = (value) => writeFile(join(bin, "status.json"), JSON.stringify(value));
  await report(sampleStatus());
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: join(dir, "work") } }));
  const env = process.env;
  process.env = { ...env, HOME: dir, PATH: bin, TMPDIR: dir };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_HOME"]) delete process.env[key];
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  // The CLIs answer only once this is released, from the page's first question on.
  const late = Promise.withResolvers();
  let folder = project, status, launch;
  try {
    await headlessDesktop({
      profile, width, choose: () => folder,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        launch = () => { status = agentStatus(accounts, { patience: 50, read: (...args) => late.promise.then(() => readStatus(...args)) }); };
        launch();
        attachAgents({ ...bridge, accounts, approve: () => false,
          status: { check: (...args) => status.check(...args), models: (...args) => status.models(...args), update() {} } });
      },
    }, async ({ page, snapshot, capture, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const current = async () => {
        const state = await snapshot();
        return state.rows.find(({ chat }) => chat.id === state.selected).chat;
      };
      const nav = async () => { if (!await find("aside").isVisible()) await click("main [data-action=show]"); };
      const button = find("#compose [data-action=models]");
      const shows = (text) => button.and(page.locator(`[title="Choose model · ${text}"]`)).waitFor();
      const picker = find("#model-picker"), settings = find("#agent-settings");
      const row = (name) => picker.getByRole("button", { name, exact: true });
      const efforts = picker.locator(".efforts");
      const effort = (name) => efforts.getByRole("button", { name, exact: true });
      const offered = () => settings.locator("[name=effort] option:enabled").evaluateAll((items) => items.map((e) => e.value).join());
      const keep = settings.locator("[name=remember]");
      const close = async (dialog) => { await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" }); };
      const send = async (text, number = 1) => {
        await find("#compose textarea").fill(text);
        await click(".send");
        await find(".response").nth(number - 1).waitFor();
      };
      const attach = async (path) => {
        folder = path;
        await click("[data-action=projects]");
        await click("[data-view=open]");
        await click("#project-picker .confirm");
      };
      const newChat = async (name) => {
        if (!name) return page.keyboard.press("ControlOrMeta+Shift+o");
        await nav();
        await click(`[data-action^="add-"][title*="${name}"]`);
      };
      const pick = async (provider, model, account) => {
        await button.click();
        await click(`#model-picker [data-provider="${provider}"]`);
        if (account) await picker.locator("[name=account]").selectOption(account);
        await row(model).click();
        await picker.waitFor({ state: "detached" });
      };
      const open = async (text) => {
        await nav();
        await find(".row").filter({ hasText: text }).locator("[data-action=open]").click();
      };

      // Nothing can be chosen before the CLI has said which levels its models have.
      await attach(project);
      await button.click();
      await row("Default").waitFor();
      assert.ok(await efforts.locator("button").count() > 0);
      assert.equal(await efforts.locator("button:enabled").count(), 0);
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.equal(await offered(), "");
      await capture("choices-waiting");
      late.resolve();
      // Then the default's own levels, in both places.
      await settings.locator('[name=effort] option[value="high"]:enabled').waitFor({ state: "attached" });
      assert.equal(await offered(), ",low,medium,high");
      await settings.locator("[name=model]").selectOption("test-coder");
      assert.equal(await offered(), ",low,medium,high,xhigh,max,ultra");
      // Codex says nothing about a custom model.
      await settings.locator("[name=model]").selectOption("@");
      await settings.locator("[name=custom]").fill("my-own-model");
      assert.equal(await offered(), ",low,medium,high,xhigh,max,ultra");
      assert.match(await settings.locator(".catalog-state").innerText(), /can’t check which effort levels/);
      await close(settings);
      console.log(width, "Effort waited for a slow CLI, then offered the default model's own levels.");

      // An effort can be changed back while the menu is open.
      await button.click();
      await effort("Low").click();
      await close(picker);
      await button.click();
      for (const name of ["High", "Low"]) {
        await effort(name).click();
        assert.equal((await current()).agent.effort, name.toLowerCase());
      }
      await close(picker);
      await send("Notes on soil");
      const [soil] = await calls();
      assert.ok(soil.args.includes('model_reasoning_effort="low"') && !soil.args.includes("--ephemeral"));
      console.log(width, "Low, High and Low again reached the CLI as Low.");

      // What was sent with last counts, not the order in the sidebar.
      await newChat("Notes");
      await pick("Claude Code", "Sonnet 5.6", "Work");
      await shows("Claude Code · Work · Sonnet 5.6");
      await send("Notes on shade");
      await open("Notes on soil");
      await send("And clay?", 2);
      await newChat();
      assert.equal((await current()).project, null);
      await pick("Claude Code", "Opus 5.6");
      await send("No project here");
      await newChat("Notes");
      await shows("Codex · Test Small · Low");
      await open("Notes on soil");
      await nav();
      await find(".row").filter({ hasText: "Notes on soil" }).locator("[data-action=close]").click();
      await newChat("Notes");
      await shows("Codex · Test Small · Low");
      await newChat();
      await shows("Claude Code · Opus 5.6 · Medium");
      await restart();
      await newChat("Notes");
      await shows("Codex · Test Small · Low");
      // A draft takes the project's choice, unless the user has made one for it.
      await newChat();
      await find("#compose textarea").fill("Unsent words");
      await attach(project);
      await shows("Codex · Test Small · Low");
      assert.deepEqual([await find("#compose textarea").inputValue(), (await current()).agent.remember], ["Unsent words", true]);
      await find("#compose textarea").fill("");
      await newChat();
      await pick("Claude Code", "Sonnet 5.6");
      await attach(project);
      await shows("Claude Code · Sonnet 5.6 · Medium").catch(() => shows("Claude Code · Sonnet 5.6"));
      assert.equal((await current()).agent.remember, true);
      await attach(garden);
      assert.deepEqual([(await current()).machineId, (await current()).model, (await current()).agent.model], ["local", "Claude Code", "sonnet"]);
      console.log(width, "New chats and drafts took the choice last used in their project, after a close and a reload too.");

      // Antigravity can't say who is signed in, so there a session is only kept on request.
      await pick("Antigravity", "Garden");
      await button.click();
      await row("Default").filter({ hasText: "doesn’t say which model" }).waitFor();
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.ok(!await keep.isChecked());
      assert.match(await settings.locator(".remember-hint").innerText(), /can’t see which account/);
      await close(settings);
      await pick("Codex", "Test Coder");
      assert.equal((await current()).agent.remember, true);

      // A workspace from before sign-in checks and kept sessions.
      const old = await snapshot();
      const place = { machineId: "local", project };
      old.rows = [
        { chat: { ...place, id: "chat-1", title: "Older talk", model: "Codex", history: [{ role: "user", text: "Private question" },
          { role: "assistant", text: "Private answer", provider: "Codex" }] }, settled: false, draft: "" },
        { chat: { ...place, id: "draft-1", title: "New chat", history: [], unsent: true }, settled: false, draft: "Private draft" },
      ];
      old.selected = "chat-1";
      delete old.choices;
      const older = async () => {
        await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), old);
        await restart();
      };
      for (const use of [() => row("Test Coder").click(), () => effort("Low").click(), () => row("Default").click()]) {
        await older();
        await button.click();
        await effort("Low").and(page.locator(":enabled")).waitFor();
        assert.match(await picker.locator(".consequence").innerText(), /starts a new chat/);
        await use();
        await picker.waitFor({ state: "detached" });
        const chat = await current();
        assert.deepEqual([chat.history.length, chat.unsent], [0, true]);
        const original = (await snapshot()).rows.find((item) => item.chat.id === "chat-1").chat;
        assert.deepEqual(original, old.rows[0].chat, "The older conversation must stay as it was");
      }
      await send("A fresh start");
      assert.doesNotMatch((await calls()).at(-1).input, /Private/);
      console.log(width, "An older conversation never moved to the sign-in in use now.");

      // Its draft keeps no session until the user turns that on.
      await older();
      await open("Private draft");
      await button.click();
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.ok(!await keep.isChecked());
      assert.equal(await settings.locator(".apply").innerText(), "Verify sign-in");
      await settings.locator(".apply").click();
      await settings.waitFor({ state: "detached" });
      await click(".send");
      await find(".response").waitFor();
      assert.ok((await calls()).at(-1).args.includes("--ephemeral"));

      // A CLI that says nothing about its models leaves effort to custom ones.
      const broken = sampleStatus();
      for (const name of ["codex", "claude", "agy"]) broken[name] = { broken: true };
      await report(broken);
      launch();
      await restart();
      await newChat("Notes");
      await button.click();
      await picker.locator("[role=status]").filter({ hasText: "Model list unavailable" }).waitFor();
      await efforts.waitFor({ state: "hidden" });
      assert.equal(await efforts.isVisible(), false);
      await capture("choices-unavailable");
      await click("[data-action=agent-settings]");
      await settings.locator(".catalog-state").filter({ hasText: "can’t check which effort levels" }).waitFor();
      await close(settings);
      console.log(width, "An older draft kept its setting. Without a model list the menu offered no effort.");
    });
  } finally {
    process.env = env;
    await cleanup();
  }
}

for (const width of (process.env.SYL_WIDTHS ?? "1170,375").split(",").map(Number)) await exercise(width);
