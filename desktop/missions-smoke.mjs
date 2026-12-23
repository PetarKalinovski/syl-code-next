import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { headlessDesktop, openProjects } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
import { taskFixture } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
const firstBrief = "Split: alpha | beta | gamma | delta\nKeep each change small.\nRun the tests after each one.";
// The first line alone, so saving it shortens the brief.
const secondBrief = "Split: alpha | beta | gamma | delta";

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
  for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[name];
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  const compact = width < 680;
  const remote = remoteFixture();
  const garden = join(dir, "Garden");
  const shortcut = join(dir, "Shortcut");
  await mkdir(garden);
  await symlink(garden, shortcut);
  // What the computer's own folder dialog returns, or null when it's cancelled.
  let folder = project;
  let server;
  try {
    await headlessDesktop({
      profile, width, choose: () => folder,
      setup(bridge) {
        attachRemotes({ ...bridge, ...remote });
        const accounts = agentAccounts(dir);
        const controller = attachTasks({ ...bridge, profile, accounts });
        server = taskTools(controller.agentTasks);
        bridge.saved = controller.saving;
        attachAgents({ ...bridge, accounts, taskTools: server, status: listsModels(accounts, { "Claude Code": { sonnet: "Sonnet" } }),
          approve: () => assert.fail("No approval expected") });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const reply = (text) => find(".response").filter({ hasText: text });
      const missions = find("nav section:is(.now, .missions)");
      const missionRow = (name) => missions.locator(".row").filter({ hasText: name });
      const dialog = find("#mission-brief");
      const card = find(".mission-card");
      const send = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };
      const overflow = () => page.evaluate(() => [...document.querySelectorAll("dialog[open], dialog[open] *, nav, header, .mission-card")]
        .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "auto")
        .map((e) => e.className || e.nodeName));
      const projectWidth = () => find("header .project-link").evaluate((e) => e.getBoundingClientRect().width);
      const addProject = async () => {
        await click("#compose ~ * [data-action=projects], #feed [data-action=projects]");
        await click("[data-view=open]");
        await page.locator("#project-picker").waitFor({ state: "detached" });
      };
      const editBrief = async (text) => {
        await card.getByRole("button", { name: "Edit brief" }).click();
        await dialog.locator("[name=brief]").fill(text);
        await click("#mission-brief .apply");
      };
      const atBottom = () => {
        const feed = document.querySelector("#feed");
        return feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 1;
      };
      // Where the reader is: scroll position, distance from the bottom, card height
      // and whether the latest reply's last line is in view.
      const view = () => page.evaluate(() => {
        const feed = document.querySelector("#feed");
        const box = feed.getBoundingClientRect();
        const last = [...feed.querySelectorAll(".response")].at(-1)?.getBoundingClientRect();
        return { top: feed.scrollTop, gap: feed.scrollHeight - feed.clientHeight - feed.scrollTop,
          card: document.querySelector("#feed .mission-card").offsetHeight, last: !last || last.bottom <= box.bottom + 1 };
      });
      const keepsView = async (before, name) => assert.deepEqual(await view(), before, name + " moved the view");
      // Where the card is: above the top of the feed, or cut by it.
      const outOfView = () => page.evaluate(() => document.querySelector("#feed .mission-card").getBoundingClientRect().bottom <=
        document.querySelector("#feed").getBoundingClientRect().top);
      const partly = () => page.evaluate(() => {
        const top = document.querySelector("#feed").getBoundingClientRect().top;
        const box = document.querySelector("#feed .mission-card").getBoundingClientRect();
        return box.top < top && box.bottom > top;
      });
      const savedMission = async (id) => (await snapshot()).rows.find((row) => row.chat.id === id)?.chat;

      // With no projects, New mission offers to choose a folder.
      const folders = find("#project-picker");
      const pick = dialog.getByRole("button", { name: /^(Choose|Add) a folder$/ });
      const missing = dialog.locator("[role=alert]").filter({ hasText: "Choose a folder on this computer first." });
      const entered = () => dialog.locator("form").evaluate(({ elements }) =>
        ["name", "brief", "mode", "provider", "account", "model", "effort", "custom"].map((name) => elements[name].value));
      const alert = dialog.locator("[role=alert]");
      const inView = () => alert.evaluate((e) => {
        const { top, bottom } = e.getBoundingClientRect(), box = e.closest("dialog").getBoundingClientRect();
        return top >= box.top && bottom <= box.bottom;
      });
      // Every request to another computer, and everything asked over a connection to one.
      const contact = () => structuredClone([remote.calls, remote.frames]);
      const chosen = () => dialog.locator("[name=project]").evaluate((select) =>
        [select.selectedOptions[0].text, select.options.length, select === document.activeElement]);
      const openPicker = async () => {
        await pick.click();
        // Only this computer is offered, and a mission can't go without a project.
        await folders.locator(".fixed-host").waitFor();
        assert.equal(await folders.locator('[data-host], [data-project=""]').count(), 0);
      };
      const openFolder = async () => {
        await openPicker();
        await folders.locator("[data-view=open]").click();
        await folders.waitFor({ state: "detached" });
      };
      await nav();
      assert.equal(await missions.count(), 0, "An empty section takes no room");
      assert.deepEqual((await snapshot())?.projects ?? [], []);
      await find("#shelf [data-remote=computers]").waitFor();
      let contacted = contact();
      await click("[data-action=new-mission]");
      await dialog.getByRole("button", { name: "Choose a folder" }).waitFor();
      await missing.waitFor();
      assert.ok(await dialog.locator("[name=project]").isDisabled());
      await dialog.locator("[name=name]").fill("Ship the notes");
      await dialog.locator("[name=brief]").fill(firstBrief);
      await dialog.locator("[name=mode]").selectOption("Full access");
      assert.deepEqual(await overflow(), []);
      const [projectBox, accessBox] = await Promise.all(["project", "mode"].map((name) => dialog.locator(`[name=${name}]`).boundingBox()));
      assert.deepEqual([accessBox.y, accessBox.height], [projectBox.y, projectBox.height]);
      await capture("mission-no-projects");
      await dialog.locator(".agent-options summary").click();
      await dialog.locator("[name=provider]").selectOption("Claude Code");
      await dialog.locator("[name=account]:enabled").waitFor();
      const typed = ["Ship the notes", firstBrief, "Full access", "Claude Code", "", "", "", ""];
      const unchanged = async (message = "Choose a folder on this computer first.") => {
        await folders.waitFor({ state: "detached" });
        assert.equal(await alert.innerText(), message);
        assert.deepEqual(await entered(), typed);
        assert.ok(await dialog.locator(".apply").isDisabled());
        assert.ok(await pick.evaluate((button) => button === document.activeElement));
      };
      await openPicker();
      await page.keyboard.press("Escape");
      await unchanged();
      // Cancelling the computer's own dialog, or choosing a folder that's refused, goes straight back.
      for (const view of ["open", "create"]) {
        for (const [result, message] of [[shortcut, "Choose a folder instead of a symbolic link."], [null]]) {
          folder = result;
          await openPicker();
          await folders.locator(`[data-view=${view}]`).click();
          await unchanged(message);
          if (view === "open") continue;
          // Also when it would have replaced a folder that was fine.
          folder = dir;
          await openPicker();
          await folders.locator(`[data-view=${view}]`).click();
          await folders.locator('[data-folder="Garden"]').waitFor();
          folder = result;
          await folders.getByRole("button", { name: "Change location" }).click();
          await unchanged(message);
        }
        if (view === "open") continue;
        // And when a folder inside it is gone.
        folder = dir;
        await mkdir(join(dir, "Gone"));
        await openPicker();
        await folders.locator(`[data-view=${view}]`).click();
        await folders.locator('[data-folder="Gone"]').waitFor();
        await rm(join(dir, "Gone"), { recursive: true });
        await folders.locator('[data-folder="Gone"]').click();
        await unchanged("This folder is no longer available. Choose a folder again.");
      }
      // So does one that's gone by the time it's opened. Its reason stays until something is entered.
      folder = join(dir, "Gone");
      await openPicker();
      await folders.locator("[data-view=open]").click();
      await folders.waitFor({ state: "detached" });
      const gone = await alert.innerText();
      assert.ok(gone && gone !== "Choose a folder on this computer first.", gone);
      await unchanged(gone);
      await dialog.locator("[name=brief]").press("End");
      await dialog.locator("[name=brief]").press("Space");
      await missing.waitFor();
      await dialog.locator("[name=brief]").press("Backspace");
      // A name that can't be used is corrected in the chooser instead.
      folder = dir;
      await openPicker();
      await folders.locator("[data-view=create]").click();
      await folders.locator("[name=folder]").fill("Garden");
      await folders.locator(".confirm").click();
      await folders.locator("> [role=alert]").filter({ hasText: /\S/ }).waitFor();
      assert.equal(await folders.locator("[name=folder]").inputValue(), "Garden");
      await folders.getByRole("button", { name: "Cancel project selection" }).click();
      await unchanged();
      // A clone keeps its repository while the person chooses where it goes.
      const repository = "https://github.com/studio/canvas.git";
      await openPicker();
      await folders.locator("[data-view=clone]").click();
      await folders.locator("[data-manual]").click();
      await folders.locator("[name=repository]").fill(repository);
      for (const [result, message] of [[shortcut, "Choose a folder instead of a symbolic link."], [null, ""]]) {
        folder = result;
        await folders.locator(".parent").click();
        await folders.locator(".parent:enabled").waitFor();
        assert.equal(await folders.locator("> [role=alert]").innerText(), message);
        assert.equal(await folders.locator("[name=repository]").inputValue(), repository);
      }
      await folders.locator("footer [data-cancel]").click();
      await unchanged();
      assert.deepEqual((await snapshot())?.projects ?? [], []);
      folder = project;
      await openFolder();
      assert.deepEqual(await chosen(), ["Notes", 1, true]);
      assert.deepEqual(await entered(), typed);
      await dialog.locator(".apply:enabled").waitFor();
      assert.equal(await dialog.locator("[role=alert]").innerText(), "");
      assert.deepEqual((await snapshot()).projects, [{ path: project, root: project }]);

      // Start that mission and edit its brief while the kickoff runs.
      await dialog.locator("[name=mode]").selectOption("Auto");
      await dialog.locator("[name=provider]").selectOption("Codex");
      await dialog.locator(".agent-options summary").click();
      await dialog.locator("[name=name]").fill("Ship the notes");
      assert.equal(await dialog.locator("[role=alert]").innerText(), "");
      assert.equal(await dialog.locator("[name=project] option").count(), 1);
      assert.deepEqual(await dialog.locator("[name=mode] option").allInnerTexts(), ["Auto", "Full access"]);
      assert.deepEqual(await overflow(), []);
      await capture("mission-new");
      await writeFile(join(bin, "hold"), "");
      await click("#mission-brief .apply");
      await find(".byline.working").waitFor();
      await card.getByText("Keep each change small.").waitFor();
      await card.getByRole("button", { name: "Edit brief" }).click();
      assert.equal(await dialog.locator("[name=brief]").inputValue(), firstBrief);
      await dialog.locator("[name=brief]").fill(secondBrief);
      await rm(join(bin, "hold"));
      await reply("Merged").waitFor();
      await page.locator(".task-receipt").nth(3).waitFor();
      await page.waitForFunction(atBottom);
      // On phones the four results push the card above the view.
      if (compact) assert.ok(await outOfView(), "The card should be above the view");
      let before = await view();
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await card.locator("p").textContent(), secondBrief);
      await keepsView(before, "Saving a shorter brief at the bottom");
      // Reading 80 pixels above the bottom, with the card out of view.
      await page.evaluate(() => { const feed = document.querySelector("#feed"); feed.scrollTop = feed.scrollHeight - feed.clientHeight - 80; });
      assert.ok(await outOfView(), "The card should be out of view");
      before = await view();
      await page.evaluate(() => document.querySelector("#feed .mission-card [data-action=mission]").click());
      await dialog.locator("[name=brief]").fill(firstBrief);
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      await keepsView(before, "Saving a longer brief while reading above the bottom");
      await editBrief(secondBrief);
      await dialog.waitFor({ state: "detached" });
      await page.evaluate(() => { const feed = document.querySelector("#feed"); feed.scrollTop = feed.scrollHeight; });
      assert.match(await reply("Merged").innerText(), /Merged complete: Wrote alpha\.txt; complete: Wrote beta\.txt/);
      assert.equal(await find("header h1").innerText(), "Ship the notes");
      const kickoff = (await calls()).find((call) => call.text === "Start the mission.");
      assert.deepEqual([kickoff.brief, kickoff.coordinator, kickoff.tools, kickoff.cwd], [firstBrief, true, true, project]);
      assert.deepEqual(contact(), contacted, "Another computer was contacted");
      const children = (await calls()).filter((call) => call.text.startsWith("Write "));
      assert.equal(children.length, 4);
      assert.ok(children.every((call) => call.brief === undefined && call.tools === false));
      const id = (await snapshot()).selected;
      let mission = await savedMission(id);
      assert.deepEqual([mission.title, mission.mode, mission.mission, mission.machineId, mission.project],
        ["Ship the notes", "Auto", { brief: secondBrief }, "local", project]);
      assert.match(mission.id, /^chat-\d+$/);
      await send("Peek");
      await reply("Listed").waitFor();
      assert.equal((await calls()).at(-1).brief, secondBrief);

      // It's listed under Missions, not in its project, and its header keeps room for the project.
      await nav();
      await missionRow("Ship the notes").waitFor();
      assert.equal(await find("nav section:not(.now, .missions) .row").filter({ hasText: "Ship the notes" }).count(), 0);
      await capture("mission-sidebar");
      await hide();
      assert.equal(await find("header [data-action=mission]").count(), 0);
      const missionWidth = await projectWidth();
      assert.ok(missionWidth > 20, "The project button got " + missionWidth + " px");
      assert.deepEqual(await overflow(), []);
      await capture("mission-chat");

      // The project can change but can't be removed, and the machine stays.
      await click("header .project-link");
      await find("#project-picker").waitFor();
      assert.equal(await find('#project-picker [data-project=""]').count(), 0);
      await find("#project-picker .fixed-host").waitFor();
      await page.keyboard.press("Escape");
      await find("#project-picker").waitFor({ state: "detached" });

      // A mission keeps write access.
      await click("[data-action=mode]");
      assert.ok(await find('[data-value="Read only"]').isDisabled());
      assert.match(await find(".mode-note").innerText(), /A mission needs Auto or Full access to run tasks/);
      await click('[data-value="Full access"]');

      // A brief that can't be saved isn't used.
      await page.evaluate(() => {
        window.realSave = window.sylWorkspace.save;
        window.sylWorkspace.save = () => ({ error: "The disk is full." });
      });
      await editBrief("Peek\nThis brief was never saved.");
      await dialog.locator("[role=alert]").filter({ hasText: "Restore saving before changing the brief." }).waitFor();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      assert.equal(await card.locator("p").textContent(), secondBrief);
      await page.evaluate(() => { window.sylWorkspace.save = window.realSave; });
      await send("Peek");
      await reply("Listed").nth(1).waitFor();
      const after = (await calls()).at(-1);
      assert.deepEqual([after.brief, after.args.includes("--dangerously-bypass-approvals-and-sandbox")], [secondBrief, true]);
      assert.deepEqual((await savedMission(id)).mission, { brief: secondBrief });

      // A brief keeps a leading newline when edited again.
      await editBrief("\n" + secondBrief);
      await dialog.waitFor({ state: "detached" });
      assert.equal(await card.locator("p").textContent(), "\n" + secondBrief);
      await card.getByRole("button", { name: "Edit brief" }).click();
      assert.equal(await dialog.locator("[name=brief]").inputValue(), "\n" + secondBrief);
      await dialog.locator("[name=brief]").fill(secondBrief);
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual((await savedMission(id)).mission, { brief: secondBrief });

      // Missions stay listed while a remote chat is open.
      await nav();
      await openComputers(page);
      await find(`#shelf [data-machine="${remote.fedora.id}"][data-remote="connect"]`).click();
      await find(`nav [data-machine="${remote.fedora.id}"][data-remote="open"][data-chat="chat-1"]`).click();
      await find("#remote-feed article").waitFor();
      await nav();
      await missionRow("Ship the notes").waitFor();
      await missionRow("Ship the notes").locator("[data-action=open]").click();
      await hide();
      await card.waitFor();

      // It survives a reload, and closing and reopening it.
      await restart();
      await nav();
      await missionRow("Ship the notes").locator("[data-action=close]").click();
      await missionRow("Ship the notes").waitFor({ state: "detached" });
      await click("[data-action=closed]");
      await find("nav .row").filter({ hasText: "Ship the notes" }).locator("[data-action=reopen]").click();
      await click("[data-action=closed]");
      await missionRow("Ship the notes").waitFor();
      mission = await savedMission(id);
      assert.deepEqual([mission.mission, mission.mode], [{ brief: secondBrief }, "Full access"]);

      // A mission whose kickoff failed stays, with its message, until it's deleted.
      await writeFile(join(bin, "fail"), "");
      await click("[data-action=new-mission]");
      await dialog.locator("[name=name]").fill("Retry later");
      await dialog.locator(".agent-options summary").click();
      await dialog.locator("[name=provider]").selectOption("Claude Code");
      await dialog.locator("[name=brief]").fill("Peek");
      await click("#mission-brief .apply");
      await find(".notice").filter({ hasText: "couldn’t reply" }).waitFor();
      await rm(join(bin, "fail"));
      assert.equal(await find("#compose textarea").inputValue(), "");
      await find(".ended").filter({ hasText: "Failed before it finished" }).waitFor();
      await nav();
      await missionRow("Ship the notes").locator("[data-action=open]").click();
      await restart();
      await nav();
      await missionRow("Retry later").locator("[data-action=open]").click();
      await hide();
      await card.getByText("Peek").waitFor();

      // With its own model and session persistence, failing again with a rejected
      // attachment, deleting it opens a clean chat in the project.
      await click("[data-action=models]");
      await click("[data-action=agent-settings]");
      await find("#agent-settings [name=model]").selectOption("@");
      await find("#agent-settings [name=custom]").fill("custom-model");
      await find("#agent-settings [name=remember]").check();
      await click("#agent-settings .apply");
      await find("#agent-settings").waitFor({ state: "detached" });
      await writeFile(join(bin, "fail"), "");
      const tries = (await calls()).length;
      await click("[data-action=try-again]");
      while ((await calls()).length === tries) await page.waitForTimeout(20);
      await find(".notice").filter({ hasText: "couldn’t reply" }).waitFor();
      await rm(join(bin, "fail"));
      assert.deepEqual(await find(".sent").allInnerTexts(), ["Start the mission."], "A reply without a word is replaced");
      const failedTurn = (await calls()).at(-1);
      assert.ok(failedTurn.args.includes("--print") && failedTurn.args.includes("custom-model"));
      assert.ok(!failedTurn.args.includes("--no-session-persistence"));
      const [empty] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files" }).click()]);
      await empty.setFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) });
      await page.getByText("Choose a nonempty file.").first().waitFor();
      await card.getByRole("button", { name: "Delete" }).click();
      await find("#confirm").getByText("“Retry later”").waitFor();
      await click("#confirm [data-cancel]");
      await card.waitFor();
      await card.getByRole("button", { name: "Delete" }).click();
      await click("#confirm [data-confirm]");
      await card.waitFor({ state: "detached" });
      const fresh = await snapshot();
      const draft = fresh.rows.find((row) => row.chat.id === fresh.selected).chat;
      assert.deepEqual([draft.unsent, draft.title, draft.mission, draft.agent, draft.taskKey, draft.mode, draft.model,
        draft.machineId, draft.project], [true, "New chat", undefined, { model: "", effort: "", account: "", remember: true },
        undefined, undefined, undefined, "local", project]);
      assert.equal(await page.getByText("Choose a nonempty file.").count(), 0);
      assert.equal(await page.getByText("couldn’t reply").count(), 0);
      assert.equal(await find("#compose textarea").inputValue(), "");
      await find("#compose textarea").fill("Peek");
      assert.ok(await find(".send").isEnabled());
      await click(".send");
      await reply("Listed").last().waitFor();
      const next = (await calls()).at(-1);
      assert.deepEqual([next.text, next.brief, next.coordinator, next.tools], ["Peek", undefined, false, true]);
      // Codex with the CLI's own model, in a session of its own.
      assert.deepEqual([next.args[0], next.args.includes("--model"), next.args.includes("resume"), next.args.includes("--ephemeral")],
        ["exec", false, false, false]);
      const latest = await snapshot();
      const chat = latest.rows.find((row) => row.chat.id === latest.selected)?.chat;
      assert.deepEqual([chat.mission, chat.title === "Retry later", chat.project], [undefined, false, project]);
      assert.equal(chat.agent?.model ?? "", "");
      await nav();
      assert.equal(await missionRow("Retry later").count(), 0);

      // A mission whose first reply was stopped stays as well. Deleting it asks once, and takes
      // its queued message and attachment along.
      await writeFile(join(bin, "hold"), "");
      await nav();
      await click("[data-action=new-mission]");
      await dialog.locator("[name=name]").fill("Try again later");
      await dialog.locator("[name=brief]").fill("Peek");
      const asked = (await calls()).length;
      await click("#mission-brief .apply");
      await find(".byline.working").waitFor();
      // Stopping before the agent has the message returns it instead.
      while ((await calls()).length === asked) await page.waitForTimeout(20);
      await find("#compose textarea").fill("Then list them");
      await find("#compose textarea").press("Enter");
      await find("[data-action=queue-remove]").first().waitFor();
      // Without Pause, the next message would go out right after Stop.
      await click('[aria-label="Pause queue"]');
      await click("[data-action=stop]");
      await find(".byline.working").waitFor({ state: "detached" });
      await rm(join(bin, "hold"));
      await find(".ended").filter({ hasText: "Stopped before it finished" }).waitFor();
      await capture("mission-stopped");
      assert.equal(await find("#compose textarea").inputValue(), "");
      await nav();
      await missionRow("Ship the notes").locator("[data-action=open]").click();
      await restart();
      await nav();
      await missionRow("Try again later").locator("[data-action=open]").click();
      await hide();
      await card.getByText("Peek").waitFor();
      assert.equal(await find("[data-action=queue-remove]").count(), 1);
      await click("[data-action=queue-remove]");
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files" }).click()]);
      await picker.setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes") });
      await find("[data-remove-file]").waitFor();
      await card.getByRole("button", { name: "Delete" }).click();
      await click("#confirm [data-confirm]");
      await card.waitFor({ state: "detached" });
      await nav();
      assert.equal(await missionRow("Try again later").count(), 0);
      await restart();
      await nav();
      assert.equal(await missionRow("Try again later").count(), 0);
      assert.ok(!(await snapshot()).rows.some((row) => ["Try again later", "Retry later"].includes(row.chat.title) ||
        row.queue?.includes("Then list them")));
      await missionRow("Ship the notes").waitFor();

      // Another folder can be added without losing anything that was entered, the coordinator included.
      const accounts = join(dir, "agent-accounts.json"), work = join(dir, "work-profile");
      await mkdir(work);
      await writeFile(accounts, JSON.stringify({ "Claude Code": { Work: work } }));
      await nav();
      contacted = contact();
      await click("[data-action=new-mission]");
      await dialog.locator("[name=name]").fill("Grow the brief");
      await dialog.locator("[name=brief]").fill("Peek");
      await dialog.locator("[name=mode]").selectOption("Full access");
      await dialog.locator(".agent-options summary").click();
      await dialog.locator("[name=provider]").selectOption("Claude Code");
      await dialog.locator("[name=account]:enabled").selectOption("Work");
      await dialog.locator("[name=model]:enabled").selectOption("sonnet");
      await dialog.locator("[name=effort]").selectOption("high");
      const custom = ["Grow the brief", "Peek", "Full access", "Claude Code", "Work", "sonnet", "high", ""];
      const kept = async (selected, message = "") => {
        await folders.waitFor({ state: "detached" });
        if (message) assert.ok(await inView(), "The reason should be in view");
        assert.deepEqual((await chosen()).slice(0, 2), selected);
        assert.deepEqual(await entered(), custom);
        assert.equal(await alert.innerText(), message);
        assert.ok(await dialog.locator(".apply").isEnabled());
      };
      const notes = ["Notes", 1], both = ["Garden", 2];
      await dialog.getByRole("button", { name: "Add a folder" }).waitFor();
      await kept(notes);
      await openPicker();
      await page.keyboard.press("Escape");
      await kept(notes);
      // In a short window the reason is scrolled to.
      const size = page.viewportSize();
      await page.setViewportSize({ ...size, height: 480 });
      for (const [result, message] of [[shortcut, "Choose a folder instead of a symbolic link."], [null]]) {
        folder = result;
        await openPicker();
        await folders.locator("[data-view=open]").click();
        await kept(notes, message);
      }
      await page.setViewportSize(size);
      folder = garden;
      await openFolder();
      await kept(both);
      assert.ok((await chosen())[2]);
      assert.deepEqual(await overflow(), []);
      await capture("mission-added-folder");
      // A project whose folder is gone is refused too, and the one that was selected stays.
      await rename(project, project + "-away");
      await openPicker();
      await folders.locator(`[data-project="${project}"]`).click();
      await folders.waitFor({ state: "detached" });
      const away = await alert.innerText();
      assert.ok(away);
      await kept(both, away);
      await rename(project + "-away", project);
      await rm(accounts);
      // The folder stays a project when the mission is cancelled, and the sidebar keeps the focus.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "new-mission");
      await openProjects(page);
      await find("nav").getByRole("button", { name: "New chat in " + garden }).waitFor();
      assert.deepEqual((await snapshot()).projects.map(({ path }) => path), [garden, project]);

      // Why Start waits stays visible when a folder is chosen.
      const profileFile = join(dir, ".codex");
      await writeFile(profileFile, "");
      const signIn = dialog.locator("[role=alert]").filter({ hasText: "Check the CLI profile folder and sign-in." });
      await click("[data-action=new-mission]");
      await signIn.waitFor();
      await openPicker();
      await folders.locator(`[data-project="${project}"]`).click();
      await folders.waitFor({ state: "detached" });
      assert.deepEqual(await chosen(), ["Notes", 2, true]);
      assert.ok(await signIn.isVisible() && await dialog.locator(".apply").isDisabled());
      await rm(profileFile);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "detached" });

      // Saving a brief never moves the view, also with the card partly in view. The open project is selected.
      await click("[data-action=new-mission]");
      assert.deepEqual((await chosen()).slice(0, 2), ["Notes", 2]);
      await dialog.locator("[name=project]").selectOption({ label: "Garden" });
      await dialog.locator("[name=name]").fill("Grow the brief");
      await dialog.locator("[name=brief]").fill("Peek");
      await click("#mission-brief .apply");
      for (let count = 1; count < 4; count++) {
        await find(".response").nth(count - 1).waitFor();
        if (count < 3) await send("Peek");
      }
      // The editor opens while the last reply runs, then the reply arrives under it.
      await writeFile(join(bin, "hold"), "");
      await send("Peek");
      await find(".byline.working").waitFor();
      await card.getByRole("button", { name: "Edit brief" }).click();
      await dialog.locator("[name=brief]").fill("Peek\nKeep every reply short.\nList the tasks each time.");
      await rm(join(bin, "hold"));
      await find(".response").nth(3).waitFor();
      await page.evaluate(() => { const feed = document.querySelector("#feed"); feed.scrollTop = feed.scrollHeight; });
      // On phones the card is partly in view here too.
      if (compact) assert.ok(await partly(), "The card should be partly in view at the bottom");
      before = await view();
      assert.equal(before.gap <= 1 && before.last, true);
      const added = await savedMission((await snapshot()).selected);
      assert.deepEqual([added.machineId, added.project, (await calls()).at(-1).cwd], ["local", garden, garden]);
      assert.deepEqual(contact(), contacted, "Another computer was contacted");
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await card.locator("p").textContent(), "Peek\nKeep every reply short.\nList the tasks each time.");
      await keepsView(before, "Saving a longer brief at the bottom");
      // At every width, with the top of the feed through the middle of the card.
      await page.evaluate(() => {
        const feed = document.querySelector("#feed");
        const box = document.querySelector("#feed .mission-card").getBoundingClientRect();
        feed.scrollTop += box.top + box.height / 2 - feed.getBoundingClientRect().top;
      });
      assert.ok(await partly(), "The card should be partly in view");
      before = await view();
      await page.evaluate(() => document.querySelector("#feed .mission-card [data-action=mission]").click());
      await dialog.locator("[name=brief]").fill("Peek");
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await card.locator("p").textContent(), "Peek");
      await keepsView(before, "Saving a shorter brief with the card partly in view");
      // From the composer, Shift+Tab passes each reply's Copy button and Delete, reaches Edit brief and may scroll a little. Saving moves nothing more.
      await page.evaluate(() => { const feed = document.querySelector("#feed"); feed.scrollTop = feed.scrollHeight; });
      await find("#compose textarea").focus();
      do await page.keyboard.press("Shift+Tab");
      while (await page.evaluate(() => document.activeElement?.matches(".copy-reply, [data-action=delete-mission]")));
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "Edit brief");
      before = await view();
      // The reviewer's case: on phones the last line is still in view here.
      if (compact) assert.equal(before.last, true);
      await page.keyboard.press("Enter");
      await dialog.locator("[name=brief]").fill("Peek\nKeep every reply short.\nList the tasks each time.");
      await click("#mission-brief .apply");
      await dialog.waitFor({ state: "detached" });
      await keepsView(before, "Saving a longer brief from the keyboard");

      // A normal chat in the same project gets no brief, and the same room in its header.
      await hide();
      await click(compact ? "header [data-action=new]" : "#new");
      folder = project;
      await addProject();
      await send("Peek");
      await find(".response").last().waitFor();
      const plain = (await calls()).at(-1);
      assert.deepEqual([plain.brief, plain.coordinator, plain.tools], [undefined, false, true]);
      assert.ok(Math.abs(await projectWidth() - missionWidth) <= 1, "Mission and normal headers differ");
      assert.deepEqual(remote.commands, [], "Another computer got work");
      console.log(width, "With no projects, New mission offered to choose a folder. Cancelling, or choosing a refused one, went straight back with everything entered, the coordinator included, and the reason, and the chosen folder was selected, saved and used on this computer. Another folder was added from the Project field the same way. A mission started from its dialog, got its brief and the task tools, split the work into four tasks and saw their results. A brief edited during its first reply was saved, shown at once and used next. Saving a brief never moved the view: at the bottom, reading above it with the card out of view, with the card partly in view, and from the keyboard. It stayed under Missions, also with a remote chat open, kept its project, machine and write access, showed each saved brief at once, ignored a brief that couldn't be saved, kept a leading newline, and survived a reload, closing and reopening. A mission whose kickoff failed kept its message and could try again. Deleting it on Claude Code with its own model and session persistence, after another failure and a rejected file, left a clean Codex chat in the same project for the next message. One whose first reply was stopped kept its queued message, and deleting it took its attachment along. A normal chat got no brief and the same header room.");
    });
  } finally {
    await server?.close();
    Object.assign(process.env, env);
    for (const name of ["TMPDIR", "PATH", "HOME"]) if (!(name in env)) delete process.env[name];
    await cleanup();
  }
}

// SYL_WIDTHS=375 replays one width.
for (const width of process.env.SYL_WIDTHS?.split(",").map(Number) ?? [1170, 390, 375]) await exercise(width);
