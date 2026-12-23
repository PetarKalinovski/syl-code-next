import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { agentAccounts, ownerKey } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { installStatusClis, listsModels, sampleStatus } from "./status-fixture.mjs";
import { taskFixture } from "./task-fixture.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

// Records each prompt and answers with its number. `fail` makes it fail and
// `hold` keeps it working until that file is gone, or just the runs with the text in it.
const agent = `const fs = require("node:fs"), args = process.argv.slice(2);
const claude = args.includes("--output-format"), input = fs.readFileSync(0, "utf8");
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ claude, args, input, home: process.env.CLAUDE_CONFIG_DIR }) + "\\n");
const say = (value) => console.log(JSON.stringify(value));
const id = "1657dc53-2040-489a-9d79-e66dcd6bc002", text = "Answer " + fs.readFileSync(__dirname + "/calls", "utf8").trim().split("\\n").length;
if (claude) say({ type: "system", subtype: "init", session_id: id });
else say({ type: "thread.started", thread_id: id });
(function finish() {
  let hold;
  try { hold = fs.readFileSync(__dirname + "/hold", "utf8"); } catch {}
  if (hold !== undefined && input.includes(hold)) return setTimeout(finish, 25);
  if (fs.existsSync(__dirname + "/fail")) process.exit(3);
  if (claude) return say({ type: "result", subtype: "success", is_error: false, result: text, session_id: id });
  say({ type: "item.completed", item: { id: "a", type: "agent_message", text } });
  say({ type: "turn.completed", usage: {} });
})();
`;

async function exercise(width) {
  const { project, profile, cleanup } = await taskFixture();
  const dir = dirname(profile), bin = join(dir, "bin");
  for (const name of ["bin", "work", "spaced", ".claude", ".codex"]) await mkdir(join(dir, name));
  await symlink(gitPath, join(bin, "git"));
  await writeFile(join(bin, "agent.cjs"), agent);
  await writeFile(join(dir, ".codex/auth.json"), "synthetic fixture");
  await installStatusClis(bin, { codex: join(bin, "agent.cjs"), claude: join(bin, "agent.cjs") });
  const signIns = sampleStatus();
  const report = () => writeFile(join(bin, "status.json"), JSON.stringify(signIns));
  await report();
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ "Claude Code": {
    Work: join(dir, "work"), "Current  CLI sign-in": join(dir, "spaced") } }));
  const env = process.env;
  process.env = { ...env, HOME: dir, PATH: bin, TMPDIR: dir };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_HOME"]) delete process.env[key];
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map((line) => {
    const call = JSON.parse(line);
    const lines = call.input.slice(call.input.indexOf("Answer the last user message")).split("\n");
    // The conversation, the quoted chats and the files are one line each, below what they are.
    const below = (start) => {
      const index = lines.findIndex((line) => line.startsWith(start));
      return index < 0 ? null : JSON.parse(lines[index + 1]);
    };
    return { ...call, messages: JSON.parse(lines[1]), quotes: below("The user quoted other chats"), files: below("Attached files") };
  });
  const last = async () => (await calls()).at(-1);
  const flag = (name, on = true) => on ? writeFile(join(bin, name), on === true ? "" : on) : rm(join(bin, name));
  let lookUp = (provider, run) => run(), stop = (run) => run();
  try {
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        const ipcMain = { ...bridge.ipcMain, handle: (name, handler) => bridge.ipcMain.handle(name,
          name === "syl:owner" ? (...args) => lookUp(args[1], () => handler(...args)) :
            name === "syl:stop" ? (...args) => stop(() => handler(...args)) : handler) };
        attachAgents({ ...bridge, ipcMain, accounts, approve: () => false, status: listsModels(accounts, {
          Codex: { "test-coder": "Test Coder" }, "Claude Code": { opus: "Opus", sonnet: "Sonnet" } }) });
      },
    }, async ({ page, snapshot, capture, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const input = find("#compose textarea"), send = find("#compose .send");
      const current = async () => {
        const state = await snapshot();
        return state.rows.find(({ chat }) => chat.id === state.selected);
      };
      const nav = async () => { if (!await find("aside").isVisible()) await click("main [data-action=show]"); };
      const open = async (title) => {
        await nav();
        await find(".row").filter({ hasText: title }).locator("[data-action=open]").click();
      };
      const newChat = async () => {
        await page.keyboard.press("ControlOrMeta+Shift+o");
        await find(".response").first().waitFor({ state: "detached" });
      };
      const pickAgent = async (provider, account) => {
        await click("#compose [data-action=models]");
        await click(`#model-picker [data-provider="${provider}"]`);
        if (account !== undefined) await find("#model-picker [name=account]").selectOption({ value: account });
        await click('#model-picker [data-model=""]');
        await find("#model-picker").waitFor({ state: "detached" });
      };
      const submit = async (text, answers) => {
        await input.fill(text);
        await send.click();
        await find(".response").nth(answers - 1).waitFor();
        await find(".byline.working").waitFor({ state: "detached" });
      };
      const picker = find("#reference-picker"), search = picker.locator("input");
      const choice = (name) => picker.locator(".reference-list button").filter({ hasText: name });
      const names = () => picker.locator(".reference-list button > span > .clip").allInnerTexts();
      const openPicker = async () => { await click("#compose [data-action=reference]"); await search.waitFor(); };
      const done = async () => { await picker.locator(".confirm").click(); await picker.waitFor({ state: "detached" }); };
      const reference = async (...titles) => {
        await openPicker();
        for (const title of titles) await choice(title).click();
        await done();
      };
      const tray = find("#compose .references");
      const chips = () => tray.locator(".chat-chip bdi").allInnerTexts();
      const sentChips = (index) => find(".sent").nth(index).locator(".chat-chip");
      const store = async (change) => {
        const state = await snapshot();
        change(state);
        await page.evaluate((value) => sessionStorage.setItem("syl:workspace", JSON.stringify(value)), state);
        await restart();
      };
      const fits = async () => {
        for (const selector of ["html", "#compose", "#compose .composer", "#compose .controls", "#feed", "#reference-picker", "#message-dialog"]) {
          for (const node of await find(selector).all())
            assert.ok(await node.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), selector + " overflows");
        }
        for (const name of await find(".chat-chip bdi:visible").all())
          assert.ok(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "A title is cut off");
        const receiver = tray.locator("p");
        if (await receiver.isVisible()) assert.ok(await receiver.evaluate((el) => {
          const { top, bottom, left } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(left + 4, top + 4)) && el.contains(document.elementFromPoint(left + 4, bottom - 4));
        }) || await find("dialog[open]").count(), "The receiver is out of sight");
        const boxes = await find("#compose .controls > button:visible").evaluateAll((all) => all.map((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          return { left, right, top, bottom };
        }));
        for (const [i, a] of boxes.entries()) {
          assert.ok(a.left >= 0 && a.right <= page.viewportSize().width && a.right - a.left >= 24, "A control is cut off");
          for (const b of boxes.slice(i + 1)) assert.ok(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1, "Controls overlap");
        }
      };

      // The very first reply arrives behind the picker, from an agent nobody has checked yet.
      await pickAgent("Claude Code", "Work");
      await flag("hold");
      await input.fill("Palette for the client");
      await send.click();
      await find(".byline.working").waitFor();
      await newChat();
      await pickAgent("Codex");
      await openPicker();
      const note = picker.locator("[role=status]");
      assert.deepEqual([await names(), await note.innerText()], [[], "No other chats on this computer have messages yet."]);
      await flag("hold", false);
      await choice("Palette").filter({ hasText: "By Claude Code · Work" }).waitFor();
      assert.equal(await note.innerText(), "");
      await done();

      // A chat of each kind: with a project, closed, long, imported and private.
      const place = { machineId: "local", project: null };
      const talk = (question, answer, provider) => [{ role: "user", text: question }, { role: "assistant", text: answer, ...(provider && { provider }) }];
      const key = "b".repeat(64);
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await find("#project-picker").waitFor({ state: "detached" });
      await store((state) => {
        state.legacyProjects = [{ key, name: "Orchard" }];
        state.rows.push(...[
          { chat: { ...place, id: "chat-11", project, title: "Garden plan", model: "Codex", history: talk("Where does the hedge go?", "By the north wall.", "Codex") }, settled: false },
          { chat: { ...place, id: "chat-12", title: "Colour choices", model: "Codex", history: talk("Which blue?", "Cobalt suits it.", "Codex") }, settled: true },
          { chat: { ...place, id: "chat-13", title: "Long log", model: "Codex",
            history: Array.from({ length: 60 }, (_, i) => talk(`Entry ${i} `.padEnd(3000, "."), `Noted ${i}`, "Codex")).flat() }, settled: false },
          { chat: { ...place, id: "chat-14", title: "Copied notes", legacy: { key, importedMessages: 2, project: key }, history: talk("Old question", "Old answer") }, settled: false },
          { chat: { ...place, id: "chat-16", title: "Nobody checked", model: "Codex", unverified: true, history: talk("Whose is this?", "Hard to say.", "Codex") }, settled: false },
          { chat: { ...place, id: "chat-15", title: "Untouched diary", model: "Codex", history: talk("PRIVATE DIARY", "Kept.", "Codex") }, settled: false },
        ].map((row) => ({ ...row, draft: "" })));
      });

      // A conversation of the Work account.
      await open("Palette for the client");
      assert.equal((await last()).home, join(dir, "work"));
      const work = await current();
      assert.match(work.chat.owner, /^[a-f0-9]{64}$/);

      // Quote it for the other account, with a closed and a long chat.
      await newChat();
      await pickAgent("Claude Code", "");
      await openPicker();
      assert.match(await picker.innerText(), /shared with Claude Code · Current CLI sign-in when you send/);
      assert.deepEqual((await names()).toSorted(), ["Colour choices", "Copied notes", "Garden plan", "Long log", "Nobody checked", "Palette for the client", "Untouched diary"]);
      await choice("Palette").filter({ hasText: "By Claude Code · Work" }).waitFor();
      assert.match(await choice("Palette").innerText(), /Other account/);
      assert.match(await choice("Garden plan").innerText(), /By Codex, account not known · Notes/);
      assert.match(await choice("Colour choices").innerText(), /No project · Closed/);
      assert.match(await choice("Copied notes").innerText(), /Imported from Syl Code · Orchard/);
      assert.match(await choice("Nobody checked").innerText(), /By Codex, account not known · No project/);
      await fits();
      await capture("references-picker");
      for (const [words, found] of [["GARDEN plan", ["Garden plan"]], ["cobalt", ["Colour choices"]], ["north wall", ["Garden plan"]], ["hedge north", []],
        ["orchard", ["Copied notes"]], ["nothing like this", []]]) {
        await search.fill(words);
        assert.deepEqual(await names(), found, words);
      }
      assert.equal(await picker.locator("[role=status]").innerText(), "No matching chats.");
      await search.fill("cobalt");
      await search.press("Enter");
      assert.equal(await choice("Colour").getAttribute("aria-pressed"), "true");
      await search.fill("");
      for (const title of ["Palette", "Long log", "Garden plan"]) await choice(title).click();
      await done();
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "TEXTAREA");
      assert.deepEqual(await chips(), ["Colour choices", "Palette for the client", "Long log", "Garden plan"]);
      assert.match(await tray.innerText(), /^Shared with Claude Code · Current CLI sign-in when you send/);
      assert.match(await tray.locator(".chat-chip").nth(2).innerText(), /Newest \d+ of 120 messages, the oldest shortened/);
      await tray.getByRole("button", { name: "Remove Garden plan" }).click();
      assert.deepEqual(await chips(), ["Colour choices", "Palette for the client", "Long log"]);
      assert.ok(await send.isDisabled(), "Chats alone are not a message");
      await fits();
      await capture("references-composer");
      await input.fill("Which palette fits the log?");
      await restart();
      assert.deepEqual([await chips(), await input.inputValue()], [["Colour choices", "Palette for the client", "Long log"], "Which palette fits the log?"]);
      console.log(width, "Search found open, closed, imported and other-account chats by title, project and text. Adding, removing and reloading kept the draft.");

      // A failed send gives back the text and its chats, and sends nothing twice.
      const before = (await calls()).length;
      await flag("fail");
      await send.click();
      await find(".notice").filter({ hasText: /\S/ }).waitFor();
      await find(".byline.working").waitFor({ state: "detached" });
      assert.deepEqual([await chips(), await input.inputValue()], [["Colour choices", "Palette for the client", "Long log"], "Which palette fits the log?"]);
      assert.equal((await calls()).length, before + 1);
      await restart();
      assert.equal((await chips()).length, 3);
      await capture("references-failed");
      // Like new text, another choice of chats answers the failure.
      const failed = find("nav .row").filter({ hasText: "Which palette fits" }).filter({ hasText: "Failed" });
      const reason = find("#compose .notice").filter({ hasText: /\S/ });
      assert.deepEqual([await failed.count(), await reason.count()], [1, 1]);
      await tray.getByRole("button", { name: "Remove Long log" }).click();
      assert.deepEqual([await failed.count(), await reason.count()], [0, 0]);
      await reference("Long log");
      await flag("fail", false);
      await send.click();
      await find(".response").waitFor();
      const first = await last();
      assert.equal(first.home, undefined, "The message goes to the account that was shown");
      assert.deepEqual(first.messages, [{ role: "user", text: "Which palette fits the log?" }]);
      assert.deepEqual(first.quotes.map(({ quotedChat, answeredBy }) => [quotedChat, answeredBy]),
        [["Colour choices", ["Codex"]], ["Palette for the client", ["Claude Code"]], ["Long log", ["Codex"]]]);
      assert.deepEqual(first.quotes[0].messages.map(({ text }) => text), ["Which blue?", "Cobalt suits it."]);
      assert.equal(first.quotes[2].messages.at(-1).text, "Noted 59");
      assert.equal(first.quotes[2].messages.length + first.quotes[2].earlierMessagesLeftOut, 120);
      assert.ok(first.input.length < 80_000);
      assert.doesNotMatch(first.input, /PRIVATE|hedge/);
      assert.ok(await tray.isHidden());

      // The sent message says what went along, also after a reload, and opens the original.
      const check = async () => {
        assert.deepEqual(await sentChips(0).locator("bdi").allInnerTexts(), ["Colour choices", "Palette for the client", "Long log"]);
        assert.match(await sentChips(0).nth(2).innerText(), /Newest \d+ of 120 messages, the oldest shortened/);
      };
      await check();
      const asked = (await current()).chat;
      assert.deepEqual(asked.history[0].references.map(({ title }) => title), ["Colour choices", "Palette for the client", "Long log"]);
      assert.doesNotMatch(JSON.stringify(asked), /Cobalt|Noted/, "Quoted text is not saved again");
      await restart();
      await check();
      await fits();
      await capture("references-sent");
      await sentChips(0).first().click();
      await find(".response").filter({ hasText: "Cobalt suits it." }).waitFor();
      assert.equal((await current()).settled, true, "Opening a closed original leaves it closed");
      await open("Which palette fits");
      console.log(width, "A failed send kept the text and chats. The retry sent them to the account shown, marked apart from the message, and the reloaded message opened the closed original.");

      // The next message carries nothing, whether or not the CLI kept the conversation.
      await submit("And without them?", 2);
      assert.deepEqual([(await last()).quotes, (await last()).messages.at(-1).text], [null, "And without them?"]);
      assert.equal(await sentChips(1).count(), 0);
      await newChat();
      await pickAgent("Codex");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await find("#project-picker").waitFor({ state: "detached" });
      if (!(await current()).chat.agent?.remember) {
        await click("#compose [data-action=models]");
        await click("[data-action=agent-settings]");
        await find("#agent-settings [name=remember]").check();
        await click("#agent-settings .apply");
        await find("#agent-settings").waitFor({ state: "detached" });
      }
      await submit("Remember this", 1);
      await reference("Garden plan");
      await submit("Compare with the garden", 2);
      const resumed = await last();
      assert.ok(resumed.args.includes("resume"));
      assert.deepEqual([resumed.messages.length, resumed.quotes[0].messages[1].text], [1, "By the north wall."]);

      // Queued messages take their chats as they stood when Queue was pressed.
      await flag("hold");
      await input.fill("Take your time");
      await send.click();
      await find(".byline.working").waitFor();
      await reference("Colour choices", "Copied notes");
      assert.ok(await find(".outbox .queue-edit").count() === 0);
      await input.fill("Then use these");
      await fits();
      await capture("references-running");
      // The smallest window the app allows.
      await page.setViewportSize({ width: width < 680 ? 360 : width, height: 390 });
      await fits();
      for (const node of [input, find(".queue-send"), tray.locator("p")])
        assert.ok(await node.evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight), "Out of view in a short window");
      await capture("references-short");
      await page.setViewportSize({ width, height: 820 });
      await click(".queue-send");
      await find(".queue-edit").filter({ hasText: "2 chats" }).waitFor();
      assert.ok(await tray.isHidden());
      await click(".queue-edit");
      const dialog = find("#message-dialog");
      assert.match(await dialog.innerText(), /Shares these chats with Codex · Current CLI sign-in\./);
      await fits();
      await capture("references-queue");
      await dialog.getByRole("button", { name: "Remove Copied notes" }).click();
      await dialog.locator("[data-confirm]").click();
      await find(".queue-edit").filter({ hasText: "1 chat" }).waitFor();
      await restart();
      assert.ok(!(await find(".byline.working").count()));
      await flag("hold", false);
      // The interrupted message comes first and has to be started by the user.
      await click("[data-action=queue-toggle]");
      await find(".response").nth(3).waitFor();
      const queued = await last();
      assert.deepEqual([queued.messages.at(-1).text, queued.quotes.map(({ quotedChat }) => quotedChat)], ["Then use these", ["Colour choices"]]);
      assert.equal((await calls()).at(-2).quotes, null);
      assert.deepEqual(await sentChips(3).locator("bdi").allInnerTexts(), ["Colour choices"]);

      // Stop & send names the receiver and takes the composer's chats.
      await flag("hold");
      await input.fill("A long answer");
      await send.click();
      await find(".byline.working").waitFor();
      await reference("Garden plan");
      await input.fill("Only the hedge");
      await click("[data-action=replace]");
      assert.match(await dialog.innerText(), /Shares these chats with Codex[^]*Garden plan/);
      await dialog.locator("[data-confirm]").click();
      await find(".sent").filter({ hasText: "Only the hedge" }).locator("[data-action=open-reference]").waitFor();
      await flag("hold", false);
      await find(".response").nth(4).waitFor();
      assert.deepEqual((await last()).quotes.map(({ quotedChat }) => quotedChat), ["Garden plan"]);
      console.log(width, "Chats went along when a session resumed, in the queue, after a restart and with Stop & send, each with its own message only.");

      // A mission's new coordinator gets quoted chats only once the user agrees.
      const wait = (to, ...after) => store((state) => {
        const row = state.rows.find(({ chat }) => chat.id === state.selected);
        row.chat.mission = { brief: "Plan the garden" };
        const { linkKey, title, history } = state.rows.find(({ chat }) => chat.title === "Garden plan").chat;
        row.queue = [{ text: "Hand this over", quoted: { to: { provider: "Codex", account: "", ...to },
          chats: [{ key: linkKey, title, through: history.length, room: 60 }] } }, ...after];
      });
      const refused = find(".notice").filter({ hasText: "quotes chats for another account" });
      // Another Codex sign-in in the same folder keeps its label. The mission takes it, the quoted chats wait.
      const old = (await current()).chat.agent.profile;
      assert.match(old, /^[a-f0-9]{64}$/);
      await wait({ profile: old });
      await writeFile(join(dir, ".codex/auth.json"), "another synthetic sign-in");
      const untouched = (await calls()).length;
      const takeOver = async () => {
        await click("#compose [data-action=models]");
        if (!await find("#agent-settings").isVisible()) await click("[data-action=agent-settings]");
        await find("#agent-settings .apply:enabled").click();
        await find("#agent-settings").waitFor({ state: "detached" });
      };
      await takeOver();
      assert.notEqual((await current()).chat.agent.profile, old);
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, untouched, "Nothing is sent");
      assert.deepEqual([await chips(), await input.inputValue()], [["Garden plan"], "Hand this over"]);
      await click("#compose [data-action=drop-reference]");
      await input.fill("");
      await restart();
      await wait(undefined, "Then finish");
      await click("#compose [data-action=models]");
      const settings = find("#agent-settings");
      if (!await settings.isVisible()) await click("[data-action=agent-settings]");
      await settings.locator("[name=provider]").selectOption("Claude Code");
      await settings.locator("[name=account]").selectOption("Work");
      await settings.locator(".apply:enabled").click();
      await settings.waitFor({ state: "detached" });
      const total = (await calls()).length;
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, total, "Nothing is sent");
      await find(".queue-edit").first().click();
      assert.match(await dialog.innerText(), /Shares these chats with Claude Code · Work\. They were meant for Codex · Current CLI sign-in\./);
      await fits();
      await capture("references-coordinator");
      await dialog.locator("[data-confirm]").click();
      await click("[data-action=queue-toggle]");
      await find(".response").nth(6).waitFor();
      const [handed, after] = (await calls()).slice(total);
      assert.deepEqual([handed.home, handed.quotes[0].quotedChat, /<brief>\nPlan the garden/.test(handed.input)], [join(dir, "work"), "Garden plan", true]);
      assert.deepEqual([after.messages.at(-1).text, after.quotes], ["Then finish", null]);
      // With nothing queued behind it, the message returns to the composer, which names the receiver.
      await wait();
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, total + 2, "Nothing is sent");
      assert.deepEqual([await chips(), await input.inputValue()], [["Garden plan"], "Hand this over"]);
      assert.match(await tray.innerText(), /^Shared with Claude Code · Work when you send/);
      await send.click();
      await find(".response").nth(7).waitFor();
      assert.equal((await last()).quotes[0].quotedChat, "Garden plan");

      // The first reply can show whose account it is while a waiting message is being edited.
      await store((state) => {
        const { chat } = state.rows.find(({ chat }) => chat.id === state.selected);
        delete chat.owner;
        delete chat.agentSession;
      });
      const answers = await find(".response").count();
      await flag("hold");
      await input.fill("Go on");
      await send.click();
      await find(".byline.working").waitFor();
      await reference("Garden plan");
      await input.fill("Meant for this person");
      await click(".queue-send");
      await input.fill("Then that");
      await click(".queue-send");
      assert.equal((await current()).queue[0].quoted.to.owner, undefined);
      await click(".queue-edit >> nth=0");
      await flag("hold", false);
      await find(".response").nth(answers).waitFor();
      await dialog.locator("[data-confirm]").click();
      await dialog.waitFor({ state: "detached" });
      const { chat: { owner }, queue: [waiting] } = await current();
      assert.match(owner, /^[a-f0-9]{64}$/);
      assert.equal(waiting.quoted.to.owner, owner);
      const team = signIns.claude.homes.work.auth;
      signIns.claude.homes.work.auth = { ...team, email: "someone-else@example.invalid" };
      await report();
      const soFar = (await calls()).length;
      await click("[data-action=queue-toggle]");
      await find(".notice").filter({ hasText: "another account now, so nothing was sent" }).waitFor();
      await takeOver();
      assert.equal((await current()).chat.owner, undefined);
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, soFar, "Nothing is sent");

      // The same when that reply also hands the mission over while the message is being edited.
      const clearQueue = async () => {
        while (await find("[data-action=queue-remove]").count()) await find("[data-action=queue-remove]").first().click();
      };
      const signIn = async (email) => {
        signIns.claude.homes.work.auth = { ...team, email };
        await report();
        return ownerKey("Claude Code", JSON.stringify([email, team.orgId]));
      };
      const coordinator = async (provider, account) => {
        // While a reply runs, its settings have a button of their own.
        const running = find("#compose .run-agent");
        if (await running.count()) await running.click();
        else await click("#compose [data-action=models]");
        if (!await settings.isVisible()) await click("[data-action=agent-settings]");
        await settings.locator("[name=provider]").selectOption(provider);
        if (account) await settings.locator("[name=account]").selectOption(account);
        await settings.locator(".apply:enabled").click();
        await settings.waitFor({ state: "detached" });
      };
      const begin = async (text) => {
        await clearQueue();
        await flag("hold");
        await input.fill(text);
        await send.click();
        await find(".byline.working").waitFor();
      };
      const second = await signIn("second@example.invalid");
      const replies = await find(".response").count();
      await begin("Go on again");
      await reference("Garden plan");
      await input.fill("Meant for the second person");
      await click(".queue-send");
      await input.fill("Then that");
      await click(".queue-send");
      await coordinator("Codex");
      await click(".queue-edit >> nth=0");
      await flag("hold", false);
      await find(".response").nth(replies).waitFor();
      await dialog.locator("[data-confirm]").click();
      await dialog.waitFor({ state: "detached" });
      const handedOver = await current();
      assert.deepEqual([handedOver.chat.model, handedOver.chat.owner], ["Codex", undefined]);
      assert.deepEqual([handedOver.queue[0].quoted.to.account, handedOver.queue[0].quoted.to.owner], ["Work", second]);
      const third = await signIn("third@example.invalid");
      await coordinator("Claude Code", "Work");
      const sentBefore = (await calls()).length;
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, sentBefore, "Nothing is sent");

      // And when the reply ends before Stop, so the message that was to replace it has to wait.
      await begin("Once more");
      await input.fill("Then that");
      await click(".queue-send");
      await reference("Garden plan");
      await input.fill("Rather this");
      stop = () => {};
      await click("[data-action=replace]");
      await dialog.locator("[data-confirm]").click();
      await dialog.waitFor({ state: "detached" });
      await click(".queue-edit");
      await dialog.locator("[data-cancel]").click();
      await dialog.waitFor({ state: "detached" });
      await flag("hold", false);
      await find(".notice").filter({ hasText: "The reply finished first" }).waitFor();
      stop = (run) => run();
      const late = (await current()).queue[0];
      assert.deepEqual([late.text, late.quoted.to.owner], ["Rather this", third]);
      await signIn("fourth@example.invalid");
      const sentByThen = (await calls()).length;
      await click("[data-action=queue-toggle]");
      await find(".notice").filter({ hasText: "another account now, so nothing was sent" }).waitFor();
      await takeOver();
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, sentByThen, "Nothing is sent");

      // Claude Code says the same about every API key. One that replaces another under its label is someone else's.
      signIns.claude.homes.work.auth = { loggedIn: true, authMethod: "api_key", apiKeySource: "ANTHROPIC_API_KEY" };
      await report();
      const keyOwner = ownerKey("Claude Code", "ANTHROPIC_API_KEY");
      await store((state) => { state.rows.find(({ chat }) => chat.id === state.selected).chat.owner = keyOwner; });
      const { profile: firstKey } = (await current()).chat.agent;
      await wait({ provider: "Claude Code", account: "Work", owner: keyOwner, profile: firstKey }, "Then finish");
      await writeFile(join(dir, "work/settings.json"), JSON.stringify({ env: { SYNTHETIC: "another key" } }));
      await takeOver();
      const replaced = (await current()).chat;
      assert.deepEqual([replaced.owner, replaced.agent.account, replaced.agent.profile === firstKey], [keyOwner, "Work", false]);
      await click("[data-action=queue-toggle]");
      await refused.waitFor();
      assert.equal((await calls()).length, sentByThen, "Nothing is sent");
      await clearQueue();
      await rm(join(dir, "work/settings.json"));
      signIns.claude.homes.work.auth = team;
      await report();
      console.log(width, "A mission's new coordinator got waiting quotes only after the user confirmed who receives them.");

      // Another person signs in: the chat's own rule holds and the chats stay in the composer.
      await open("Which palette fits");
      await reference("Garden plan");
      signIns.claude.auth.email = "someone-else@example.invalid";
      await report();
      const sent = (await calls()).length;
      await input.fill("Still for you?");
      await send.click();
      await find(".notice").filter({ hasText: "another account now, so nothing was sent" }).waitFor();
      assert.equal((await calls()).length, sent);
      assert.deepEqual([await chips(), await input.inputValue()], [["Garden plan"], "Still for you?"]);
      await openPicker();
      await choice("Palette").filter({ hasText: "By Claude Code · Work" }).waitFor();
      await done();
      signIns.claude.auth.email = "me@example.invalid";
      await report();

      // The originals are gone. The message still says what was quoted.
      await store((state) => { state.rows = state.rows.filter(({ chat }) => !["Colour choices", "Garden plan"].includes(chat.title)); });
      const gone = sentChips(0).first();
      assert.match(await gone.innerText(), /Colour choices\s+All 2 messages\. No longer on this computer/);
      assert.equal(await gone.getAttribute("data-action"), null);
      assert.equal(await sentChips(0).nth(1).getAttribute("data-action"), "open-reference");
      assert.match(await tray.innerText(), /Garden plan\s+No longer on this computer\. Remove it to send\./);
      assert.ok(await send.isDisabled());
      await fits();
      await capture("references-gone");
      await click("#compose [data-action=drop-reference]");
      await submit("Fine without it", 3);
      assert.equal((await last()).quotes, null);

      // Names are private labels: the agent and quiet mode never show them.
      await store((state) => { state.rows.find(({ chat }) => chat.title === "Palette for the client").sidebar = { alias: "Secret label" }; });
      assert.equal(await sentChips(0).nth(1).locator("bdi").innerText(), "Secret label");
      await reference("Secret label");
      await submit("Once more", 4);
      assert.equal((await last()).quotes[0].quotedChat, "Palette for the client");
      assert.doesNotMatch((await last()).input, /Secret label/);
      await nav();
      await click("[data-action=quiet]");
      const quiet = (await find(".chat-chip").allInnerTexts()).join("\n");
      assert.doesNotMatch(quiet, /Secret label|Palette|Colour|Long log/);
      assert.match(quiet, /^Quoted chat\n[^]*\nChat [^]*of 120 messages/);
      await click("[data-action=quiet]");
      const labelled = find(".row").filter({ hasText: "Secret label" });
      await labelled.hover();
      await labelled.locator("[data-action=chat-options]").click();
      const rename = find("dialog[open] input").first();
      await rename.fill("New label");
      await rename.press("Enter");
      await sentChips(0).filter({ hasText: "New label" }).waitFor();
      if (width < 680) await click("button[data-action=hide]");

      // Six is one too many.
      await store((state) => {
        for (const [i, name] of ["One", "Two", "Three"].entries()) state.rows.push({ settled: false, draft: "",
          chat: { ...place, id: "chat-2" + i, title: "Extra " + name, model: "Codex", history: talk("Hello", "Yes", "Codex") } });
      });
      await openPicker();
      for (const title of ["Extra One", "Extra Two", "Extra Three", "Long log", "Copied notes", "Untouched diary"]) await choice(title).click();
      assert.equal(await picker.locator("[role=status]").innerText(), "A message can quote up to 5 chats. Remove one to add another.");
      assert.equal(await choice("Untouched diary").getAttribute("aria-pressed"), "false");
      await done();
      assert.equal((await chips()).length, 5);
      await fits();
      await capture("references-full");

      // What the picker says about a chat follows what happens to it, and never guesses an account.
      await store((state) => {
        const log = (name) => Array.from({ length: 60 }, (_, i) => talk(`${name} ${i} `.padEnd(999, "."), "Noted", "Codex")).flat();
        state.rows.push({ settled: false, draft: "", chat: { ...place, id: "chat-31", title: "Second log", model: "Codex", history: log("Second") } },
          { settled: false, draft: "", chat: { ...place, id: "chat-32", title: "Third log", model: "Codex", history: log("Third") } },
          { settled: false, draft: "", chat: { ...place, id: "chat-33", project, title: "Gravity notes", model: "Antigravity",
            agent: { model: "", effort: "", account: "", remember: false, profile: "a".repeat(64) }, history: talk("Up?", "Down.", "Antigravity") } });
      });
      await newChat();
      await pickAgent("Codex");
      await submit("Slow river", 1);
      const river = (await current()).chat.id;
      await flag("hold");
      await input.fill("How slow?");
      await send.click();
      await find(".byline.working").waitFor();
      await newChat();
      await openPicker();
      await choice("Slow river").filter({ hasText: "By Codex · Current CLI sign-in · No project" }).waitFor();
      await choice("Gravity notes").filter({ hasText: "By Antigravity, account not known · Notes" }).waitFor();
      // A search finds what arrives behind it. The rows that are there stay where they are.
      const places = await names();
      await search.fill("How slow");
      assert.deepEqual([await names(), await picker.locator("[role=status]").innerText()], [[], "No matching chats."]);
      await flag("hold", false);
      await choice("Slow river").waitFor();
      assert.equal(await picker.locator("[role=status]").innerText(), "");
      assert.equal((await snapshot()).rows.find(({ chat }) => chat.id === river).chat.history.length, 4);
      await search.fill("");
      assert.deepEqual(await names(), places);
      await choice("Slow river").click();
      assert.equal(await choice("Slow river").getAttribute("aria-pressed"), "true");
      await done();
      assert.match(await tray.innerText(), /Slow river\s+All 4 messages/);
      await submit("Which river?", 1);
      assert.deepEqual((await last()).quotes.map(({ quotedChat, messages }) => [quotedChat, messages.length]), [["Slow river", 4]]);

      // A reply reopens a closed chat, also in a row that is already there.
      await flag("hold");
      await input.fill("And that one?");
      await send.click();
      await find(".byline.working").waitFor();
      await nav();
      await find(".row").filter({ hasText: "Which river?" }).locator("[data-action=close]").click();
      await newChat();
      await openPicker();
      await choice("Which river?").filter({ hasText: "No project · Closed" }).waitFor();
      await flag("hold", false);
      await choice("Which river?").filter({ hasNotText: "Closed" }).waitFor();
      await done();

      // What is queued or confirmed stays as it was then, also when the quoted chat gets a reply right after.
      await open("Slow river");
      await flag("hold");
      await input.fill("And the delta?");
      await send.click();
      await find(".byline.working").waitFor();
      await newChat();
      // Two names that differ only in spaces look different wherever the receiver is named.
      const spaced = "Claude Code · Current␣␣CLI sign-in";
      await pickAgent("Claude Code", "Current  CLI sign-in");
      await openPicker();
      assert.ok((await picker.innerText()).includes(`shared with ${spaced} when`));
      await done();
      await input.fill("Wait here");
      await send.click();
      await find(".byline.working").waitFor();
      await reference("Slow river");
      assert.ok((await tray.innerText()).startsWith(`Shared with ${spaced} when`));
      await input.fill("Queued about the river");
      await click(".queue-send");
      await click(".queue-edit");
      assert.ok((await find("#message-dialog").innerText()).includes(`Shares these chats with ${spaced}.`));
      await find("#message-dialog [data-cancel]").click();
      await reference("Slow river");
      await input.fill("Rather the river");
      await click("[data-action=replace]");
      const message = find("#message-dialog");
      assert.ok((await message.innerText()).includes(`Shares these chats with ${spaced}.`));
      assert.match(await message.innerText(), /Slow river\s+All 4 messages/);
      await flag("hold", "Wait here");
      await tray.filter({ hasText: "All 6 messages" }).waitFor();
      assert.match(await message.innerText(), /Slow river\s+All 4 messages/);
      await message.locator("[data-confirm]").click();
      await find(".response").first().waitFor();
      await click("[data-action=queue-toggle]");
      await find(".response").nth(1).waitFor();
      await flag("hold", false);
      const kept = (await calls()).slice(-2);
      assert.deepEqual(kept.map(({ messages }) => messages.at(-1).text), ["Rather the river", "Queued about the river"]);
      for (const { quotes, input: prompt } of kept) {
        assert.deepEqual([quotes[0].quotedChat, quotes[0].messages.length], ["Slow river", 4]);
        assert.doesNotMatch(prompt, /delta/);
      }

      // Until a sign-in is checked again, nobody is named. A late answer to an earlier picker changes nothing.
      const checks = [];
      lookUp = async (provider, run) => {
        const answer = await run();
        await new Promise((release) => checks.push({ provider, release }));
        return answer;
      };
      const codex = async (count) => {
        while (checks.filter(({ provider }) => provider === "Codex").length < count) await page.waitForTimeout(20);
      };
      const checking = choice("Slow river").filter({ hasText: "By Codex, checking the account · No project" });
      const unknown = choice("Slow river").filter({ hasText: "By Codex, account not known · No project" });
      await openPicker();
      await checking.waitFor();
      await codex(1);
      await done();
      await writeFile(join(dir, ".codex/auth.json"), "a third synthetic sign-in");
      const early = checks.splice(0);
      await openPicker();
      await checking.waitFor();
      await codex(1);
      for (const { release } of early) release();
      await page.waitForTimeout(100);
      assert.equal(await checking.count(), 1);
      lookUp = (provider, run) => run();
      for (const { release } of checks) release();
      await unknown.waitFor();
      await done();

      // Each kind of chat, as the picker describes it.
      const said = (receiver) => page.evaluate(async (receiver) => {
        const { pickReferences } = await import("/prototype/chat-references.mjs");
        const claude = "Claude Code", ask = { role: "user", text: "?" };
        const by = (provider, more) => ({ role: "assistant", text: "!", ...(provider && { provider }), ...more });
        const signIns = { [claude]: { "": { owner: "A" }, Mine: { owner: "A" }, Work: { owner: "B" }, "Key one": { owner: "KEY", profile: "K1" }, "Key two": { owner: "KEY", profile: "K2" } },
          Codex: { "": { profile: "C" } }, Antigravity: { "": {} } };
        const chat = (provider, account, chat, ...before) => ({ provider, chat: { history: [ask, ...before, by(provider)], ...chat, agent: { account, profile: chat.profile } } });
        const rows = Object.entries({
          other: chat(claude, "Work", { owner: "B" }), same: chat(claude, "Mine", { owner: "A" }),
          key: chat(claude, "Key one", { owner: "KEY", profile: "K1" }), newKey: chat(claude, "Key one", { owner: "KEY", profile: "K0" }),
          person: chat(claude, "Key one", { owner: "P", profile: "K1" }), wasPerson: chat("Codex", "", { owner: "P", profile: "C" }),
          earlier: chat(claude, "", { owner: "Z" }), old: chat(claude, "", { profile: "P" }),
          partly: chat(claude, "", { owner: "A", partly: true }), copied: chat(claude, "", { owner: "A" }, by()),
          task: chat(claude, "", { owner: "A" }, by("Codex", { task: {} })), mission: chat(claude, "Work", { owner: "B", mission: {} }),
          file: chat("Codex", "", { profile: "C" }), unverified: chat("Codex", "", { profile: "C", unverified: true }),
          silent: chat("Antigravity", "", { profile: "G" }),
        }).map(([name, row], index) => ({ ...row, chat: { id: "chat-" + index, ...row.chat }, name, place: "Notes", fields: [name] }));
        let asked = 0;
        const agents = { accounts: async (provider) => ({ accounts: Object.keys(signIns[provider]).filter(Boolean) }),
          owner: async (provider, label) => { asked += 1; return signIns[provider][label]; } };
        pickReferences({ agents, chats: () => rows, receiver: () => receiver, chosen: () => false, toggle() {}, closed() {} });
        const dialog = document.querySelector("#reference-picker");
        while (asked < 7 || dialog.innerText.includes("checking the account")) await new Promise((next) => setTimeout(next, 10));
        const result = Object.fromEntries([...dialog.querySelectorAll(".reference-list button")].map((button) =>
          [button.querySelector(".clip").textContent, button.querySelector("small").textContent + (button.querySelector("em").hidden ? "" : " +")]));
        dialog.close();
        while (dialog.isConnected) await new Promise((next) => setTimeout(next, 10));
        return result;
      }, receiver);
      const mine = await said({ provider: "Claude Code", account: "" });
      assert.deepEqual(mine, {
        other: "By Claude Code · Work · Notes +", same: "By Claude Code · Mine · Notes",
        key: "By Claude Code · Key one · Notes +", newKey: "By Claude Code, account not known · Notes +",
        earlier: "By Claude Code, from an earlier sign-in · Notes +", old: "By Claude Code, account not known · Notes",
        partly: "By Claude Code, now with Claude Code · Current CLI sign-in · Notes", copied: "By Claude Code, now with Claude Code · Current CLI sign-in · Notes",
        task: "By Codex and Claude Code, now with Claude Code · Current CLI sign-in · Notes +", mission: "By Claude Code, now with Claude Code · Work · Notes +",
        file: "By Codex · Current CLI sign-in · Notes +", unverified: "By Codex, account not known · Notes +", silent: "By Antigravity, account not known · Notes +",
        person: "By Claude Code, from an earlier sign-in · Notes +", wasPerson: "By Codex, account not known · Notes +",
      });
      const key2 = await said({ provider: "Claude Code", account: "Key two", owner: "KEY", profile: "K2" });
      assert.deepEqual([key2.key, key2.same], ["By Claude Code · Key one · Notes +", "By Claude Code · Mine · Notes +"], "Two API keys aren't one account");
      // A key took the place of a person, without another profile. The same for a sign-in kept in a file.
      const key1 = await said({ provider: "Claude Code", account: "Key one", owner: "KEY", profile: "K1" });
      assert.deepEqual([key1.key, key1.person, key1.newKey],
        ["By Claude Code · Key one · Notes", "By Claude Code, from an earlier sign-in · Notes +", "By Claude Code, account not known · Notes +"]);
      const filed = await said({ provider: "Codex", account: "", profile: "C" });
      assert.deepEqual([filed.file, filed.wasPerson], ["By Codex · Current CLI sign-in · Notes", "By Codex, account not known · Notes +"]);

      // A new chat knows its sign-in from the first attempt on, also when that fails with another message typed.
      await newChat();
      await pickAgent("Codex");
      await reference("Slow river");
      await flag("hold");
      await flag("fail");
      await input.fill("Only for this sign-in");
      await send.click();
      await find(".byline.working").waitFor();
      await input.fill("Typed meanwhile");
      await flag("hold", false);
      await find(".outbox").filter({ hasText: "1 queued · Paused" }).waitFor();
      await flag("fail", false);
      const attempt = await current();
      assert.match(attempt.queue[0].quoted.to.profile, /^[a-f0-9]{64}$/);
      assert.equal(attempt.queue[0].quoted.to.profile, attempt.chat.agent.profile);
      await click("[data-action=queue-remove]");
      await input.fill("");

      // With a file attached, the reason also stands beside the file. A problem with a file itself stays.
      const attach = async (name, text) => {
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files" }).click()]);
        await chooser.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
      };
      const fileError = find("#compose .file-error");
      await newChat();
      await pickAgent("Codex");
      await reference("Extra One", "Extra Two", "Extra Three", "Second log");
      await attach("garden.txt", "Roses");
      await input.fill("Read all of it");
      await flag("fail");
      await send.click();
      await fileError.filter({ hasText: "Retry send" }).waitFor();
      await tray.getByRole("button", { name: "Remove Second log" }).click();
      assert.deepEqual([await fileError.count(), await find("#compose .file-row").count()], [0, 1]);
      await send.click();
      await fileError.filter({ hasText: "Retry send" }).waitFor();
      await input.fill("Read all of it, please");
      await tray.getByRole("button", { name: "Remove Extra Three" }).click();
      assert.equal(await fileError.count(), 0, "Also when the text changed first");
      await attach("empty.txt", "");
      await fileError.waitFor();
      await tray.getByRole("button", { name: "Remove Extra Two" }).click();
      assert.equal(await fileError.count(), 1);
      await fileError.getByRole("button", { name: "Dismiss" }).click();
      await flag("fail", false);
      await submit("Read all of it", 1);
      const both = await last();
      assert.deepEqual([both.quotes.map(({ quotedChat }) => quotedChat), both.files], [["Extra One"], [{ name: "garden.txt", contents: "Roses" }]]);

      // Taking a chat out of a waiting message sends no more of the others than the editor showed.
      await newChat();
      await submit("Start of the comparison", 1);
      await flag("hold");
      await reference("Extra One");
      await input.fill("Ask the gardener");
      await send.click();
      await find(".byline.working").waitFor();
      await reference("Second log", "Third log");
      await input.fill("Compare the logs");
      await click(".queue-send");
      const amount = async () => (await dialog.locator(".chat-chip").filter({ hasText: "Second log" }).innerText()).match(/Newest (\d+) of 120/)[1];
      await click(".queue-edit");
      const shown = await amount();
      await dialog.getByRole("button", { name: "Remove Third log" }).click();
      await dialog.locator("[data-confirm]").click();
      await click(".queue-edit");
      assert.equal(await amount(), shown);
      await dialog.locator("[data-cancel]").click();

      // The message before it fails and waits first. Without its chat it is another message, still paused.
      await flag("fail");
      await flag("hold", false);
      await reason.waitFor();
      await find(".outbox").filter({ hasText: "2 queued · Paused" }).waitFor();
      const inNow = find("nav .row").filter({ hasText: "Start of the comparison" }).filter({ hasText: "Failed" });
      assert.equal(await inNow.count(), 1);
      for (const [index, text] of [[0], [1, "Compare the two logs"]]) {
        await find(".queue-edit").nth(index).click();
        if (text) await dialog.locator("textarea").fill(text);
        await dialog.locator("[data-confirm]").click();
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual([await inNow.count(), await reason.count()], [1, 1], "Neither the same message nor another one answers it");
      }
      await find(".queue-edit").first().click();
      await dialog.getByRole("button", { name: "Remove Extra One" }).click();
      await dialog.locator("[data-confirm]").click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual([await inNow.count(), await reason.count()], [0, 0]);
      await find(".outbox").filter({ hasText: "2 queued · Paused" }).waitFor();
      assert.equal((await current()).ended, undefined);
      await flag("fail", false);
      await restart();
      await click("[data-action=queue-toggle]");
      await find(".response").nth(2).waitFor();
      const compared = (await calls()).slice(-2);
      assert.deepEqual([compared[0].messages.at(-1).text, compared[0].quotes], ["Ask the gardener", null]);
      assert.deepEqual(compared[1].quotes.map(({ quotedChat, messages }) => [quotedChat, String(messages.length)]), [["Second log", shown]]);
      console.log(width, "A reply behind the picker joined the choice. An unknown, replaced or unchecked sign-in was named as such. A waiting or confirmed message sent no more than its editor showed, and changing a failed one cleared its reason.");
      console.log(width, "A changed sign-in sent nothing. A gone original stayed readable and blocked only a message that still needed it. Private names, quiet mode and the limit held.");
    });
  } finally {
    process.env = env;
    await cleanup();
  }
}

for (const width of (process.env.SYL_WIDTHS ?? "1170,375").split(",").map(Number)) await exercise(width);
