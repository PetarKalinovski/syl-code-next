import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";

async function exercise(width) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-queue-")));
  const env = { ...process.env };
  try {
    const project = join(dir, "Notes");
    await mkdir(project);
    const bin = await installEditFixture(dir);
    await writeFile(join(project, ".fixture"), bin);
    const hold = () => writeFile(join(bin, "hold"), "");
    const release = () => rm(join(bin, "hold"));
    const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n")
      .map((line) => {
        const request = JSON.parse(line);
        const messages = JSON.parse(request.input.slice(request.input.indexOf("\n") + 1));
        return { ...request, messages, text: messages.at(-1).text };
      });
    const approvals = [];
    const events = [];
    let decision;
    Object.assign(process.env, { PATH: bin, HOME: dir, TMPDIR: dir });
    await headlessDesktop({
      profile: dir, width, choose: () => project,
      setup(bridge) {
        const send = bridge.contents.send;
        bridge.contents.send = (name, data) => {
          if (name === "syl:progress") events.push(data);
          send(name, data);
        };
        attachAgents({
          ...bridge, accounts: agentAccounts(dir),
          approve(info, signal, text) {
            approvals.push({ info, signal, text });
            return decision?.promise ?? true;
          },
        });
      },
    }, async ({ page, capture, restart, snapshot }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const input = find("#compose textarea");
      const submit = async (text) => { await input.fill(text); await input.press("Enter"); };
      const streaming = () => find(".partial").filter({ hasText: "Reading the sample" }).waitFor();
      const status = (label) => find('.row [aria-current=true] .turn-status').filter({ hasText: label })
        .waitFor({ state: "attached" });
      const sent = () => find(".sent").allTextContents();
      const pending = () => find(".queue-edit .clip").allTextContents();
      const sidebar = async () => { if (width < 680) await click("header [data-action=show]"); };
      const newChat = () => click(width < 680 ? "header [data-action=new]" : "#new");
      const row = (title) => find(".row").filter({ hasText: title });
      const choose = async (title) => { await sidebar(); await row(title).locator("[data-action=open]").click(); };
      const toggle = () => click("[data-action=queue-toggle]");
      const confirm = async () => {
        await click("#message-dialog [data-confirm]");
        await find("#message-dialog").waitFor({ state: "detached" });
      };
      const noOverflow = async () => {
        for (const selector of ["#compose", ".controls", ".follow-ups", "#bottom"]) {
          assert.ok(await find(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), selector);
        }
        assert.ok(await input.evaluate((el) => el.getBoundingClientRect().bottom < innerHeight));
        assert.ok(await find(".send").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
      };

      const first = "Speed up search in the notes list";
      const second = "Cover blank queries and emoji 🌱";
      const third = "Summarize what changed";
      const draft = "Keep the keyboard shortcuts too";
      await hold();
      await submit(first);
      await streaming();
      await status("Working");
      assert.ok(await input.isEnabled());
      assert.equal(await input.inputValue(), "");
      await submit("Add a search test");
      await submit("Skip this step");
      await input.fill(third);
      await click(".queue-send");
      await click('[data-action=queue-remove][data-index="1"]');
      await input.fill(draft);
      await click(".queue-edit[data-index='0']");
      await find("#message-dialog textarea").fill("");
      assert.ok(await find("#message-dialog [data-confirm]").isDisabled());
      await find("#message-dialog textarea").fill(second);
      await confirm();
      assert.deepEqual(await pending(), [second, third]);
      assert.deepEqual(await sent(), [first]);
      assert.equal(await input.inputValue(), draft);
      assert.equal((await calls()).length, 1);
      await noOverflow();
      assert.ok(await find(".partial").evaluate((node) =>
        node.getBoundingClientRect().bottom <= document.querySelector("#feed").getBoundingClientRect().bottom));
      await find(".queue-send").evaluate((node) => Promise.all(node.getAnimations().map((a) => a.finished)));
      await capture("follow-ups");
      await page.setViewportSize({ width: width === 390 ? 360 : 712, height: 390 });
      await noOverflow();
      await page.waitForFunction(() => document.querySelector(".partial").getBoundingClientRect().bottom
        <= document.querySelector("#feed").getBoundingClientRect().bottom + 1);
      await capture("short-queue");
      await page.setViewportSize({ width, height: 820 });
      await toggle();
      await find(".queue-header").filter({ hasText: "Paused" }).waitFor();
      await toggle();
      await newChat();
      await submit("Another conversation");
      await streaming();
      await input.fill("An unrelated draft");
      await sidebar();
      assert.equal(await find(".row .turn-status[data-state=Working]").count(), 2);
      const search = find("#search");
      await search.fill("BLANK QUERIES");
      assert.deepEqual(await find(".row .clip").allTextContents(), [first]);
      await search.fill("unmatched search");
      assert.equal(await find("nav .results p").innerText(), "No chats found");
      await release();
      await page.waitForFunction((title) => JSON.parse(sessionStorage.getItem("syl:workspace")).rows
        .some(({ chat }) => chat.title === title && chat.history.length === 6), first);
      assert.equal(await search.inputValue(), "unmatched search");
      await search.fill("emoji 🌱");
      await row(first).locator(".turn-status[data-state=Finished]").waitFor();
      await search.fill("");
      await status("Finished");
      if (width < 680) await click('button[data-action=hide]');
      assert.equal(await input.inputValue(), "An unrelated draft");
      await choose(first);
      assert.equal(await input.inputValue(), draft);
      assert.deepEqual(await sent(), [first, second, third]);
      assert.deepEqual(await pending(), []);
      const history = await calls();
      assert.deepEqual(history.map(({ text }) => text), [first, "Another conversation", second, third]);
      assert.deepEqual(history[3].messages.map(({ text }) => text), [first, "Read only", second, "Read only", third]);
      assert.deepEqual(history[1].messages, [{ role: "user", text: "Another conversation" }]);
      assert.equal((await snapshot()).rows.find(({ chat }) => chat.title === first).chat.machineId, "local");

      await hold();
      await submit("Inspect the cache");
      await streaming();
      await submit("Update the docs");
      await click(".queue-edit");
      await find("#message-dialog textarea").fill("Document the cache limit");
      await release();
      await find(".working").waitFor({ state: "detached" });
      await confirm();
      await status("Paused");
      assert.equal((await calls()).length, 5);
      await toggle();
      await status("Finished");
      assert.equal((await calls()).at(-1).text, "Document the cache limit");

      await hold();
      await submit("Investigate the index");
      await streaming();
      const old = events.at(-1);
      await submit("Check indexing on startup");
      await input.fill("Focus on the query parser first");
      await click("[data-action=replace]");
      await capture("stop-and-send");
      await click("#message-dialog [data-cancel]");
      assert.equal(await input.inputValue(), "Focus on the query parser first");
      assert.equal((await calls()).length, 7);
      await click("[data-action=replace]");
      await confirm();
      await find(".sent").last().filter({ hasText: "Focus on the query parser first" }).waitFor();
      await streaming();
      assert.notEqual(events.at(-1).turnId, old.turnId);
      await page.evaluate((old) => window.deliver("syl:progress", [
        { ...old, reset: true, delta: "Stale update", action: "Waiting for approval" },
      ]), old);
      await status("Working");
      await release();
      await status("Paused");
      assert.deepEqual(await pending(), ["Check indexing on startup"]);
      assert.ok(!(await sent()).includes("Investigate the index"));
      assert.equal((await sent()).at(-1), "Focus on the query parser first");
      assert.equal((await calls()).length, 8);
      await click("[data-action=queue-remove]");

      await hold();
      await submit("Handle errors in search");
      await streaming();
      await find("#feed").evaluate((feed) => {
        if (feed.scrollHeight - feed.clientHeight < 100) throw new Error("Expected a scrollable conversation");
        feed.scrollTop = 0;
      });
      await submit("Check the error message");
      assert.equal(await find("#feed").evaluate((feed) => feed.scrollTop), 0);
      await submit("Double-check navigation");
      await input.fill("Leave this text alone");
      await writeFile(join(bin, "fail"), "");
      await release();
      await status("Failed");
      assert.deepEqual(await pending(), ["Check the error message", "Double-check navigation"]);
      assert.equal(await input.inputValue(), "Leave this text alone");
      assert.equal((await calls()).length, 10);
      assert.doesNotMatch(await find(".notice").innerText(), /Private/);
      await capture("queue-paused");
      await rm(join(bin, "fail"));
      await toggle();
      await status("Finished");
      assert.equal((await calls()).length, 12);
      assert.equal((await sent()).filter((text) => text === "Check the error message").length, 1);
      assert.equal(await input.inputValue(), "Leave this text alone");

      await hold();
      await submit("Read in the background");
      await streaming();
      await submit("Pause on close");
      await sidebar();
      await row(first).locator("[data-action=close]").click();
      await click("[data-action=closed]");
      await row(first).locator("[data-action=reopen]").click();
      await click("[data-action=closed]");
      await row(first).locator("[data-action=open]").click();
      await release();
      await status("Paused");
      assert.deepEqual(await pending(), ["Pause on close"]);
      assert.equal((await calls()).length, 13);
      await click("[data-action=queue-remove]");

      await newChat();
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await click("[data-action=models]");
      await click('[data-value="Claude Code"]');
      await click("[data-action=models]");
      await click("[data-action=agent-settings]");
      await find("#agent-settings [name=remember]").check();
      await click("#agent-settings .apply");
      await click("[data-action=mode]");
      await click('[data-value="Ask to edit"]');
      const approved = "Change the note title";
      const refused = "Update the placeholder";
      decision = Promise.withResolvers();
      await submit(approved);
      await status("Approval");
      await submit(refused);
      await input.fill("Keep my unsent question");
      await sidebar();
      await capture("queue-approval");
      if (width < 680) await click('button[data-action=hide]');
      const initial = decision;
      decision = Promise.withResolvers();
      initial.resolve(true);
      await find(".response").first().waitFor();
      await status("Approval");
      assert.deepEqual(approvals.map((item) => item.text), [approved, refused]);
      assert.ok(approvals.every(({ info }) => info.provider === "Claude Code" && info.cwd === project));
      const revised = "Check the spacing on the new title";
      const repeated = "Check the spacing";
      await submit(repeated);
      await submit(repeated);
      await input.fill("Keep my unsent question");
      await click('.queue-edit[data-index="1"]');
      await find("#message-dialog textarea").fill(revised);
      decision.resolve(false);
      await status("Declined · 3 queued");
      await confirm();
      const retry = [refused, repeated, revised];
      assert.deepEqual(await pending(), retry);
      const held = await snapshot();
      assert.deepEqual(held.rows.find((row) => row.chat.id === held.selected).queue, retry);
      assert.equal(await input.inputValue(), "Keep my unsent question");
      assert.equal((await calls()).length, 14);
      assert.equal(await readFile(join(project, "sample.txt"), "utf8"), "Claude edit");
      decision = null;
      await toggle();
      await status("Finished");
      assert.deepEqual(approvals.map((item) => item.text), [approved, refused, ...retry]);
      const resumed = (await calls()).slice(14);
      assert.ok(resumed.every((call) => call.args.includes("--resume")));
      assert.deepEqual(resumed.map((call) => call.messages), retry.map((text) => [{ role: "user", text }]));
      assert.deepEqual(await sent(), [approved, ...retry]);
      assert.equal(await input.inputValue(), "Keep my unsent question");

      await hold();
      await submit("Verify the new placeholder");
      await streaming();
      await submit("Draft a commit message");
      await input.fill("Keep this through restart");
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("syl:workspace")).rows
        .some((row) => row.draft === "Keep this through restart"));
      const count = (await calls()).length;
      await restart();
      await status("Stopped");
      assert.deepEqual(await pending(), ["Verify the new placeholder", "Draft a commit message"]);
      assert.equal(await input.inputValue(), "Keep this through restart");
      assert.deepEqual(await sent(), [approved, ...retry]);
      assert.equal((await calls()).length, count);
      await release();
      await choose("Another conversation");
      assert.equal(await input.inputValue(), "An unrelated draft");
      assert.deepEqual(await pending(), []);
      await choose(approved);
      assert.equal(await input.inputValue(), "Keep this through restart");
      assert.equal((await calls()).length, count);
      assert.equal(approvals.length, 6);
      const recovered = await snapshot();
      const active = recovered.rows.find((row) => row.chat.id === recovered.selected);
      assert.equal(active.chat.agentSession, undefined);
      assert.equal(active.inFlight, undefined);

      await newChat();
      await hold();
      await submit("Start a fresh chat");
      await streaming();
      await submit("Wait for saving");
      await input.fill("My unsent draft");
      await page.evaluate(() => {
        const save = window.sylWorkspace.save;
        window.sylWorkspace.save = (state) => {
          if (state.rows.some((row) => row.inFlight === "Wait for saving")) {
            window.sylWorkspace.save = save;
            return { error: "Test storage failure" };
          }
          return save(state);
        };
      });
      await release();
      await status("Failed");
      assert.deepEqual(await sent(), ["Start a fresh chat"]);
      assert.deepEqual(await pending(), ["Wait for saving"]);
      assert.equal(await input.inputValue(), "My unsent draft");
      assert.equal((await calls()).length, count + 1);
      await toggle();
      await status("Finished");
      assert.deepEqual(await sent(), ["Start a fresh chat", "Wait for saving"]);
      assert.equal((await calls()).length, count + 2);

      await hold();
      await submit("Finish before confirmation");
      await streaming();
      await input.fill("Possibly replace this");
      await click("[data-action=replace]");
      await release();
      await status("Finished");
      await click("#message-dialog [data-confirm]");
      await find("#message-dialog [data-finished]").waitFor();
      await click("#message-dialog [data-cancel]");
      assert.equal(await input.inputValue(), "Possibly replace this");
      assert.equal((await calls()).length, count + 3);

      await hold();
      await submit("A request to stop");
      await streaming();
      await submit("A queued question");
      await input.fill("Keep typing");
      await sidebar();
      await search.fill("queued QUESTION");
      await status("Working");
      if (width < 680) await click('button[data-action=hide]');
      await click('[data-action=stop]');
      await status("Stopped");
      await release();
      assert.equal(await search.inputValue(), "queued QUESTION");
      assert.deepEqual(await pending(), ["A request to stop", "A queued question"]);
      assert.equal(await input.inputValue(), "Keep typing");
      assert.equal((await calls()).length, count + 4);
      console.log(width, "Concurrent projectless chats, draft promotion, search while advancing and stopping, ordered follow-ups with edit, remove, pause and resume, completion during edit, confirmed replacement, stale progress, failed retry, close/reopen, refusal during an edit of identical follow-ups, saved order, per-turn Claude approval and session resume, paused reload, save refusal and stop races passed. Verified actual fixture CLI prompts and histories.");
    });
  } finally {
    for (const key of ["PATH", "HOME", "TMPDIR"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
