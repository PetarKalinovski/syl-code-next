import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink } from "node:fs/promises";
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
  try {
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(dir);
        const controller = attachTasks({ ...bridge, profile, accounts });
        server = taskTools(controller.agentTasks);
        bridge.saved = controller.saving;
        attachAgents({ ...bridge, accounts, taskTools: server, approve: () => assert.fail("No approval expected") });
      },
    }, async ({ page, capture, snapshot }) => {
      const click = (selector) => page.locator(selector).click();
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
      const ended = JSON.parse(await readFile(join(bin, "last-key"), "utf8"));
      const refused = await fetch(ended.url, { method: "POST", headers: { authorization: ended.authorization,
        "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      assert.equal(refused.status, 401);

      // A later turn sees the delivered results.
      await send("Peek");
      await reply("Listed").waitFor();
      assert.match(await reply("Listed").innerText(), /\nListed complete syl\/task-[\w-]+, complete syl\/task-[\w-]+$/);

      // Claude Code gets the same tools. Read only gets none.
      await newChat();
      await chooseProject();
      await click("[data-action=models]");
      await click('[data-value="Claude Code"]');
      await send("Split: gamma");
      await page.locator(".task-receipt").first().waitFor();
      assert.match(await reply("Merged").innerText(), /\nMerged complete: Wrote gamma\.txt/);
      const claude = (await calls()).filter((call) => call.args.includes("--print"));
      assert.equal(claude.length, 2);
      assert.equal(claude[0].tools, true);
      assert.equal(claude[0].tokenInArgs, false);
      assert.deepEqual([claude[1].tools, claude[1].args.includes("--effort"), claude[1].text], [false, true, "Write gamma"]);
      await click("[data-action=mode]");
      await click('[data-value="Read only"]');
      await send("Split: delta");
      await reply("No tools").waitFor();
      const last = (await calls()).at(-1);
      assert.deepEqual([last.tools, last.args.includes("--tools")], [false, true]);
      assert.equal(await page.locator(".task-receipt").count(), 1);
      console.log(width, "A new chat's agent started two tasks, waited for both and saw their results; the results landed in the saved chat; the ended turn's key was refused; a later turn listed them; Claude Code did the same; Read only got no tools.");
    });
  } finally {
    await server?.close();
    Object.assign(process.env, env);
    for (const name of ["TMPDIR", "PATH", "HOME"]) if (!(name in env)) delete process.env[name];
    await cleanup();
  }
}

for (const width of [1170, 390]) await exercise(width);
