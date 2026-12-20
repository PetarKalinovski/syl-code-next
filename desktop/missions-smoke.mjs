import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { taskFixture } from "./task-fixture.mjs";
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
  const compact = width < 680;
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
    }, async ({ page, capture, snapshot, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("header [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const reply = (text) => find(".response").filter({ hasText: text });
      const missions = find("nav section.missions");
      const send = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };
      const overflow = () => page.evaluate(() => [...document.querySelectorAll("dialog[open], dialog[open] *, nav, header")]
        .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "auto")
        .map((e) => e.className || e.nodeName));

      // Add the project through an ordinary chat.
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await nav();
      await missions.getByText("Plan bigger work with a coordinator").waitFor();

      // Start a mission.
      await click("[data-action=new-mission]");
      const dialog = find("#mission-brief");
      await dialog.waitFor();
      await dialog.locator("[name=brief]").fill("Split: alpha | beta\nKeep each change small.");
      await click("#mission-brief .apply");
      await dialog.locator("[role=alert]").filter({ hasText: "Give the mission a name." }).waitFor();
      await dialog.locator("[name=name]").fill("Ship the notes");
      assert.equal(await dialog.locator("[name=project] option").count(), 1);
      assert.deepEqual(await dialog.locator("[name=mode] option").allInnerTexts(), ["Auto", "Full access"]);
      assert.deepEqual(await overflow(), []);
      await capture("mission-new");
      await click("#mission-brief .apply");
      await page.locator(".task-receipt").nth(1).waitFor();
      assert.match(await reply("Merged").innerText(), /Merged complete: Wrote alpha\.txt; complete: Wrote beta\.txt/);
      assert.equal(await find("header h1").innerText(), "Ship the notes");

      const kickoff = (await calls()).find((call) => call.text === "Start the mission.");
      assert.deepEqual([kickoff.brief, kickoff.coordinator, kickoff.tools],
        ["Split: alpha | beta\nKeep each change small.", true, true]);
      const children = (await calls()).filter((call) => call.text.startsWith("Write "));
      assert.deepEqual(children.map((call) => [call.brief, call.tools]), [[undefined, false], [undefined, false]]);
      let saved = await snapshot();
      const mission = saved.rows.find((row) => row.chat.id === saved.selected).chat;
      assert.deepEqual([mission.title, mission.mode, mission.mission], ["Ship the notes", "Auto", { brief: "Split: alpha | beta\nKeep each change small." }]);
      assert.match(mission.id, /^chat-\d+$/);

      // It's listed under Missions, not in its project.
      await nav();
      await missions.locator(".row").filter({ hasText: "Ship the notes" }).waitFor();
      assert.equal(await find("nav section:not(.missions) .row").filter({ hasText: "Ship the notes" }).count(), 0);
      await capture("mission-sidebar");
      await hide();

      // A mission keeps write access.
      await click("[data-action=mode]");
      assert.ok(await find('[data-value="Read only"]').isDisabled());
      assert.match(await find(".mode-note").innerText(), /A mission needs Auto or Full access to run tasks/);
      await click('[data-value="Full access"]');

      // A new brief reaches the next turn.
      await click("header [data-action=mission]");
      assert.equal(await dialog.locator("[name=brief]").inputValue(), "Split: alpha | beta\nKeep each change small.");
      await dialog.locator("[name=brief]").fill("Peek\nDone means every task is listed.");
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      await send("Start the mission.");
      await reply("Listed").waitFor();
      const second = (await calls()).at(-1);
      assert.deepEqual([second.brief, second.coordinator, second.args.includes("--dangerously-bypass-approvals-and-sandbox")],
        ["Peek\nDone means every task is listed.", true, true]);

      // It survives a reload, and closing and reopening it.
      await restart();
      await nav();
      const row = missions.locator(".row").filter({ hasText: "Ship the notes" });
      await row.waitFor();
      await row.locator("[data-action=close]").click();
      await missions.getByText("Plan bigger work with a coordinator").waitFor();
      await click("[data-action=closed]");
      await find("nav .row").filter({ hasText: "Ship the notes" }).locator("[data-action=reopen]").click();
      await click("[data-action=closed]");
      await missions.locator(".row").filter({ hasText: "Ship the notes" }).waitFor();
      saved = await snapshot();
      assert.deepEqual(saved.rows.find((r) => r.chat.id === mission.id).chat.mission, { brief: "Peek\nDone means every task is listed." });

      // A normal chat in the same project gets no brief.
      await hide();
      await click(compact ? "header [data-action=new]" : "#new");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await send("Peek");
      await reply("Listed").last().waitFor();
      const plain = (await calls()).at(-1);
      assert.deepEqual([plain.brief, plain.coordinator, plain.tools], [undefined, false, true]);
      console.log(width, "A mission started from its dialog with a name, project and brief. The coordinator got the brief and the task tools, split the work into two tasks and saw both results. It was listed under Missions, kept write access, sent an edited brief with the next turn, and survived a reload, closing and reopening. A normal chat got no brief.");
    });
  } finally {
    await server?.close();
    Object.assign(process.env, env);
    for (const name of ["TMPDIR", "PATH", "HOME"]) if (!(name in env)) delete process.env[name];
    await cleanup();
  }
}

for (const width of [1170, 390]) await exercise(width);
