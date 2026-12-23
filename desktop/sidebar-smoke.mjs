import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachHosting } from "./hosting.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

async function exercise(width) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), "syl-sidebar-")));
  const environment = process.env;
  try {
    const bin = await installEditFixture(profile);
    const project = join(profile, "Field notes");
    await mkdir(project);
    await writeFile(join(project, ".fixture"), bin);
    process.env = { HOME: profile, TMPDIR: profile, PATH: bin };
    for (const key of ["PLAYWRIGHT_BROWSERS_PATH", "SYL_SCREENSHOTS"])
      if (environment[key]) process.env[key] = environment[key];
    const fixture = remoteFixture();
    const { mac, fedora, commands } = fixture;
    fedora.machine.chats = [{ id: "chat-1", title: "Private saved title", project: "Field notes" }];
    const approvals = [];
    const view = {
      revision: 1, title: "Shared field log", project: "Field notes", agent: "Codex",
      messages: [{ role: "user", text: "Survey the area.\n".repeat(60) }],
    };
    const nextRead = Promise.withResolvers();
    let owner, invitation, readLink, quiet;
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        const hosting = attachHosting({
          ...bridge, accounts,
          listen: async (chat) => { owner = chat; return "https://test.invalid"; },
          copy: (link) => { invitation = link.split("#join=")[1]; },
        });
        bridge.saved = (data) => { quiet = data.quiet; hosting.saved(data); };
        attachAgents({
          ...bridge, accounts, hosting,
          approve(info, signal, text) {
            if (info.shared) return hosting.approve(info, signal, text);
            approvals.push(text);
            return false;
          },
        });
        attachRemotes({ ...bridge, ...fixture });
        bridge.ipcMain.handle("syl:linked", (_, action) => {
          if (action === "join") return { id: "chat-1", label: "Lab", view };
          if (action === "read") return new Promise((resolve) => {
            if (readLink) nextRead.resolve(resolve);
            readLink = resolve;
          });
          if (action === "leave") return {};
          throw new Error("Unexpected linked send");
        });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const compact = width < 680;
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const input = find("#compose textarea");
      const chat = (name) => find("nav .row").filter({ hasText: name });
      const nav = async () => {
        if (!await find("aside").isVisible()) await click("main:visible header [data-action=show]");
      };
      const hide = async () => {
        if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]");
      };
      const rowAction = async (row, action) => {
        if (!compact) await row.hover();
        await row.locator(action).click();
      };
      const menu = (row) => rowAction(row, "[data-action=chat-options]");
      const open = async (name) => { await nav(); await chat(name).locator("[data-action=open]").click(); };
      const fresh = () => click(compact ? "header [data-action=new]" : "#new");
      const submit = async (text) => { await input.fill(text); await input.press("Enter"); };
      const filter = (value) => find("#chat-filter").selectOption(value);
      const scrollUp = (feed, top = 70) => feed.evaluate((node, position) => {
        if (node.scrollHeight - node.clientHeight < 160) throw new Error("Expected a long transcript");
        return new Promise((resolve) => {
          node.addEventListener("scroll", () => resolve(), { once: true });
          node.scrollTop = position;
        });
      }, top);
      const esc = () => page.keyboard.press("Escape");
      const focused = (el) => el.evaluate((node) => node === document.activeElement);
      const titles = () => find("nav .row [data-action=open] .row-name .clip").allTextContents();
      const check = async (name) => {
        const overflow = await page.evaluate(() => [...document.querySelectorAll(
          "#app, aside, nav, .chat-filters, main, header, .row, .composer, dialog[open]",
        )].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.className || e.id || e.localName));
        assert.deepEqual(overflow, []);
        await capture("sidebar-" + name);
      };
      const first = "Find the footbridge";
      const second = "Summarize the trail survey";
      const alias = "Bridge notes";
      await submit(first);
      await find(".response").waitFor();
      await fresh();
      await submit(second);
      await find(".response").waitFor();
      const hold = join(bin, "hold");
      await writeFile(hold, "");
      await submit("Notes on the earlier crossing.\n".repeat(54));
      await find(".partial").filter({ hasText: "Reading the sample" }).waitFor();
      const localFeed = find("#feed");
      await scrollUp(localFeed);
      await rm(hold);
      await localFeed.locator(".response").nth(1).waitFor();
      assert.equal(await localFeed.evaluate((node) => node.scrollTop), 70);
      await nav();
      assert.equal(await chat(second).locator(".unread").count(), 1, "Offscreen local reply");
      await open(second);
      await nav();
      assert.equal(await chat(second).locator(".unread").count(), 0);
      assert.deepEqual(await titles(), [second, first]);
      if (!compact) {
        // The keyboard goes down and up the list. A new chat stays in the open project.
        const shown = async () => { const data = await snapshot(); return data.rows.find(({ chat }) => chat.id === data.selected).chat; };
        const key = process.platform === "darwin" ? "Meta" : "Control";
        await page.keyboard.press(key + "+Shift+BracketRight");
        assert.equal((await shown()).title, first);
        await page.keyboard.press(key + "+Shift+BracketLeft");
        assert.equal((await shown()).title, second);
        const { project } = await shown();
        await page.keyboard.press(key + "+n");
        assert.deepEqual([(await shown()).history, (await shown()).project], [[], project]);
        await open(second);
        const long = first + " on the northern loop before the spring survey begins";
        await menu(chat(first));
        await click("#chat-options [data-rename]");
        await find("#chat-options input").fill(long);
        await find("#chat-options input").press("Enter");
        await find("#chat-options").waitFor({ state: "detached" });
        const target = chat(long);
        const room = async () => target.evaluate((node) => {
          const edge = node.getBoundingClientRect().right;
          return { title: node.querySelector(".clip").clientWidth,
            actions: [...node.querySelectorAll(".row-action")].map((e) => getComputedStyle(e).opacity === "1" && e.getBoundingClientRect().right <= edge) };
        });
        const rest = async () => { await page.mouse.move(800, 300); await input.focus(); return room(); };
        const idle = await rest();
        assert.deepEqual(idle.actions, [false, false]);
        await target.locator("[data-action=open]").focus();
        const active = await room();
        console.log(width, "Long title width in pixels with actions hidden, then with the row focused:", idle.title, active.title);
        assert.deepEqual(active.actions, [true, true]);
        assert.ok(idle.title >= active.title + 20, "Hidden actions still take space from the title");
        for (const action of ["close", "chat-options"]) {
          await page.keyboard.press("Tab");
          assert.ok(await focused(target.locator(`[data-action=${action}]`)), action);
          assert.deepEqual(await room(), active);
        }
        await page.keyboard.press("Enter");
        await find("#chat-options").waitFor();
        await esc();
        await find("#chat-options").waitFor({ state: "detached" });
        assert.deepEqual(await rest(), idle);
        await target.locator("[data-action=open]").focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await target.waitFor({ state: "detached" });
        await click("[data-action=closed]");
        await target.locator("[data-action=reopen]").focus();
        await page.keyboard.press("Enter");
        await click("[data-action=closed]");
        await target.locator("[data-action=close]").waitFor({ state: "attached" });
        await open(second);
        assert.deepEqual(await rest(), idle);
        // Long titles get more room when the sidebar is made wider, also after a restart. A double click takes it back.
        const grip = find(".sidebar-grip"), wide = () => find("aside").evaluate((node) => node.offsetWidth);
        const before = await wide();
        const box = await grip.boundingBox();
        await page.mouse.move(box.x + 4, 300);
        await page.mouse.down();
        await page.mouse.move(before + 60, 300);
        await page.mouse.up();
        assert.equal(await wide(), before + 60);
        await restart();
        assert.equal(await wide(), before + 60);
        await grip.focus();
        await page.keyboard.press("ArrowLeft");
        assert.equal(await wide(), before + 36);
        await grip.dblclick({ position: { x: 4, y: 200 } });
        assert.equal(await wide(), before);
        assert.equal((await snapshot()).sidebarWidth, undefined);
        console.log(width, "The keyboard reached both row actions, opened the options, closed the chat and reopened it. The title got its width back each time.");
      }
      await menu(chat(first));
      await click("#chat-options [data-rename]");
      await find("#chat-options input").fill("   ");
      await click("#chat-options [data-save]");
      await find("#chat-options [role=alert]").filter({ hasText: "Enter a name" }).waitFor();
      await find("#chat-options input").fill(alias);
      await check("rename");
      await find("#chat-options input").press("Enter");
      await menu(chat(alias));
      await click("[data-flag=pinned]");
      await menu(chat(alias));
      await click("[data-flag=unread]");
      assert.deepEqual(await titles(), [alias, second]);
      await filter("pinned");
      await find("#search").fill("bridge notes");
      assert.deepEqual(await titles(), [alias]);
      await menu(chat(alias));
      await esc();
      await find("#chat-options").waitFor({ state: "detached" });
      assert.equal(await find("#search").inputValue(), "bridge notes");
      await esc();
      assert.equal(await find("#search").inputValue(), "");
      assert.equal(await find("#chat-filter").inputValue(), "pinned");
      await esc();
      assert.equal(await find("#chat-filter").inputValue(), "");
      assert.ok(await find("aside").isVisible());
      if (compact) {
        await esc();
        assert.ok(!await find("aside").isVisible());
      }
      await restart();
      await nav();
      await filter("unread");
      assert.deepEqual(await titles(), [alias]);
      await open(alias);
      await nav();
      await filter("unread");
      assert.deepEqual(await titles(), []);
      await filter("");
      await hide();
      await writeFile(hold, "");
      await submit("Check another crossing");
      await find(".partial").filter({ hasText: "Reading the sample" }).waitFor();
      await input.fill("Keep my bridge draft");
      await nav();
      await filter("running");
      assert.deepEqual(await titles(), [alias]);
      await rowAction(chat(alias), "[data-action=close]");
      await filter("");
      await open(second);
      await input.fill("Unrelated field notes");
      await input.evaluate((node) => node.setSelectionRange(5, 8));
      await rm(hold);
      await chat(alias).locator(".unread").waitFor({ state: "attached" });
      assert.ok(await focused(input));
      assert.deepEqual(await input.evaluate((node) => [node.value, node.selectionStart, node.selectionEnd]),
        ["Unrelated field notes", 5, 8]);
      const saved = await snapshot();
      assert.equal(saved.selected, "chat-2");
      // The chat that last got a message comes first.
      assert.deepEqual(saved.rows.map((row) => row.chat.id), ["chat-1", "chat-2"]);
      const prior = saved.rows[0];
      assert.equal(prior.settled, false);
      assert.equal(prior.chat.machineId, "local");
      assert.equal(prior.chat.history.length, 4);
      assert.equal(prior.draft, "Keep my bridge draft");
      await nav();
      await check("incoming");
      await menu(chat(alias));
      await click("[data-flag=pinned]");
      assert.equal(await chat(alias).locator(".pinned").count(), 0);
      assert.deepEqual(await titles(), [alias, second], "An unread reply keeps its chat at the top");
      await menu(chat(alias));
      await click("#chat-options [data-rename]");
      await click("#chat-options [data-reset]");
      await open(first);
      assert.equal(await input.inputValue(), prior.draft);
      await input.fill("");
      await nav();
      await click("[data-action=quiet]");
      await hide();
      await restart();
      await nav();
      assert.equal(await find("[data-action=quiet]").getAttribute("aria-pressed"), "true");
      assert.doesNotMatch(await find("aside").innerHTML(), /footbridge|trail survey|Unrelated field notes/i);
      assert.match(await find("main header h1").textContent(), /^Chat [0-9]+$/);
      await find("#search").fill("Field notes");
      await click("[data-action=search-saved]");
      await find("#saved-search .remote-list button").waitFor();
      assert.doesNotMatch(await find("#saved-search").innerHTML(), /Private saved title/);
      await esc();
      await find("#saved-search").waitFor({ state: "detached" });
      assert.equal(await find("#search").inputValue(), "Field notes");
      await esc();
      await hide();
      await click("header [data-action=attach]");
      await click("#project-picker [data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      assert.match(await find("[data-action=mode]").innerText(), /Auto/);
      await writeFile(join(bin, "hold"), "");
      await submit("Check crossing options");
      await find(".working").waitFor();
      await submit("Private queued instruction");
      await find(".queue-edit").waitFor();
      assert.doesNotMatch(await find(".outbox").innerHTML(), /Private queued instruction/);
      await click("[data-action=queue-remove]");
      await nav();
      await filter("running");
      assert.equal((await titles()).length, 1);
      for (const waiting of ["approval", "waiting"]) {
        await filter(waiting);
        assert.equal((await titles()).length, 0, "An Auto edit in quiet mode waited for " + waiting);
      }
      assert.equal(await find("dialog[open]").count(), 0);
      assert.doesNotMatch(await find("nav").innerText(), /syl-sidebar-/);
      await filter("running");
      await check("auto-working");
      await filter("");
      await hide();
      await rm(join(bin, "hold"));
      await find(".response").filter({ hasText: "Updated sample.txt" }).waitFor();
      assert.deepEqual(approvals, []);
      await input.fill("Unsent field log");
      console.log(width, "Local rename, pin, unread, filters, restart, Esc, preserved draft and caret, and an Auto edit without approval in quiet mode passed.");

      await nav();
      await openComputers(page);
      await click('#shelf [data-remote=links]');
      await click("#chat-links [data-invite]");
      await find(".link-result").filter({ hasText: "Copied" }).waitFor();
      await click("#chat-links [data-close]");
      await hide();
      const guest = await owner.request("join", invitation, { accessLevels: true });
      await input.focus();
      const text = "Private change from another device";
      await owner.request("reply", guest.token, { version: guest.view.revision, id: randomUUID(), text });
      await find("#review-linked:not([hidden])").waitFor({ state: "attached" });
      assert.equal(await find("dialog[open]").count(), 0);
      assert.ok(await focused(input));
      assert.equal(await input.inputValue(), "Unsent field log");
      assert.doesNotMatch(await find("body").innerText(), /Private change from another device/);
      await nav();
      await check("linked-request");
      await click("#review-linked");
      assert.equal(await find("#linked-approval pre").textContent(), text);
      await esc();
      await find("#linked-approval").waitFor({ state: "detached" });
      await find(".notice").filter({ hasText: "declined" }).waitFor({ state: "attached" });
      assert.equal(await input.inputValue(), "Unsent field log");
      await owner.request("leave", guest.token, {});
      await find("#app:not(.sharing)").waitFor();
      await click("[data-action=quiet]");
      assert.deepEqual(await titles(), [first, second]);

      const on = (host, action, id = "chat-1") => find(`aside [data-machine="${host.id}"][data-remote="${action}"]` +
        (["open", "close", "reopen"].includes(action) ? `[data-chat="${id}"]` : ""));
      const remote = (host) => on(host, "open").locator("..");
      for (const host of [fedora, mac]) {
        await openComputers(page);
        await on(host, "connect").click();
        await on(host, "open").waitFor();
      }
      const source = fedora.histories.get("chat-1");
      await on(mac, "open").focus();
      source.thread.title = "New label on Fedora";
      fedora.emit(source.thread);
      await remote(fedora).filter({ hasText: source.thread.title }).waitFor();
      assert.ok(await focused(on(mac, "open")));
      await menu(remote(mac));
      await click("#chat-options [data-rename]");
      const rename = find("#chat-options input");
      await rename.fill("Keep editing");
      source.thread.title = "Another label on Fedora";
      fedora.emit(source.thread);
      await remote(fedora).filter({ hasText: source.thread.title }).waitFor({ state: "attached" });
      assert.ok(await focused(rename));
      assert.equal(await rename.inputValue(), "Keep editing");
      await esc();
      await find("#chat-options").waitFor({ state: "detached" });
      assert.ok(await focused(remote(mac).locator("[data-action=chat-options]")));
      const unread = remote(fedora).locator(".unread");
      const mark = async (action) => {
        await menu(remote(fedora));
        await page.getByRole("button", { name: "Mark " + action, exact: true }).click();
      };
      const incoming = (text) => {
        fedora.append("chat-1", "assistant", text);
        source.thread.latestVisibleMessage = source.messages.at(-1);
        fedora.emit(source.thread);
      };
      await menu(remote(fedora));
      incoming("Arrived while choosing a chat option");
      await unread.waitFor({ state: "attached" });
      await page.getByRole("button", { name: "Mark unread", exact: true }).click();
      assert.equal(await unread.count(), 1, "Mark unread must keep the new dot");
      await mark("read");

      const manager = find("#connections");
      const toggle = manager.locator('[data-host="' + fedora.id + '"] [data-connect]');
      const reconnectBehindManager = async (offline) => {
        await openComputers(page);
        await click("#shelf [data-remote=connections]");
        await manager.getByText(/Gateway reachable/).waitFor();
        await toggle.click();
        await toggle.filter({ hasText: "Reconnect" }).waitFor();
        offline?.();
        await toggle.click();
        await toggle.filter({ hasText: "Disconnect" }).waitFor();
        await find("#remote-feed article").waitFor({ state: "attached" });
      };
      for (const mode of ["failure", "success", "activity"]) {
        const read = Promise.withResolvers();
        fedora.delayRead = async () => {
          await read.promise;
          if (mode === "failure") throw new Error("Delayed read failed");
        };
        await on(fedora, "open").click();
        await nav();
        if (mode === "activity") {
          source.thread.title = "New while opening";
          source.thread.activityRunStatus = "waiting";
          source.runs.push({ threadId: "chat-1", id: "waiting-run", status: "waiting" });
          incoming("Arrived during a delayed open");
          await remote(fedora).filter({ hasText: source.thread.title }).waitFor();
          assert.equal(await unread.count(), 1, "The announcement is pending while the read is delayed");
        } else {
          if (mode === "success") await mark("read");
          await mark("unread");
        }
        read.resolve();
        const result = mode === "failure" ? "#remote-chat [data-remote=reload]" : "#remote-feed article";
        await find(result).waitFor({ state: "attached" });
        const visibleDelivery = mode === "activity" && !compact;
        if (mode === "activity") {
          await find("#remote-feed").filter({ hasText: "Arrived during a delayed open" }).waitFor({ state: "attached" });
          assert.equal(await page.evaluate(() => document.hasFocus() && !document.querySelector(".drawer, dialog[open]")), visibleDelivery);
        }
        assert.equal(await unread.count(), visibleDelivery ? 0 : 1, "Newer marks and unseen activity after delayed " + mode);
        if (mode === "failure") {
          delete fedora.delayRead;
          await mark("read");
          await rowAction(remote(fedora), "[data-remote=close]");
          await on(fedora, "open").waitFor({ state: "detached" });
          await reconnectBehindManager();
          await manager.locator("[data-close]").click();
          await nav();
          assert.equal(await remote(fedora).count(), 0, "Loading old history must not resurface a closed chat");
          await find("#search").fill(source.thread.title);
          await on(fedora, "reopen").waitFor();
          assert.equal(await unread.count(), 0, "Old history on first successful load remains read");
          await rowAction(remote(fedora), "[data-remote=reopen]");
          await on(fedora, "close").waitFor();
          await find("#search").fill("");
          await mark("unread");
        }
      }
      delete fedora.delayRead;
      await on(fedora, "open").click();
      await find("#remote-feed article").waitFor();
      await nav();
      assert.equal(await unread.count(), 0, "Opening successfully clears the earlier unread dot");
      console.log(width, "Mark unread kept an incoming message and survived delayed reads, including failure.");
      assert.equal(await find("#remote-feed [role=status]").textContent(), "Waiting for input on Fedora");
      assert.deepEqual(await remote(fedora).locator(".turn-status").allTextContents(), ["Waiting for input"]);
      await filter("waiting");
      assert.equal(await find("nav .row").count(), 1);
      assert.equal(await on(fedora, "open").count(), 1);
      await check("waiting");
      await filter("approval");
      assert.equal(await find("nav .row").count(), 0);
      await filter("");
      delete source.thread.activityRunStatus;
      source.runs.length = 0;
      fedora.emit(source.thread);

      await menu(remote(mac));
      source.thread.latestVisibleMessage = source.messages[0];
      source.thread.title = "Late update for previous message";
      fedora.emit(source.thread);
      await remote(fedora).filter({ hasText: source.thread.title }).waitFor();
      assert.equal(await unread.count(), 0, "A delayed catalog entry from the opened history is already read");
      await esc();

      const feed = find("#remote-feed");
      for (const mode of ["dialog", "switch", "scrolled", "visible", "thread", "explicit"]) {
        const id = randomUUID();
        const text = "Delivery order " + mode;
        const deliver = async () => {
          fedora.append("chat-1", "assistant", text, id);
          await feed.filter({ hasText: text }).waitFor({ state: "attached" });
        };
        const announce = async () => {
          source.thread.latestVisibleMessage = { id, role: "assistant" };
          source.thread.title = "New reply " + mode;
          fedora.emit(source.thread);
          await remote(fedora).filter({ hasText: source.thread.title }).waitFor({ state: "attached" });
        };
        await hide();
        if (mode === "scrolled") {
          fedora.append("chat-1", "assistant", "Earlier survey notes\n".repeat(40));
          await feed.filter({ hasText: "Earlier survey notes" }).waitFor();
          await scrollUp(feed);
        }
        if (mode === "thread") await deliver();
        else await announce();
        if (mode === "visible" || mode === "scrolled") {
          assert.equal(await unread.count(), 1, "The announcement is pending before delivery");
          await deliver();
          const { y, height } = await feed.boundingBox();
          const reply = await feed.locator(".response .markdown").last().boundingBox();
          if (mode === "scrolled") {
            assert.equal(await feed.evaluate((node) => node.scrollTop), 70);
            assert.ok(reply.y >= y + height, "The new reply is below the feed");
          } else assert.ok(reply.y >= y && reply.y + reply.height <= y + height, "The latest reply is in view");
        } else {
          await nav();
          if (mode === "switch") {
            await on(mac, "open").click();
            await find("#remote-feed article").waitFor();
            fedora.append("chat-1", "assistant", text, id);
            await nav();
          } else {
            if (mode === "explicit") await mark("read");
            await menu(remote(mac));
            if (mode === "thread") await announce();
            else await deliver();
            await esc();
          }
        }
        assert.equal(await unread.count(), ["dialog", "switch", "scrolled"].includes(mode) ? 1 : 0,
          "Only a visible transcript or explicit action reads the reply: " + mode);
        await nav();
        await on(fedora, "open").click();
        await feed.filter({ hasText: text }).waitFor();
        await nav();
        assert.equal(await unread.count(), 0);
      }
      console.log(width, "Visible and offscreen messages, dialogs, explicit reads and switching computers respected delivery order.");

      const socket = (stream) => [...fedora.sockets].find((s) => s.stream === stream &&
        (stream === "shell" || s.threadId === "chat-1"));
      const revisions = (...texts) => {
        const id = randomUUID();
        const updates = texts.map((text) => ({
          sequence: ++fedora.shell.snapshotSequence,
          payload: { id, threadId: "chat-1", role: "assistant", createdBy: "assistant", text },
        }));
        source.messages.push(updates.at(-1).payload);
        return updates;
      };
      const transcript = async (...updates) => {
        socket("thread").chunk(...updates.map(({ sequence, payload }) => ({
          kind: "event", sequence, event: { threadId: payload.threadId, type: "message.updated", payload },
        })));
        await feed.getByText(updates.at(-1).payload.text, { exact: true }).waitFor({ state: "attached" });
        return unread.count();
      };
      const announceRevision = (...updates) => {
        socket("shell").chunk(...updates.map(({ sequence, payload }) => {
          const { thread } = fedora.histories.get(payload.threadId);
          thread.latestVisibleMessage = payload;
          thread.title = "Trail progress " + sequence;
          return { kind: "thread.updated", location: "active", sequence, thread: { ...thread } };
        }));
      };

      await hide();
      const [initial, delayed, complete] = revisions("West", "West tr", "West trail");
      assert.equal(await transcript(initial), 0);
      announceRevision(complete);
      await unread.waitFor({ state: "attached" });
      const pending = [await unread.count(), await transcript(delayed)];
      await nav();
      await menu(remote(mac));
      pending.push(await transcript(complete));
      await esc();
      console.log(width, "Unread after announcement, older visible text and hidden final text", pending);
      assert.deepEqual(pending, [1, 1, 1]);
      await mark("read");

      await hide();
      const [visible] = revisions("Trail marker");
      announceRevision(visible);
      await unread.waitFor({ state: "attached" });
      assert.equal(await transcript(visible), 0, "A matching visible delivery clears the announcement");

      const checkVisible = async (reply) => {
        const clip = await feed.boundingBox();
        const box = await reply.boundingBox();
        assert.ok(box.y >= clip.y && box.y + box.height <= clip.y + clip.height, "The reply is in view");
      };
      const [inSnapshot] = revisions("Marker from the full catalog");
      const run = { id: "next-run", threadId: "chat-1", status: "running" };
      source.thread.latestVisibleMessage = inSnapshot.payload;
      source.thread.activityRunStatus = run.status;
      source.runs.push(run);
      const runSequence = ++fedora.shell.snapshotSequence;
      socket("shell").chunk({ kind: "snapshot", snapshot: fedora.shell });
      await remote(fedora).filter({ hasText: "Working" }).waitFor({ state: "attached" });
      assert.equal(await unread.count(), 1, "The full catalog announced a reply before delivery");
      const delivered = await transcript(inSnapshot);
      const marker = feed.getByText(inSnapshot.payload.text, { exact: true });
      await checkVisible(marker);
      socket("thread").chunk({ kind: "event", sequence: runSequence,
        event: { threadId: run.threadId, type: "run.created", payload: run } });
      await feed.getByText("Working…", { exact: true }).waitFor();
      const afterRun = await unread.count();
      delete source.thread.activityRunStatus;
      source.runs.length = 0;
      fedora.emit(source.thread);
      await nav();
      await on(fedora, "open").click();
      await marker.waitFor();
      const snapshotDots = [delivered, afterRun, await unread.count()];
      console.log(width, "Unread after visible snapshot text, later run event and reopening", snapshotDots);
      assert.deepEqual(snapshotDots, [0, 0, 0],
        "Matching visible text clears the full catalog announcement before the newer run event");

      const batch = revisions("East", "East trail");
      const seen = [await transcript(...batch)];
      for (const update of batch) {
        announceRevision(update);
        await remote(fedora).filter({ hasText: source.thread.title }).waitFor({ state: "attached" });
        seen.push(await unread.count());
      }
      await nav();
      await on(fedora, "open").click();
      await feed.getByText("East trail", { exact: true }).waitFor();
      seen.push(await unread.count());
      console.log(width, "Unread after visible batch, late catalog revisions and reopening", seen);
      assert.deepEqual(seen, [0, 0, 0, 0]);

      const deferRead = async (button, hidden) => {
        const started = Promise.withResolvers();
        const read = Promise.withResolvers();
        fedora.delayRead = () => { started.resolve(); return read.promise; };
        await button.click();
        await started.promise;
        if (hidden) {
          await nav();
          await menu(remote(mac));
          await click("#chat-options [data-rename]");
          await rename.fill("Keep editing on Mac");
        }
        return () => { read.resolve(); delete fedora.delayRead; };
      };

      const earlierReply = source.messages[1];
      const editDots = [];
      for (const mode of ["below", "in view", "reopen", "reopen thread first"]) {
        const reopen = mode.startsWith("reopen");
        if (reopen) await nav();
        const release = reopen && await deferRead(on(fedora, "open"), false);
        const text = "Revised earlier route " + mode;
        earlierReply.text = text;
        const edit = { sequence: ++fedora.shell.snapshotSequence, payload: earlierReply };
        const showChats = find("#remote-chat [data-action=show]");
        if (compact && mode === "below") await showChats.focus();
        const announce = async () => {
          source.thread.latestVisibleMessage = earlierReply;
          source.thread.title = "Changed route " + mode;
          fedora.shell.snapshotSequence++;
          socket("shell").chunk({ kind: "snapshot", snapshot: fedora.shell });
          await find("#remote-chat h1").filter({ hasText: source.thread.title }).waitFor();
        };
        if (mode !== "reopen thread first") {
          await announce();
          assert.equal(await unread.count(), 1, "A snapshot alone cannot mark the edit read");
          if (compact && mode === "below") assert.ok(await focused(showChats), "Keep the sidebar button focused");
        }
        const row = feed.getByText(text, { exact: true });
        if (reopen) release();
        else await transcript(edit);
        await row.waitFor({ state: "attached" });
        if (mode === "reopen thread first") await announce();
        editDots.push(await unread.count());
        if (mode !== "in view") {
          const box = await row.boundingBox();
          const clip = await feed.boundingBox();
          assert.ok(box.y + box.height < clip.y, "The edit is above the viewport");
          assert.equal(await unread.count(), 1, "An offscreen edit must stay unread");
          if (mode === "below") {
            await scrollUp(feed, await feed.evaluate((node) => node.scrollTop) + box.y + box.height - clip.y - 2);
            const edge = await row.boundingBox();
            assert.ok(edge.y < clip.y && edge.y + edge.height > clip.y);
            assert.equal(await unread.count(), 1, "A clipped sliver is not enough to read the edit");
          }
          await scrollUp(feed);
        }
        await checkVisible(row);
        assert.equal(await feed.evaluate((node) => node.scrollTop), 70);
        assert.equal(await unread.count(), 0, "The matching reply is now visible above the latest message");
      }
      console.log(width, "Earlier reply dots at bottom, at top and after both reopen orders", editDots);
      assert.deepEqual(editDots, [1, 0, 1, 1]);

      const revealReply = async (row) => {
        await row.evaluate((node) => new Promise((done) => {
          node.closest("#remote-feed").addEventListener("scroll", () => done(), { once: true });
          node.scrollIntoView({ block: "center" });
        }));
        await checkVisible(row);
        assert.equal(await unread.count(), 0, "The earlier reply has been seen");
      };
      for (const reopen of [false, true]) for (const catalogFirst of [true, false]) {
        await nav();
        const release = await deferRead(on(fedora, "open"), false);
        if (!reopen) {
          release();
          await feed.locator("article").waitFor();
        }
        const title = "Batch " + (reopen ? "on reopen" : "while open") + (catalogFirst ? " list first" : " text first");
        // Markdown splits this reply into several paragraphs. Read state follows messages.
        const [notes] = revisions("Survey notes\n\nTide table\n\nWind log");
        const [first] = revisions("Earlier reply in " + title);
        const [latest] = revisions("Later notes\n".repeat(60) + title);
        const announce = async () => {
          source.thread.title = title;
          source.thread.latestVisibleMessage = latest.payload;
          socket("shell").chunk({ kind: "snapshot", snapshot: fedora.shell });
          await find("#remote-chat h1").filter({ hasText: title }).waitFor();
        };
        if (catalogFirst) await announce();
        if (reopen) release();
        else await transcript(notes, first, latest);
        const row = feed.getByText(first.payload.text, { exact: true });
        await row.waitFor({ state: "attached" });
        if (!catalogFirst) await announce();
        const box = await row.boundingBox();
        assert.ok(box.y + box.height < (await feed.boundingBox()).y);
        assert.equal(await unread.count(), 1, "The first reply must stay unread in " + title);
        await revealReply(row);
      }
      console.log(width, "A list with only the last reply kept the first reply unread until scrolled into view.");

      const draftBox = find("#remote-chat textarea");
      const priorReply = source.messages.at(-2);
      const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      for (const reason of ["draft", "window"]) {
        const current = feed.getByText(priorReply.text, { exact: true });
        const position = await current.evaluate((row) => {
          const node = row.closest("#remote-feed");
          return node.scrollTop + row.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom + 18;
        });
        if (Math.abs(position - await feed.evaluate((node) => node.scrollTop)) > 1) await scrollUp(feed, position);
        if (reason === "draft") await draftBox.fill("Line in a long draft.\n".repeat(20));
        else await page.setViewportSize({ width, height: 430 });
        await frames();
        const top = await feed.evaluate((node) => node.scrollTop);
        priorReply.text = "Revised near the bottom of the " + reason;
        const dots = await transcript({ sequence: ++fedora.shell.snapshotSequence, payload: priorReply });
        const row = feed.getByText(priorReply.text, { exact: true });
        const clip = await feed.boundingBox();
        assert.ok((await row.boundingBox()).y > clip.y + clip.height);
        assert.equal(dots, 1);
        if (reason === "draft") await draftBox.fill("");
        else await page.setViewportSize({ width, height: 820 });
        await frames();
        await checkVisible(row);
        assert.equal(await feed.evaluate((node) => node.scrollTop), top);
        assert.equal(await unread.count(), 0, "A " + reason + " resize revealed the edit without scrolling");
      }
      console.log(width, "Clearing a draft and enlarging the window revealed the edited reply without scrolling.");

      await nav();
      await on(fedora, "open").click();
      await feed.locator("article").waitFor();
      const [empty] = revisions("");
      const [tail] = revisions("Later directions\n".repeat(60) + "End of directions");
      assert.equal(await transcript(empty, tail), 0, "A blank row has no text to read");
      empty.payload.text = "First text above the directions";
      const firstDots = await transcript({ sequence: ++fedora.shell.snapshotSequence, payload: empty.payload });
      const filled = feed.getByText(empty.payload.text, { exact: true });
      const filledBox = await filled.boundingBox();
      assert.ok(filledBox.y + filledBox.height < (await feed.boundingBox()).y);
      assert.equal(firstDots, 1, "First text in a known blank reply is new even above a later reply");
      await check("first-text");
      await revealReply(filled);
      await check("first-text-read");
      console.log(width, "The first text in an earlier blank reply stayed unread until it came into view.");

      const slowRead = async ({ thread, messages }, change, { hidden = true, retry, first = "thread" }) => {
        const button = on(fedora, "open", thread.id);
        const dots = button.locator(".unread");
        await nav();
        if (retry) {
          fedora.denyRead = 503;
          await button.click();
        }
        const release = await deferRead(retry ? find("#remote-chat [data-remote=reload]") : button, hidden);
        const text = (hidden ? "Hidden " : "Visible ") + change + " while opening Fedora";
        if (change === "reply") fedora.append(thread.id, "assistant", text);
        if (change === "edit") {
          messages.at(-1).text = text;
          fedora.shell.snapshotSequence++;
        }
        const payload = messages.at(-1);
        const announce = async () => {
          if (change === "unchanged") fedora.shell.snapshotSequence++;
          announceRevision({ sequence: fedora.shell.snapshotSequence, payload });
          await button.filter({ hasText: thread.title }).waitFor({ state: "attached" });
        };
        const last = feed.getByText(payload.text, { exact: true });
        const deliver = async () => {
          release();
          await last.waitFor({ state: "attached" });
        };
        const [initial, echo] = first === "catalog" ? [announce, deliver] : [deliver, announce];
        await initial();
        const before = await dots.count();
        await echo();
        const result = [before, await dots.count()];
        if (hidden) {
          assert.ok(await focused(rename));
          assert.equal(await rename.inputValue(), "Keep editing on Mac");
          await esc();
          await button.click();
          await last.waitFor();
          assert.equal(await dots.count(), 0, "Reading the reopened chat clears its dot");
        } else await checkVisible(last);
        return result;
      };

      const retried = [];
      for (const [change, first] of [
        ["unchanged", "thread"], ["reply", "thread"], ["edit", "thread"], ["reply", "catalog"], ["edit", "catalog"],
      ]) {
        const id = randomUUID();
        const thread = fedora.add(id, "Retry " + change + " " + first, "work");
        fedora.append(id, "user", "Older notes");
        fedora.append(id, "assistant", "Original reply");
        const history = fedora.histories.get(id);
        thread.latestVisibleMessage = history.messages.at(-1);
        fedora.emit(thread);
        retried.push(await slowRead(history, change, { retry: true, first }));
        fedora.emit(thread, true);
        fedora.shell.threads = fedora.shell.threads.filter((row) => row !== thread);
      }
      console.log(width, "Unread on first successful retry with history, then replies and edits in both orders", retried);
      assert.deepEqual(retried, [[0, 0], [1, 1], [1, 1], [1, 1], [1, 1]]);

      const reopened = [];
      for (const [change, hidden] of [
        ["unchanged", true], ["reply", true], ["edit", true], ["reply", false], ["edit", false],
      ]) {
        await nav();
        await on(mac, "open").click();
        await feed.getByText(/MacBook has the latest route/).waitFor();
        reopened.push(await slowRead(source, change, { hidden }));
      }
      console.log(width, "Unread before and after late catalog updates on slow reopen", reopened);
      assert.deepEqual(reopened, [[0, 0], [1, 1], [1, 1], [0, 0], [0, 0]]);

      const streaming = [];
      for (const start of ["", "Partial", "Some text"]) {
        await hide();
        const id = randomUUID();
        const replies = find("#remote-feed .response .markdown");
        const previousCount = await replies.count();
        fedora.append("chat-1", "assistant", start, id);
        await replies.nth(previousCount).waitFor({ state: "attached" });
        await nav();
        await menu(remote(mac));
        await click("#chat-options [data-rename]");
        await rename.fill("Keep editing");
        const text = start === "Some text" ? "More text" : (start || "Full") + " text behind a dialog";
        const payload = source.messages.find((m) => m.id === id);
        payload.text = text;
        streaming.push(await transcript({ sequence: ++fedora.shell.snapshotSequence, payload }));
        assert.ok(await focused(rename));
        await esc();
        if (await unread.count()) await mark("read");
      }
      await menu(remote(mac));
      const announced = randomUUID();
      source.thread.latestVisibleMessage = { id: announced, role: "assistant" };
      source.thread.title = "Announced behind a dialog";
      fedora.emit(source.thread);
      await unread.waitFor({ state: "attached" });
      await esc();
      await hide();
      const visibleText = "Delivered after closing the dialog";
      fedora.append("chat-1", "assistant", visibleText, announced);
      await find("#remote-feed").filter({ hasText: visibleText }).waitFor();
      await nav();
      streaming.push(await unread.count());
      console.log(width, "Unread dots after empty, partial, edited and visible delivery", streaming);
      assert.deepEqual(streaming, [1, 1, 1, 0]);
      await check("streaming");

      const remoteDraft = find("#remote-chat textarea");
      await hide();
      await remoteDraft.fill("Keep through reconnection");
      await nav();
      for (const activity of ["manual", "offline", "both"]) {
        if (activity !== "offline") await mark("unread");
        await reconnectBehindManager(() => {
          if (activity !== "manual") incoming("Message while offline " + activity);
        });
        if (activity !== "manual")
          await find("#remote-feed").filter({ hasText: "Message while offline " + activity }).waitFor({ state: "attached" });
        assert.equal(await unread.count(), 1, "Keep unread on automatic restoration: " + activity);
        assert.equal(await remoteDraft.inputValue(), "Keep through reconnection");
        await manager.locator("[data-close]").click();
        await nav();
        await on(fedora, "open").click();
        await find("#remote-feed article").waitFor();
        await nav();
        assert.equal(await unread.count(), 0, "Only an explicit open clears the mark");
      }
      await hide();
      await remoteDraft.fill("");
      await nav();
      console.log(width, "Reconnecting behind Manage preserved manual unread, offline messages and the draft.");

      await menu(remote(fedora));
      await click("#chat-options [data-rename]");
      await find("#chat-options input").fill("Fedora route");
      await click("#chat-options [data-save]");
      await menu(remote(fedora));
      await click("[data-flag=pinned]");
      await filter("pinned");
      assert.equal(await find("nav .row").count(), 1);
      assert.match(await remote(fedora).innerText(), /Fedora route/);
      assert.deepEqual(commands.map(({ machine, payload }) => [machine, payload.type]),
        [[fedora.id, "thread.settle"], [fedora.id, "thread.unsettle"]]);
      await filter("");
      await hide();
      fedora.append("chat-1", "assistant", "North");
      const partial = source.messages.at(-1);
      await feed.filter({ hasText: partial.text }).waitFor();
      await nav();
      assert.equal(await unread.count(), 0);
      await rowAction(remote(fedora), "[data-remote=close]");
      await on(fedora, "open").waitFor({ state: "detached" });
      const priorCommands = commands.length;
      await on(mac, "open").click();
      await feed.filter({ hasText: "MacBook has the latest route" }).waitFor();
      await nav();
      source.thread.latestVisibleMessage = partial;
      const search = find("#search");
      const markAndHide = async () => {
        await mark("read");
        assert.equal(await unread.count(), 0);
        await rowAction(remote(fedora), '[title="Hide here"]');
        assert.equal(await remote(fedora).count(), 0);
      };
      for (const [text, status, label] of [
        ["North trail", "running", "Working"],
        ["South trail", "waiting", "Waiting for input"],
      ]) {
        await search.fill("Fedora route");
        source.thread.status = status;
        fedora.emit(source.thread);
        await remote(fedora).filter({ hasText: label }).waitFor();
        assert.equal(await on(fedora, "reopen").count(), 1);
        assert.equal(await unread.count(), 0, "An identical catalog echo stays read");
        await search.fill("");
        assert.equal(await remote(fedora).count(), 0, "An identical catalog echo stays hidden");

        partial.text = text;
        fedora.emit(source.thread);
        await unread.waitFor();
        assert.equal(await on(mac, "open").getAttribute("aria-current"), "true");
        await markAndHide();
      }
      await search.fill("Fedora route");
      await on(fedora, "open").click();
      await feed.filter({ hasText: partial.text }).waitFor();
      await nav();
      assert.equal(await search.inputValue(), "Fedora route", "The results stay to open the next one");
      await search.fill("");
      assert.equal(await remote(fedora).count(), 0);
      assert.equal(commands.length, priorCommands);
      console.log(width, "Closed Fedora chat stayed hidden on echoes and resurfaced unread on longer and equal-length edits from the catalog.");

      for (const kind of ["edit", "batch", "snapshot"]) {
        const [older, latest] = kind === "edit" ? revisions("Lake tr", "Lake trail")
          : [...revisions("First reply in " + kind), ...revisions("Last reply in " + kind)];
        if (kind === "snapshot") {
          source.thread.latestVisibleMessage = latest.payload;
          socket("shell").chunk({ kind: "snapshot", snapshot: fedora.shell });
        } else if (kind === "batch") announceRevision(older, latest);
        else announceRevision(latest);
        await unread.waitFor();
        await markAndHide();
        await search.fill("Field notes");
        await on(fedora, "reopen").waitFor();
        assert.equal(await unread.count(), 0);
        await menu(remote(mac));
        for (const update of [older, latest]) {
          const dots = await transcript(update);
          assert.deepEqual([dots, await on(fedora, "reopen").count()], [0, 1],
            "Mark read and Hide here cover " + update.payload.text);
        }
        await esc();
        await search.fill("");
        assert.equal(await remote(fedora).count(), 0);
        assert.equal(commands.length, priorCommands);
      }

      for (const [hidden, status, label] of [[true, "running", "Working"], [false, "waiting", "Waiting for input"]]) {
        await on(mac, "open").click();
        await feed.getByText(/MacBook has the latest route/).waitFor();
        await nav();
        const edited = source.messages.at(-1);
        edited.text += " revised";
        const edit = { sequence: ++fedora.shell.snapshotSequence, payload: edited };
        const [reply] = revisions("Another reply before " + status);
        announceRevision(edit, reply);
        await unread.waitFor();
        await markAndHide();
        source.thread.status = status;
        fedora.emit(source.thread);
        await search.fill("Field notes");
        await remote(fedora).filter({ hasText: label }).waitFor();
        assert.equal(await on(fedora, "reopen").count(), 1);
        assert.equal(await unread.count(), 0);

        const release = await deferRead(on(fedora, "open"), hidden);
        release();
        await feed.getByText(edited.text, { exact: true }).waitFor({ state: "attached" });
        const last = feed.getByText(reply.payload.text, { exact: true });
        await last.waitFor({ state: "attached" });
        if (hidden) {
          assert.ok(await focused(rename));
          await esc();
        } else await checkVisible(last);
        await nav();
        await search.fill("Field notes");
        assert.deepEqual({ unread: await unread.count(), closed: await on(fedora, "reopen").count() },
          { unread: 0, closed: 1 }, "Opening a mixed batch after a status update must respect Mark read and Hide here");
        await search.fill("");
        assert.equal(await remote(fedora).count(), 0);
        assert.equal(commands.length, priorCommands);

        await menu(remote(mac));
        edited.text += " again";
        assert.equal(await transcript({ sequence: ++fedora.shell.snapshotSequence, payload: edited }), 1,
          "A later edit to the same reply must surface unread");
        await esc();
        await markAndHide();
      }

      console.log(width, "A mixed edit and reply stayed read and hidden after a status update. A later edit resurfaced unread.");

      const otherChange = () => {
        const { thread, messages } = fedora.histories.get("other");
        const sequence = ++fedora.shell.snapshotSequence;
        thread.title = "New note " + sequence;
        thread.updatedAt = new Date(Date.parse(source.thread.updatedAt) + 1000).toISOString();
        thread.latestVisibleMessage = { id: randomUUID(), role: "assistant", threadId: thread.id, text: thread.title };
        messages.push(thread.latestVisibleMessage);
        return { kind: "thread.updated", location: "active", sequence, thread };
      };
      for (const first of ["thread", "catalog", "after reply", "after status", "after list", "after ID", "after reconnect"]) {
        const both = first.startsWith("after");
        const reconnect = first === "after reconnect";
        const idOnly = first === "after ID";
        if (!both) {
          await on(mac, "open").click();
          await feed.getByText(/MacBook has the latest route/).waitFor();
        }
        await nav();
        const edited = source.messages.at(-1);
        edited.text += " before snapshot";
        delete source.thread.activityRunStatus;
        source.thread.status = "idle";
        const original = { sequence: ++fedora.shell.snapshotSequence, payload: edited };
        announceRevision(original);
        await unread.waitFor();
        assert.equal(await remote(fedora).locator(".turn-status").count(), 0);
        if (both) {
          await hide();
          await transcript(original);
          if (first === "after list") {
            announceRevision(...revisions("Intervening", "Intervening list reply"));
          } else if (idOnly) {
            edited.text += " covered by Mark read";
            const { id, role, threadId } = edited;
            announceRevision({ sequence: ++fedora.shell.snapshotSequence, payload: { id, role, threadId } });
          } else if (reconnect) {
            const update = otherChange();
            socket("shell").chunk(update);
            await nav();
            await on(fedora, "open", "other").filter({ hasText: update.thread.title }).waitFor();
            await on(mac, "open").click();
            await feed.getByText(/MacBook has the latest route/).waitFor();
            await nav();
            await on(fedora, "disconnect").click();
            await on(fedora, "connect").waitFor();
          } else {
            fedora.shell.snapshotSequence += 2;
            if (first === "after reply") await transcript(...revisions("Intervening reply"));
            else {
              socket("thread").chunk({ kind: "event", sequence: ++fedora.shell.snapshotSequence,
                event: { threadId: "chat-1", type: "run.updated", payload: run } });
              await feed.getByText("Working…", { exact: true }).waitFor();
            }
          }
          await nav();
        }
        const [reply] = revisions("Next reply " + first);
        source.thread.latestVisibleMessage = reply.payload;
        source.thread.activityRunStatus = "running";
        if (first === "after list") {
          // A newer update sorts the other chat above this snapshot in the same delivery.
          socket("shell").chunk({ kind: "snapshot", snapshot: structuredClone(fedora.shell) }, otherChange());
        } else if (reconnect) await on(fedora, "connect").click();
        else socket("shell").chunk({ kind: "snapshot", snapshot: fedora.shell });
        await remote(fedora).filter({ hasText: "Working" }).waitFor();
        await markAndHide();
        source.thread.activityRunStatus = "waiting";
        fedora.emit(source.thread);
        await search.fill("Field notes");
        await remote(fedora).filter({ hasText: "Waiting for input" }).waitFor();
        assert.equal(await on(fedora, "reopen").count(), 1);
        const release = await deferRead(on(fedora, "open"), true);
        if (!idOnly) edited.text += " during reopen";
        const update = !idOnly && { sequence: ++fedora.shell.snapshotSequence, payload: edited };
        if (first === "catalog") {
          announceRevision(update);
          await unread.waitFor({ state: "attached" });
        }
        release();
        await feed.getByText(edited.text, { exact: true }).waitFor({ state: "attached" });
        if (idOnly) {
          assert.ok(await focused(rename));
          await esc();
          await search.fill("Field notes");
          assert.deepEqual([await unread.count(), await on(fedora, "reopen").count()], [0, 1],
            "An earlier ID-only announcement could be the text covered by Mark read and Hide here");
          await search.fill("");
          assert.equal(await remote(fedora).count(), 0);
          await menu(remote(mac));
          await click("#chat-options [data-rename]");
          await rename.fill("Keep editing on Mac");
          edited.text += " changed again";
          await transcript({ sequence: ++fedora.shell.snapshotSequence, payload: edited });
        }
        assert.equal(await unread.count(), 1, "An edit after the snapshot must surface (" + first + ")");
        if (first === "after list") await check("after-list");
        if (first === "thread" || first === "after reply") {
          delete source.thread.activityRunStatus;
          source.thread.status = "running";
          announceRevision(update);
          await remote(fedora).filter({ hasText: "Working" }).waitFor({ state: "attached" });
        }
        assert.ok(await focused(rename));
        await esc();
        await search.fill("");
        await markAndHide();
        assert.equal(commands.length, priorCommands);
      }
      delete source.thread.activityRunStatus;
      console.log(width, "An earlier edit resurfaced in both feed orders and across reconnects. ID-only updates kept prior choices.");

      for (const first of ["thread", "catalog", "batch"]) {
        const id = randomUUID();
        const text = "Message first seen in the " + first;
        const thread = () => fedora.append("chat-1", "assistant", text, id);
        const catalog = (messageId = id, status = "running") => {
          source.thread.latestVisibleMessage = { id: messageId, role: "assistant" };
          source.thread.status = status;
          fedora.emit(source.thread);
        };
        await menu(remote(mac));
        const earlier = randomUUID();
        if (first === "batch") {
          await transcript(...[earlier, id].map((key) => {
            const payload = { id: key, threadId: "chat-1", role: "assistant", createdBy: "assistant", text: text + key };
            source.messages.push(payload);
            return { sequence: ++fedora.shell.snapshotSequence, payload };
          }));
        } else if (first === "thread") thread();
        else catalog(id, "idle");
        await unread.waitFor({ state: "attached" });
        await esc();
        await markAndHide();
        await find("#search").fill("Fedora route");
        await on(fedora, "reopen").waitFor();
        await menu(remote(fedora));
        if (first !== "catalog") {
          if (first === "batch") {
            catalog(earlier, "waiting");
            await remote(fedora).filter({ hasText: "Waiting for input" }).waitFor();
          }
          catalog();
          await remote(fedora).filter({ hasText: "Working" }).waitFor();
        } else {
          thread();
          await find("#remote-feed").filter({ hasText: text }).waitFor({ state: "attached" });
        }
        await esc();
        assert.deepEqual({ unread: await unread.count(), closed: await on(fedora, "reopen").count() },
          { unread: 0, closed: 1 }, first + " echo must respect Mark read and Hide here");
        await find("#search").fill("");
        assert.equal(await remote(fedora).count(), 0);
      }
      console.log(width, "Thread and catalog messages, including batches, respected Mark read and Hide here in either order.");
      await on(mac, "open").click();
      const field = find("#remote-chat textarea");
      await find("#remote-feed article").waitFor();
      await field.fill("Mac draft");
      source.thread.title = "Changed title";
      fedora.emit(source.thread);
      const reply = "Incoming message on Fedora";
      fedora.append("chat-1", "assistant", reply);
      source.thread.latestVisibleMessage = source.messages.at(-1);
      source.thread.status = "running";
      fedora.emit(source.thread);
      await remote(fedora).locator(".unread").waitFor({ state: "attached" });
      assert.equal(await field.inputValue(), "Mac draft");
      assert.ok(await focused(field));
      assert.equal(await remote(mac).locator(".unread").count(), 0);
      assert.equal(await on(mac, "open").getAttribute("aria-current"), "true");
      assert.equal(await find(".row [data-action=open] .unread").count(), 0);
      await nav();
      await filter("running");
      assert.equal(await find("nav .row").count(), 1);
      await filter("approval");
      source.thread.pendingRuntimeRequest = { id: "pending", kind: "command" };
      fedora.emit(source.thread);
      await remote(fedora).filter({ hasText: "Approval" }).waitFor();
      await check("remote-approval");
      await filter("waiting");
      assert.equal(await remote(fedora).locator(".turn-status").innerText(), "Approval on Fedora");
      console.log(width, "Waiting showed input requests and approvals with distinct labels.");
      assert.equal(commands.length, priorCommands);
      await on(fedora, "open").click();
      await find("#remote-feed").filter({ hasText: reply }).waitFor();
      assert.equal(await find("#remote-chat h1").innerText(), "Fedora route");
      assert.equal(commands.length, priorCommands);
      await click("#remote-chat [data-remote=reopen]");
      await find("#remote-chat [data-remote=reopen]").waitFor({ state: "detached" });
      assert.equal(commands.at(-1).machine, fedora.id);
      assert.equal(commands.at(-1).payload.type, "thread.unsettle");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /Fedora route|Mac draft/);
      await nav();
      // The filter it was opened from is still on.
      assert.equal(await find("#chat-filter").inputValue(), "waiting");
      await filter("");
      await on(mac, "open").click();
      assert.equal(await field.inputValue(), "Mac draft");
      assert.equal(await remote(fedora).locator(".unread").count(), 0);
      const afterReopen = commands.length;
      source.thread.pendingRuntimeRequest.id = "next-request";
      fedora.emit(source.thread);
      await remote(fedora).locator(".unread").waitFor({ state: "attached" });
      assert.equal(await field.inputValue(), "Mac draft");
      assert.equal(await on(mac, "open").getAttribute("aria-current"), "true");
      assert.equal(commands.length, afterReopen);
      await nav();
      await on(fedora, "disconnect").click();
      fedora.environment.environmentId = "replacement";
      await openComputers(page);
      await on(fedora, "connect").click();
      await remote(fedora).filter({ hasText: "Changed title" }).waitFor();
      assert.equal(await remote(fedora).locator(".pinned").count(), 0);
      assert.deepEqual(fixture.errors, []);
      console.log(width, "Matching IDs on Fedora, Mac and here remained separate. A replacement approval marked only its chat unread. Only explicit user actions changed the host.");

      await openComputers(page);
      await click('#shelf [data-remote=links]');
      await find("#chat-links input[type=password]").fill("test");
      await click("#chat-links [data-join]");
      const linkInput = find(".linked-chat textarea");
      await linkInput.fill("On the linked computer");
      await nav();
      const linked = find(".linked-row");
      await rowAction(linked, "[data-remote=linked-close]");
      await click("[data-action=closed]");
      await linked.locator("[data-remote=linked-reopen]").waitFor();
      await click("[data-action=closed]");
      await open(second);
      await input.focus();
      assert.equal(typeof readLink, "function");
      readLink({ view: { ...view, revision: 2,
        messages: [...view.messages, { role: "assistant", text: "Updated on Lab" }] } });
      await linked.locator(".unread").waitFor({ state: "attached" });
      assert.ok(await focused(input));
      assert.equal(await input.inputValue(), "Unrelated field notes");
      await nav();
      await filter("unread");
      assert.equal(await find("nav .row").count(), 1);
      await click("[data-remote=linked]");
      await find(".link-history").filter({ hasText: "Updated on Lab" }).waitFor();
      assert.equal(await linkInput.inputValue(), "On the linked computer");
      const scroll = find(".linked-chat .link-scroll");
      await scrollUp(scroll);
      const deliverUpdate = await nextRead.promise;
      deliverUpdate({ view: { ...view, revision: 3, messages: [...view.messages,
        { role: "assistant", text: "Updated on Lab" }, { role: "assistant", text: "Reply below the fold" }] } });
      await find(".link-history").filter({ hasText: "Reply below the fold" }).waitFor();
      assert.equal(await scroll.evaluate((node) => node.scrollTop), 70);
      await nav();
      assert.equal(await linked.locator(".unread").count(), 1, "Offscreen linked reply");
      await filter("");
      // Coming back to the window isn't enough while the reply is below the fold.
      await hide();
      const focus = (value) => page.evaluate((value) => {
        document.hasFocus = () => value;
        if (value) window.dispatchEvent(new Event("focus"));
      }, value);
      await focus(true);
      assert.equal(await linked.locator(".unread").count(), 1);
      await scroll.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      await linked.locator(".unread").waitFor({ state: "detached" });
      // It works, then stops without a reply behind another app.
      const history = [...view.messages, { role: "assistant", text: "Updated on Lab" }, { role: "assistant", text: "Reply below the fold" }];
      let lastRead = deliverUpdate;
      const deliver = async (update) => {
        while (readLink === lastRead) await page.waitForTimeout(20);
        lastRead = readLink;
        lastRead({ view: { ...view, messages: history, ...update } });
      };
      await deliver({ revision: 4, busy: true });
      await find('.linked-row[data-top=working]').waitFor({ state: "attached" });
      await focus(false);
      await deliver({ revision: 5, busy: false });
      await find('.linked-row[data-top=attention]').waitFor({ state: "attached" });
      assert.equal(await linked.locator(".unread").count(), 1);
      await focus(true);
      await find('.linked-row[data-top=open]').waitFor({ state: "attached" });
      assert.equal(await linked.locator(".unread").count(), 0);
      await nav();
      await click("[data-remote=linked]");
      await nav();
      await click("[data-action=quiet]");
      assert.doesNotMatch(await find("aside").innerHTML(), /field log|trail survey|Changed title|shoreline|Mac draft/i);
      assert.match(await find(".linked-chat h1").textContent(), /^Chat [0-9]+$/);
      await check("quiet");
      await page.setViewportSize({ width: compact ? 320 : 712, height: 480 });
      await check("short");
      await page.setViewportSize({ width, height: 820 });
      await click("[data-action=quiet]");
      assert.equal(await find(".linked-chat h1").innerText(), view.title);
      assert.equal(page.context().pages().length, 1);
      console.log(width, "Offscreen local and linked replies kept their dots and reading positions. Linked review, dismissal, close, quiet mode and reversal passed.");
    });
  } finally {
    process.env = environment;
    await rm(profile, { recursive: true, force: true });
  }
}
for (const width of (process.env.SYL_WIDTHS ?? "1170,390").split(",").map(Number)) await exercise(width);
