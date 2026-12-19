import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { taskFixture, git } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";

async function exercise(width) {
  const { profile, project, cleanup } = await taskFixture();
  const pending = join(profile, "pending-tasks.json");
  const jobs = [], confirmed = [], sent = [];
  const workProfile = "a".repeat(64), personalProfile = "b".repeat(64);
  let signIn = workProfile;
  const reply = Promise.withResolvers(), held = Promise.withResolvers();
  const compact = width < 680;
  try {
    await writeFile(pending, "incomplete");
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        attachAgents(bridge);
        bridge.ipcMain.handle("syl:accounts", (_, provider, label) =>
          label === undefined ? { accounts: [] } : { profile: signIn });
        const controller = attachTasks({
          ...bridge, profile, accounts: { resolve: async () => undefined }, accountProfile: () => signIn,
          async confirm(review) { confirmed.push(review); return true; },
          async run(input) {
            assert.equal(input.beforeStart(), true);
            const work = Promise.withResolvers();
            jobs.push({ ...work, ...input });
            input.signal.addEventListener("abort", () => work.reject(input.signal.reason), { once: true });
            return work.promise;
          },
        });
        bridge.saved = controller.saving;
        bridge.ipcMain.handle("syl:agent", (_, request) => {
          sent.push(request);
          if (request.text === "One more question") return reply.promise;
          if (request.text === "Keep the parent busy") return held.promise;
          const link = request.text === "Review the trail" ? " [notes](notes.txt)" : "";
          return { answer: "Reply to " + request.text + link, scope: signIn };
        });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const find = (s) => page.locator(s);
      const click = (s) => find(s).click();
      const input = find("#compose textarea");
      const nav = async () => { if (!await find("aside").isVisible()) await click("header [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const task = (name) => find("nav .child-row").filter({ hasText: name });
      const check = async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
          "dialog[open], header, aside, main, .child-row, .task-receipt, .task-panel, .task-actions, .task-location, #feed, #task-notice",
        )].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.className || e.nodeName)), []);
        await capture("task-" + name);
      };
      async function spawn(text, whileTyping) {
        await hide();
        await click("header [data-action=delegate]");
        const field = find(".task-panel textarea");
        await field.fill(text);
        await whileTyping?.();
        assert.equal(await field.inputValue(), text);
        await click(".task-panel [data-go]");
        await page.waitForFunction(() => !document.querySelector(".task-panel") ||
          document.querySelector(".task-note")?.textContent);
        assert.deepEqual(await find(".task-note").allTextContents(), []);
        await nav();
        await task(text).waitFor();
      }
      const notice = find("#task-notice");
      await notice.filter({ hasText: "pending-tasks.json" }).waitFor();
      assert.equal(await readFile(pending, "utf8"), "incomplete");
      await check("load-error");
      await writeFile(pending, "[]");
      await click("#task-notice button");
      await notice.waitFor({ state: "hidden" });
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await input.fill("Review the trail");
      await input.press("Enter");
      await find("#feed .response").waitFor();
      assert.equal((await snapshot()).rows.find((row) => row.chat.title === "Review the trail").chat.agent.profile, workProfile);
      await input.fill("One more question");
      await input.press("Enter");
      await find(".working").waitFor();
      await spawn("Review old notes", async () => {
        reply.resolve({ answer: "The parent has finished." });
        await find("#feed").getByText("The parent has finished.", { exact: true }).waitFor();
      });
      await task("Review old notes").filter({ hasText: "Working" }).waitFor();
      assert.equal(jobs.length, 1);
      await hide();
      await input.fill("Unsent parent note");
      await spawn("Verify distances");
      await task("Verify distances").filter({ hasText: "Working" }).waitFor();
      assert.equal(jobs.length, 2);
      assert.ok(jobs.every((job) => job.editable === false));
      assert.notEqual(jobs[0].cwd, jobs[1].cwd);
      assert.equal(await git(project, "branch", "--show-current"), "main");
      assert.equal(await readFile(join(jobs[1].cwd, "notes.txt"), "utf8"), "Committed material\n");
      await check("parallel");
      await nav();
      await click('aside [data-action="quiet"]');
      const quietList = await find("nav").innerText();
      assert.doesNotMatch(quietList, /Review old notes|Verify distances|Review the trail/, "Quiet mode hides task instructions");
      assert.equal(await find("nav .child-row").filter({ hasText: "Working" }).count(), 2);
      await check("quiet-tasks");
      await click('aside [data-action="quiet"]');
      await task("Verify distances").waitFor();
      await task("Review old notes").click();
      await find(".task-panel textarea").fill("Review the map instead");
      await click(".task-panel [data-go]");
      await task("Review the map").filter({ hasText: "Working" }).waitFor();
      assert.ok(jobs[0].signal.aborted);
      assert.equal(jobs[2].cwd, jobs[0].cwd);
      await task("Verify distances").click();
      await click(".task-panel [data-cancel]");
      await task("Verify distances").waitFor({ state: "detached" });
      assert.ok(jobs[1].signal.aborted);
      await find("nav [data-action=open]").filter({ hasText: "Review the trail" }).click();
      await nav();
      await find('nav [data-action=close][aria-label*="Review the trail"]').click();
      const delegate = find("header [data-action=delegate]");
      assert.equal(await delegate.count(), 0);
      await click("[data-action=closed]");
      await find('nav [data-action=reopen][aria-label*="Review the trail"]').click();
      assert.equal(await delegate.count(), 1);
      await click("[data-action=closed]");
      await find('nav [data-action=close][aria-label*="Review the trail"]').click();
      await task("Review the map").waitFor({ state: "detached" });
      await hide();
      await click(compact ? "header [data-action=new]" : "#new");
      await input.fill("Other chat stays in focus");
      const trailState = async () => (await snapshot()).rows.find((r) => r.chat.title === "Review the trail").sidebar;
      assert.ok(!(await trailState())?.unread, "The parent was read before the task finished");
      jobs[2].resolve({ answer: "Trail map verified" });
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("syl:workspace")).rows
        .some((r) => r.chat.history.some((m) => m.text === "Trail map verified")));
      assert.equal(await input.inputValue(), "Other chat stays in focus");
      assert.ok(await input.evaluate((el) => document.activeElement === el));
      await nav();
      assert.equal((await snapshot()).rows.find((r) => r.chat.title === "Review the trail").settled, false);
      const trail = find("nav [data-action=open]").filter({ hasText: "Review the trail" });
      assert.equal(await trail.locator(".unread").count(), 1, "A delivered task result marks its chat unread");
      await trail.click();
      await nav();
      assert.equal(await trail.locator(".unread").count(), 0, "Opening the chat reads the result");
      await hide();
      assert.equal(await input.inputValue(), "Unsent parent note");
      await find("#feed").getByText("Trail map verified", { exact: true }).waitFor();
      await click("[data-action=mode]");
      await click('[data-value="Ask to edit"]');
      await spawn("Improve the map");
      await task("Improve the map").filter({ hasText: "Needs approval" }).waitFor();
      const showing = async (category) => {
        await find("#chat-filter").selectOption(category);
        const list = await find("nav").innerText();
        await find("#chat-filter").selectOption("");
        return list;
      };
      for (const category of ["approval", "waiting"]) {
        const list = await showing(category);
        assert.match(list, /Review the trail[\s\S]*Improve the map/, "A task waiting for approval appears under " + category);
        assert.doesNotMatch(list, /Other chat stays in focus/);
      }
      assert.doesNotMatch(await showing("running"), /Review the trail/);
      await task("Improve the map").click();
      await check("approval");
      assert.equal(confirmed.length, 0);
      await click(".task-panel [data-confirm]");
      await find(".task-panel").waitFor({ state: "detached" });
      await task("Improve the map").filter({ hasText: "Working" }).waitFor();
      assert.match(await showing("running"), /Review the trail[\s\S]*Improve the map/, "A working task appears under Running");
      assert.doesNotMatch(await showing("approval"), /Review the trail/);
      assert.equal(confirmed.length, 1);
      assert.equal(jobs[3].editable, true);
      await writeFile(join(jobs[3].cwd, "notes.txt"), "Edited in a task");
      const previous = await readFile(pending);
      await writeFile(pending, "incomplete");
      jobs[3].resolve({ answer: "Added map notes\n\n[notes](notes.txt) at `notes.txt:1`" });
      await notice.filter({ hasText: "save tasks" }).waitFor({ state: "attached" });
      await task("Improve the map").filter({ hasText: "Save result" }).waitFor();
      await hide();
      await check("save-error");
      assert.equal(await readFile(pending, "utf8"), "incomplete");
      await writeFile(pending, previous);
      await click("#task-notice button");
      await notice.waitFor({ state: "hidden" });
      await task("Improve the map").waitFor({ state: "detached" });
      await find("#feed").getByText("Added map notes", { exact: true }).waitFor();
      await nav();
      // The narrow sidebar covered the chat when the first delivery saved the result.
      assert.equal(await trail.locator(".unread").count(), compact ? 1 : 0,
        compact ? "A result delivered behind the sidebar stays unread" : "A result shown in the open chat is already read");
      await trail.click();
      await hide();
      const child = find("#feed .response").filter({ hasText: "Added map notes" });
      assert.equal(await child.locator("[data-file]").count(), 0, "Task links must not preview the parent checkout");
      assert.match(await child.locator(".markdown").innerText(), /\[notes\]\(notes\.txt\)/);
      assert.equal(await child.locator(".markdown code").innerText(), "notes.txt:1");
      await restart();
      const selected = (await snapshot()).rows.find((r) => r.chat.title === "Review the trail");
      assert.equal(selected.chat.history.filter((m) => m.task).length, 3);
      assert.equal(selected.chat.history.filter((m) => m.text === "Trail map verified").length, 1);
      assert.equal(selected.draft, "Unsent parent note");
      assert.equal(await readFile(join(project, "notes.txt"), "utf8"), "Private unsaved work\n");
      assert.equal(await readFile(join(jobs[3].cwd, "notes.txt"), "utf8"), "Edited in a task");
      await child.waitFor();
      assert.equal(await child.locator("[data-file]").count(), 0);
      const parent = find("#feed .response").filter({ hasText: "Reply to Review the trail" });
      await parent.getByRole("button", { name: "Open notes.txt:1" }).click();
      await find(".file-preview mark").filter({ hasText: "Private unsaved work" }).waitFor();
      await click(".file-preview button");
      await find(".task-receipt summary").last().click();
      await find(".task-receipt[open]").last().scrollIntoViewIfNeeded();
      await check("result");
      assert.equal(jobs.length, 4);

      await spawn("Wait for my approval");
      await task("Wait for my approval").filter({ hasText: "Needs approval" }).waitFor();
      await hide();
      const unsent = await input.inputValue();
      await input.fill("Keep the parent busy");
      await input.press("Enter");
      await find(".working").waitFor();
      await nav();
      for (const category of ["running", "approval"])
        assert.match(await showing(category), /Review the trail[\s\S]*Wait for my approval/, "Its own reply and its task both count under " + category);
      await hide();
      held.resolve({ answer: "Parent reply finished", scope: signIn });
      await find("#feed").getByText("Parent reply finished", { exact: true }).waitFor();
      await input.fill(unsent);
      await nav();
      assert.equal(await trail.locator(".unread").count(), 0, "The parent is read before it closes");
      await find('nav [data-action=close][aria-label*="Review the trail"]').click();
      await task("Wait for my approval").waitFor({ state: "detached" });
      await hide();
      await click(compact ? "header [data-action=new]" : "#new");
      await nav();
      await click("[data-action=closed]");
      await task("Wait for my approval").click();
      await find(".task-panel textarea").fill("Wait for my approval");
      await click(".task-panel [data-go]");
      await find(".task-panel").waitFor({ state: "detached" });
      await nav();
      await click("[data-action=closed]");
      const back = await task("Wait for my approval").filter({ hasText: "Needs approval" }).waitFor({ timeout: 4000 })
        .then(() => true, () => false);
      assert.ok(back, "A closed parent returns to the list when its task asks for approval again");
      assert.equal(await trail.locator(".unread").count(), 1, "A closed parent comes back unread when its task asks again");
      assert.match(await showing("approval"), /Review the trail[\s\S]*Wait for my approval/);
      await trail.click();
      await nav();
      await find('nav [data-action=close][aria-label*="Review the trail"]').click();
      await find("#compose .notice").filter({ hasText: "Closed" }).waitFor();
      await click("[data-action=closed]");
      await task("Wait for my approval").click();
      await find(".task-panel textarea").fill("Wait for my approval");
      await click(".task-panel [data-go]");
      await find(".task-panel").waitFor({ state: "detached" });
      await nav();
      await click("[data-action=closed]");
      await task("Wait for my approval").filter({ hasText: "Needs approval" }).waitFor();
      await hide();
      assert.doesNotMatch(await find("#compose .notice").innerText(), /Closed/, "The chat on screen is shown as reopened");
      assert.equal(await find("header [data-action=delegate]").count(), 1);
      await hide();
      await restart();
      await find("#feed").getByText(/Task interrupted/).waitFor();
      await find("nav .child-row").waitFor({ state: "detached" });
      assert.equal(confirmed.length, 1);
      assert.equal(jobs.length, 4);
      await click("[data-action=mode]");
      await click('[data-value="Read only"]');
      await spawn("Recover a reply");
      await task("Recover a reply").filter({ hasText: "Working" }).waitFor();
      await hide();
      await page.evaluate(() => {
        window.sylWorkspace.save = () => ({ error: "Disk full" });
      });
      jobs[4].resolve({ answer: "Recovered from pending tasks" });
      await find("#saving").filter({ hasText: "Disk full" }).waitFor();
      await notice.waitFor();
      assert.equal(JSON.parse(await readFile(pending, "utf8"))[0].answer, "Recovered from pending tasks");
      const original = await snapshot();
      const replaceWorkspace = (value) => page.evaluate((workspace) =>
        sessionStorage.setItem("syl:workspace", JSON.stringify(workspace)), value);
      const unrelated = { id: original.selected, machineId: "local", project: null, title: "New chat",
        history: [{ role: "user", text: "Different workspace" }] };
      await replaceWorkspace({ selected: unrelated.id, projects: [],
        rows: [{ chat: unrelated, settled: false, draft: "" }] });
      await restart();
      await find("#feed").getByText("Different workspace", { exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector("#task-notice").hidden ||
        document.querySelector(".task-receipt"));
      assert.equal(await find(".task-receipt, nav .child-row").count(), 0);
      assert.equal(await find("#feed").getByText("Recovered from pending tasks").count(), 0);
      assert.equal(JSON.parse(await readFile(pending, "utf8"))[0].answer, "Recovered from pending tasks");
      await notice.filter({ hasText: "original workspace" }).waitFor();
      await click("#task-notice button");
      await find("#task-notice button:enabled").waitFor();
      assert.deepEqual((await snapshot()).rows[0].chat, unrelated);
      await check("unmatched");
      await replaceWorkspace(original);
      await restart();
      await find("#feed").getByText("Recovered from pending tasks", { exact: true }).waitFor();
      await find("nav .child-row").waitFor({ state: "detached" });
      assert.deepEqual(JSON.parse(await readFile(pending, "utf8")), []);
      const recovered = (await snapshot()).rows.find((r) => r.chat.title === "Review the trail");
      assert.equal(recovered.chat.history.filter((m) => m.text === "Recovered from pending tasks").length, 1);
      assert.equal(recovered.chat.history.filter((m) => m.task?.instruction === "Wait for my approval").length, 1);
      assert.equal(recovered.draft, "Unsent parent note");
      assert.equal(jobs.length, 5);
      console.log(width, "parallel branches, redirect, cancel, approval, focus, storage errors, retry and reload passed.");

      // Restoring the unrelated workspace dropped this project's grant.
      await click("header [data-action=attach]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await find("#project-picker").waitFor({ state: "detached" });
      const verify = find("#agent-settings[open] .apply").filter({ hasText: "Verify sign-in" });
      const copy = { id: "chat-200", machineId: "local", project, title: "Reviewed copy",
        history: [{ role: "user", text: "Private question" }, { role: "assistant", text: "Private answer" }] };
      const freshCopy = async () => {
        await replaceWorkspace({ selected: copy.id, projects: original.projects,
          rows: [{ chat: copy, settled: false, draft: "" }] });
        await restart();
      };
      for (const queued of [false, true]) {
        const count = sent.length, started = jobs.length;
        await freshCopy();
        await page.evaluate(() => {
          window.sylAgents.accounts = () => {
            document.body.dataset.checkingProfile = "true";
            return new Promise(() => {});
          };
        });
        const prompts = ["Interrupted first reply"];
        await input.fill(prompts[0]);
        await input.press("Enter");
        await find("body[data-checking-profile]").waitFor();
        if (queued) {
          prompts.push("Private follow-up");
          await input.fill(prompts[1]);
          await input.press("Enter");
        }
        assert.equal((await snapshot()).rows[0].inFlight, prompts[0]);
        await delegate.click();
        await find("#compose .notice").filter({ hasText: "stop it before delegating" }).waitFor();
        assert.equal(await find("dialog[open]").count(), 0);
        signIn = personalProfile;
        await restart();
        const send = () => queued ? click("[data-action=queue-toggle]") : input.press("Enter");
        const recovered = (await snapshot()).rows[0];
        assert.deepEqual(recovered.chat, copy);
        assert.equal(recovered.draft, queued ? "" : prompts[0]);
        assert.deepEqual(recovered.queue, queued ? prompts : undefined);
        await send();
        await verify.waitFor();
        await page.keyboard.press("Escape");
        await delegate.click();
        assert.equal(await find(".task-panel[open]").count(), 0, "Delegation bypassed verification");
        await verify.waitFor();
        await check(queued ? "verify-queue" : "verify-draft");
        await page.keyboard.press("Escape");
        await send();
        await verify.waitFor();
        await page.keyboard.press("Escape");
        assert.deepEqual((await snapshot()).rows[0], recovered);

        signIn = workProfile;
        await delegate.click();
        await verify.click();
        const verified = (await snapshot()).rows[0];
        assert.equal(verified.chat.agent.profile, workProfile);
        assert.deepEqual(verified, { ...recovered, chat: { ...copy, agent: verified.chat.agent } });
        assert.equal(await find(".task-panel[open]").count(), 0);
        assert.equal(sent.length, count);
        assert.equal(jobs.length, started);
        assert.deepEqual(JSON.parse(await readFile(pending, "utf8")), []);
        await restart();
        await spawn("Check the project");
        await task("Check the project").filter({ hasText: "Working" }).waitFor();
        await hide();
        assert.equal(jobs.length, started + 1);
        assert.deepEqual(jobs.at(-1).history, []);
        assert.equal(sent.length, count);
        await send();
        await find("#feed").getByText("Reply to " + prompts.at(-1), { exact: true }).waitFor();
        assert.deepEqual(sent.slice(count).map((r) => r.text), prompts);
        assert.ok(sent.slice(count).every((r) => r.options.profile === workProfile));
        assert.deepEqual(sent[count].history, copy.history);
        jobs.at(-1).resolve({ answer: "Project checked" });
        await find("#feed").getByText("Project checked", { exact: true }).waitFor();
        await find("nav .child-row").waitFor({ state: "detached" });
        console.log(width, queued ? "Recovered queue" : "Recovered draft",
          "stayed paused through dismissal and verification. A separate task and explicit send used Work.");
      }

      await freshCopy();
      const started = jobs.length, count = sent.length;
      await delegate.click();
      await verify.click();
      assert.equal((await snapshot()).rows[0].chat.agent.profile, workProfile);
      assert.equal(await find(".task-panel[open]").count(), 0);
      await delegate.click();
      await find(".task-panel textarea").fill("Check before starting");
      signIn = personalProfile;
      await click(".task-panel [data-go]");
      await find("#feed").getByText(/account sign-in changed/).waitFor();
      await find("nav .child-row").waitFor({ state: "detached" });
      const failed = (await snapshot()).rows[0].chat;
      assert.equal(failed.agent.profile, workProfile);
      assert.equal(failed.history.at(-1).task.stage, "failed");
      assert.equal(failed.history.at(-1).task.folder, undefined);
      assert.equal(jobs.length, started);
      await check("changed-sign-in");
      signIn = workProfile;
      await spawn("Retry with Work");
      await task("Retry with Work").filter({ hasText: "Working" }).waitFor();
      await hide();
      assert.equal(jobs.length, started + 1);
      assert.equal(sent.length, count);
      jobs.at(-1).resolve({ answer: "Retry completed" });
      await find("#feed").getByText("Retry completed", { exact: true }).waitFor();
      await find("nav .child-row").waitFor({ state: "detached" });
      console.log(width, "A fresh copy required verification. A later switch stopped startup before folder creation. Restoring Work allowed retry.");
    });
  } finally {
    await cleanup();
  }
}
for (const width of [1170, 390]) await exercise(width);
