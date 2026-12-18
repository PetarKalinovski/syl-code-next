import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { attachDictation } from "./dictation-permission.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";

function syntheticSpeech() {
  const runs = window.runs = [];
  window.languageReady = true;
  window.SpeechRecognition = class {
    processLocally = false;
    static async available(options) {
      if (!options.processLocally) throw new Error("Cloud speech requested.");
      return window.languageReady ? "available" : "downloadable";
    }
    async start() {
      if (!this.processLocally) throw new Error("Remote engine started.");
      runs.push(this);
      if (!await window.allowAudio()) return this.onerror({ error: "not-allowed" });
      this.onstart();
    }
    words(text, isFinal = true) {
      this.onresult({ results: [{ 0: { transcript: text }, isFinal }] });
    }
    stop() { this.onend(); }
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
        attachAgents({ ...bridge, accounts: agentAccounts(root), approve: () => true });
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
      const account = find("#agent-settings [name=account]");
      const usage = find(".account-usage");
      const context = find("#agent-settings [name=context]");
      const remember = find("#agent-settings [name=remember]");
      const apply = find("#agent-settings .apply");
      const settings = async () => {
        await click("[data-action=models]");
        await click("[data-action=agent-settings]");
        await usage.filter({ hasText: /input|unknown/ }).waitFor();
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
      await click("#project-picker .confirm");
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
      assert.match(await usage.innerText(), /5h · 75% left/);
      assert.ok(await apply.isDisabled());
      await shot("work-usage");
      await account.selectOption("Personal");
      await usage.filter({ hasText: "Remaining limit unknown" }).waitFor();
      assert.ok(!await remember.isChecked());
      assert.equal(await apply.innerText(), "Start new chat");
      await shot("separate-chat");
      await apply.click();
      assert.equal(await draft.inputValue(), "");
      assert.equal(await find(".response,.follow-ups").count(), 0);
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
      assert.equal(await draft.inputValue(), "Keep my work draft");
      assert.equal(await find(".queue-edit .clip").innerText(), "Work only follow-up");
      await click("[data-action=queue-toggle]");
      await reply(3);
      const resumed = (await calls()).at(-1);
      assert.equal(resumed.account, work);
      assert.ok(resumed.args.includes(first.chat.agentSession.id));
      assert.doesNotMatch(resumed.input, /weekend/);
      await click("[data-action=mode]");
      await click('[data-value="Ask to edit"]');
      await settings();
      await context.selectOption("none");
      assert.ok(await remember.isDisabled());
      await shot("context");
      await apply.click();
      const { chat } = await selected();
      assert.equal(chat.mode, "Ask to edit");
      assert.equal(chat.machineId, "local");
      assert.equal(chat.project, project);
      assert.equal(chat.agentSession, undefined);
      assert.equal(chat.agent.account, "Work");
      await send("Read just this message");
      await reply(4);
      const limited = (await calls()).at(-1);
      assert.equal(limited.edit, true);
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
      allow = false;
      await dictate();
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "denied" }).waitFor();
      assert.equal(await review.inputValue(), "");
      await shot("denied");
      await click("#dictation [data-cancel]");
      await page.evaluate(() => { window.languageReady = false; });
      await dictate();
      await click("#dictation [data-listen]");
      await find("#dictation [role=status]").filter({ hasText: "unavailable" }).waitFor();
      assert.equal(await page.evaluate(() => window.runs.length), 5);
      await page.keyboard.press("Escape");
      assert.equal((await calls()).length, 6);
      await writeFile(join(work, "auth.json"), "a replaced synthetic sign-in");
      await draft.press("Enter");
      await find("#compose .notice").filter({ hasText: /sign-in changed/ }).waitFor();
      assert.equal(await draft.inputValue(), "I typed instead");
      await settings();
      assert.match(await usage.innerText(), /Token usage unknown/);
      assert.equal(await apply.innerText(), "Start new chat");
      await apply.click();
      assert.equal(await draft.inputValue(), "");
      assert.equal((await calls()).length, 6);
      console.log(width, "Separate sign-ins, saved sessions, paused queue, old draft, usage, restricted history, local machine, explicit dictation, stale events, denied permission and replaced sign-in passed.");
    });
  } finally {
    process.env = original;
    await rm(root, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
