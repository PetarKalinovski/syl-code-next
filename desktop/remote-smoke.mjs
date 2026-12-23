import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { headlessDesktop } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

async function exercise(width) {
  const profile = await mkdtemp(join(tmpdir(), "syl-remote-smoke-"));
  const fixture = remoteFixture();
  const { fedora, mac, pi, commands, calls } = fixture;
  const mobile = width < 680;
  try {
    await headlessDesktop({
      profile, width,
      setup(bridge) {
        attachRemotes({ ...bridge, ...fixture });
        bridge.ipcMain.handle("syl:fedora", (_, action) => {
          if (action === "list") return { value: { live: true, connected: true, chats: [
            { id: "chat-1", title: "Map the shoreline" }, { id: "gone", title: "Only saved" },
          ] } };
          if (action === "read") return { value: [{ role: "user", text: "A saved copy" }] };
          throw new Error("The live chat must not open another window.");
        });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const find = (selector) => page.locator(selector);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const sidebar = async () => {
        if (mobile && !await find("aside").isVisible()) await find("main:visible [data-action=show]").click();
      };
      const on = (host, action, chatId) => find(`aside [data-machine="${host.id}"][data-remote="${action}"]` +
        (chatId === undefined ? "" : `[data-chat="${chatId}"]`));
      async function connect(host) {
        await sidebar();
        await openComputers(page);
        await on(host, "connect").click();
        await on(host, "new").waitFor();
      }
      async function open(host, id = "chat-1") {
        await sidebar();
        await on(host, "open", id).click();
        await find("#remote-feed article").waitFor();
        assert.equal((await find("#remote-chat .host").textContent()).trim(), host.label);
      }
      const field = find("#remote-chat textarea");
      const feed = find("#remote-feed");
      const draft = find("#compose textarea");
      async function check(name) {
        assert.deepEqual(await page.evaluate(() => {
          const bad = [...document.querySelectorAll("#app, aside, nav, main, header, .composer, #remote-feed, #remote-bottom")]
            .filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1);
          return bad.map((el) => el.id || el.className || el.localName);
        }), []);
        await capture("remote-" + name);
      }

      async function checkDestination(uncertain) {
        const text = uncertain ? "Check delivery before changing folders" : "Draft for the original folder";
        await field.fill(text);
        let previousId;
        if (uncertain) {
          fedora.intercept = ({ socket, payload }) => {
            if (payload.type !== "message.dispatch") return;
            socket.drop();
            return true;
          };
          await field.press("Enter");
          await button("Try again").waitFor();
          fedora.intercept = null;
          previousId = commands.at(-1).payload.messageId;
        }
        const before = commands.length;
        [...fedora.sockets].find((socket) => socket.stream === "shell").drop();
        await button("Reconnect").waitFor();
        const { thread } = fedora.histories.get("chat-1");
        if (uncertain) {
          thread.runtimeMode = "full-access";
          thread.worktreePath = "/worktrees/replacement";
        } else {
          fedora.shell.projects[0].workspaceRoot = "/another/notes";
        }
        fedora.shell.snapshotSequence++;
        await button("Reconnect").click();
        await feed.locator("article").waitFor();
        assert.equal(await field.inputValue(), text);
        assert.ok(await find("#remote-chat .send").isDisabled(), "allowed sending a draft to the new folder");
        assert.equal(await button("Retry same message").count(), 0, "allowed retry at a different destination");
        const notice = find("#remote-chat .notice");
        assert.match(await notice.textContent(), uncertain ? /worktrees\/replacement/ : /another\/notes/);
        await field.press("Enter");
        await open(mac);
        await open(fedora);
        assert.equal(await field.inputValue(), text);
        assert.equal(await button("Retry same message").count(), 0);
        if (uncertain) {
          assert.match(await notice.textContent(), /Full access/);
          assert.equal(await button("Use updated chat").count(), 0);
          await button("Edit draft").click();
        }
        await check(uncertain ? "changed-retry" : "changed-folder");
        await button("Use updated chat").click();
        await feed.locator("article").waitFor();
        assert.equal(commands.length, before);
        assert.ok(await find("#remote-chat .send").isEnabled());
        await field.press("Enter");
        await feed.locator(".sent").filter({ hasText: text }).waitFor();
        assert.equal(commands.length, before + 1);
        assert.notEqual(commands.at(-1).payload.messageId, previousId);
        assert.equal(commands.at(-1).machine, fedora.id);
      }

      await draft.fill("Keep this local draft");
      await sidebar();
      assert.equal(calls.length, 0);
      await connect(fedora);
      await connect(mac);
      await check("sidebar");
      assert.equal(calls.filter((c) => c.path.endsWith("/bounded")).length, 0);
      assert.deepEqual(commands, []);
      await open(fedora);
      await field.fill("Fedora draft");
      await check("conversation");
      await open(mac);
      assert.equal(await field.inputValue(), "");
      await field.fill("Mac draft");
      await open(fedora);
      assert.equal(await field.inputValue(), "Fedora draft");
      await field.press("Enter");
      await feed.locator(".sent").filter({ hasText: "Fedora draft" }).waitFor();
      assert.equal(commands.length, 1);
      assert.equal(commands[0].machine, fedora.id);
      fedora.append("chat-1", "assistant", "An update from the trail.");
      await feed.getByText("An update from the trail.").waitFor();
      await open(mac);
      assert.equal(await field.inputValue(), "Mac draft");
      assert.doesNotMatch(await feed.textContent(), /Fedora draft|An update/);
      await sidebar();
      await on(fedora, "new").click();
      await field.fill("Trace the northern trail");
      await check("new");

      const project = find('[name="project"]');
      const model = find('[name="model"]');
      assert.equal(await project.inputValue(), "");
      assert.equal(commands.length, 1, "a draft must not launch a remote thread");
      await field.press("Enter");
      await feed.locator(".sent").filter({ hasText: "Trace the northern trail" }).waitFor();
      assert.equal(commands.at(-1).machine, fedora.id);
      assert.equal(commands.at(-1).payload.projectId, "scratch");
      assert.equal(commands.at(-1).payload.modelSelection.instanceId, "codex");
      const newFedora = commands.at(-1).payload.threadId;
      assert.equal(fedora.histories.get(newFedora).messages.length, 1);
      fedora.append(newFedora, "assistant", "The route is 4 km.");
      await feed.getByText("The route is 4 km.").waitFor();
      await field.press("Control+Backquote");
      assert.ok(!await find("#terminal").isVisible());

      await field.press("Control+Shift+o");
      await project.selectOption("side");
      await model.selectOption("1");
      await field.fill("Review the garden plan");
      await check("project");
      await find("#remote-chat .send").click();
      await feed.locator(".sent").filter({ hasText: "Review the garden plan" }).waitFor();
      assert.equal(commands.at(-1).machine, fedora.id);
      assert.equal(commands.at(-1).payload.projectId, "side");
      assert.equal(commands.at(-1).payload.modelSelection.model, "mini");
      assert.equal(await find("#remote-chat .project-link").textContent(), "Garden");

      await sidebar();
      await find("#search").fill("shoreline");
      assert.equal(await find(".results .remote-row").count(), 2);
      await on(fedora, "open", "chat-1").hover();
      await on(fedora, "close", "chat-1").click();
      await on(fedora, "reopen", "chat-1").waitFor({ state: "attached" });
      assert.equal(fedora.histories.get("chat-1").thread.settledOverride, "settled");
      assert.equal(mac.histories.get("chat-1").thread.settledOverride, null);
      await find('[data-action="back"]').click();
      await find("#shelf [data-action=closed]").click();
      await check("closed");
      await open(fedora);
      await find("#remote-chat .notice").filter({ hasText: "Closed" }).waitFor();
      assert.ok(await find("#remote-chat .send").isDisabled());
      await button("Reopen chat").click();
      await find("#remote-chat .notice").filter({ hasText: "Closed" }).waitFor({ state: "hidden" });
      assert.equal(commands.at(-1).payload.type, "thread.unsettle");
      assert.match(await feed.textContent(), /An update from the trail/);
      // Closed stays open for the next chat.
      await sidebar();
      await find("#shelf [data-action=closed]").click();

      await open(mac);
      assert.equal(await field.inputValue(), "Mac draft");
      await sidebar();
      await on(mac, "new").click();
      await field.fill("Start without a project on Mac");
      await field.press("Enter");
      await feed.locator(".sent").filter({ hasText: "Start without a project on Mac" }).waitFor();
      assert.equal(commands.at(-1).machine, mac.id);
      assert.equal(commands.at(-1).payload.projectId, "scratch");
      assert.ok(!calls.some(({ path }) => path === "/syl-phone/api/pair"));
      await connect(pi);
      await open(pi);
      assert.equal(await field.inputValue(), "");
      await field.fill("Reply on the Pi");
      await field.press("Enter");
      await feed.getByText("Reply on the Pi").waitFor();
      assert.equal(commands.at(-1).machine, pi.id);
      await sidebar();
      await on(pi, "new").click();
      await field.fill("Start without a project on Pi");
      await field.press("Enter");
      await feed.locator(".sent").filter({ hasText: "Start without a project on Pi" }).waitFor();
      assert.equal(commands.at(-1).machine, pi.id);
      assert.equal(commands.at(-1).payload.projectId, "scratch");
      console.log(width, "matched IDs, independent drafts, live updates, search, Close and Reopen, selected model, project and explicit Mac, Fedora and Pi launches passed.");

      await open(fedora);
      await field.fill("Do not lose this reply");
      fedora.intercept = ({ payload, socket }) => {
        if (payload.type !== "message.dispatch") return;
        socket.drop();
        return true;
      };
      await field.press("Enter");
      await button("Try again").waitFor();
      const firstAttempt = commands.at(-1);
      assert.equal(firstAttempt.payload.text, "Do not lose this reply");
      const count = commands.length;
      fedora.intercept = null;
      await button("Try again").click();
      await button("Retry same message").waitFor();
      assert.equal(await field.inputValue(), "Do not lose this reply");
      await field.press("Enter");
      assert.equal(commands.length, count);
      await button("Retry same message").click();
      await feed.locator(".sent").filter({ hasText: "Do not lose this reply" }).waitFor();
      assert.deepEqual(commands.at(-1), firstAttempt);
      assert.equal(commands.length, count + 1);

      await field.fill("Hold this while offline");
      const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
      shell.drop();
      await button("Reconnect").waitFor();
      await check("offline");
      fedora.machine.connected = false;
      await button("Reconnect").click();
      await find("nav .connection-error").waitFor({ state: "attached" });
      await field.press("Enter");
      assert.equal(commands.length, count + 1);
      assert.equal(await field.inputValue(), "Hold this while offline");
      fedora.machine.connected = true;
      await button("Reconnect").click();
      await feed.getByText("Do not lose this reply").waitFor();
      assert.equal(await field.inputValue(), "Hold this while offline");
      assert.equal(commands.length, count + 1);

      await checkDestination(false);
      await checkDestination(true);
      console.log(width, "drafts and uncertain replies stayed pinned across reconnect, folder and permission changes.");

      await sidebar();
      await on(fedora, "new").click();
      await field.fill("A first message with a lost receipt");
      fedora.loseReceipt = true;
      await field.press("Enter");
      await button("Reconnect").waitFor();
      fedora.loseReceipt = false;
      const launches = commands.filter((c) => c.tag === "orchestration.launchThread").length;
      await button("Reconnect").click();
      await button("Retry same message").click();
      await feed.locator(".sent").filter({ hasText: "A first message with a lost receipt" }).waitFor();
      assert.equal(commands.filter((c) => c.tag === "orchestration.launchThread").length, launches);

      await open(fedora);
      await field.fill("Keep on the original host");
      await sidebar();
      await on(fedora, "disconnect").click();
      await openComputers(page);
      await on(fedora, "connect").waitFor();
      fedora.environment.environmentId = "replacement";
      await connect(fedora);
      await open(fedora);
      assert.equal(await field.inputValue(), "");
      await sidebar();
      await on(fedora, "disconnect").click();
      fedora.environment.environmentId = "fedora-1-host";
      await connect(fedora);
      await open(fedora);
      assert.equal(await field.inputValue(), "Keep on the original host");
      assert.ok(!await find("#remote-chat [data-action=terminal]").count());

      await sidebar();
      await find("nav [data-remote=home]").click();
      assert.equal(await draft.inputValue(), "Keep this local draft");
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("syl:workspace")).rows
        .some((r) => r.draft === "Keep this local draft"));
      const saved = JSON.stringify(await snapshot());
      assert.doesNotMatch(saved, /secret|shoreline|Fedora|Mac draft|private-|Hold this|original host/);
      const previous = calls.length;
      await restart();
      assert.equal(await draft.inputValue(), "Keep this local draft");
      assert.equal(calls.length, previous);
      for (const host of [fedora, mac, pi]) assert.equal(host.sockets.size, 0);
      console.log(width, "dropped replies and launch receipts, reconnect without sending, replaced host, local state isolation and reload passed.");

      await find("header .host").click();
      await find('#computers [data-chat="gone"]').click();
      await button("Open live here").click();
      await find("#remote-error").filter({ hasText: "missing" }).waitFor();
      assert.ok(await draft.isVisible());
      await find("#computers [data-home]").click();
      await find('#computers [data-chat="chat-1"]').click();
      await button("Open live here").waitFor();
      await check("saved");
      await button("Open live here").click();
      await feed.getByText("Do not lose this reply").waitFor();
      assert.equal(await field.inputValue(), "", "remote draft leaked through restart");
      await find("#computers").waitFor({ state: "detached" });
      await sidebar();
      await find("nav [data-remote=home]").click();
      await find("header .host").click();
      await button("Show live chats").click();
      await on(fedora, "new").waitFor();
      assert.equal(await draft.inputValue(), "Keep this local draft");
      console.log(width, "saved-copy picker opened the verified live conversation in the same window and refused a missing chat.");

      await on(fedora, "new").click();
      fedora.delayListing = 503;
      await field.fill("A confirmed chat not yet listed");
      await field.press("Enter");
      await find("#remote-chat .notice").filter({ hasText: "Sent." }).waitFor();
      fedora.blockShell = fedora.delayListing = false;
      const confirmed = commands.at(-1).payload.threadId;
      const sentCount = commands.length;
      await field.fill("Keep my next unsent message");
      fedora.emit(fedora.histories.get(confirmed).thread);
      await sidebar();
      // The draft plus six saved chats can push the original below the fold.
      await on(fedora, "more").click();
      await open(fedora);
      await sidebar();
      await on(fedora, "new").click();
      assert.equal(await field.inputValue(), "Keep my next unsent message", "lost the next draft");
      assert.equal(commands.length, sentCount);
      await field.fill("");

      fedora.denyRead = 401;
      await sidebar();
      await on(fedora, "open", "chat-1").click();
      await find("#remote-chat .notice").filter({ hasText: "Reconnect" }).waitFor();
      await field.fill("Do not send after re-pairing");
      await find("#remote-chat .notice button").first().click();
      await feed.locator("article").waitFor();
      assert.equal(await field.inputValue(), "Do not send after re-pairing");
      assert.equal(commands.length, sentCount);
      const projectRow = fedora.shell.projects.find((p) => p.id === "work");
      projectRow.workspaceRoot = "/moved/notes";
      const channel = [...fedora.sockets].find((s) => s.stream === "shell");
      channel.chunk({ kind: "project.updated", sequence: ++fedora.shell.snapshotSequence, project: projectRow });
      await find("#remote-chat .notice").filter({ hasText: "changed" }).waitFor();
      await field.press("Enter");
      assert.equal(commands.length, sentCount);
      await open(fedora);
      assert.equal(await field.inputValue(), "Do not send after re-pairing");
      assert.ok(await find("#remote-chat .send").isDisabled());
      await button("Use updated chat").click();
      await feed.locator("article").waitFor();
      assert.ok(await find("#remote-chat .send").isEnabled());
      console.log(width, "retained a second draft through a delayed listing, re-paired after denial without sending, and blocked replies across a folder move.");

      await sidebar();
      await on(fedora, "new").click();
      await project.selectOption("side");
      await field.fill("Draft for a project that moved");
      const beforeRemoval = commands.length;
      fedora.shell.projects = fedora.shell.projects.filter((p) => p.id !== "side");
      const events = [...fedora.sockets].find((s) => s.stream === "shell");
      events.chunk({ kind: "project.removed", sequence: ++fedora.shell.snapshotSequence, projectId: "side" });
      await find("#remote-chat .notice").filter({ hasText: "project changed" }).waitFor();
      await field.press("Enter");
      assert.equal(commands.length, beforeRemoval);
      assert.equal(await field.inputValue(), "Draft for a project that moved");
      await project.selectOption("");
      assert.ok(await find("#remote-chat .send").isEnabled());
      await project.selectOption("work");
      fedora.config.providers[0].models.shift();
      await field.press("Enter");
      await find("#remote-chat .notice").filter({ hasText: "available model" }).waitFor();
      assert.equal(commands.length, beforeRemoval);
      assert.equal(await field.inputValue(), "Draft for a project that moved");
      await model.selectOption("0");
      await field.press("Enter");
      await feed.getByText("Draft for a project that moved").waitFor();
      assert.equal(commands.at(-1).machine, fedora.id);
      assert.equal(commands.at(-1).payload.projectId, "work");
      assert.equal(commands.at(-1).payload.modelSelection.model, "mini");
      const bridge = fedora.add("legacy", "Existing Pi runner", "work", { instanceId: "syl", model: "main" });
      fedora.emit(bridge);
      await open(fedora, "legacy");
      await find("#remote-chat .notice").filter({ hasText: "Read only" }).waitFor();
      const beforeBridge = commands.length;
      await field.fill("Keep on Fedora");
      await field.press("Enter");
      assert.equal(commands.length, beforeBridge);
      console.log(width, "missing project, unavailable model and legacy Pi runner kept the unsent text on the intended machine.");

      const scratch = mac.shell.projects.pop();
      await connect(mac);
      await on(mac, "new").click();
      mac.intercept = ({ tag, socket }) => {
        if (tag === "projects.ensureScratch") {
          mac.shell.projects.push(scratch);
          mac.shell.snapshotSequence++;
        }
        if (tag !== "orchestration.launchThread") return;
        socket.drop();
        return true;
      };
      await field.fill("Check the new Mac workspace");
      await field.press("Enter");
      await button("Reconnect").waitFor();
      const original = commands.at(-1).payload;
      assert.equal(original.projectId, scratch.id);
      mac.intercept = null;
      scratch.id = "replacement";
      mac.shell.snapshotSequence++;
      await button("Reconnect").click();
      await find("#remote-chat .host .dot:not(.off)").waitFor();
      assert.equal(await button("Retry same message").count(), 0, "retried in a replacement scratch project");
      assert.match(await find("#remote-chat .notice").textContent(), /workspace changed/);
      await button("Edit draft").click();
      await project.selectOption("");
      await field.press("Enter");
      await feed.getByText("Check the new Mac workspace").waitFor();
      assert.equal(commands.at(-1).payload.projectId, "replacement");
      assert.notEqual(commands.at(-1).payload.commandId, original.commandId);
      console.log(width, "the first projectless launch pinned the provisioned workspace even after a dropped receipt.");
    });
    assert.deepEqual(fixture.errors, []);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
console.log("Remote desktop and narrow views passed using isolated hosts.");
