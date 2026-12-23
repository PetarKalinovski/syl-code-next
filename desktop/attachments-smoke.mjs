import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
import { attachmentFixture, example, photo } from "./attachment-fixture.mjs";
import { openComputers } from "./remote-fixture.mjs";
import { signInAnswer } from "./sign-in-fixture.mjs";

async function install(bin, provider) {
  const session = "1657dc53-2040-489a-9d79-e66dcd6bc002";
  const result = provider === "codex" ? [
    { type: "thread.started", thread_id: session },
    { type: "item.completed", item: { type: "command_execution", id: "item-1", command: "hidden input",
      aggregated_output: "Unit suite passed", exit_code: 0 } },
    { type: "item.completed", item: { type: "agent_message", text: example +
      "\n\n<img src=https://outside.invalid/track>\n\n![image](https://outside.invalid/track)" } },
    { type: "turn.completed" },
  ] : [
    { type: "system", subtype: "init", session_id: session },
    { type: "assistant", message: { content: [{ id: "read", type: "tool_use", name: "Read" }] } },
    { type: "user", message: { content: [{ tool_use_id: "read", type: "tool_result", content: "Line two" }] } },
    { type: "result", subtype: "success", is_error: false, session_id: session, result: "Reviewed the **photo**." },
  ];
  await writeFile(join(bin, provider), `#!${process.execPath}
${signInAnswer}    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const image = args.indexOf("--image");
    const stdin = fs.readFileSync(0, "utf8");
    const request = { args, stdin, cwd: process.cwd() };
    if (image >= 0) request.image = fs.readFileSync(args[image + 1]).toString("base64");
    fs.writeFileSync(process.env.HOME + "/request", JSON.stringify(request));
    if (fs.existsSync(process.env.HOME + "/fail")) process.exit(1);
    for (const message of ${JSON.stringify(result)}) console.log(JSON.stringify(message));
  `, { mode: 0o700 });
}

async function exercise(width) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-attachments-smoke-")));
  const project = join(root, "project");
  const fail = join(root, "fail");
  const request = async () => JSON.parse(await readFile(join(root, "request")));
  const saved = { ...process.env };
  const fixture = attachmentFixture();
  const { fedora, uploads, commands, mac } = fixture;
  try {
    await mkdir(join(project, "src"), { recursive: true });
    await writeFile(join(project, "src/parse.js"), "function parse(n) {\n  return n > 1;\n}");
    await install(root, "codex");
    await install(root, "claude");
    Object.assign(process.env, { HOME: root, PATH: root, TMPDIR: root });
    await headlessDesktop({
      profile: root, width, choose: () => project,
      setup(bridge) {
        attachAgents({ ...bridge, accounts: agentAccounts(root), approve: () => false });
        attachRemotes({ ...bridge, ...fixture, approveFile: () => true });
      },
    }, async ({ page, capture, snapshot }) => {
      const find = (selector) => page.locator(selector);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const click = (selector) => find(selector).click();
      const field = find("#compose textarea");
      const sidebar = async () => {
        if (!await find("aside").isVisible()) await click("main:visible [data-action=show]");
      };
      const check = async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
          "#app, main, #feed, .composer, .controls, .file-tray, #remote-feed, .markdown",
        )].filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.id || node.className)), []);
        await capture("attachments-" + name);
      };
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { value: { writeText(text) { window.copied = text; } } });
      });
      const give = async (field, type, name, image) => field.evaluate((el, { type, name, image }) => {
        const data = new DataTransfer();
        const body = image ? Uint8Array.from(atob(image), (c) => c.charCodeAt(0)) : "Unpublished note";
        data.items.add(new File([body], name, { type: image ? "image/png" : "text/plain" }));
        const event = type === "paste" ? new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }) :
          new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
        if (el.dispatchEvent(event)) throw new Error("File was not handled");
      }, { type, name, image: image && photo.toString("base64") });

      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await field.fill("Review this change");
      await give(field, "paste", "clipboard.png", true);
      await give(field, "drop", "remove.txt");
      await button("Remove remove.txt").click();
      await give(find("#feed"), "drop", "notes.txt");
      await sidebar();
      await button("Add project").click();
      await find("#project-picker").waitFor();
      await page.keyboard.press("Escape");
      await find("#project-picker").waitFor({ state: "detached" });
      if (width <= 680) await click("aside [data-action=hide]");
      // The files follow a change of access, and the tray says where they go.
      for (const access of ["Read only", "Auto"]) {
        await click("[data-action=mode]");
        await click(`[data-value="${access}"]`);
        assert.match(await find(".file-target").innerText(), new RegExp(access));
      }
      assert.equal(await field.inputValue(), "Review this change");
      assert.equal(await find(".file-row").count(), 2);
      assert.match(await find(".file-target").innerText(), /project · Codex/);
      assert.match(await find(".file-tray").innerText(), /8 files · 20 MiB total · 10 MiB per image/);
      assert.doesNotMatch(await find(".file-tray").innerText(), /128 KiB/);
      await check("local");
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        window.restoreReads = () => { File.prototype.arrayBuffer = read; };
        window.reads = [];
        File.prototype.arrayBuffer = function () {
          const gate = Promise.withResolvers();
          window.reads.push({ ...gate, name: this.name });
          return gate.promise;
        };
      });
      await field.press("Enter");
      await page.waitForFunction(() => window.reads.length === 1);
      await button("Stop").click();
      assert.ok(await field.isEditable(), "Stop must release the draft before a pending File read settles");
      assert.equal(await field.inputValue(), "Review this change");
      assert.equal(await find(".file-row").count(), 2);
      assert.equal(await find(".row [aria-current=true] .turn-status").getAttribute("data-state"), "Stopped");
      await button("Retry send").click();
      await page.waitForFunction(() => window.reads.length === 2);
      await page.evaluate(() => window.reads[0].resolve(new ArrayBuffer(1)));
      assert.deepEqual(await page.evaluate(() => window.reads.map((r) => r.name)), ["clipboard.png", "clipboard.png"]);
      assert.match(await find(".file-tray [role=status]").innerText(), /Reading file 1 of 2/);
      await page.evaluate(() => {
        window.restoreReads();
        window.reads[1].reject(new Error("Private file error"));
      });
      await button("Retry send").waitFor();
      assert.match(await find(".file-error").innerText(), /Couldn’t read clipboard\.png/);
      assert.equal(await field.inputValue(), "Review this change");
      await assert.rejects(request(), { code: "ENOENT" });

      const original = (await snapshot()).selected;
      const other = "A separate draft";
      const select = async (text) => {
        await sidebar();
        await find("nav [data-action=open]").filter({ hasText: text }).click();
      };
      await page.evaluate(() => {
        const run = window.sylAgents.run;
        window.dispatches = [];
        window.sylAgents.run = async (input) => {
          window.dispatches.push(input.id);
          const result = await run(input);
          await window.holdReply?.promise;
          return result;
        };
      });
      for (const route of ["new", "switch", "return", "remote"]) {
        const expected = route === "return" ? ["clipboard.png", "notes.txt"] : ["clipboard.png"];
        await page.evaluate((pauseAt) => {
          const read = File.prototype.arrayBuffer;
          window.readNames = [];
          window.restoreReads = () => { File.prototype.arrayBuffer = read; };
          File.prototype.arrayBuffer = function () {
            window.readNames.push(this.name);
            if (this.name !== pauseAt) return read.call(this);
            const gate = Promise.withResolvers();
            window.releaseRead = () => gate.resolve(read.call(this));
            return gate.promise;
          };
        }, expected.at(-1));
        if (route === "new") await field.press("Enter");
        else await button("Retry send").click();
        await page.waitForFunction(() => window.releaseRead !== undefined);
        if (route === "remote") await open(fedora);
        else {
          if (route === "new") {
            await sidebar();
            await click("#new");
            await field.fill(other);
          } else await select(other);
          assert.notEqual((await snapshot()).selected, original);
          if (route === "return") await select("Review this change");
        }
        await page.evaluate(() => { window.releaseRead(); delete window.releaseRead; });
        await find('.turn-status[data-state="Working"]').waitFor({ state: "detached" });
        assert.deepEqual(await page.evaluate(() => window.dispatches), [], route + " must cancel before dispatch");
        assert.deepEqual(await page.evaluate(() => { window.restoreReads(); return window.readNames; }),
          expected, route + " must not read another file");
        if (route !== "return") {
          if (route === "remote") assert.equal(await find("#remote-chat textarea").inputValue(), "");
          else assert.equal(await field.inputValue(), other);
          await select("Review this change");
        }
        assert.equal((await snapshot()).selected, original);
        assert.match(await find(".file-error").innerText(), /Stopped before sending/);
        assert.equal(await field.inputValue(), "Review this change");
        assert.ok(await field.isEditable());
        assert.ok(await button("Remove clipboard.png").isEnabled());
        assert.ok(await button("Remove notes.txt").isEnabled());
        assert.ok(await button("Retry send").isEnabled());
      }
      await check("local-retry");

      await writeFile(fail, "");
      // Once the agent has the message, it stays in the chat. Trying again sends its files as well.
      await field.press("Enter");
      await find("#feed .ended").waitFor();
      assert.equal(await field.inputValue(), "");
      assert.equal(await find(".file-row").count(), 0);
      assert.doesNotMatch(JSON.stringify(await snapshot()), /png|Unpublished note|notes\.txt|iVBOR/);
      await rm(fail);
      assert.deepEqual(await page.evaluate(() => window.dispatches), [original]);
      const savedId = (await snapshot()).selected;
      assert.match(savedId, /^chat-/);
      await page.evaluate(() => { window.holdReply = Promise.withResolvers(); });
      await button("Try again").press("Enter");
      await page.waitForFunction(() => window.dispatches.length === 2);
      await field.press("Control+Shift+o");
      assert.notEqual((await snapshot()).selected, savedId);
      await page.evaluate(() => window.holdReply.resolve());
      await find('.turn-status[data-state="Working"]').waitFor({ state: "detached" });
      assert.equal(await field.inputValue(), "");
      await select("Review this change");
      await find("#feed .response").waitFor();
      assert.deepEqual(await page.evaluate(() => window.dispatches), [original, savedId]);
      console.log(width, "Navigation cancelled pending file reads and preserved an already dispatched retry.");
      const sent = await request();
      assert.equal(sent.cwd, project);
      assert.match(sent.stdin, /Unpublished note/);
      assert.doesNotMatch(sent.stdin, /remove.txt/);
      assert.equal(sent.image, photo.toString("base64"));
      const path = sent.args[sent.args.indexOf("--image") + 1];
      await assert.rejects(readFile(path), { code: "ENOENT" });
      assert.equal(await find("#feed img, #feed a").count(), 0);
      assert.equal(await find("#feed .markdown strong").innerText(), "the guard");
      await click("[data-copy-code]");
      assert.equal(await page.evaluate(() => window.copied), "if (n < 2) return false;");
      await click(".tool-output summary");
      assert.equal(await find(".tool-output pre").innerText(), "Unit suite passed");
      await check("markdown");
      await button("Open src/parse.js:2").click();
      await find(".file-preview mark").waitFor();
      assert.match(await find(".file-preview mark").innerText(), /2\s+return n/);
      await check("file");
      await page.keyboard.press("Escape");
      await rm(join(project, "src/parse.js"));
      await symlink(join(root, "request"), join(project, "src/parse.js"));
      await button("Open src/parse.js:2").click();
      await find(".file-preview p").filter({ hasText: /skipped/ }).waitFor();
      await page.keyboard.press("Escape");
      await field.fill("What changed?");
      await field.press("Enter");
      await find("#feed .response").nth(1).waitFor();
      const followUp = await request();
      assert.ok(followUp.args.includes("resume"));
      assert.doesNotMatch(followUp.stdin, /Review this change|Unpublished note|hidden input|Unit suite|iVBOR/);
      assert.ok(!followUp.args.includes("--image"), "A follow-up must not resend earlier images");
      await click("[data-action=models]");
      await click('[data-provider="Claude Code"]');
      await click('[data-model=""]');
      // Changing the agent of a chat with replies starts a separate chat.
      assert.notEqual((await snapshot()).selected, savedId);
      await field.fill("Check the next image");
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), button("Attach files").click()]);
      await picker.setFiles({ name: "next.png", mimeType: "image/png", buffer: photo });
      await button("Remove next.png").waitFor();
      assert.match(await find(".file-tray").innerText(), /128 KiB of UTF-8 text/);
      await check("claude-limits");
      await field.press("Enter");
      await find("#feed .response").first().waitFor();
      const second = await request();
      assert.ok(second.args.includes("--input-format"));
      assert.equal(JSON.parse(second.stdin).message.content.at(-1).source.data, photo.toString("base64"));
      assert.doesNotMatch(second.stdin, /Unpublished note|hidden input|Unit suite/);
      // Without a session the earlier messages go along, but never their files.
      await click("[data-action=models]");
      await click("[data-action=agent-settings]");
      await find("#agent-settings .apply:enabled").waitFor();
      await find("#agent-settings [name=remember]").uncheck();
      await click("#agent-settings .apply");
      await field.fill("Any other notes?");
      await field.press("Enter");
      await find("#feed .response").nth(1).waitFor();
      const third = await request();
      assert.ok(!third.args.includes("--resume"));
      assert.match(third.stdin, /Check the next image/);
      assert.doesNotMatch(third.stdin, /iVBOR|Line two|Unpublished note|Unit suite/);
      assert.doesNotMatch(JSON.stringify(await snapshot()), /hidden input|Unpublished note|iVBOR|Unit suite|clipboard\.png/);
      assert.equal(await find(".tool-output pre").last().textContent(), "Line two");

      async function open(host) {
        await sidebar();
        const select = (action) => `[data-remote="${action}"][data-machine="${host.id}"]`;
        if (!await find(select("open")).count()) {
          await openComputers(page);
          await click(select("connect"));
        }
        await click(select("open") + '[data-chat="chat-1"]');
        await find("#remote-feed article").waitFor();
      }
      await open(fedora);
      await click("#remote-feed .tool-output summary");
      await find("#remote-feed .tool-output pre").filter({ hasText: "2 tests passed" }).waitFor();
      const link = find("#remote-feed .file-link");
      const preview = find(".file-preview");
      const socket = (stream) => [...fedora.sockets].find((s) => s.stream === stream);
      async function previewFile() {
        await link.click();
        await preview.locator("mark").waitFor();
        assert.match(await preview.locator("p").innerText(), /Fedora/);
      }
      async function retired(reason) {
        assert.equal(await preview.count(), 0, "File preview survived " + reason);
        assert.equal(await link.count(), 0, "File link survived " + reason);
      }

      await previewFile();
      fedora.append("chat-1", "assistant", "More notes arrived");
      await find("#remote-feed").getByText("More notes arrived").waitFor();
      assert.match(await preview.locator("mark").innerText(), /2\s+return n/);
      socket("shell").drop();
      await find("#remote-chat [data-remote=connect]").waitFor();
      await retired("disconnect");
      await button("Reconnect").click();

      await previewFile();
      function move(workspaceRoot) {
        const project = fedora.shell.projects[0];
        project.workspaceRoot = workspaceRoot;
        socket("shell").chunk({ kind: "project.updated", sequence: ++fedora.shell.snapshotSequence, project });
      }
      move("/work/replacement");
      await find("#remote-chat .notice").filter({ hasText: "/work/replacement" }).waitFor();
      await retired("a project move");
      move("/work/notes");

      await previewFile();
      const { thread } = fedora.histories.get("chat-1");
      thread.runtimeMode = "unsupported";
      fedora.emit(thread);
      await find("#remote-chat .notice").filter({ hasText: "Read only" }).waitFor();
      await retired("a permission change");
      thread.runtimeMode = "approval-required";
      fedora.emit(thread);

      await previewFile();
      thread.settledOverride = "settled";
      fedora.emit(thread);
      await find("#remote-chat [data-remote=reopen]").waitFor();
      await retired("chat closure");
      thread.settledOverride = null;
      fedora.emit(thread);

      await previewFile();
      socket(undefined).drop();
      await preview.waitFor({ state: "detached" });
      assert.equal(fedora.sockets.size, 2);
      assert.equal(await link.count(), 1);
      console.log(width, "Losing only file access closed the preview and kept the chat available.");

      await previewFile();
      const closed = (settledOverride) => ({
        kind: "thread.updated", location: "active", sequence: ++fedora.shell.snapshotSequence,
        thread: { ...thread, settledOverride },
      });
      socket("shell").chunk(closed("settled"), closed(null));
      await preview.waitFor({ state: "detached" });
      assert.equal(fedora.sockets.size, 2);
      assert.equal(await link.count(), 1);
      console.log(width, "Closing and reopening together cleared the text preview and its grant.");

      // Hold a successful IPC response until a new watch has opened the same chat.
      await page.evaluate(() => {
        const read = window.sylRemote.file;
        window.sylRemote.file = async (...args) => {
          window.sylRemote.file = read;
          const result = await read(...args);
          return new Promise((resolve) => { window.releasePreview = () => resolve(result); });
        };
      });
      await link.click();
      await page.waitForFunction(() => Boolean(window.releasePreview));
      assert.match(await preview.locator("p").innerText(), /Reading/);
      socket("thread").drop();
      await find("#remote-chat [data-remote=reload]").waitFor();
      await retired("watch loss while reading");
      await button("Try again").click();
      await link.waitFor();
      await page.evaluate(() => window.releasePreview());
      assert.equal(await preview.count(), 0, "A late file read reopened a stale preview");
      await previewFile();
      await find("[data-remote=home]").dispatchEvent("click");
      await find("#remote-chat").waitFor({ state: "detached" });
      assert.equal(await preview.count(), 0, "File preview survived panel removal");
      await open(fedora);
      await previewFile();
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      console.log(width, "Remote previews survived new messages and closed on disconnect, project or permission change, chat closure, watch loss and panel removal.");
      const remote = find("#remote-chat textarea");
      await remote.fill("Only on Fedora");
      await give(find("#remote-feed"), "drop", "attachment.txt");
      assert.match(await find("#remote-chat .file-tray").innerText(), /8 files · 20 MiB total · 10 MiB per image/);
      await open(mac);
      assert.equal(await find("#remote-chat .file-row").count(), 0);
      assert.equal(await remote.inputValue(), "");
      await open(fedora);
      assert.equal(await remote.inputValue(), "Only on Fedora");
      assert.equal(uploads.length, 0);
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      fedora.hold = () => { entered.resolve(); return release.promise; };
      fedora.failUpload = true;
      await remote.press("Enter");
      await find(".file-tray").filter({ hasText: "Uploading 1" }).waitFor();
      await entered.promise;
      await check("progress");
      release.resolve();
      await button("Retry send").waitFor();
      assert.equal(await remote.inputValue(), "Only on Fedora");
      assert.equal(commands.filter((c) => c.payload.type === "message.dispatch").length, 0);
      await check("retry");
      fedora.failUpload = false;
      await button("Retry send").click();
      await find("#remote-feed .sent-files").waitFor();
      assert.equal(await remote.inputValue(), "");
      assert.deepEqual(uploads.map((row) => row.machine), ["fedora-1", "fedora-1"]);
      assert.deepEqual(fixture.errors, []);
      assert.equal(commands.filter((c) => c.payload.type === "message.dispatch").length, 1);
      assert.doesNotMatch(await find("#remote-chat").innerText(), /signature|pending-|hidden command|private failure/);
      await remote.fill("Keep the text and file");
      await give(remote, "drop", "private.txt");
      [...fedora.sockets].find((s) => s.stream === "shell").drop();
      await button("Reconnect").waitFor();
      fedora.shell.projects[0].workspaceRoot = "/moved";
      await button("Reconnect").click();
      await find("#remote-feed article").waitFor();
      assert.equal(await remote.inputValue(), "Keep the text and file");
      assert.ok(await find("#remote-chat .send").isDisabled());
      assert.equal(uploads.length, 2);
      await button("Remove private.txt").click();
      await button("Use updated chat").click();
      await find("#remote-chat .send:enabled").waitFor();
      assert.equal(uploads.length, 2);

      const fresh = '[data-machine="fedora-1"][data-remote="open"][data-chat=""]';
      const reopen = async () => { await sidebar(); await click(fresh); };
      const launches = () => commands.filter(({ tag }) => tag === "orchestration.launchThread");
      await sidebar();
      await click('[data-machine="fedora-1"][data-remote="new"]');
      await find('[name="project"]').selectOption("side");
      await remote.fill("Check the garden plan");
      await give(remote, "drop", "garden.txt");
      for (const reenter of [false, true]) {
        const started = Promise.withResolvers(), resume = Promise.withResolvers();
        fedora.hold = () => { started.resolve(); return resume.promise; };
        await remote.press("Enter");
        await started.promise;
        await open(fedora);
        assert.equal(await remote.inputValue(), "Keep the text and file");
        assert.equal(await find("#remote-chat .file-row").count(), 0);
        if (reenter) await reopen();
        resume.resolve();
        await find(fresh + " em").filter({ hasText: "Sending" }).waitFor({ state: "detached" });
        assert.equal(launches().length, 0, "leaving a new chat during upload must cancel its launch");
        assert.equal(commands.filter((c) => c.payload.type === "message.dispatch").length, 1);
        assert.equal(fixture.pending.size, 0);
        if (!reenter) {
          assert.equal(await remote.inputValue(), "Keep the text and file");
          await reopen();
        }
        await button("Retry send").waitFor();
        assert.equal(await remote.inputValue(), "Check the garden plan");
        assert.equal(await find('[name="project"]').inputValue(), "side");
        assert.ok(await button("Remove garden.txt").isEnabled());
      }
      delete fedora.hold;
      await button("Retry send").click();
      await find("#remote-feed .sent-files").filter({ hasText: "garden.txt" }).waitFor();
      assert.equal(launches().length, 1);
      assert.equal(launches()[0].payload.projectId, "side");
      assert.equal(launches()[0].payload.initialMessage.text, "Check the garden plan");
      assert.deepEqual(fixture.errors, []);
      console.log(width, "Leaving and re-entering a new chat during upload kept the draft until one explicit retry.");
      console.log(width, "Local Codex and Claude stubs, Markdown, copy, file line, symlink refusal, tool output, upload failure, retry, changed host route and same-ID isolation passed.");
    });
  } finally {
    Object.assign(process.env, saved);
    await rm(root, { recursive: true, force: true });
  }
}
for (const width of [1170, 390]) await exercise(width);
