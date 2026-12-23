import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop, openProjects } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

// Holds each reply until the test removes the file named after its first word.
const agent = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const word = fs.readFileSync(0, "utf8").match(/Water the roses|Fail on purpose|Prune the hedge|Rake the leaves|Fence the pond|Dig a well|Count the bees|Paint the gate|Sweep the path|Mow the lawn/g)?.at(-1).split(" ")[0];
const emit = (value) => console.log(JSON.stringify(value));
emit({ type: "thread.started", thread_id: "1657dc53-2040-489a-9d79-e66dcd6bc002" });
const timer = setInterval(() => {
  if (fs.existsSync(path.join(process.env.HOME, "hold-" + word))) return;
  clearInterval(timer);
  if (word === "Fail" || word === "Fence") { emit({ type: "turn.failed", error: { message: "The test agent failed." } }); process.exit(1); }
  emit({ type: "item.completed", item: { id: "a", type: "agent_message", text: "Done with " + word } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
}, 20);
`;

for (const width of (process.env.SYL_WIDTHS ?? "1170,390").split(",").map(Number)) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "syl-home-")));
  const bin = join(home, "bin"), profile = join(home, "profile"), garden = join(home, "Garden");
  for (const path of [bin, profile, garden, join(home, ".codex")]) await mkdir(path);
  await symlink(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  await writeFile(join(home, ".codex/auth.json"), "{}");
  await writeFile(join(bin, "codex"), agent);
  await chmod(join(bin, "codex"), 0o755);
  const remote = remoteFixture();
  const env = process.env;
  process.env = { ...env, HOME: home, PATH: bin };
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[key];
  try {
    await headlessDesktop({ profile, width, choose: () => garden, setup(bridge) {
      attachRemotes({ ...bridge, ...remote });
      attachAgents({ ...bridge, accounts: agentAccounts(profile) });
    } }, async ({ page, capture, restart, snapshot }) => {
      const compact = width < 680;
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const fresh = async () => { await hide(); await click(compact ? "main:visible header [data-action=new]" : "#new"); };
      const hold = (word) => writeFile(join(home, "hold-" + word), "");
      const release = (word) => rm(join(home, "hold-" + word));
      const send = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
        await find(".byline.working").waitFor();
      };
      const top = (name) => find("nav .now .row").filter({ hasText: name });
      const below = (name) => find("nav .tree .row").filter({ hasText: name });
      const is = (name, state) => find(`nav .now .row[data-top=${state}]`).filter({ hasText: name }).waitFor({ state: "attached" });
      const open = async (row) => { await nav(); await row.locator("[data-action=open], [data-remote=open]").click(); };
      const homeRows = () => find("main:not([hidden]) .home-chats button").allInnerTexts().then((rows) => rows.map((text) => text.split(/\s*\n\s*/)));
      const fits = async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#app, aside, nav, #shelf, .search-line, main, #feed, .home-chats")]
          .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id || e.localName)), []);
        await capture("home-" + name);
      };

      // A first start shows no empty lists, and the view never covers the header.
      await find(".backdrop canvas").waitFor();
      assert.deepEqual(await homeRows(), []);
      const host = await find("header .host").boundingBox();
      assert.ok(await page.evaluate(({ x, y }) => {
        // The view ignores clicks. Only without that does the topmost element also say what is drawn on top.
        const view = [...document.querySelectorAll(".backdrop, .backdrop canvas")];
        for (const node of view) node.style.pointerEvents = "auto";
        const drawn = document.elementFromPoint(x, y).closest("header");
        const behind = document.elementsFromPoint(x, y).some((node) => view.includes(node));
        for (const node of view) node.style.pointerEvents = "";
        return Boolean(drawn && behind);
      }, { x: host.x + host.width / 2, y: host.y + host.height / 2 }));
      assert.ok(await find(".backdrop canvas").evaluate((canvas) => {
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, 200);
        return new Set(data).size > 20;
      }), "Nothing was painted");
      await nav();
      assert.equal(await find("nav .row, nav .now, nav .missions").count(), 0);
      assert.deepEqual((await find("nav").innerText()).split(/\s*\n\s*/).filter(Boolean), ["Projects", "New mission"], "Only the heading with its actions");
      assert.ok(await find("nav").evaluate((nav) => [...nav.children].reduce((sum, e) => sum + e.offsetHeight, 0)) <= 44);
      await fits("first");

      // Two chats work. A new chat lists them, and so does the top of the sidebar.
      await hold("Water");
      await hold("Fail");
      await hide();
      await click("#feed [data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await send("Water the roses");
      await fresh();
      await send("Fail on purpose");
      await fresh();
      await nav();
      await is("Water the roses", "working");
      await is("Fail on purpose", "working");
      assert.match(await top("Water the roses").innerText(), /Working[\s·]*Garden/);
      assert.equal(await below("Water the roses").count(), 0, "A chat is listed once");
      await hide();
      assert.deepEqual((await homeRows()).map(([title]) => title).sort(), ["Fail on purpose", "Water the roses"]);
      // Its project lists nothing else, so it waits behind one row. Folding it keeps its work in view.
      await nav();
      assert.equal(await find("nav .group").count(), 0);
      assert.equal(await find("[data-action=more-projects]").innerText(), "1 project");
      await openProjects(page);
      const folder = find("[data-action=fold]").filter({ hasText: "Garden" });
      await folder.click();
      assert.ok(await top("Water the roses").isVisible());
      await folder.click();
      await click("[data-action=more-projects]");
      assert.equal(await folder.count(), 0);

      // One finishes and one fails out of sight. Both ask for a look.
      await release("Water");
      await release("Fail");
      await is("Water the roses", "attention");
      await is("Fail on purpose", "attention");
      await hide();
      assert.deepEqual((await homeRows()).sort(), [["Fail on purpose", "Failed · Garden"], ["Water the roses", "Finished · Garden"]]);
      await nav();
      await fits("attention");
      await hide();

      // Opening one from the new chat keeps its place. Leaving returns it to its project.
      await find(".home-chats button").filter({ hasText: "Water the roses" }).click();
      await find(".response").filter({ hasText: "Done with Water" }).waitFor();
      await nav();
      await is("Water the roses", "open");
      await open(top("Fail on purpose"));
      await nav();
      await is("Fail on purpose", "open");
      await below("Water the roses").waitFor();
      assert.equal(await top("Water the roses").count(), 0);
      assert.equal(await find("[data-action=more-projects]").count(), 0, "Every project lists a chat");
      await open(below("Water the roses"));
      await nav();
      await below("Fail on purpose").waitFor();
      assert.equal(await find("nav .now").count(), 0, "Nothing is left at the top");
      assert.equal(await below("Water the roses").locator(".turn-status").innerText(), "Finished");
      assert.match(await below("Fail on purpose").innerText(), /Failed/);

      // Quiet mode covers the new list as well.
      await hold("Prune");
      await fresh();
      await send("Prune the hedge");
      await fresh();
      await nav();
      await is("Prune the hedge", "working");
      const quiet = async () => {
        await nav();
        await click("[data-action=quiet]");
        await hide();
        assert.match((await homeRows())[0][0], /^(Chat|Draft) \d+$/);
        assert.doesNotMatch(await find("#app").innerText(), /hedge/);
        await nav();
        await click("[data-action=quiet]");
      };
      await quiet();
      // A filter replaces the list in the sidebar. The new chat still has its own.
      await find("#chat-filter").selectOption("approval");
      await quiet();
      assert.equal(await find("nav .now").count(), 0);
      await hide();
      await find(".home-chats button").filter({ hasText: "Prune the hedge" }).click();
      await find(".byline.working").waitFor();
      assert.equal(await find("#chat-filter").inputValue(), "");

      // It finishes behind another app. Coming back is enough to have seen it, but not to undo a mark of one's own.
      const focus = (value) => page.evaluate((value) => {
        document.hasFocus = () => value;
        if (value) window.dispatchEvent(new Event("focus"));
      }, value);
      await focus(false);
      await release("Prune");
      await is("Prune the hedge", "attention");
      await focus(true);
      await is("Prune the hedge", "open");
      await nav();
      const mark = async (row) => {
        await nav();
        await row.hover();
        await row.locator("[data-action=chat-options]").click();
        await click("[data-flag=unread]");
      };
      await mark(top("Prune the hedge"));
      await is("Prune the hedge", "attention");
      await hide();
      await focus(true);
      await is("Prune the hedge", "attention");
      await open(top("Prune the hedge"));
      await fresh();
      await nav();
      assert.equal(await top("Prune the hedge").count(), 0);
      // A mark from before the reply arrived is the user's too.
      await hold("Rake");
      await open(below("Water the roses"));
      await hide();
      await send("Rake the leaves");
      await mark(top("Water the roses"));
      await hide();
      await focus(false);
      await release("Rake");
      await find(".response").filter({ hasText: "Done with Rake" }).waitFor();
      await focus(true);
      await is("Water the roses", "attention");
      await open(top("Water the roses"));

      // Whoever stops a reply knows that it ended.
      await hold("Mow");
      await fresh();
      await send("Mow the lawn");
      await click('#compose [data-action="stop"]');
      await fresh();
      await nav();
      await below("Mow the lawn").getByText("Stopped").waitFor();
      assert.equal(await top("Mow the lawn").count(), 0);
      await release("Mow");

      // Closing the last result by keyboard keeps the focus in the results. The new chat page has rows of its own.
      await mark(below("Prune the hedge"));
      await mark(below("Water the roses"));
      await find("#chat-filter").selectOption("unread");
      const results = find("nav .results .row");
      assert.equal(await results.count(), 2);
      await results.first().locator("[data-action=close]").focus();
      await results.last().locator("[data-action=close]").focus();
      await page.keyboard.press("Enter");
      await results.nth(1).waitFor({ state: "detached" });
      assert.ok(await results.locator("[data-action=open]").evaluate((node) => node === document.activeElement));
      await open(results);
      // The chat that got the latest message comes first, so that closed the older one.
      await nav();
      await click("#shelf [data-action=closed]");
      await find("nav .row").filter({ hasText: "Prune the hedge" }).hover();
      await find("nav .row").filter({ hasText: "Prune the hedge" }).locator("[data-action=reopen]").click();
      await click("#shelf [data-action=closed]");
      await open(find("nav .row").filter({ hasText: "Prune the hedge" }));
      await hide();

      // The view follows the clock while the page stays open.
      await fresh();
      for (const [hour, period] of [[23, "Night"], [8, "Morning"], [18, "Evening"]]) {
        await page.evaluate((hour) => {
          Date.prototype.getHours = () => hour;
          document.dispatchEvent(new Event("visibilitychange"));
        }, hour);
        assert.equal(await find("#feed .backdrop canvas").getAttribute("data-period"), period);
      }
      await nav();

      // Computers open from one row. A live chat joins the same list.
      assert.equal(await find("nav [data-machine]").count(), 0);
      await openComputers(page);
      const connect = (machine) => find(`#shelf [data-remote=connect][data-machine="${machine.id}"]`);
      await fits("computers");
      await connect(remote.fedora).click();
      const shoreline = find(`nav [data-remote=open][data-machine="${remote.fedora.id}"][data-chat="chat-1"]`);
      await shoreline.waitFor();
      assert.equal(await find("#computer-list").count(), 0, "Choosing a computer closes the list");
      await openComputers(page);
      assert.equal(await connect(remote.fedora).count(), 0, "A connected computer moves to the list above");
      assert.equal(await find("#shelf .lights").getAttribute("aria-label"), "1 of 3 connected");
      remote.fedora.append("chat-1", "assistant", "The tide is out.");
      const source = remote.fedora.histories.get("chat-1");
      source.thread.latestVisibleMessage = source.messages.at(-1);
      remote.fedora.emit(source.thread);
      await is("Map the shoreline", "attention");
      await click("[data-remote=computers]");
      assert.equal(await find("#computer-list").count(), 0);
      await hide();
      await find(".home-chats button").filter({ hasText: "Map the shoreline" }).click();
      await find("#remote-feed").getByText("The tide is out.").waitFor();
      await nav();
      await is("Map the shoreline", "open");
      await click("nav [data-remote=home]");
      await nav();
      assert.equal(await top("Map the shoreline").count(), 0);
      assert.ok(await shoreline.isVisible());
      // Its computer says that a chat stopped, not why. Without a new message that needs a look too.
      source.thread.activityRunStatus = "running";
      remote.fedora.emit(source.thread);
      await is("Map the shoreline", "working");
      delete source.thread.activityRunStatus;
      remote.fedora.emit(source.thread);
      await is("Map the shoreline", "attention");
      // A chat that can't be loaded wasn't seen.
      remote.fedora.denyRead = 500;
      await open(top("Map the shoreline"));
      await find("#remote-chat [data-remote=reload]").waitFor();
      const away = async () => {
        await nav();
        await click("nav [data-remote=home]");
        await nav();
      };
      await away();
      await is("Map the shoreline", "attention");
      await open(top("Map the shoreline"));
      await find("#remote-feed").getByText("The tide is out.").waitFor();
      await away();
      assert.equal(await top("Map the shoreline").count(), 0);
      // Neither a mark nor its removal needs the chat to be opened.
      const listed = find("nav .remote-row").filter({ hasText: "Map the shoreline" });
      await mark(listed);
      await is("Map the shoreline", "attention");
      await mark(listed);
      assert.equal(await top("Map the shoreline").count(), 0);
      // Coming back to the window counts there too.
      const say = (text) => {
        remote.fedora.append("chat-1", "assistant", text);
        source.thread.latestVisibleMessage = source.messages.at(-1);
        remote.fedora.emit(source.thread);
      };
      await open(listed);
      await find("#remote-feed").getByText("The tide is out.").waitFor();
      await focus(false);
      say("The boats are in.");
      await is("Map the shoreline", "attention");
      await focus(true);
      await is("Map the shoreline", "open");
      await away();
      assert.equal(await top("Map the shoreline").count(), 0);
      say("High tide at nine.");
      await is("Map the shoreline", "attention");

      // A lost connection stays in the list with its reason.
      for (const socket of remote.fedora.sockets) socket.drop();
      await find("nav .connection-error").waitFor();
      await find(`nav [data-remote=connect][data-machine="${remote.fedora.id}"]`).waitFor();

      // One fails out of sight and one still works when Syl closes. Both wait at the top afterwards.
      const tasks = ["Fence the pond", "Dig a well", "Count the bees", "Paint the gate", "Sweep the path"];
      for (const task of tasks) {
        await hold(task.split(" ")[0]);
        await fresh();
        await send(task);
      }
      await fresh();
      await nav();
      assert.equal(await find("nav .now .row").count(), 5);
      await hide();
      assert.equal((await homeRows()).length, 4, "A new chat lists no more than four");
      await release("Fence");
      await is("Fence the pond", "attention");
      await is("Dig a well", "working");
      await restart();
      await nav();
      await is("Fence the pond", "attention");
      await is("Dig a well", "attention");
      assert.match(await top("Dig a well").innerText(), /Stopped/);
      assert.equal(await below("Fail on purpose").count(), 1);
      await open(top("Dig a well"));
      await nav();
      await open(top("Fence the pond"));
      await nav();
      await below("Dig a well").waitFor();
      for (const task of tasks.slice(1)) await release(task.split(" ")[0]);

      // The open chat fails behind another app and Syl restarts. Once it is on screen again it was seen, and still says why.
      await page.addInitScript(() => { if (sessionStorage.getItem("behind")) document.hasFocus = () => false; });
      for (const behind of ["", "yes"]) {
        await open(find("nav .row").filter({ hasText: "Prune the hedge" }));
        await hide();
        await hold("Fail");
        await send("Fail on purpose");
        await focus(false);
        await release("Fail");
        await is("Prune the hedge", "attention");
        const reason = await find("#compose .notice").innerText();
        assert.match(reason, /no complete answer/);
        await page.evaluate((behind) => sessionStorage.setItem("behind", behind), behind);
        await restart();
        if (behind) {
          await is("Prune the hedge", "attention");
          await focus(true);
        }
        await is("Prune the hedge", "open");
        assert.equal(await find("#compose .notice").innerText(), reason);
        await nav();
        assert.match(await top("Prune the hedge").innerText(), /Failed/);
        if (!behind) {
          // The user's own mark stays on the chat that is open again.
          await mark(top("Prune the hedge"));
          await restart();
          await is("Prune the hedge", "attention");
          await open(top("Prune the hedge"));
          await is("Prune the hedge", "open");
        }
        await open(below("Dig a well"));
        await nav();
        await below("Prune the hedge").waitFor();
      }
      // It is interrupted by closing Syl instead. Until the user is back that needs a look, however often Syl restarts.
      await open(below("Prune the hedge"));
      await hide();
      await hold("Prune");
      await send("Prune the hedge");
      let reason;
      for (const again of [false, true]) {
        await restart();
        await is("Prune the hedge", "attention");
        assert.match(await top("Prune the hedge").innerText(), /Stopped/);
        const notice = await find("#compose .notice").innerText();
        assert.match(notice, /interrupted/);
        if (again) assert.equal(notice, reason);
        reason = notice;
      }
      await release("Prune");
      await focus(true);
      await is("Prune the hedge", "open");
      await open(below("Dig a well"));
      await nav();
      await below("Prune the hedge").waitFor();
      await page.evaluate(() => sessionStorage.removeItem("behind"));

      // Behind the narrow sidebar it can't be seen either. It is once the sidebar closes or the window gets wide enough for both.
      if (compact) {
        const { height } = page.viewportSize();
        await open(below("Prune the hedge"));
        // A window that changes size moves the text. That isn't the user scrolling away from the newest message.
        assert.ok(await find("#feed").evaluate((feed) => {
          feed.scrollTop = feed.scrollHeight;
          Object.assign(feed.style, { flex: "none", height: "200px" });
          feed.dispatchEvent(new Event("scroll"));
          const left = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
          Object.assign(feed.style, { flex: "", height: "" });
          return left <= 60;
        }), "The chat no longer follows its newest message");
        for (const show of [hide, () => page.setViewportSize({ width: 1170, height })]) {
          await hide();
          await hold("Fail");
          await send("Fail on purpose");
          await nav();
          await release("Fail");
          await is("Prune the hedge", "attention");
          await show();
          await is("Prune the hedge", "open");
          await page.setViewportSize({ width, height });
        }
        // The user's own mark stays.
        await nav();
        await mark(top("Prune the hedge"));
        await hide();
        await is("Prune the hedge", "attention");
        await open(top("Prune the hedge"));
        await is("Prune the hedge", "open");
        await open(below("Dig a well"));
        await nav();
        await below("Prune the hedge").waitFor();
      }

      // During a search a computer that can't be reached says so where it was chosen.
      await find("#search").fill("tide");
      remote.fedora.blockShell = 500;
      await openComputers(page);
      await connect(remote.fedora).click();
      await find("#computer-list .connection-error").waitFor();
      assert.equal(await find("#search").inputValue(), "tide");
      delete remote.fedora.blockShell;
      await connect(remote.fedora).click();
      const connected = find(`#computer-list [data-remote=machines][data-machine="${remote.fedora.id}"]`);
      await connected.filter({ hasText: "Connected" }).waitFor();
      await find("#search").fill("nothing like this");
      await find("nav").getByText("No chats found").waitFor();
      assert.ok(await connected.isVisible());
      await connected.click();
      assert.equal(await find("#search").inputValue(), "");
      await shoreline.waitFor();
      // What was unseen there before the restart still is.
      await is("Map the shoreline", "attention");

      // A new chat there has the same page, and opens each chat where it runs.
      const draft = async () => {
        await nav();
        await click(`nav [data-remote=new][data-machine="${remote.fedora.id}"]`);
        await hide();
        await find("#remote-feed .backdrop canvas").waitFor();
      };
      await draft();
      assert.deepEqual((await homeRows()).map(([title]) => title).filter((title) => tasks.includes(title)).length, 3);
      await fits("remote");
      await find("#remote-chat [name=model]").waitFor();
      await find("#remote-feed .home-chats button").filter({ hasText: "Map the shoreline" }).click();
      await find("#remote-feed").getByText("High tide at nine.").waitFor();
      assert.match(await find("#remote-chat .host").innerText(), /Fedora/);
      await draft();
      await find("#remote-feed .home-chats button").filter({ hasText: "Count the bees" }).click();
      await find("#remote-chat").waitFor({ state: "detached" });
      assert.equal(await find("#compose textarea").inputValue(), "Count the bees");

      // Another computer behind the same name starts without them. They are still there if the first one returns.
      say("The wind turned.");
      await is("Map the shoreline", "attention");
      const { environment } = remote.fedora, original = environment.environmentId;
      const kept = { [JSON.stringify([remote.fedora.id, original, "chat-1"])]:
        { known: source.messages.slice(0, -1).map(({ id }) => id), unseen: [source.messages.at(-1).id], loaded: true } };
      assert.deepEqual((await snapshot()).elsewhere, kept);
      for (const environmentId of ["replacement", original]) {
        await restart();
        environment.environmentId = environmentId;
        await nav();
        await openComputers(page);
        await connect(remote.fedora).click();
        await shoreline.waitFor();
        assert.equal(await top("Map the shoreline").count(), environmentId === original ? 1 : 0);
        assert.deepEqual((await snapshot()).elsewhere, kept);
      }
      assert.deepEqual(remote.commands, []);
      console.log(width, "Working, finished and failed chats moved to the top once, stayed while open and went back after. A new chat listed them over the painted view. Quiet mode hid their names, also behind a filter. A connected computer’s chats joined them. Coming back to the window counted as seen, a restart kept what wasn’t, and a computer chosen during a search stayed in view. A new chat elsewhere had the same page.");
    });
    await elsewhere(width);
  } finally {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  }
}

// Opening, stopping and restarting in every order that leaves something unseen on another computer.
async function elsewhere(width) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), "syl-elsewhere-")));
  const remote = remoteFixture(), { fedora } = remote;
  const [shoreline, walk] = ["chat-1", "other"].map((id) => fedora.histories.get(id));
  const works = ({ thread }, running) => {
    if (running) thread.activityRunStatus = "running";
    else delete thread.activityRunStatus;
    fedora.emit(thread);
  };
  const say = ({ thread, messages }, text) => {
    fedora.append(thread.id, "assistant", text);
    thread.latestVisibleMessage = messages.at(-1);
    fedora.emit(thread);
  };
  const id = ({ thread }) => JSON.stringify([fedora.id, fedora.environment.environmentId, thread.id]);
  try {
    await headlessDesktop({ profile, width, choose: () => null, setup(bridge) {
      attachRemotes({ ...bridge, ...remote });
      attachAgents({ ...bridge, accounts: agentAccounts(profile) });
    } }, async ({ page, restart, snapshot }) => {
      const find = (selector) => page.locator(selector);
      const nav = async () => { if (!await find("aside").isVisible()) await find("main:visible [data-action=show]").click(); };
      const row = ({ thread }, place = "nav") => find(`${place} .remote-row`).filter({ hasText: thread.title });
      const is = (chat, state) => find(`nav .now .row[data-top=${state}]`).filter({ hasText: chat.thread.title }).waitFor({ state: "attached" });
      const quietNow = async (chat) => { await nav(); await row(chat, "nav .tree").waitFor(); assert.equal(await row(chat, "nav .now").count(), 0); };
      const connect = async () => {
        await nav();
        await openComputers(page);
        await find(`#shelf [data-remote=connect][data-machine="${fedora.id}"]`).click();
      };
      const connected = async () => { await connect(); await row(shoreline).waitFor(); };
      const open = async (chat) => { await nav(); await row(chat).locator("[data-remote=open]").click(); };
      const away = async () => { await nav(); await find("nav [data-remote=home]").click(); };
      const mark = async (chat) => {
        await nav();
        await row(chat).hover();
        await row(chat).locator("[data-action=chat-options]").click();
        await find("[data-flag=unread]").click();
      };
      const focus = (value) => page.evaluate((value) => {
        document.hasFocus = () => value;
        if (value) window.dispatchEvent(new Event("focus"));
      }, value);
      const text = () => find("#remote-feed").getByText("Take the coastal path.").waitFor();
      say(shoreline, "Take the coastal path.");
      await connected();

      // It stops while it opens. Once it has loaded the user has seen that, unless they marked it since.
      const opening = async (during) => {
        works(shoreline, true);
        await is(shoreline, "working");
        const read = Promise.withResolvers();
        fedora.delayRead = () => read.promise;
        await open(shoreline);
        await during();
        works(shoreline, false);
        await is(shoreline, "attention");
        delete fedora.delayRead;
        read.resolve();
        await text();
      };
      await opening(async () => {});
      await is(shoreline, "open");
      await away();
      await quietNow(shoreline);
      await opening(() => focus(false));
      await is(shoreline, "attention");
      await focus(true);
      await is(shoreline, "open");
      await away();
      await quietNow(shoreline);
      await opening(() => mark(shoreline));
      await away();
      await is(shoreline, "attention");
      await mark(shoreline);
      await quietNow(shoreline);

      // One is unread and still works. A reply brought back another that is closed on its computer.
      works(shoreline, true);
      say(shoreline, "The tide is out.");
      await is(shoreline, "attention");
      walk.thread.settledOverride = "settled";
      fedora.emit(walk.thread);
      await row(walk).waitFor({ state: "detached" });
      say(walk, "Bring a coat.");
      await is(walk, "attention");
      // The list named no message of the second one before this reply.
      const known = shoreline.messages.map(({ id }) => id), tide = known.at(-1), unseen = [walk.messages.at(-1).id];
      assert.deepEqual((await snapshot()).elsewhere,
        { [id(shoreline)]: { known: known.slice(0, -1), unseen: [tide], loaded: true, run: "unread" }, [id(walk)]: { unseen, surfaced: true } });
      await restart();
      await connected();
      await is(shoreline, "attention");
      await is(walk, "attention");
      assert.match(await row(walk, "nav .now").innerText(), /Closed on host/);
      await find("#chat-filter").selectOption("unread");
      assert.equal(await find("nav .results .remote-row").count(), 2);
      await find("#chat-filter").selectOption("");

      // Hide here and Mark read last as well. The end of a run that was marked read stays read.
      await row(walk).hover();
      await row(walk).locator("[data-remote=close]").click();
      await row(walk).waitFor({ state: "detached" });
      await mark(shoreline);
      await is(shoreline, "working");
      assert.deepEqual((await snapshot()).elsewhere, { [id(shoreline)]: { known, loaded: true, run: "read" } });
      await restart();
      await connected();
      await is(shoreline, "working");
      assert.equal(await row(walk).count(), 0);
      await restart();
      works(shoreline, false);
      await connected();
      await quietNow(shoreline);
      // Nobody has seen this one end.
      works(shoreline, true);
      await is(shoreline, "working");
      await restart();
      works(shoreline, false);
      await connected();
      await is(shoreline, "attention");
      await mark(shoreline);

      // A request or a reply that came while Syl was closed is new, whatever was read before. Its stop doesn't hide that.
      const ask = (request) => {
        shoreline.thread.pendingRuntimeRequest = request;
        fedora.emit(shoreline.thread);
      };
      for (const [news, answered] of [
        [() => ask({ id: "ask", kind: "command", createdAt: new Date().toISOString() }), () => ask(null)],
        [() => say(shoreline, "Rain by noon."), () => {}],
      ]) {
        for (const read of [true, false]) {
          works(shoreline, true);
          await is(shoreline, "working");
          if (read) {
            await mark(shoreline);
            await mark(shoreline);
          }
          await restart();
          news();
          await connected();
          await is(shoreline, "attention");
          await nav();
          const top = row(shoreline, "nav .now");
          await top.locator(".turn-status").waitFor();
          answered();
          works(shoreline, false);
          await top.locator(".turn-status").waitFor({ state: "detached" });
          await top.locator(".unread").waitFor();
          await mark(shoreline);
          await quietNow(shoreline);
        }
      }

      // A reply above the visible part stays unread through a restart, until it was on screen.
      say(shoreline, "Mind the third bridge.");
      say(shoreline, "Every step of the way\n".repeat(60));
      const bridge = find("#remote-feed").getByText("Mind the third bridge.");
      for (const again of [true, false]) {
        await open(shoreline);
        await bridge.waitFor({ state: "attached" });
        await away();
        await is(shoreline, "attention");
        if (!again) break;
        await restart();
        await connected();
      }
      await open(shoreline);
      await bridge.scrollIntoViewIfNeeded();
      await is(shoreline, "open");
      await away();
      await quietNow(shoreline);
      // Of three replies the user sees the last two. Syl restarts before they leave the chat, and only the first is left.
      say(shoreline, "Then a fourth bridge.");
      say(shoreline, "Past the mill\n".repeat(60));
      say(shoreline, "Along the wall\n".repeat(60));
      const [first, mill] = shoreline.messages.slice(-3), left = () => snapshot().then(({ elsewhere }) => elsewhere[id(shoreline)].unseen);
      await open(shoreline);
      await find("#remote-feed").getByText("Along the wall").waitFor();
      await page.waitForFunction((count) => JSON.parse(sessionStorage.getItem("syl:workspace")).elsewhere &&
        Object.values(JSON.parse(sessionStorage.getItem("syl:workspace")).elsewhere)[0].unseen.length === count, 2);
      assert.deepEqual(await left(), [first.id, mill.id]);
      await find("#remote-feed").getByText("Past the mill").evaluate((node) => node.scrollIntoView({ block: "end" }));
      await page.waitForFunction((count) => Object.values(JSON.parse(sessionStorage.getItem("syl:workspace")).elsewhere)[0].unseen.length === count, 1);
      assert.deepEqual(await left(), [first.id]);
      await restart();
      await connected();
      await is(shoreline, "attention");
      await open(shoreline);
      await find("#remote-feed").getByText("Then a fourth bridge.").evaluate((node) => node.scrollIntoView({ block: "start" }));
      await is(shoreline, "open");
      await away();
      await quietNow(shoreline);
      assert.deepEqual(remote.commands, [], "Nothing changed on its computer");

      if (width < 680) {
        // It stops behind another app. Back in Syl the narrow sidebar still covers it, until that closes.
        works(shoreline, true);
        await open(shoreline);
        await text();
        await nav();
        await is(shoreline, "working");
        await focus(false);
        works(shoreline, false);
        await is(shoreline, "attention");
        await focus(true);
        await is(shoreline, "attention");
        await find("aside [data-action=hide]").click();
        await is(shoreline, "open");
        await away();
        await quietNow(shoreline);
      }

      // Names stay hidden while a search and Quiet mode are on, also when something changes.
      say(shoreline, "The path is dry again.");
      await is(shoreline, "attention");
      await find("#search").fill("nothing like this");
      await find("[data-action=quiet]").click();
      works(walk, true);
      say(walk, "And a map.");
      await page.waitForFunction(() => document.querySelectorAll("#feed .home-chats button").length === 2);
      assert.doesNotMatch(await find("#app").innerText(), /shoreline|next walk/);
      for (const name of await find("#feed .home-chats button .clip:first-child").allInnerTexts()) assert.match(name, /^Chat \d+$/);
      await find("[data-action=quiet]").click();
      await find("#search").fill("");

      // Its conversation reconnects behind a search. Neither that nor the unsent reply is lost.
      await open(shoreline);
      await text();
      await find("#remote-chat textarea").fill("Take the ferry");
      for (const socket of fedora.sockets) socket.drop();
      await nav();
      await find("nav .connection-error").waitFor();
      await find("#search").fill("nothing like this");
      await connect();
      const place = find(`#computer-list [data-remote=machines][data-machine="${fedora.id}"]`);
      await place.waitFor();
      await find("#remote-chat .connection-error, #remote-chat [data-remote=reconnect]").waitFor({ state: "detached" });
      assert.equal(await find("#search").inputValue(), "nothing like this");
      assert.ok(await place.isVisible());
      assert.equal(await find("#remote-chat textarea").inputValue(), "Take the ferry");
      // Loading the open chat again leaves the search alone too.
      for (const socket of fedora.sockets) if (socket.stream === "thread") socket.drop();
      const reload = find("#remote-chat [data-remote=reload]");
      await reload.waitFor({ state: "attached" });
      if (await find("#app.drawer").count()) await find("aside [data-action=hide]").click();
      await reload.click();
      await reload.waitFor({ state: "detached" });
      assert.equal(await find("#search").inputValue(), "nothing like this");
      await nav();
      await place.click();
      await is(shoreline, "open");
      console.log(width, "On another computer, a stop while a chat opened counted as seen and a mark made meanwhile stayed. A restart kept unread, working and read runs apart, brought back a closed chat with a new reply and kept Hide here. What came while Syl was closed was new, and a reply out of view stayed unread. A reconnect left the search and the unsent reply alone.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
