import assert from "node:assert/strict";
import { access, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { headlessDesktop, openProjects } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";
import { taskFixture } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

const agent = { model: "", effort: "", account: "", remember: true };
const hash = (digit) => digit.repeat(64);

function workspace({ project, garden }) {
  let count = 0;
  const row = (title, folder, settled = false, more = {}) => {
    const id = ++count;
    return { settled, draft: "", chat: { id: "chat-" + id, machineId: "local", project: folder, title, model: "Codex", agent,
      time: Date.now() - id * 3_600_000, ...(folder && { mode: "Auto" }),
      history: [{ role: "user", text: title }, { role: "assistant", provider: "Codex", text: "The tide turns at noon, says " + title }], ...more } };
  };
  const imported = (title, digit, parent = null, settled = false) => {
    const next = row(title, null, settled, { legacy: { key: hash(digit), project: hash("a"), parent, importedMessages: 2 } });
    for (const key of ["agent", "model", "time"]) delete next.chat[key];
    delete next.chat.history[1].provider;
    return next;
  };
  return {
    projects: [project, garden].map((path) => ({ path, root: path })),
    legacyProjects: [{ name: "old-shed", key: hash("a") }], selected: "chat-2",
    rows: [
      row("Plan the season", project, false, { mission: { brief: "Peek" } }),
      row("Water the roses", project), row("Prune the hedge", garden), row("Rake the leaves", garden),
      ...Array.from({ length: 24 }, (_, index) => row("Closed note " + (index + 1), index % 2 ? project : garden, true)),
      imported("Imported parent", "1"), imported("Imported child", "2", hash("1")), imported("Imported closed", "3", null, true),
    ],
  };
}

async function exercise(width) {
  const { profile, project, cleanup } = await taskFixture();
  const dir = join(profile, "..");
  const garden = join(dir, "Garden");
  await mkdir(garden);
  const bin = await installTaskAgents(dir);
  const env = { ...process.env };
  Object.assign(process.env, { PATH: [bin, "/usr/bin", "/bin"].join(":"), HOME: dir, TMPDIR: dir });
  for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[name];
  const compact = width < 680;
  let folder, server;
  try {
    await headlessDesktop({ profile, width, choose: () => folder, setup(bridge) {
      const accounts = agentAccounts(dir);
      const controller = attachTasks({ ...bridge, profile, accounts });
      server = taskTools(controller.agentTasks);
      bridge.saved = controller.saving;
      attachAgents({ ...bridge, accounts, taskTools: server, status: listsModels(accounts, {}), approve: () => assert.fail("No approval expected") });
    } }, async ({ page, capture, snapshot, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const row = (name) => find("nav .row").filter({ hasText: name });
      const group = (name) => find("nav .group").filter({ hasText: name });
      const title = () => find("h1").innerText();
      const titles = async () => (await snapshot()).rows.map(({ chat }) => chat.title);
      const confirm = find("#confirm");
      const options = async (name, item) => {
        await nav();
        await row(name).hover();
        await row(name).locator("[data-action=chat-options]").click();
        if (item) await find("#chat-options").getByRole("button", { name: item }).click();
      };
      const remove = async (name, kind, ...lines) => {
        await options(name, `Delete ${kind}…`);
        await confirm.getByText(`Delete this ${kind}?`).waitFor();
        for (const line of lines) await confirm.getByText(line).waitFor();
        await confirm.getByRole("button", { name: "Delete " + kind }).click();
        await confirm.waitFor({ state: "detached" });
      };
      const saves = async (check) => {
        for (let tries = 0; !await check(); tries++) {
          assert.ok(tries < 100, "The change was never saved");
          await page.waitForTimeout(20);
        }
      };
      const newChat = async () => { await nav(); await click("#new"); };
      const send = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };

      for (const path of [garden, project]) {
        folder = path;
        await nav();
        await click("nav [data-action=add-project]");
        await click("#project-picker [data-view=open]");
        await find("#project-picker").waitFor({ state: "detached" });
      }
      folder = garden;
      await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), workspace({ project, garden }));
      await restart();
      await nav();

      // Opening a closed chat keeps the list, its position and shows which one is open.
      const scroll = () => find("nav").evaluate((element) => element.scrollTop);
      await click("#shelf [data-action=closed]");
      await row("Closed note 20").locator("[data-action=open]").click();
      await nav();
      const position = await scroll();
      assert.ok(position > 0);
      assert.equal(await find(".results strong").innerText(), "Closed chats");
      assert.equal(await find('nav [aria-current="true"] .row-name').innerText(), "Closed note 20");
      assert.ok(!await find("#chat-filter").evaluate((element) => element === document.activeElement));
      await row("Closed note 21").locator("[data-action=open]").click();
      await nav();
      assert.ok(Math.abs(await scroll() - position) < 60, "The list jumped");
      assert.equal(await title(), "Closed note 21");
      await capture("closed-list");
      // Deleting there goes on with the next one.
      await remove("Closed note 21", "chat", "You can’t undo this.");
      await nav();
      assert.equal(await title(), "Closed note 22");
      assert.equal(await find(".results strong").innerText(), "Closed chats");
      await click("#shelf [data-action=closed]");
      await row("Water the roses").waitFor();
      // The same goes for a search, which says where the words are.
      await find("#search").fill("tide note 3");
      assert.equal(await row("Closed note 3").locator(".found mark").innerText(), "tide");
      assert.match(await row("Closed note 3").locator("small").first().innerText(), /^Garden · Closed$/);
      await row("Closed note 3").locator("[data-action=open]").click();
      await nav();
      assert.equal(await find("#search").inputValue(), "tide note 3");
      await page.keyboard.press("Escape");
      if (!await find("aside").isVisible()) await nav();
      if (await find("#search").inputValue()) await click("nav [data-action=back]");

      // A chat, by right-click and with the keyboard. Cancel keeps it.
      const before = (await titles()).length;
      await row("Rake the leaves").click({ button: "right" });
      await find("#chat-options .danger").click();
      await capture("delete-chat");
      await click("#confirm [data-cancel]");
      assert.equal((await titles()).length, before);
      await row("Rake the leaves").locator("[data-action=open]").focus();
      await page.keyboard.press("Delete");
      await page.keyboard.press("Escape");
      assert.equal((await titles()).length, before);
      await page.keyboard.press("Delete");
      await page.keyboard.press("Enter");
      await row("Rake the leaves").waitFor({ state: "detached" });

      // A draft, and a new chat takes no deleted chat's place.
      await newChat();
      await find("#compose textarea").fill("Half a thought");
      await remove("Half a thought", "draft");
      assert.ok(!(await snapshot()).rows.some(({ draft }) => draft === "Half a thought"));

      // A mission that is working, with a task: both stop and nothing comes back.
      await nav();
      await row("Plan the season").locator("[data-action=open]").click();
      await hide();
      // A saved chat without a checked sign-in can't send, so this one is new.
      await nav();
      await remove("Plan the season", "mission");
      await nav();
      await click("[data-action=new-mission]");
      await find("#mission-brief [name=name]").fill("Move the shed");
      await find("#mission-brief [name=project]").selectOption({ index: 0 });
      await find("#mission-brief [name=brief]").fill("Peek");
      await click("#mission-brief .apply");
      await find(".response").filter({ hasText: "Listed" }).waitFor();
      // It starts a task and keeps running until it's stopped.
      await send("Start: alpha");
      await saves(() => access(join(bin, "started")).then(() => true, () => false));
      const pending = () => readFile(join(profile, "pending-tasks.json"), "utf8").catch(() => "");
      await saves(async () => (await pending()).includes("Write alpha"));
      await remove("Move the shed", "mission", "Deleting it stops the agent.", "also in the folders of its tasks");
      assert.equal(await row("Move the shed").count(), 0);
      await saves(async () => !(await pending()).includes("Write alpha"));
      await page.waitForTimeout(300);
      assert.ok(!(await titles()).includes("Move the shed"));
      assert.equal(await find("nav").getByText("Move the shed").count(), 0);
      assert.equal(await find("[role=alert]:visible").filter({ hasText: /\S/ }).count(), 0);

      // An imported project gets a folder for all of its chats, and its chats can go at once.
      await nav();
      await group("old-shed").hover();
      await group("old-shed").locator("[data-action=project-options]").click();
      await capture("import-menu");
      await find(".menu").getByRole("button", { name: /Choose a folder/ }).click();
      await click("#project-picker [data-view=open]");
      await find("#project-picker").waitFor({ state: "detached" });
      assert.equal(await group("old-shed").count(), 0);
      let imports = (await snapshot()).rows.filter(({ chat }) => chat.legacy);
      assert.deepEqual(imports.map(({ chat }) => chat.project), [garden, garden, garden]);
      assert.deepEqual(imports.map(({ settled }) => settled).sort(), [false, false, true]);
      await remove("Imported parent", "chat");
      imports = (await snapshot()).rows.filter(({ chat }) => chat.legacy);
      assert.deepEqual(imports.map(({ chat }) => chat.legacy.parent), [null, null], "A reply under a deleted chat stands alone");

      // Removing a project keeps its chats unless they are to go too.
      const chats = async (path) => (await snapshot()).rows.filter(({ chat }) => chat.project === path && !chat.unsent).length;
      const total = await chats(garden);
      const loose = await chats(null);
      await nav();
      const garage = async () => { if (!await group("Garden").count()) await openProjects(page); await group("Garden").click({ button: "right" }); };
      await garage();
      await find(".menu .danger").click();
      await capture("remove-project");
      await click("#confirm [data-cancel]");
      assert.equal(await chats(garden), total);
      await garage();
      await find(".menu .danger").click();
      await click("#confirm [data-confirm]");
      await group("Garden").waitFor({ state: "detached" });
      assert.deepEqual([await chats(garden), await chats(null)], [0, loose + total]);
      assert.deepEqual((await snapshot()).projects.map(({ path }) => path), [project]);
      await access(garden);
      await restart();
      await nav();
      const notes = await chats(project);
      assert.ok(notes > 1);
      if (!await group("Notes").count()) await openProjects(page);
      await group("Notes").click({ button: "right" });
      await find(".menu .danger").click();
      await find("#confirm").getByLabel(/instead/).check();
      await click("#confirm [data-confirm]");
      await group("Notes").waitFor({ state: "detached" });
      const saved = await snapshot();
      assert.deepEqual([saved.projects, await chats(project), await chats(null)], [[], 0, loose + total]);
      await readFile(join(project, "notes.txt"));
      await restart();
      assert.equal((await titles()).includes("Water the roses"), false);
      console.log(width, "Closed and search lists stayed put. Chats, a draft, a working mission with its tasks and two projects were deleted, and the folders stayed.");
    });
  } finally {
    server?.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await cleanup();
  }
}

for (const width of (process.env.SYL_WIDTHS ?? "1170 375").split(/[ ,]+/).map(Number)) await exercise(width);
