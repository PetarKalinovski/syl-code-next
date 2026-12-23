import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, symlink, watch, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { installAntigravity } from "./antigravity-fixture.mjs";
import { fromHeader, headlessDesktop } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";
import { git, taskFixture } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
async function written(path) {
  const events = watch(dirname(path), { signal: AbortSignal.timeout(6000) });
  try {
    for (;;) {
      try { return await readFile(path, "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await events.next();
    }
  } finally {
    await events.return();
  }
}

async function exercise(width) {
  const { project, profile, cleanup } = await taskFixture();
  const dir = dirname(profile);
  const bin = await installTaskAgents(dir);
  const work = join(dir, "work");
  const personal = join(dir, "personal");
  await installAntigravity(bin);
  await symlink(gitPath, join(bin, "git"));
  await mkdir(work);
  await mkdir(personal);
  await mkdir(join(dir, ".codex"));
  await writeFile(join(dir, ".codex/models_cache.json"), JSON.stringify({
    models: [{ slug: "test-coder", display_name: "Test Coder", visibility: "list" },
      { slug: "private-hidden", visibility: "hide" }],
  }));
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: work, Personal: personal } }));
  const env = process.env;
  process.env = { ...env, HOME: dir, PATH: bin, TMPDIR: dir };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_HOME"]) delete process.env[key];
  let server;
  const log = async (name) => (await readFile(join(bin, name), "utf8")).trim().split("\n").map(JSON.parse);
  try {
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        const controller = attachTasks({ ...bridge, profile, accounts });
        server = taskTools(controller.agentTasks);
        bridge.saving = controller.saving;
        bridge.saved = controller.saved;
        const status = listsModels(accounts, { "Claude Code": { sonnet: "Sonnet", haiku: "Haiku" },
          Antigravity: { garden: "Garden", orchard: "Orchard" } });
        attachAgents({ ...bridge, accounts, taskTools: server, status });
      },
    }, async ({ page, snapshot, restart, capture }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const current = async () => {
        const state = await snapshot();
        return state.rows.find(({ chat }) => chat.id === state.selected);
      };
      const nav = async () => { if (!await find("aside").isVisible()) await click("main [data-action=show]"); };
      const hide = async () => { if (width <= 680 && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const input = find("#compose textarea");
      const send = async (text) => { await input.fill(text); await click(".send"); };
      const prefs = find("#agent-settings");
      const task = find(".task-panel");
      const mission = find("#mission-brief");
      const model = (root) => root.locator("[name=model]");
      const choose = async (root, provider, id, effort, account = "") => {
        await root.locator("[name=provider]").selectOption(provider);
        await root.locator("[name=account]").selectOption(account);
        await model(root).selectOption(id);
        assert.ok(!await root.locator("[name=custom]").isVisible());
        await root.locator("[name=effort]").selectOption(effort);
      };
      const fits = async () => {
        const overflow = await page.evaluate(() => [...document.querySelectorAll(
          "dialog[open], main header, #compose, #compose .controls, .model-settings, .task-actions, .agent-options, .agent-choice, .agent-options summary .clip",
        )].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)
          .map((e) => [e.className || e.nodeName, e.scrollWidth, e.clientWidth]));
        assert.deepEqual(overflow, []);
      };
      const note = "Which herbs need sun?";
      await input.fill(note);
      const fresh = (await current()).chat.id;
      await click("[data-action=models]");
      const picker = find("#model-picker");
      const agy = picker.locator('[data-provider="Antigravity"]');
      const coder = picker.getByRole("button", { name: "Test Coder", exact: true });
      await coder.waitFor();
      assert.ok(await agy.isDisabled());
      assert.match(await picker.innerText(), /Antigravity needs a project/);
      assert.doesNotMatch(await picker.innerText(), /private-hidden/);
      await capture("chat-models");
      await coder.click();
      assert.equal(await input.inputValue(), note);
      assert.match(await find("[data-action=models]").innerText(), /Test Coder/);
      assert.equal((await current()).chat.agent.model, "test-coder");
      assert.equal((await current()).chat.project, null);
      await click("[data-action=models]");
      await picker.locator('[data-provider="Claude Code"]').click();
      await picker.locator("[name=account]").selectOption("Work");
      await picker.getByRole("button", { name: "Sonnet", exact: true }).waitFor();
      await capture("chat-claude");
      await page.keyboard.press("Escape");
      assert.equal((await current()).chat.agent.model, "test-coder");
      await click("[data-action=models]");
      await picker.locator('[data-provider="Claude Code"]').click();
      await picker.locator("[name=account]").selectOption("Work");
      const search = picker.getByRole("searchbox");
      await search.fill("Sonnet");
      await picker.getByRole("button", { name: "Sonnet", exact: true }).waitFor();
      await search.press("Enter");
      await picker.waitFor({ state: "detached" });
      assert.equal(await input.inputValue(), note);
      const switched = (await current()).chat;
      assert.equal(switched.id, fresh);
      assert.equal(switched.model, "Claude Code");
      assert.equal(switched.agent.account, "Work");
      assert.equal(switched.agent.model, "sonnet");
      assert.equal(switched.history.length, 0);
      assert.equal(await input.evaluate((el) => el === document.activeElement), true);
      await input.fill("");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await click("[data-action=mode]");
      await click('[data-value="Read only"]');
      await click("[data-action=models]");
      assert.ok(await agy.isDisabled(), "A model switch must not give a Read only project edit access");
      await picker.locator('[data-provider="Codex"]').click();
      await picker.getByRole("button", { name: "Test Coder", exact: true }).click();
      assert.equal((await current()).chat.mode, "Read only");
      await click("[data-action=mode]");
      await click('[data-value="Auto"]');
      await click("[data-action=models]");
      assert.ok(await agy.isEnabled());
      await agy.click();
      await picker.getByRole("button", { name: "Garden", exact: true }).click();
      assert.equal((await current()).chat.model, "Antigravity");
      assert.equal((await current()).chat.agent.model, "garden");
      await nav();
      await click("[data-action=new-mission]");
      await mission.locator("[name=name]").fill("Garden notes");
      await mission.locator("[name=brief]").fill("Draft a guide for planting the garden.");
      assert.equal(await mission.locator("details").getAttribute("open"), null);
      await mission.locator("summary").click();
      assert.deepEqual(await mission.locator("[name=provider] option").allInnerTexts(), ["Codex", "Claude Code", "Antigravity"]);
      await choose(mission, "Claude Code", "sonnet", "low", "Work");
      await fits();
      await capture("models-new");
      await writeFile(join(bin, "hold"), "");
      await mission.locator(".apply").click();
      await find(".working").waitFor();
      await written(join(bin, "calls"));
      const start = await current();
      assert.equal(start.chat.model, "Claude Code");
      assert.equal(start.chat.agent.account, "Work");
      assert.deepEqual(start.chat.mission, { brief: "Draft a guide for planting the garden." });
      const [first] = await log("calls");
      assert.ok(first.args.includes("sonnet") && first.args.includes("low") && first.tools);
      await send("List tasks now");
      await click("[data-action=coordinator]");
      await choose(prefs, "Antigravity", "orchard", "low");
      await fits();
      await capture("models-coordinator");
      await prefs.locator(".apply").click();
      await find("[data-action=keep-agent]").waitFor();
      assert.equal((await current()).chat.model, "Claude Code");
      await click("[data-action=keep-agent]");
      await click("[data-action=coordinator]");
      await choose(prefs, "Antigravity", "orchard", "low");
      await prefs.locator(".apply").click();
      await rm(join(bin, "hold"));
      await find(".response").filter({ hasText: "Tools ready" }).waitFor();
      await find("[data-action=models]").filter({ hasText: "Orchard" }).waitFor();
      const paused = await current();
      assert.equal(paused.chat.taskKey, start.chat.taskKey);
      assert.equal(paused.chat.model, "Antigravity");
      assert.deepEqual(paused.queue, ["List tasks now"]);
      assert.equal(paused.chat.history.length, 2);
      await click('[aria-label="Resume queue"]');
      await find(".response").filter({ hasText: "Found 0 tasks. Ready" }).waitFor();
      const [coordinator] = await log("agy-calls");
      assert.equal(coordinator.tools, true);
      assert.ok(coordinator.input.includes("Tools ready") && coordinator.input.includes(start.chat.mission.brief));

      await writeFile(join(bin, "hold-agy"), "");
      await nav();
      const openMission = find(".now .row").filter({ hasText: "Garden notes" });
      assert.equal(await openMission.locator("[data-action=fold-mission]").count(), 0, "There is nothing to fold yet");
      await click("#new");
      await nav();
      const emptyMission = find(".missions .row").filter({ hasText: "Garden notes" });
      const details = emptyMission.locator(".mission-status").filter({ hasText: /^Notes · Antigravity$/ });
      assert.ok(await details.isVisible());
      await emptyMission.locator("[data-action=fold-mission]").click();
      assert.ok(!await details.isVisible());
      await emptyMission.locator("[data-action=fold-mission]").click();
      assert.ok(await details.isVisible());
      await emptyMission.locator("[data-action=open]").click();
      await hide();
      await fromHeader(page, "delegate");
      await task.locator("textarea").fill("Write rose");
      await task.locator(".agent-options summary").click();
      assert.equal(await model(task).inputValue(), "orchard");
      assert.doesNotMatch(await task.locator(".task-details").innerText(), /orchard/);
      await model(task).selectOption("garden");
      assert.match(await task.locator("summary").innerText(), /Antigravity · Garden/);
      await task.locator("[data-inherit]").click();
      assert.equal(await model(task).inputValue(), "orchard");
      await model(task).selectOption("garden");
      await task.locator("[data-go]").click();
      await task.waitFor({ state: "detached" });
      await find(".child-row small").filter({ hasText: "Working" }).waitFor({ state: "attached" });
      assert.equal(await details.count(), 0);
      const active = await page.evaluate(async () => (await window.sylTasks.command("list")).tasks[0]);
      assert.equal(active.stage, "working");
      assert.equal(active.provider, "Antigravity");
      assert.equal(active.model, "garden");
      const priorFile = join(active.folder.path, "in-progress.txt");
      assert.equal(await written(priorFile), "preserve\n");
      const child = (await log("agy-calls"))[1];
      assert.ok(!child.tools && !child.input.includes("Tools ready"));
      await click("[data-action=models]");
      await picker.locator('[data-provider="Codex"]').click();
      await click("[data-action=agent-settings]");
      await choose(prefs, "Codex", "test-coder", "");
      await prefs.locator("[name=remember]").check();
      await prefs.locator(".apply").click();
      assert.equal((await current()).chat.id, paused.chat.id);
      assert.equal((await current()).chat.model, "Codex");

      await nav();
      await click(".child-row");
      await task.locator(".agent-options summary").click();
      await choose(task, "Claude Code", "haiku", "low", "Work");
      assert.match(await task.locator(".task-details").innerText(), /Switching agents stops/);
      await fits();
      await capture("models-task");
      assert.equal(await task.locator("textarea").inputValue(), "");
      await task.getByRole("button", { name: "Switch & restart" }).click();
      await task.waitFor({ state: "detached" });
      await hide();
      await find(".response").filter({ hasText: "Wrote rose.txt" }).waitFor();
      const delivered = (await current()).chat.history.at(-1);
      assert.equal(delivered.provider, "Claude Code");
      assert.equal(delivered.task.model, "haiku");
      assert.equal(delivered.task.id, active.id);
      assert.deepEqual(delivered.task.folder, active.folder);
      assert.equal(await readFile(priorFile, "utf8"), "preserve\n");
      assert.equal(await readFile(join(active.folder.path, "rose.txt"), "utf8"), "rose\n");
      assert.equal(await git(active.folder.path, "branch", "--show-current"), active.folder.branch);
      const assigned = (await log("calls")).at(-1);
      assert.ok(assigned.args.includes("haiku") && assigned.args.includes("low") && !assigned.tools);
      await rm(join(bin, "hold-agy"));

      await send("Peek");
      await find(".response").filter({ hasText: "Listed complete" }).waitFor();
      const codexSession = (await current()).chat.agentSession;
      assert.ok(codexSession);
      await writeFile(join(bin, "hold"), "");
      await send("Summarize the flowers.");
      await find(".working").filter({ hasText: "Working" }).waitFor();
      await input.fill("Save this draft for later");
      await fits();
      await click("[data-action=coordinator]");
      await choose(prefs, "Antigravity", "orchard", "high");
      // Syl can't see who Antigravity is signed in as, so it never keeps a session there.
      assert.ok(await prefs.locator("[name=remember]").isDisabled() && !await prefs.locator("[name=remember]").isChecked());
      assert.match(await prefs.locator(".remember-hint").innerText(), /can’t say who is signed in/);
      await prefs.locator("[name=when]").selectOption("restart");
      await prefs.locator(".apply").click();
      await find(".response").filter({ hasText: "Ready 🌱 orchard" }).nth(1).waitFor();
      await rm(join(bin, "hold"));
      assert.equal(await input.inputValue(), "Save this draft for later");
      const done = await current();
      assert.equal(done.chat.history.filter((m) => m.text === "Summarize the flowers.").length, 1);
      assert.equal(done.chat.history.filter((m) => m.task).length, 1);
      assert.equal(done.chat.model, "Antigravity");
      assert.equal((await log("agy-calls")).at(-1).resumed, "");
      assert.equal(done.chat.agentSession, undefined);
      // The setting itself waits for a provider that can keep one.
      assert.equal(done.chat.agent.remember, true);
      assert.equal(done.chat.project, project);
      assert.equal(done.chat.machineId, "local");
      assert.equal(done.chat.taskKey, start.chat.taskKey);
      assert.equal(done.chat.id, paused.chat.id);
      assert.equal(done.queue, undefined);
      await fits();
      await capture("models-result");
      await restart();
      assert.deepEqual((await current()).chat, done.chat);
      assert.equal(await input.inputValue(), done.draft);
      const button = find("[data-action=models]");
      await button.filter({ hasText: /Antigravity · Orchard/ }).waitFor();
      await button.click();
      await picker.locator('[data-provider="Codex"]').click();
      await coder.click();
      await restart();
      await button.filter({ hasText: /Test Coder/ }).waitFor();
      const saved = await current();
      const cache = join(dir, ".codex/models_cache.json");
      const contents = await readFile(cache);
      await rm(cache);
      await restart();
      await button.click();
      await picker.getByText(/Model list unavailable/).waitFor();
      await page.keyboard.press("Escape");
      assert.match(await button.innerText(), width > 680 ? /Codex · test-coder/ : /^test-coder$/);
      await writeFile(cache, contents);
      await button.click();
      await coder.waitFor();
      await page.keyboard.press("Escape");
      await button.filter({ hasText: /Test Coder/ }).waitFor();
      assert.match(await button.getAttribute("title"), /Codex · Test Coder/);
      assert.deepEqual((await current()).chat, saved.chat);
      assert.equal(await input.inputValue(), done.draft);
      assert.equal((await current()).chat.id, done.chat.id);
      assert.equal(await readFile(join(project, "notes.txt"), "utf8"), "Private unsaved work\n");
      await writeFile(join(bin, "hold"), "");
      await send("Plan the garden.");
      await find(".working").waitFor();
      await click("[data-action=coordinator]");
      await prefs.locator("[name=provider]").selectOption("Claude Code");
      await prefs.locator("[name=account]").selectOption("Work");
      const resume = prefs.locator("[name=remember]");
      await resume.check();
      await model(prefs).selectOption("sonnet");
      assert.ok(await resume.isChecked(), "Selecting the model cleared Resume for the same account.");
      await prefs.locator("[name=effort]").selectOption("low");
      assert.ok(await resume.isChecked(), "Selecting effort cleared Resume for the same account.");
      await prefs.locator(".apply").click();
      await find("[data-action=keep-agent]").waitFor();
      await click("[data-action=coordinator]");
      await prefs.locator(".apply:enabled").waitFor();
      assert.equal(await prefs.locator("[name=account]").inputValue(), "Work");
      assert.ok(await resume.isChecked(), "Reopening the pending switch lost Resume.");
      await prefs.locator("[name=context]").selectOption("none");
      assert.ok(await resume.isDisabled() && !await resume.isChecked());
      await prefs.locator("footer [data-dismiss]").click();
      await fromHeader(page, "delegate");
      const instructions = "Write mint";
      await task.locator("textarea").fill(instructions);
      await task.locator("summary").filter({ hasText: /Test Coder/ }).waitFor();
      const inherit = task.locator("[data-inherit]");
      if (width === 390) {
        await task.locator(".agent-options summary").click();
        await choose(task, "Claude Code", "haiku", "low", "Work");
      }
      await rm(join(bin, "hold"));
      await button.filter({ hasText: /Claude Code · Work · Sonnet/ }).waitFor();
      assert.equal((await current()).chat.agent.remember, true);
      if (width === 390) {
        assert.equal(await model(task).inputValue(), "haiku");
        await inherit.click();
      } else {
        await task.locator("[data-go]").click();
      }
      const review = task.locator(".task-note").filter({ hasText: /coordinator changed/i });
      await review.or(find(".response").filter({ hasText: "Wrote mint.txt" })).first().waitFor();
      assert.ok(await review.isVisible(), "A task started without confirming the changed coordinator: " +
        (await current()).chat.history.at(-1)?.task?.provider);
      await task.locator("summary").filter({ hasText: /Claude Code · Work · Sonnet/ }).waitFor();
      assert.equal(await task.locator("textarea").inputValue(), instructions);
      assert.equal((await log("calls")).filter((call) => call.text === instructions).length, 0);
      await fits();
      await capture("models-reconfirm");
      await task.locator("[data-go]").click();
      await find(".response").filter({ hasText: "Wrote mint.txt" }).waitFor();
      const delegated = (await log("calls")).filter((call) => call.text === instructions);
      assert.equal(delegated.length, 1);
      assert.ok(delegated[0].args.includes("sonnet") && delegated[0].args.includes("low"));
      assert.equal(delegated[0].claudeHome, work);
      assert.equal((await current()).chat.taskKey, start.chat.taskKey);
      console.log(width, "An open delegation followed the new coordinator only after review. One task ran on Claude Work with Sonnet.");

      // A checked Resume box alone doesn't prove the session survived.
      const askWork = async (text) => {
        const count = await find(".response").count();
        await send(text);
        await find(".response").nth(count).waitFor();
        return (await log("calls")).at(-1);
      };
      assert.equal((await askWork("Plan the herb bed.")).claudeHome, work);
      const original = (await current()).chat;
      assert.equal(original.agent.effort, "low");
      assert.ok(original.agentSession?.id);
      const calls = (await log("calls")).length;
      const settings = async () => {
        await picker.locator("[data-action=agent-settings]").click();
        await prefs.locator(".apply:enabled").waitFor();
      };
      const browse = async (root, label) => {
        await root.locator("[name=account]").selectOption(label);
        if (root === picker) await picker.getByRole("button", { name: "Sonnet", exact: true }).waitFor();
        else await prefs.locator(".apply:enabled").waitFor();
      };
      const delayWork = () => page.evaluate(() => {
        const accounts = window.sylAgents.accounts;
        window.sylAgents.accounts = (...args) => {
          if (args[1] !== "Work") return accounts(...args);
          window.sylAgents.accounts = accounts;
          const gate = Promise.withResolvers();
          const response = accounts(...args);
          const pending = gate.promise.then(() => response);
          window.releaseWork = () => { gate.resolve(); return pending; };
          return pending;
        };
      });
      const releaseWork = () => page.evaluate(() => window.releaseWork());
      for (const route of ["unchanged", "picker", "settings", "both"]) {
        if (route === "both") await delayWork();
        await button.click();
        if (route === "both") {
          const chooser = picker.locator("[name=account]");
          await chooser.locator('option[value="Personal"]').waitFor({ state: "attached" });
          assert.ok(await chooser.isVisible() && await chooser.isEnabled(), "Named accounts hidden during Work verification");
          assert.ok(await picker.locator("[data-action=agent-settings]").isDisabled());
          await capture("models-checking");
        }
        if (route === "picker" || route === "both") await browse(picker, "Personal");
        if (route === "picker") await browse(picker, "Work");
        if (route === "both") {
          await releaseWork();
          assert.equal(await picker.locator("[data-model=sonnet]").getAttribute("aria-pressed"), "false");
        }
        await settings();
        if (route === "settings") await browse(prefs, "Personal");
        if (route === "settings" || route === "both") {
          assert.equal(await prefs.locator("[name=account]").inputValue(), "Personal");
          // Keeping a session is the mission's own choice. The session never moves along.
          assert.ok(await resume.isChecked());
          assert.equal(await prefs.locator("[name=effort]").inputValue(), "");
          await browse(prefs, "Work");
        }
        if (route === "both") await capture("models-return");
        await prefs.locator(".apply").click();
        await restart();
        const restored = (await current()).chat;
        assert.deepEqual([restored.agent.effort, restored.agentSession?.id],
          ["low", original.agentSession.id], route + " lost effort or the saved session");
        assert.deepEqual(restored, original);
        assert.equal((await log("calls")).length, calls);
      }
      const resumed = await askWork("Continue the herb plan.");
      assert.equal(resumed.claudeHome, work);
      assert.ok(resumed.args.includes("--resume"));
      assert.equal(resumed.args[resumed.args.indexOf("--resume") + 1], original.agentSession.id);
      assert.equal(resumed.args[resumed.args.indexOf("--effort") + 1], "low");
      await button.click();
      await settings();
      await browse(prefs, "Personal");
      await delayWork();
      const account = prefs.locator("[name=account]");
      await account.selectOption("Work");
      assert.ok(await account.isEnabled());
      for (const name of ["effort", "model", "custom"])
        assert.ok(await prefs.locator("[name=" + name + "]").isDisabled(), name + " editable during account check");
      await releaseWork();
      await prefs.locator(".apply:enabled").waitFor();
      assert.equal(await prefs.locator("[name=effort]").inputValue(), "low");
      await resume.uncheck();
      await prefs.locator("[name=effort]").selectOption("high");
      await browse(prefs, "Personal");
      await browse(prefs, "Work");
      assert.ok(!await resume.isChecked());
      assert.equal(await prefs.locator("[name=effort]").inputValue(), "high");
      await prefs.locator("footer [data-dismiss]").click();
      console.log(width, "Personal stayed selectable during a slow Work check. Its late result did not replace Personal. Model, custom ID and effort waited for verification. High and disabling Resume then survived browsing.");
      await button.click();
      await browse(picker, "Personal");
      await browse(picker, "Work");
      await picker.getByRole("button", { name: "Haiku", exact: true }).click();
      const changed = (await current()).chat;
      assert.equal(changed.agent.model, "haiku");
      assert.equal(changed.agent.effort, "low");
      assert.equal(changed.agentSession, undefined);
      const freshCall = await askWork("Start the new plan.");
      assert.ok(!freshCall.args.includes("--resume"));
      assert.equal(freshCall.args[freshCall.args.indexOf("--effort") + 1], "low");
      assert.ok((await current()).chat.agentSession?.id);
      await button.click();
      await browse(picker, "Personal");
      await writeFile(join(work, "settings.json"), "{}");
      await browse(picker, "Work");
      await settings();
      assert.ok(await resume.isChecked());
      assert.equal(await prefs.locator("[name=effort]").inputValue(), "");
      await prefs.locator(".apply").click();
      await restart();
      const replacement = (await current()).chat;
      assert.notEqual(replacement.agent.profile, original.agent.profile);
      assert.equal(replacement.agentSession, undefined);
      assert.equal((await log("calls")).length, calls + 2);
      console.log(width, "Work → Personal → Work in and across both menus kept Low and the saved session through reload. The next call resumed its exact ID. A model change kept Low and dropped the session. A replacement profile inherited neither the effort nor the session.");
      console.log(width, "Claude Work → Antigravity → Codex → Antigravity. Paused and resumed one queued message, kept one task branch through a live switch, restarted one coordinator message, then restored the mission, draft and both dynamic model names. A missing catalog recovered on reopening the picker.");
    });
  } finally {
    await server?.close();
    process.env = env;
    await cleanup();
  }
}

for (const width of [1170, 390]) await exercise(width);
