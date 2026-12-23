import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { taskFixture, git } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

async function exercise(width) {
  const { profile, project, cleanup } = await taskFixture();
  const dir = join(profile, "..");
  const bin = await installTaskAgents(dir);
  // Only the stand-ins and Git are on PATH.
  const tools = join(dir, "git-only");
  await mkdir(tools);
  await symlink(gitPath, join(tools, "git"));
  const env = { ...process.env };
  Object.assign(process.env, { PATH: [bin, tools].join(":"), HOME: dir, TMPDIR: dir });
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  let server;
  const persisted = [];
  try {
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(dir);
        const controller = attachTasks({ ...bridge, profile, accounts });
        server = taskTools(controller.agentTasks);
        bridge.saved = (data) => {
          persisted.push(structuredClone(data));
          controller.saving(data);
        };
        attachAgents({ ...bridge, accounts, taskTools: server, approve: () => assert.fail("No approval expected") });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const click = (selector) => page.locator(selector).click();
      const compact = width < 680;
      const nav = async () => { if (!await page.locator("aside").isVisible()) await click("header [data-action=show]"); };
      const hide = async () => { if (compact && await page.locator("aside").isVisible()) await click("aside [data-action=hide]"); };
      const refusedKey = async () => {
        const ended = JSON.parse(await readFile(join(bin, "last-key"), "utf8"));
        const response = await fetch(ended.url, { method: "POST", headers: { authorization: ended.authorization,
          "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
        return response.status;
      };
      const send = async (text) => {
        await page.locator("#compose textarea").fill(text);
        await click(".send");
      };
      // Task results are replies too.
      const reply = (text) => page.locator(".response").filter({ hasText: text });
      const chooseProject = async () => {
        await click("[data-action=projects]");
        await click("[data-view=open]");
        await click("#project-picker .confirm");
      };
      const newChat = () => click(width > 680 ? "#new" : "header [data-action=new]");

      // An empty new chat survives a reload.
      await restart();

      // The first message of a new chat splits its work into two tasks.
      await chooseProject();
      assert.match(await page.locator("[data-action=mode]").innerText(), /Auto/);
      await send("Split: alpha | beta");
      await page.locator(".task-receipt").nth(1).waitFor();
      const merged = await reply("Merged").innerText();
      assert.match(merged, /Merged complete: Wrote alpha\.txt; complete: Wrote beta\.txt via start_task,list_tasks,wait_for_tasks,redirect_task,cancel_task/);
      assert.deepEqual(await page.locator(".task-receipt summary").allInnerTexts(), ["Task · Completed", "Task · Completed"]);
      await capture("agent-tasks");

      const saved = await snapshot();
      const chat = saved.rows.find((row) => row.chat.id === saved.selected).chat;
      assert.match(chat.id, /^chat-\d+$/);
      const results = chat.history.filter((message) => message.task);
      assert.deepEqual(results.map((message) => [message.text, message.task.parent, message.task.parentKey, message.task.effort]),
        [["Wrote alpha.txt", chat.id, chat.taskKey, "low"], ["Wrote beta.txt", chat.id, chat.taskKey, "low"]]);
      for (const { task } of results) {
        const name = task.instruction.slice(6);
        assert.equal(await readFile(join(task.folder.path, name + ".txt"), "utf8"), name + "\n");
        assert.equal(await git(project, "rev-parse", "--abbrev-ref", task.folder.branch), task.folder.branch);
      }
      await page.waitForFunction(async () => (await window.sylTasks.command("list")).tasks.length === 0);
      assert.deepEqual(JSON.parse(await readFile(join(profile, "pending-tasks.json"), "utf8")), []);

      const [parent, ...children] = await calls();
      assert.equal(parent.tools, true);
      assert.match(parent.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      assert.equal(parent.tokenInArgs, false);
      assert.ok(parent.args.includes("--approve-for-me"));
      assert.equal(children.length, 2);
      for (const child of children) {
        assert.equal(child.tools, false);
        assert.ok(child.args.includes("--approve-for-me"));
        assert.ok(child.args.includes('model_reasoning_effort="low"'));
      }

      // The finished turn's key no longer works.
      assert.equal(await refusedKey(), 401);

      // A later turn sees the delivered results.
      await send("Peek");
      await reply("Listed").waitFor();
      assert.match(await reply("Listed").innerText(), /\nListed complete syl\/task-[\w-]+, complete syl\/task-[\w-]+$/);

      // Claude Code gets the same tools. Read only gets none.
      await newChat();
      await chooseProject();
      await click("[data-action=models]");
      await click('[data-provider="Claude Code"]');
      await click('[data-model=""]');
      await send("Split: gamma");
      await page.locator(".task-receipt").first().waitFor();
      assert.match(await reply("Merged").innerText(), /\nMerged complete: Wrote gamma\.txt/);
      const claude = (await calls()).filter((call) => call.args.includes("--print"));
      assert.equal(claude.length, 2);
      assert.equal(claude[0].tools, true);
      assert.equal(claude[0].tokenInArgs, false);
      assert.deepEqual([claude[1].tools, claude[1].args.includes("--effort"), claude[1].text], [false, true, "Write gamma"]);
      assert.equal(await refusedKey(), 401);
      await send("Peek");
      await reply("Listed").waitFor();
      assert.match(await reply("Listed").innerText(), /\nListed complete syl\/task-[\w-]+$/);
      await click("[data-action=mode]");
      await click('[data-value="Read only"]');
      await send("Split: delta");
      await reply("No tools").waitFor();
      const last = (await calls()).at(-1);
      assert.deepEqual([last.tools, last.args.includes("--tools")], [false, true]);
      assert.equal(await page.locator(".task-receipt").count(), 1);

      // A first reply stopped after its agent started a task.
      await newChat();
      await chooseProject();
      await click("[data-action=models]");
      await click('[data-provider="Codex"]');
      await click('[data-model=""]');
      await send("Start: omega");
      for (const since = Date.now(); !await access(join(bin, "started")).then(() => true, () => false);) {
        assert.ok(Date.now() - since < 10_000, "The agent never started its task: " + JSON.stringify((await calls()).at(-1)));
        await page.waitForTimeout(25);
      }
      await click("[data-action=stop]");
      await page.waitForFunction(() => document.querySelector("#compose textarea").value === "Start: omega");
      await nav();
      const omega = page.locator("nav .child-row").filter({ hasText: "Write omega" });
      await omega.filter({ hasText: "Waiting for first reply" }).waitFor();
      // Its result waits for the chat's first reply.
      await omega.click();
      await page.locator(".task-panel small").filter({ hasText: "saved once the chat has its first reply" }).waitFor();
      assert.equal(await page.locator(".task-panel [data-retry]").isVisible(), false);
      await click(".task-panel [data-close]");
      await hide();
      await page.locator("#compose textarea").fill("");
      await restart();
      const draftRow = (await snapshot()).rows.find((row) => row.chat.unsent && row.chat.taskKey);
      assert.ok(draftRow, "The draft with a task was kept");
      await nav();
      await omega.waitFor();
      await hide();
      // Another provider starts a separate chat instead of taking the task.
      await click("[data-action=models]");
      await click('[data-provider="Claude Code"]');
      await click('[data-model=""]');
      const switched = await snapshot();
      assert.notEqual(switched.selected, draftRow.chat.id);
      assert.equal(switched.rows.find((row) => row.chat.id === switched.selected).chat.taskKey, undefined);
      const original = switched.rows.find((row) => row.chat.id === draftRow.chat.id).chat;
      assert.deepEqual([original.taskKey, original.model ?? "Codex"], [draftRow.chat.taskKey, "Codex"]);
      await nav();
      // A chat's tasks are listed right after its row.
      await omega.locator("xpath=preceding-sibling::div[contains(@class, 'row')][1]").locator("[data-action=open]").click();
      await hide();
      await send("Peek");
      await reply("Listed").waitFor();
      await reply("Wrote omega.txt").waitFor();
      const delivered = await snapshot();
      const omegaChat = delivered.rows.find((row) => row.chat.taskKey === draftRow.chat.taskKey).chat;
      assert.match(omegaChat.id, /^chat-\d+$/);
      assert.deepEqual(omegaChat.history.filter((m) => m.task).map((m) => [m.text, m.task.parent]), [["Wrote omega.txt", omegaChat.id]]);

      // No save ever recorded a prompt as both answered and still in flight.
      for (const data of persisted) for (const row of data.rows) {
        const asked = row.chat.history.findLast((message) => message.role === "user")?.text;
        assert.ok(!row.inFlight || row.inFlight !== asked, "Saved " + JSON.stringify(row.inFlight) + " as answered and in flight");
      }
      console.log(width, "A reloaded empty chat opened. A new chat's agent started two tasks, waited for both and saw their results in the saved chat. Each ended turn's key was refused and a later turn listed the tasks, for Codex and Claude Code. Read only got no tools. A stopped first reply kept its task through a reload and a provider switch, held the result until the chat's first reply, then delivered it. No save recorded a prompt as answered and in flight.");
    });
  } finally {
    await server?.close();
    Object.assign(process.env, env);
    for (const name of ["TMPDIR", "PATH", "HOME"]) if (!(name in env)) delete process.env[name];
    await cleanup();
  }
}

for (const width of [1170, 390]) await exercise(width);
