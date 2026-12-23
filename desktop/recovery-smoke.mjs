import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installTaskAgents } from "./agent-tasks-fixture.mjs";
import { installAntigravity } from "./antigravity-fixture.mjs";
import { headlessDesktop, openProjects } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";
import { taskFixture } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

// Things that happen in the wrong moment: a task that finishes while its chat tries again, a
// reply that ends while a deletion is being confirmed, a restart before trying again. Each case
// starts from an empty workspace, and all of them run even when one fails.
const cases = {
  async "A task that finished after the stop, or while trying again, keeps its result"({ find, flag, task, history, newChat, submit, stop, again }) {
    await flag("hold-task");
    await newChat();
    await submit("Start: alpha");
    await task();
    await stop();
    await flag("hold-task", false);
    await find(".task-receipt").waitFor();
    // The second attempt starts another task. This one ends while it runs.
    await flag("hold-task");
    await again();
    await task();
    await flag("hold-task", false);
    await find(".task-receipt").nth(1).waitFor();
    await stop();
    const messages = await history();
    assert.deepEqual([messages.filter(({ role }) => role === "user").length, messages.filter(({ task }) => task).length,
      messages.filter(({ ended }) => ended).length], [1, 2, 1]);
  },
  async "Files that a restart lost are asked for again"({ find, flag, attach, calls, restart, newChat, submit, again, snapshot }) {
    await newChat();
    await attach("garden.txt", "Roses");
    await flag("fail");
    await submit("Read the list");
    await find(".ended").waitFor();
    await flag("fail", false);
    assert.doesNotMatch(JSON.stringify(await snapshot()), /garden\.txt|Roses/);
    await restart();
    const before = (await calls()).length;
    await again();
    await find("#compose .notice").filter({ hasText: /Attach its file again/ }).waitFor();
    assert.equal((await calls()).length, before);
    await attach("garden.txt", "Roses");
    await again();
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    assert.match((await calls()).at(-1).input, /Roses/);
  },
  async "A chat quoted before a restart goes to nobody else, and no more of it than then"({ page, find, click, flag, calls, restart, newChat, submit, mission, again, history, open, quote, pick }) {
    await newChat();
    await submit("Slow river");
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    await mission("Peek");
    await find(".response").filter({ hasText: "Listed" }).waitFor();
    await quote("Slow river");
    await flag("fail");
    await submit("Compare them");
    await find(".ended").waitFor();
    await flag("fail", false);
    await open("Slow river");
    await submit("Written later");
    await find(".response").nth(1).filter({ hasText: "Tools ready" }).waitFor();
    await restart();
    await open("Peek");
    await again();
    await find(".response").nth(1).filter({ hasText: "Listed" }).or(find(".response").nth(1).filter({ hasText: "Tools ready" })).waitFor();
    const sent = (await calls()).at(-1).input;
    assert.match(sent, /quotedChat\W+Slow river/);
    assert.doesNotMatch(sent, /Written later/);

    await quote("Slow river");
    await flag("fail");
    await submit("Compare them again");
    await find(".ended").waitFor();
    await flag("fail", false);
    await restart();
    await pick("Claude Code", '[data-model="sonnet"]');
    const before = (await calls()).length;
    await again();
    await find("#compose .notice").filter({ hasText: /another account/ }).waitFor();
    assert.equal((await calls()).length, before);
    // It is back in the message field, which names who would get the chat.
    assert.equal(await find("#compose textarea").inputValue(), "Compare them again");
    assert.match(await find("#compose .references").innerText(), /Shared with Claude Code[\s\S]*Slow river/);
    await click(".send");
    await page.waitForFunction(() => !document.querySelector(".byline.working") && !document.querySelector("#compose textarea").value);
    assert.ok((await calls()).at(-1).claudeHome === undefined && (await calls()).length === before + 1);
    assert.ok((await history()).at(-1).text);
  },
  async "A chat is deleted although its reply ended while the question was open"({ find, flag, titles, newChat, submit, ask, confirm, row }) {
    await newChat();
    await submit("First question");
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    await flag("hold");
    await submit("Second question");
    await find(".byline.working").waitFor();
    await ask("First question", "chat");
    await flag("hold", false);
    await find(".response").nth(1).filter({ hasText: "Tools ready" }).waitFor({ state: "attached" });
    await confirm();
    await row("First question").waitFor({ state: "detached" });
    assert.ok(!(await titles()).includes("First question"));
    // The same for a new chat, which gets another place in the list with its first reply.
    await newChat();
    await flag("hold");
    await submit("Third question");
    await find(".byline.working").waitFor();
    await ask("Third question", "draft");
    await flag("hold", false);
    await find(".response").filter({ hasText: "Tools ready" }).waitFor({ state: "attached" });
    await confirm();
    await row("Third question").waitFor({ state: "detached" });
    assert.ok(!(await titles()).includes("Third question"));
  },
  async "A project takes a chat along whose reply ended while the question was open"({ page, find, click, flag, nav, snapshot, newChat, submit }) {
    await newChat();
    await flag("hold");
    await submit("Water the roses");
    await find(".byline.working").waitFor();
    await nav();
    if (!await find("nav .group").filter({ hasText: "Notes" }).count()) await openProjects(page);
    await find("nav .group").filter({ hasText: "Notes" }).click({ button: "right" });
    await find(".menu .danger").click();
    await find("#confirm").getByLabel(/instead/).check();
    await flag("hold", false);
    await find(".response").filter({ hasText: "Tools ready" }).waitFor({ state: "attached" });
    await click("#confirm [data-confirm]");
    await page.waitForTimeout(200);
    const saved = await snapshot();
    assert.deepEqual([saved.projects, saved.rows.filter(({ chat }) => !chat.unsent).length], [[], 0]);
  },
  async "A deleted chat asks its agent nothing more"({ page, find, flag, calls, newChat, submit, ask, confirm }) {
    await newChat();
    await submit("First question");
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    // The stop is too late for an agent that has already ended.
    await page.evaluate(() => {
      const { run } = window.sylAgents;
      window.runs = 0;
      window.sylAgents.run = async (input) => {
        window.runs++;
        const response = await run(input);
        await new Promise((next) => { window.deliverReply = next; });
        return response;
      };
    });
    await flag("lost");
    await submit("Second question");
    await page.waitForFunction(() => window.deliverReply);
    const before = (await calls()).length;
    await ask("First question", "chat");
    await confirm();
    await page.evaluate(() => window.deliverReply());
    await page.waitForTimeout(300);
    assert.deepEqual([await page.evaluate(() => window.runs), (await calls()).length], [1, before]);
  },
  async "A message that Antigravity never got is back in the message field"({ find, flag, pick, newChat, submit, history }) {
    const input = find("#compose textarea");
    await newChat();
    await pick("Antigravity", '[data-model=""]');
    // It refuses the access before it is asked anything.
    await flag("ignore");
    await submit("Look at the tide table");
    await find("#compose .notice").filter({ hasText: "did not confirm your access" }).waitFor();
    assert.deepEqual([await input.inputValue(), await history(), await find(".ended").count()], ["Look at the tide table", [], 0]);
    await flag("ignore", false);
    await flag("fail");
    await submit("Look at the tide table");
    await find(".ended").waitFor();
    assert.deepEqual([await input.inputValue(), (await history()).length], ["", 2]);
  },
  async "Attached files follow a draft to another project, out of one and to another coordinator"({ page, find, click, attach, calls, choose, garden, project, nav, newChat, mission, pick }) {
    const goes = async (label) => {
      await find("#compose .file-target").filter({ hasText: label }).waitFor();
      assert.equal(await find("#compose .file-error").count(), 0);
      assert.ok(await find(".send").isEnabled());
    };
    const sent = async (count) => {
      await click(".send");
      await find(".response").nth(count - 1).filter({ hasText: /Tools ready|No tools|Listed/ }).waitFor();
      assert.match((await calls()).at(-1).input, /Roses/);
      return (await calls()).at(-1);
    };
    await newChat();
    await attach("garden.txt", "Roses");
    await find("#compose textarea").fill("Read the list");
    await choose(garden);
    await goes("Garden");
    assert.equal((await sent(1)).cwd, garden);

    await newChat();
    await choose(garden);
    await attach("garden.txt", "Roses");
    await find("#compose textarea").fill("Read it here");
    await nav();
    if (!await find("nav .group").filter({ hasText: "Garden" }).count()) await openProjects(page);
    await find("nav .group").filter({ hasText: "Garden" }).click({ button: "right" });
    await find(".menu .danger").click();
    await click("#confirm [data-confirm]");
    await goes("No project");
    assert.notEqual((await sent(1)).cwd, garden);

    await choose(project, true);
    await mission("Peek");
    await find(".response").filter({ hasText: "Listed" }).waitFor();
    await attach("garden.txt", "Roses");
    await find("#compose textarea").fill("Read it as well");
    await pick("Claude Code", '[data-model="sonnet"]');
    await goes("Claude Code");
    assert.ok((await sent(2)).args.includes("sonnet"));
  },
  async "A mission gets a usable name from any brief"({ find, history, mission, restart, snapshot }) {
    for (const [brief, name] of [["123", "123"], ["🌱".repeat(60), "🌱".repeat(36)], ["###\n\n- 1. Ship the notes\nSoon", "Ship the notes"], ["---", "New mission"]]) {
      await mission(brief);
      await find(".response").filter({ hasText: /Listed|Tools ready/ }).waitFor();
      const saved = await snapshot();
      assert.equal(saved.rows.find(({ chat }) => chat.id === saved.selected).chat.title, name);
      await restart();
      assert.equal(await find("h1").innerText(), name);
      assert.equal((await history()).length, 2);
    }
  },
  async "A chat stays at its newest message when the window changes size, and where it was read otherwise"({ page, find, width, newChat, submit, calls }) {
    await newChat();
    await submit("One line of the river log.\n\n".repeat(60));
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    const left = () => find("#feed").evaluate((feed) => Math.round(feed.scrollHeight - feed.scrollTop - feed.clientHeight));
    const settle = () => page.evaluate(() => new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next))));
    assert.ok(await left() <= 60);
    for (const size of [{ width, height: 480 }, { width: width - 40, height: 820 }, { width, height: 820 }]) {
      await page.setViewportSize(size);
      await settle();
      assert.ok(await left() <= 60, JSON.stringify(size) + " left " + await left());
    }
    await find("#feed").evaluate((feed) => { feed.scrollTop = 100; });
    await settle();
    await page.setViewportSize({ width, height: 480 });
    await settle();
    assert.equal(await find("#feed").evaluate((feed) => feed.scrollTop), 100);
    assert.equal((await calls()).length, 1);
  },
  async "A new chat stays in the open project, also from the keyboard"({ page, find, current, garden, project, choose, newChat, submit }) {
    const key = process.platform === "darwin" ? "Meta" : "Control";
    for (const path of [project, garden]) {
      await newChat();
      await choose(path);
      await submit("Look around");
      await find(".response").filter({ hasText: "Tools ready" }).waitFor();
      await page.keyboard.press(key + "+n");
      assert.deepEqual([(await current()).chat.project, (await current()).chat.history], [path, []]);
    }
  },
  async "Another agent gets the draft and the chat so far, Antigravity only the draft"({ page, find, click, pick, calls, open, current, project, newChat, submit }) {
    const references = find("#compose .references");
    await newChat();
    await submit("Slow river");
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    await find("#compose textarea").fill("Go on from here");
    const before = (await calls()).length;
    await pick("Claude Code", '[data-model="sonnet"]');
    assert.match(await references.innerText(), /Shared with Claude Code[\s\S]*Slow river/);
    assert.equal(await find("#compose textarea").inputValue(), "Go on from here");
    assert.deepEqual([(await current()).chat.project, (await current()).chat.history, (await calls()).length], [project, [], before]);
    await references.getByRole("button", { name: "Remove Slow river" }).click();
    await click(".send");
    await find(".response").filter({ hasText: "Tools ready" }).waitFor();
    assert.doesNotMatch((await calls()).at(-1).input, /Slow river|quotedChat/);

    await open("Slow river");
    await find("#compose textarea").fill("And over there");
    await pick("Antigravity", '[data-model=""]');
    assert.equal(await references.isVisible(), false);
    assert.equal(await find("#compose textarea").inputValue(), "And over there");
    assert.deepEqual([(await current()).chat.model, (await current()).chat.project], ["Antigravity", project]);
    assert.equal(await page.locator("[role=alert]:visible").filter({ hasText: /\S/ }).count(), 0);
  },
};

async function exercise(width, name, check) {
  const { profile, project, cleanup } = await taskFixture();
  const dir = join(profile, "..");
  const garden = join(dir, "Garden");
  await mkdir(garden);
  const bin = await installTaskAgents(dir);
  await installAntigravity(bin);
  const env = { ...process.env };
  Object.assign(process.env, { PATH: [bin, "/usr/bin", "/bin"].join(":"), HOME: dir, TMPDIR: dir });
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[key];
  let folder = project, server;
  try {
    await headlessDesktop({ profile, width, choose: () => folder, setup(bridge) {
      const accounts = agentAccounts(dir);
      const controller = attachTasks({ ...bridge, profile, accounts });
      server = taskTools(controller.agentTasks);
      bridge.saved = controller.saving;
      attachAgents({ ...bridge, accounts, taskTools: server, status: listsModels(accounts, {}), approve: () => assert.fail("No approval expected") });
    } }, async (desk) => {
      const { page, snapshot } = desk;
      page.setDefaultTimeout(4000);
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const row = (text) => find("nav .row").filter({ hasText: text }).first();
      const flag = (file, on = true) => on ? writeFile(join(bin, file), "") : rm(join(bin, file));
      const current = async () => { const saved = await snapshot(); return saved.rows.find(({ chat }) => chat.id === saved.selected); };
      const choose = async (path, inSidebar = false) => {
        folder = path;
        if (inSidebar) await nav();
        await click(inSidebar ? "nav [data-action=add-project]" : "[data-action=projects]");
        await click("#project-picker [data-view=open]");
        await find("#project-picker").waitFor({ state: "detached" });
      };
      const submit = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };
      await choose(project);
      await check({
        ...desk, width, project, garden, find, click, nav, row, flag, current, choose, submit,
        history: async () => (await current()).chat.history,
        titles: async () => (await snapshot()).rows.map(({ chat }) => chat.title),
        calls: async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse),
        newChat: async () => { await nav(); await click("#new"); },
        open: async (text) => { await nav(); await row(text).locator("[data-action=open]").click(); },
        again: () => click("[data-action=try-again]"),
        async stop() {
          await click("[data-action=stop]");
          await find(".ended").waitFor();
        },
        // The stand-in says so once its task is running.
        async task() {
          for (let tries = 0; ; tries++) {
            const done = await readFile(join(bin, "started")).then(() => true, () => false);
            if (done) break;
            assert.ok(tries < 200, "The task never started");
            await page.waitForTimeout(20);
          }
          await rm(join(bin, "started"));
        },
        async attach(file, text) {
          const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files" }).click()]);
          await chooser.setFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from(text) });
          await find("#compose .file-row").waitFor();
        },
        async pick(provider, model) {
          await click("#compose [data-action=models]");
          await click(`#model-picker [data-provider="${provider}"]`);
          await click(`#model-picker ${model}:enabled`);
          await find("#model-picker").waitFor({ state: "detached" });
        },
        async quote(title) {
          await click("#compose [data-action=reference]");
          await find("#reference-picker .reference-list button").filter({ hasText: title }).click();
          await page.keyboard.press("Escape");
          await find("#reference-picker").waitFor({ state: "detached" });
        },
        async mission(brief) {
          await nav();
          await find("[data-action=new-mission]").first().click();
          await find("#mission-brief [name=brief]").fill(brief);
          await click("#mission-brief .apply:enabled");
          await find("#mission-brief").waitFor({ state: "detached" });
        },
        async ask(title, kind) {
          await nav();
          await row(title).hover();
          await row(title).locator("[data-action=chat-options]").click();
          await find("#chat-options").getByRole("button", { name: `Delete ${kind}…` }).click();
          await find("#confirm").waitFor();
        },
        async confirm() {
          await click("#confirm [data-confirm]");
          await find("#confirm").waitFor({ state: "detached" });
        },
      });
    });
  } finally {
    server?.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await cleanup();
  }
  console.log(width, name + ".");
}

let failed = 0;
for (const width of (process.env.SYL_WIDTHS ?? "1170 375").split(/[ ,]+/).map(Number))
  for (const [name, check] of Object.entries(cases)) {
    if (process.env.SYL_CASE && !name.includes(process.env.SYL_CASE)) continue;
    await exercise(width, name, check).catch((error) => {
      failed++;
      console.error(width, "FAILED: " + name + "\n" + error.stack.split("\n").filter((line) => !line.includes("node_modules")).slice(0, 12).join("\n"));
    });
  }
if (failed) process.exitCode = 1;
