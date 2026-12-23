import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readStatus } from "../src/agent-status.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { agentStatus } from "./agent-status.mjs";
import { headlessDesktop, openProjects } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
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
  let late = Promise.withResolvers();
  let folder = project, status, launch;
  try {
    await headlessDesktop({
      profile, width, choose: () => folder,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        launch = () => { status = agentStatus(accounts, { patience: 50, read: (...args) => late.promise.then(() => readStatus(...args)) }); };
        launch();
        attachRemotes({ ...bridge, ...remoteFixture() });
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
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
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
        await page.locator("#project-picker").waitFor({ state: "detached" });
      };
      const newChat = async (name) => {
        if (!name) {
          // A new chat stays in the open project until the user takes it out.
          await page.keyboard.press("ControlOrMeta+Shift+o");
          if (!(await current()).project) return;
          await click("[data-action=projects]");
          await click('#project-picker [data-project=""]');
          return find("#project-picker").waitFor({ state: "detached" });
        }
        const before = (await snapshot()).selected;
        await nav();
        const add = `[data-action^="add-"][title*="${name}"]`;
        if (!await find(add).count()) await openProjects(page);
        await click(add);
        // The sidebar checks the project's folder first, so the chat opens a moment later.
        const deadline = Date.now() + 6_000;
        while ((await snapshot()).selected === before) {
          assert.ok(Date.now() < deadline, "The new chat didn't open");
          await page.waitForTimeout(20);
        }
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
      assert.equal(await offered(), "");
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

      // Opening the settings changes nothing, also not an effort set for the default.
      await button.click();
      assert.equal(await row("Default").getAttribute("aria-pressed"), "true");
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.equal(await settings.locator("[name=effort]").inputValue(), "low");
      await settings.locator(".apply").click();
      assert.deepEqual([(await current()).agent.model, (await current()).agent.effort], ["", "low"]);
      // Choosing Default itself does.
      await button.click();
      await row("Default").click();
      assert.equal((await current()).agent.effort, "");
      await button.click();
      await effort("Low").click();
      await close(picker);
      await send("And sand?", 2);
      assert.ok((await calls()).at(-1).args.includes('model_reasoning_effort="low"'));

      // Another model is behind Default in Read only, with more levels than the one in Auto.
      const access = async (mode) => {
        await click("[data-action=mode]");
        await click(`[data-value="${mode}"]`);
      };
      await newChat("Notes");
      await access("Read only");
      await button.click();
      await effort("Ultra").click();
      await close(picker);
      await access("Auto");
      assert.equal((await current()).agent.effort, "high");
      await send("Notes on roots");
      const { args } = (await calls()).at(-1);
      assert.ok(args.includes('model_reasoning_effort="high"') && !args.join().includes("ultra"));
      await access("Read only");
      await button.click();
      await effort("Ultra").click();
      await close(picker);
      await send("More on roots", 2);
      assert.ok((await calls()).at(-1).args.includes('model_reasoning_effort="ultra"'));
      // A new chat starts in Auto, so it can't take Ultra along.
      await newChat("Notes");
      await send("Notes on stems");
      assert.ok((await calls()).at(-1).args.includes('model_reasoning_effort="high"'));
      await button.click();
      await effort("Low").click();
      await close(picker);
      await send("More on stems", 2);
      console.log(width, "An effort for the default survived the settings. Ultra stayed behind when the model for the new access had no such level.");

      // What was sent with last counts, not the order in the sidebar.
      await newChat("Notes");
      await pick("Claude Code", "Sonnet 5.6", "Work");
      await shows("Claude Code · Work · Sonnet 5.6");
      await send("Notes on shade");
      await open("Notes on soil");
      await send("And clay?", 3);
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

      // A draft remembers whether anyone chose for it. A copied account name doesn't look like a choice after a reload.
      await newChat();
      await pick("Claude Code", "Sonnet 5.6", "Work");
      await send("Also at work");
      await newChat();
      await restart();
      assert.deepEqual([(await current()).agent.account, Boolean((await current()).agent.profile)], ["Work", true]);
      await attach(project);
      await shows("Codex · Test Small · Low");
      assert.deepEqual([(await current()).agent.account, (await current()).agent.remember], ["", true]);
      await newChat();
      await pick("Claude Code", "Opus 5.6", "Work");
      await restart();
      await attach(project);
      const kept = await current();
      assert.deepEqual([kept.model, kept.agent.model, kept.agent.account], ["Claude Code", "opus", "Work"]);
      // Unsent words don't make it one, before a reload or after it.
      for (const reload of [async () => {}, restart]) {
        await newChat();
        await find("#compose textarea").fill("Unsent words");
        await reload();
        assert.equal((await current()).agent.account, "Work");
        await attach(project);
        await shows("Codex · Test Small · Low");
        assert.equal(await find("#compose textarea").inputValue(), "Unsent words");
        await find("#compose textarea").fill("");
      }
      // Clicking the model that is already set does.
      for (const reload of [async () => {}, restart]) {
        await newChat();
        await shows("Claude Code · Work · Sonnet 5.6 · Medium").catch(() => shows("Claude Code · Work · Sonnet 5.6"));
        await pick("Claude Code", "Sonnet 5.6");
        await reload();
        await attach(project);
        const same = await current();
        assert.deepEqual([same.model, same.agent.model, same.agent.account], ["Claude Code", "sonnet", "Work"]);
      }
      // A draft from before this was saved keeps all it had, also a session that is off.
      const earlier = await snapshot();
      const draft = { id: earlier.selected = "draft-90", machineId: "local", project: null, title: "New chat", history: [], unsent: true,
        model: "Codex", agent: { model: "", effort: "", account: "", remember: false } };
      earlier.rows = [{ chat: draft, settled: false, draft: "" }, ...earlier.rows.filter(({ chat }) => !chat.unsent)];
      await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), earlier);
      await restart();
      await attach(project);
      assert.deepEqual((await current()).agent, draft.agent);
      console.log(width, "Before and after a reload a copied account gave way to the project's choice, also with unsent words, and a picked one stayed. An older draft kept its settings.");

      // A message that never reached the agent says nothing about what was last used.
      const known = (await snapshot()).choices;
      const accountsFile = join(profile, "agent-accounts.json"), labels = await readFile(accountsFile);
      await newChat("Notes");
      await pick("Claude Code", "Sonnet 5.6", "Work");
      await writeFile(accountsFile, "{}");
      await find("#compose textarea").fill("Lost on the way");
      await click(".send");
      await find(".notice").waitFor();
      assert.deepEqual((await snapshot()).choices, known);
      // It was meant for that account, also when nobody picked it. So it stays there.
      await newChat();
      await find("#compose textarea").fill("Lost again");
      await click(".send");
      await find(".notice").waitFor();
      await writeFile(accountsFile, labels);
      await restart();
      await attach(project);
      assert.deepEqual([(await current()).agent.account, await find("#compose textarea").inputValue()], ["Work", "Lost again"]);
      await find("#compose textarea").fill("");
      await newChat();
      await newChat("Notes");
      await shows("Codex · Test Small · Low");

      // Keeping the session is the chat's own setting. Taking the project away
      // and giving it back doesn't turn it on.
      await newChat();
      await pick("Codex", "Test Small");
      await attach(garden);
      await button.click();
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.ok(await keep.isChecked());
      await keep.uncheck();
      await settings.locator(".apply").click();
      await click("[data-action=projects]");
      await find('#project-picker .option[data-project=""]').first().click();
      assert.deepEqual([(await current()).project, (await current()).agent.remember], [null, false]);
      await attach(garden);
      assert.equal((await current()).agent.remember, false);
      await send("Notes on moss");
      assert.ok((await calls()).at(-1).args.includes("--ephemeral"));
      await newChat();
      await attach(garden);
      console.log(width, "A message that wasn't sent changed no choice. A session turned off stayed off without and with a project.");

      // Antigravity can't say who is signed in, so there no session is kept.
      await pick("Antigravity", "Garden");
      await button.click();
      await row("Default").filter({ hasText: "doesn’t say which model" }).waitFor();
      await click("[data-action=agent-settings]");
      await settings.locator(".apply:enabled").waitFor();
      assert.ok(await keep.isDisabled() && !await keep.isChecked());
      assert.match(await settings.locator(".remember-hint").innerText(), /can’t say who is signed in/);
      await close(settings);
      await pick("Codex", "Test Coder");
      assert.equal((await current()).agent.remember, true);

      // A workspace from before sign-in checks and kept sessions.
      const old = await snapshot(), { choices: before } = old;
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
        // The new chat refers to it by a key. The user can take that reference off.
        const { linkKey, ...original } = (await snapshot()).rows.find((item) => item.chat.id === "chat-1").chat;
        assert.ok(linkKey);
        await click(".references [data-action=drop-reference]");
        assert.deepEqual(original, old.rows[0].chat, "The older conversation must stay as it was");
      }
      await send("A fresh start");
      assert.doesNotMatch((await calls()).at(-1).input, /Private/);
      console.log(width, "An older conversation never moved to the sign-in in use now.");

      // A provider this version doesn't have can't become the project's choice.
      old.rows.push({ chat: { ...place, id: "chat-2", title: "From elsewhere", model: "Pi", history: [{ role: "user", text: "Hello" }],
        agent: { model: "", effort: "", account: "", remember: false, profile: "a".repeat(64) } }, settled: false, draft: "" });
      old.choices = before;
      await older();
      await open("From elsewhere");
      await find("#compose textarea").fill("Anyone?");
      await click(".send");
      await find(".notice").waitFor();
      assert.deepEqual((await snapshot()).choices, before);
      await restart();
      assert.equal((await snapshot()).rows.length, 3, "The workspace must still open");
      old.rows.pop();
      delete old.choices;

      // With nothing recorded for a project, a new chat starts like the open one, also like a mission. No other chat counts.
      const talk = (id, title, more) => ({ chat: { ...place, id, title, history: [{ role: "user", text: "Hello" }], ...more }, settled: false, draft: "" });
      const planning = structuredClone(old);
      planning.rows = [
        talk("chat-1", "Unrelated", { model: "Codex", agent: { model: "test-coder", effort: "low", account: "", remember: true, profile: "a".repeat(64) } }),
        talk("chat-2", "Plan the beds", { model: "Claude Code", mission: { brief: "Plan the beds." },
          agent: { model: "sonnet", effort: "low", account: "Work", remember: true, profile: "b".repeat(64) } }),
        talk("chat-3", "Older talk", { model: "Codex" }),
      ];
      planning.selected = "chat-2";
      await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), planning);
      await restart();
      // While a chat on another computer is open, the mission behind it isn't.
      const fedora = (action) => find(`aside [data-machine="fedora-1"][data-remote="${action}"]`);
      await nav();
      await openComputers(page);
      await fedora("connect").click();
      await fedora("open").first().click();
      await find("#remote-feed article").first().waitFor();
      await newChat("Garden");
      await shows("Codex · Test Small · High");
      assert.deepEqual([(await current()).project, (await current()).agent.account], [garden, ""]);
      await open("Plan the beds");
      await newChat("Garden");
      await shows("Claude Code · Work · Sonnet 5.6 · Low");
      assert.deepEqual([(await current()).project, (await current()).agent.remember, (await current()).mission], [garden, true, undefined]);
      await open("Older talk");
      await newChat("Garden");
      await shows("Codex · Test Small · High");
      console.log(width, "Without a recorded choice a new chat took the open mission's agent, and never that of another chat or of one hidden behind a remote chat.");

      // A message sent right after a start waits until the CLI has said which
      // levels the model behind Default has. A draft follows its project then too.
      const quick = structuredClone(old);
      quick.rows = [{ chat: { ...place, id: "draft-1", title: "New chat", history: [], unsent: true, model: "Codex",
        agent: { model: "", effort: "ultra", account: "", remember: true } }, settled: false, draft: "" }];
      quick.selected = "draft-1";
      const quickly = async () => {
        late = Promise.withResolvers();
        launch();
        await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), quick);
        await restart();
        return (await calls()).length;
      };
      // A CLI that takes too long can't hold it. The level is left out, because
      // the model may not have it, and stays set for the next message.
      const asked = await quickly();
      await find("#compose textarea").fill("Not for long");
      await click(".send");
      await find(".byline.working").waitFor();
      await find("#compose textarea").fill("Then this");
      await page.keyboard.press("Enter");
      await find(".response").first().waitFor();
      const unchecked = (await calls()).slice(asked);
      assert.equal(unchecked.length, 1);
      assert.doesNotMatch(unchecked[0].args.join(), /model_reasoning_effort/);
      assert.deepEqual([(await current()).agent.effort, (await current()).history[1].model], ["ultra", undefined]);
      late.resolve();
      await find(".response").nth(1).waitFor();
      assert.ok((await calls()).at(-1).args.includes('model_reasoning_effort="high"'));
      assert.deepEqual([(await current()).agent.effort, (await current()).history[3].model], ["high", "Test Small · High"]);
      // While nobody knows whose chat it is, such a change would send it to whoever is signed in by then.
      const nobody = sampleStatus();
      nobody.claude.auth = { loggedIn: false };
      await report(nobody);
      quick.rows[0].chat.model = "Claude Code";
      const held = await quickly();
      await find("#compose textarea").fill("Private question");
      await click(".send");
      await find(".byline.working").waitFor();
      await find("#compose textarea").fill("Private follow-up");
      await page.keyboard.press("Enter");
      await find(".response").first().waitFor();
      await report(sampleStatus());
      late.resolve();
      await find(".notice").filter({ hasText: "no Ultra effort" }).filter({ hasText: "Nothing was sent" }).waitFor();
      await capture("choices-unverified");
      assert.equal((await calls()).length, held + 1, "The other account must not get the chat");
      const whose = await current();
      assert.deepEqual([whose.unverified, whose.agent.effort, await find("#compose textarea").inputValue()], [true, "ultra", "Private follow-up"]);
      // Another access setting doesn't change it either, and an effort someone picks gets a new chat.
      await access("Read only");
      assert.equal((await current()).agent.effort, "ultra");
      await button.click();
      await effort("Max").click();
      await picker.waitFor({ state: "detached" });
      assert.deepEqual([(await current()).history, (await current()).agent.effort], [[], "max"]);
      quick.rows[0].chat.model = "Codex";
      // A CLI that lists no models can't say it either.
      const empty = sampleStatus();
      empty.codex["model/list"] = { data: [] };
      await report(empty);
      await quickly();
      late.resolve();
      await send("Nothing to choose from");
      assert.doesNotMatch((await calls()).at(-1).args.join(), /model_reasoning_effort/);
      assert.equal((await current()).agent.effort, "ultra");
      await report(sampleStatus());
      const sends = await quickly();
      await find("#compose textarea").fill("Straight away");
      await click(".send");
      await find(".byline.working").waitFor();
      assert.equal((await calls()).length, sends);
      late.resolve();
      await find(".response").waitFor();
      assert.ok((await calls()).at(-1).args.includes('model_reasoning_effort="high"'));
      await pick("Codex", "Test Coder");
      await send("From here on", 2);
      await newChat();
      await attach(garden);
      await pick("Claude Code", "Sonnet 5.6");
      await send("Notes on ferns");
      await newChat("Notes");
      await restart();
      await attach(garden);
      await shows("Claude Code · Sonnet 5.6");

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
