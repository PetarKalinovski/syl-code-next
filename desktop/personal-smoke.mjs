import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { attachDictation } from "./dictation-permission.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";

function syntheticSpeech() {
  const runs = window.runs = [];
  // Let Chromium blur the disabled Start or Stop button before speech responds.
  const afterPaint = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  window.languageReady = true;
  window.SpeechRecognition = class {
    processLocally = false;
    static async available(options) {
      if (!options.processLocally) throw new Error("Cloud speech requested.");
      await afterPaint();
      return window.languageReady ? "available" : "downloadable";
    }
    async start() {
      if (!this.processLocally) throw new Error("Remote engine started.");
      runs.push(this);
      if (!await window.allowAudio()) return this.onerror({ error: "not-allowed" });
      await afterPaint();
      this.onstart();
    }
    words(text, isFinal = true) {
      this.onresult({ results: [{ 0: { transcript: text }, isFinal }] });
    }
    async stop() { await afterPaint(); this.onend(); }
    abort() { this.aborted = true; }
  };
}

async function exercise(width) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-personal-")));
  const original = process.env;
  try {
    const bin = await installEditFixture(root);
    const hold = join(bin, "hold");
    const project = join(root, "Release notes");
    const work = join(root, "work-cli"), personal = join(root, "private-cli");
    for (const path of [work, personal, project]) await mkdir(path);
    await writeFile(join(project, ".fixture"), bin);
    await writeFile(join(work, "auth.json"), "synthetic work fixture");
    await writeFile(join(personal, "auth.json"), "synthetic personal fixture");
    await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: work, Personal: personal } }));
    const codex = join(bin, "codex");
    const cli = await readFile(codex, "utf8");
    await writeFile(codex, cli.replace('type: "turn.completed", usage: {}', `type: "turn.completed",
      usage: { input_tokens: record.account.endsWith("/work-cli") ? 1234 : 456, output_tokens: 53 },
      rate_limits: record.account.endsWith("/work-cli") ? {
        primary: { used_percent: 25, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 }
      } : undefined`));
    process.env = { PATH: bin, HOME: root, TMPDIR: root, SYL_SCREENSHOTS: original.SYL_SCREENSHOTS ?? "" };
    const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
    let allow = true, request;
    const pageUrl = "file:///synthetic/desktop/index.html";
    await headlessDesktop({
      profile: root, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(root);
        attachAgents({ ...bridge, accounts, status: listsModels(accounts, { Codex: { "other-model": "Other Model" } }),
          approve: () => assert.fail("A local turn asked for approval") });
        Object.assign(bridge.contents, {
          mainFrame: { url: pageUrl }, isFocused: () => true,
          session: { setPermissionCheckHandler() {}, setPermissionRequestHandler(check) {
            request = () => new Promise((resolve) => check(bridge.contents, "media", resolve, {
              requestingUrl: pageUrl, isMainFrame: true, mediaTypes: ["audio"],
            }));
          } },
        });
        attachDictation({ ...bridge, page: pageUrl });
      },
    }, async ({ page, capture, restart, snapshot }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const draft = find("#compose textarea");
      const account = find("#agent-settings[open] [name=account]");
      const usage = find("#agent-settings[open] .account-usage");
      const context = find("#agent-settings[open] [name=context]");
      const remember = find("#agent-settings[open] [name=remember]");
      const apply = find("#agent-settings[open] .apply");
      const settings = async () => {
        await click("[data-action=models]");
        await click("[data-action=agent-settings]");
        await usage.filter({ hasText: /input|unknown/ }).waitFor({ state: "attached" });
      };
      const send = async (message) => { await draft.fill(message); await draft.press("Enter"); };
      const reply = (number) => find(".response").nth(number - 1).waitFor();
      const open = async (title) => {
        if (width < 680) await click("header [data-action=show]");
        await find(".row").filter({ hasText: title }).locator("[data-action=open]").click();
      };
      const selected = async () => {
        const data = await snapshot();
        return data.rows.find(({ chat }) => chat.id === data.selected);
      };
      const shot = async (name) => {
        const fit = await page.evaluate(() => Array.from(document.querySelectorAll(
          "#agent-settings, #dictation, #bottom, #compose, #compose .controls",
        )).every((node) => node.scrollWidth <= node.clientWidth + 1));
        assert.ok(fit, name);
        await capture("personal-" + name);
      };

      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await settings();
      await account.selectOption("Work");
      await remember.check();
      await apply.click();
      await send("Check the release notes");
      await reply(1);
      await writeFile(hold, "");
      await send("Check the next build");
      await find(".partial").filter({ hasText: "Reading" }).waitFor();
      await send("Work only follow-up");
      await click("[data-action=queue-toggle]");
      await draft.fill("Keep my work draft");
      await rm(hold);
      await reply(2);
      const first = await selected();
      assert.ok(first.chat.agentSession);
      assert.deepEqual(first.queue, ["Work only follow-up"]);
      await settings();
      assert.match(await usage.innerText(), /1,234 input · 53 output tokens/);
      assert.match(await usage.innerText(), /5 hours · 75% left · resets/);
      assert.ok(await apply.isEnabled(), "A queued message doesn’t lock the settings");
      await shot("work-usage");
      await account.selectOption("Personal");
      await usage.waitFor({ state: "hidden" });
      assert.ok(await remember.isChecked(), "The new chat keeps a session of its own");
      assert.equal(await apply.innerText(), "Start new chat");
      assert.match(await find("#agent-settings .separate").innerText(), /new chat with what you typed[^]*It starts in Auto/);
      await shot("separate-chat");
      await apply.click();
      // What was typed comes along. The work chat is attached and leaves nothing behind once it is taken off.
      assert.equal(await draft.inputValue(), "Keep my work draft");
      assert.equal(await find(".response,.follow-ups").count(), 0);
      assert.match(await find(".references").innerText(), /Shared with Codex · Personal when you send[^]*Check the release notes/);
      await click(".references [data-action=drop-reference]");
      await send("Plan a weekend walk");
      await reply(1);
      const next = await selected();
      assert.notEqual(first.chat.id, next.chat.id);
      assert.equal(next.chat.machineId, "local");
      assert.equal(next.chat.project, project);
      const individual = (await calls()).at(-1);
      assert.equal(individual.account, personal);
      assert.doesNotMatch(individual.input, /work|release|build/i);
      assert.ok(!individual.args.includes("resume"));
      assert.ok(individual.edit && individual.args.includes("--approve-for-me"), "The new chat launched in Auto");
      await settings();
      assert.match(await usage.innerText(), /456 input/);
      assert.match(await usage.innerText(), /Remaining limit unknown/);
      await page.evaluate(() => {
        const accounts = window.sylAgents.accounts;
        window.sylAgents.accounts = async (...args) => {
          if (args[1] !== "Work") return accounts(...args);
          const response = accounts(...args);
          const gate = Promise.withResolvers();
          window.releaseLookup = () => { gate.resolve(); return response; };
          await gate.promise;
          return response;
        };
      });
      await account.selectOption("Work");
      assert.ok(await apply.isDisabled());
      await account.selectOption("Personal");
      await usage.filter({ hasText: "456 input" }).waitFor();
      await page.evaluate(() => window.releaseLookup());
      assert.match(await usage.innerText(), /456 input/);
      await page.keyboard.press("Escape");
      await restart();
      await open("Check the release notes");
      assert.equal(await draft.inputValue(), "");
      assert.equal(await find(".queue-edit .clip").innerText(), "Work only follow-up");
      await click("[data-action=queue-toggle]");
      await reply(3);
      const resumed = (await calls()).at(-1);
      assert.equal(resumed.account, work);
      assert.ok(resumed.args.includes(first.chat.agentSession.id));
      assert.doesNotMatch(resumed.input, /weekend/);
      await click("[data-action=mode]");
      await click('[data-value="Full access"]');
      await settings();
      await context.selectOption("none");
      assert.ok(await remember.isDisabled());
      await shot("context");
      await apply.click();
      const { chat } = await selected();
      assert.equal(chat.mode, "Full access");
      assert.equal(chat.machineId, "local");
      assert.equal(chat.project, project);
      assert.equal(chat.agentSession, undefined);
      assert.equal(chat.agent.account, "Work");
      await send("Read just this message");
      await reply(4);
      const limited = (await calls()).at(-1);
      assert.equal(limited.edit, true);
      assert.ok(limited.args.includes("--dangerously-bypass-approvals-and-sandbox"));
      assert.ok(!limited.args.includes("resume"));
      assert.deepEqual(JSON.parse(limited.input.split("\n")[1]), [{ role: "user", text: "Read just this message" }]);
      await settings();
      await context.selectOption("last");
      await apply.click();
      await send("Use the previous pair");
      await reply(5);
      assert.deepEqual(JSON.parse((await calls()).at(-1).input.split("\n")[1]).map((row) => row.text),
        ["Read just this message", "Updated sample.txt", "Use the previous pair"]);
      assert.doesNotMatch(JSON.stringify(await snapshot()), /work-cli|private-cli|synthetic work fixture|input_tokens/);

      await page.exposeFunction("allowAudio", async () => await request() && allow);
      await page.evaluate(syntheticSpeech);
      const dictate = () => click("[data-action=dictate]");
      const begin = async () => {
        await dictate();
        await click("#dictation [data-listen]");
        await find("#dictation [role=status]").filter({ hasText: "Listening on this device" }).waitFor();
      };
      const review = find("#dictation textarea");
      await draft.fill("Check details");
      await draft.evaluate((input) => input.setSelectionRange(5, 5));
      await dictate();
      assert.equal(await page.evaluate(() => window.runs.length), 0);
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "Listening on this device" }).waitFor();
      await page.evaluate(() => window.runs[0].words("private partial", false));
      assert.equal(await review.inputValue(), "");
      await page.evaluate(() => window.runs[0].words("the window"));
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "Check the text" }).waitFor();
      assert.equal(await review.inputValue(), "the window");
      await review.fill("the release");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /the window|private partial/);
      assert.equal(await draft.inputValue(), "Check details");
      await shot("dictation");
      await click("#dictation [data-insert]");
      assert.equal(await draft.inputValue(), "Check the release details");
      await begin();
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.runs.at(-1).words("after escape"));
      await begin();
      await open("Plan a weekend walk");
      await page.evaluate(() => {
        window.runs.at(-1).words("wrong chat");
        window.runs.at(-1).onend();
      });
      assert.ok(await page.evaluate(() => window.runs.at(-1).aborted));
      assert.equal(await find("#dictation").count(), 0);
      assert.equal(await draft.inputValue(), "");
      await open("Check the release notes");
      assert.equal(await draft.inputValue(), "Check the release details");
      await begin();
      await draft.fill("I typed instead");
      await page.evaluate(() => window.runs.at(-1).words("wrong draft"));
      assert.equal(await draft.inputValue(), "I typed instead");
      await begin();
      await review.focus();
      assert.ok(await find("#dictation [data-cancel]").isVisible());
      await find("#dictation [data-cancel]").focus();
      assert.ok(await page.evaluate(() => document.hasFocus() && !window.runs.at(-1).aborted));
      await page.evaluate(() => {
        window.dispatchEvent(new FocusEvent("blur"));
        window.runs.at(-1).words("after blur");
        window.runs.at(-1).onend();
      });
      assert.ok(await page.evaluate(() => window.runs.at(-1).aborted));
      assert.equal(await find("#dictation").count(), 0);
      assert.equal(await draft.inputValue(), "I typed instead");
      allow = false;
      await dictate();
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "denied" }).waitFor();
      assert.equal(await review.inputValue(), "");
      await shot("denied");
      await click("#dictation [data-cancel]");
      const beforeFallback = await page.evaluate(() => {
        window.languageReady = false;
        return window.runs.length;
      });
      await dictate();
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "unavailable" }).waitFor();
      assert.equal(await page.evaluate(() => window.runs.length), beforeFallback);
      assert.equal(await request(), false, "Keyboard fallback must release the unused microphone grant");
      await review.fill("keyboard fallback");
      assert.ok(await find("#dictation [data-insert]").isEnabled());
      assert.doesNotMatch(JSON.stringify(await snapshot()), /keyboard fallback|after blur/);
      await page.keyboard.press("Escape");
      assert.equal(await draft.inputValue(), "I typed instead");
      assert.equal((await calls()).length, 6);
      await writeFile(join(work, "auth.json"), "a replaced synthetic sign-in");
      await draft.press("Enter");
      await find("#compose .notice").filter({ hasText: /sign-in changed/ }).waitFor();
      assert.equal(await draft.inputValue(), "I typed instead");
      await settings();
      await usage.waitFor({ state: "hidden" });
      assert.equal(await apply.innerText(), "Start new chat");
      await apply.click();
      assert.equal(await draft.inputValue(), "I typed instead");
      await click(".references [data-action=drop-reference]");
      assert.equal((await calls()).length, 6);

      // Another model or effort of the same account carries on in this chat,
      // with the context it was set to send and a fresh CLI session.
      const said = ["Plan the herb bed"];
      await send(said[0]);
      await reply(1);
      for (const [field, value] of [["model", "other-model"], ["effort", "high"]]) {
        const previous = (await selected()).chat;
        await settings();
        const control = find("#agent-settings[open] [name=" + field + "]");
        if (field === "model") {
          await control.selectOption("@");
          await find("#agent-settings [name=custom]").fill(value);
        }
        else await control.selectOption(value);
        assert.equal(await apply.innerText(), "Save settings");
        assert.equal(await find("#agent-settings .separate").innerText(), "");
        await apply.click();
        const next = "New " + field;
        await send(next);
        said.push(next);
        await reply(said.length);
        const active = (await selected()).chat;
        assert.equal(active.id, previous.id);
        assert.deepEqual(active.history.slice(0, previous.history.length), previous.history);
        assert.equal(active.project, previous.project);
        assert.equal(active.machineId, previous.machineId);
        assert.equal(active.agent[field], value);
        const last = (await calls()).at(-1);
        assert.equal(last.account, work);
        assert.deepEqual(JSON.parse(last.input.split("\n")[1]).filter(({ role }) => role === "user").map(({ text }) => text), said.slice(-2),
          "This chat sends its last two messages");
        assert.ok(!last.args.includes("resume"));
      }
      console.log(width, "Model and effort switches stayed in one chat, on one account, with its chosen context and no resumed session.");


      const before = (await calls()).length;
      const prior = await snapshot();
      const upgrade = {
        chat: { id: "draft-900", title: "New chat", machineId: "local", unsent: true, model: "Codex",
          project, history: [], agent: { model: "", effort: "", account: "Work", remember: false } },
        draft: "Unsent note", inFlight: "Interrupted work", queue: ["Another work item"], settled: false,
      };
      await page.evaluate(({ rows, selected, projects }) => {
        sessionStorage.setItem("syl:workspace", JSON.stringify({ rows, selected, projects }));
      }, { rows: [upgrade], selected: upgrade.chat.id, projects: prior.projects });
      await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: personal } }));
      await restart();
      assert.equal(await draft.inputValue(), upgrade.draft);
      const resume = () => click("[data-action=queue-toggle]");
      await resume();
      await find("#agent-settings[open], .working, .response").first().waitFor();
      assert.equal(await find("#agent-settings[open]").count(), 1, "verify the sign-in before resuming");
      await apply.filter({ hasText: "Verify sign-in" }).waitFor();
      assert.equal(await account.inputValue(), "Work");
      await shot("verify-sign-in");
      await page.keyboard.press("Escape");
      assert.deepEqual((await selected()).queue, [upgrade.inFlight, ...upgrade.queue]);
      await draft.press("Enter");
      await apply.filter({ hasText: "Verify sign-in" }).waitFor();
      assert.equal(await draft.inputValue(), upgrade.draft);
      await page.keyboard.press("Escape");
      assert.equal((await calls()).length, before);
      await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: work, Personal: personal } }));
      await resume();
      await apply.filter({ hasText: "Verify sign-in" }).click();
      assert.equal((await calls()).length, before);
      assert.equal(await draft.inputValue(), upgrade.draft);
      assert.deepEqual((await selected()).queue, [upgrade.inFlight, ...upgrade.queue]);
      await restart();
      await resume();
      await reply(2);
      const sent = (await calls()).slice(before);
      assert.equal(sent.length, 2);
      assert.deepEqual(sent.map((call) => call.account), [work, work]);
      assert.deepEqual(sent.map((call) => JSON.parse(call.input.split("\n")[1]).at(-1).text),
        [upgrade.inFlight, ...upgrade.queue]);
      assert.equal(await draft.inputValue(), upgrade.draft);
      console.log(width, "A reassigned profile could not resume an interrupted first send. Verification kept both items paused until Resume.");


      const copied = { id: "chat-250", title: "A reviewed copy", project: null, machineId: "local",
        history: [{ role: "user", text: "Private question" }, { role: "assistant", text: "Private answer" }] };
      for (const interruption of ["reload", "stop", "failed lookup", "failed save"]) {
        const count = (await calls()).length;
        process.env.CODEX_HOME = work;
        await page.evaluate((chat) => {
          sessionStorage.setItem("syl:workspace", JSON.stringify({ selected: chat.id, projects: [],
            rows: [{ chat, settled: false, draft: "" }] }));
        }, copied);
        await restart();
        if (interruption === "failed lookup") {
          await mkdir(join(work, "config.toml"));
        } else if (interruption === "failed save") {
          await page.evaluate(() => {
            const save = window.sylWorkspace.save;
            window.sylWorkspace.save = (snapshot) => {
              if (!snapshot.rows.some((row) => row.inFlight)) return save(snapshot);
              window.sylWorkspace.save = save;
              return { error: "Disk full" };
            };
          });
        } else {
          await page.evaluate(() => {
            const accounts = window.sylAgents.accounts;
            window.sylAgents.accounts = async (...args) => {
              const result = await accounts(...args);
              window.sylAgents.accounts = accounts;
              await new Promise((resolve) => { window.resumeCheck = resolve; });
              return result;
            };
          });
        }
        const retry = "My first local reply";
        await send(retry);
        if (interruption === "failed lookup" || interruption === "failed save") {
          const reason = interruption === "failed lookup" ? "Check the CLI profile folder and sign-in." : "Restore saving before sending.";
          await find("#compose .notice").filter({ hasText: reason }).waitFor();
          if (interruption === "failed lookup") await rm(join(work, "config.toml"), { recursive: true });
        } else {
          await page.waitForFunction(() => Boolean(window.resumeCheck));
          const interrupted = await selected();
          assert.equal(interrupted.inFlight, retry);
          assert.equal(interrupted.queue, undefined);
          assert.equal(interrupted.chat.unsent, undefined);
          assert.equal(interrupted.chat.agent?.profile, undefined);
          if (interruption === "stop") {
            await click("[data-action=stop]");
            await page.evaluate(() => window.resumeCheck());
            await find("#compose .notice").filter({ hasText: "Stopped before sending." }).waitFor();
          }
        }
        process.env.CODEX_HOME = personal;
        if (interruption === "reload") await restart();
        assert.equal(await draft.inputValue(), retry);
        await draft.press("Enter");
        await find("#agent-settings[open], .working").or(find(".response").filter({ hasText: "Read only" })).first().waitFor();
        assert.equal(await find("#agent-settings[open]").count(), 1, "verify before retry after " + interruption);
        await apply.filter({ hasText: "Verify sign-in" }).waitFor();
        await page.keyboard.press("Escape");
        assert.equal(await draft.inputValue(), retry);
        assert.equal((await selected()).chat.agent?.profile, undefined);
        assert.equal((await calls()).length, count);
        process.env.CODEX_HOME = work;
        if (interruption === "reload") await restart();
        await draft.press("Enter");
        await apply.filter({ hasText: "Verify sign-in" }).click();
        assert.equal((await calls()).length, count);
        assert.equal(await draft.inputValue(), retry);
        assert.deepEqual((await selected()).chat.history, copied.history);
        await draft.press("Enter");
        await reply(2);
        const final = await calls();
        assert.equal(final.length, count + 1);
        assert.equal(final.at(-1).account, work);
        assert.deepEqual(JSON.parse(final.at(-1).input.split("\n").at(-1)), [...copied.history, { role: "user", text: retry }]);
        console.log(width, "First send after", interruption, "required verification and a separate Send. Only Work received the copy.");
      }
      console.log(width, "Separate sign-ins, saved sessions, paused queue, old draft, usage, restricted history, local machine, explicit dictation, stale events, denied permission and replaced sign-in passed.");
    });
  } finally {
    process.env = original;
    await rm(root, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
