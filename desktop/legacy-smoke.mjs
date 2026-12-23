import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { headlessDesktop } from "./headless.mjs";
import { legacyFixture } from "./legacy-fixture.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { chatToHost } from "../src/hosted-chat.mjs";
import { attachLegacyImport } from "./legacy-ipc.mjs";

async function exercise(width) {
  const profile = mkdtempSync(join(tmpdir(), "syl-legacy-"));
  const path = join(profile, "statev2.sqlite");
  const invalid = join(profile, "wrong.sqlite");
  let chosen = path;
  let load;
  const calls = [];
  const original = process.env;
  try {
    const bin = await installEditFixture(profile);
    process.env = { PATH: bin, HOME: profile, TMPDIR: profile, SYL_SCREENSHOTS: original.SYL_SCREENSHOTS ?? "" };
    legacyFixture(path);
    writeFileSync(invalid, "private-corruption");
    const bytes = readFileSync(path);
    await headlessDesktop({
      profile, width, choose: () => chosen,
      setup(bridge) {
        load = bridge.load;
        bridge.saved = () => {};
        attachAgents({ ...bridge, accounts: agentAccounts(profile), approve: () => false });
        bridge.ipcMain.handle("syl:remote", (_, action) => {
          calls.push(action);
          return { names: {} };
        });
        attachLegacyImport({ ...bridge, profile });
      },
    }, async ({ page, capture, restart, snapshot }) => {
      const find = (s) => page.locator(s);
      const click = (s) => find(s).click();
      const nav = async () => {
        if (!await find("aside").isVisible()) await click("header [data-action=show]");
      };
      const input = find("#compose textarea");
      const popup = find("#legacy-import");
      const chat = (name) => find("nav .row").filter({ hasText: name });
      const open = async (name) => {
        await nav();
        await chat(name).locator("[data-action=open]").click();
      };
      const shot = async (stage) => {
        const overflow = await page.evaluate(() => [...document.querySelectorAll(
          "#app, main, #feed, nav, .group, .row, .composer, dialog[open], .legacy-list, .legacy-recovery",
        )].filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.id || el.className));
        assert.deepEqual(overflow, []);
        await capture("legacy-" + stage);
      };
      const launch = async (first = false) => {
        await nav();
        await click("[data-action=add-project]");
        if (first) await shot("entry");
        await click("[data-import-chats]");
        await popup.waitFor();
      };
      const choose = () => click("#legacy-import [data-choose]");
      const confirm = async () => {
        await click("[data-confirm]");
        await find("[data-undo]").waitFor();
      };
      const done = () => click("#legacy-import footer [data-dismiss]");
      const backups = () => readdirSync(profile).filter((name) => name.startsWith("workspace-before-import-"));

      await input.fill("Earlier draft");
      await launch(true);
      await shot("choose");
      chosen = null;
      await choose();
      await find("[data-choose]").waitFor();
      assert.equal(await find("[data-confirm]").count(), 0);
      chosen = invalid;
      await choose();
      await find("#legacy-import [role=alert]:not(:empty)").waitFor();
      assert.doesNotMatch(await popup.innerText(), /private-corruption/);
      await shot("invalid");
      chosen = path;
      await choose();
      await find("[data-confirm]").waitFor();
      assert.match(await popup.innerText(), /4 new chats · 2 closed · 3 new projects/);
      assert.match(await popup.innerText(), /Skipped 2 attachments and 6 other messages/);
      assert.equal(await popup.locator(".legacy-chat").count(), 4);
      assert.deepEqual(backups(), []);
      const earlier = await snapshot();
      assert.equal(earlier.rows[0].draft, "Earlier draft");
      assert.equal(earlier.rows.length, 1);
      await shot("preview");
      const sample = popup.locator("[data-sample]").first();
      await sample.locator("summary").click();
      await sample.getByText(/Which trail follows the coast/).waitFor();
      assert.doesNotMatch(await popup.innerHTML(), /private-map|private-context|private-account|private-workflow/);
      assert.deepEqual(backups(), []);
      await shot("sample");
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
      assert.deepEqual(await snapshot(), earlier);
      assert.deepEqual(backups(), []);

      const failNextSave = (reply) => page.evaluate((reply) => {
        const save = window.sylWorkspace.save;
        window.saveAttempted = false;
        window.sylWorkspace.save = () => {
          window.sylWorkspace.save = save;
          window.saveAttempted = true;
          if (reply === "throw") throw new Error("private-save");
          return reply;
        };
      }, reply);
      if (width < 680 && await find("aside").isVisible()) await click("aside [data-action=hide]");
      await failNextSave({ error: "Disk full" });
      await input.fill("My unsent list");
      await page.waitForFunction(() => document.querySelector("#saving").textContent.includes("Disk full"));
      assert.deepEqual(await snapshot(), earlier);
      await launch();
      await choose();
      await find("[data-confirm]").waitFor();
      const before = await snapshot();
      const recovery = await find(".legacy-recovery code").textContent();
      await confirm();
      assert.deepEqual(backups().map((name) => join(profile, name)), [recovery]);
      const backup = JSON.parse(readFileSync(recovery, "utf8"));
      assert.equal(backup.rows[0].draft, await input.inputValue());
      assert.deepEqual(backup, { ...before, version: 1, grants: [] });
      console.log(width, "After a failed autosave the recovery copy matched the visible draft.");
      const first = await snapshot();
      assert.equal(first.rows.length, 5);
      assert.equal(first.legacyProjects.length, 3);
      assert.equal(first.selected, before.selected);
      assert.equal(first.projects.length, 0);
      assert.deepEqual(first.rows.filter((row) => row.settled).map(({ chat }) => chat.title),
        ["Check the inlet", "Pack for the hike"]);
      assert.doesNotMatch(JSON.stringify(first), /private-|private\/|full-access/);
      await shot("confirmed");
      await click("[data-undo]");
      await find("#legacy-title").filter({ hasText: "Import undone" }).waitFor();
      assert.deepEqual(await snapshot(), before);
      await shot("undone");
      await done();

      if (width < 680 && await find("aside").isVisible()) await click("aside [data-action=hide]");
      await failNextSave("throw");
      await input.fill("Latest visible words");
      await page.waitForFunction(() => window.saveAttempted);
      assert.deepEqual(await snapshot(), before);
      assert.match(await find("#saving").textContent(), /Changes aren’t saved/);
      assert.doesNotMatch(await find("#saving").textContent(), /private-save/);
      await launch();
      for (const reply of ["throw", undefined, null, false, [], { error: null }, { error: "" }, { ok: true }, { error: "Disk full" }]) {
        await failNextSave(reply);
        await choose();
        assert.equal(await page.evaluate(() => window.saveAttempted), true);
        assert.match(await popup.locator("[role=alert]").textContent(), /Couldn’t save your current workspace/);
        assert.equal(await find("[data-confirm]").count(), 0);
        assert.deepEqual(await snapshot(), before);
        assert.deepEqual(backups().map((name) => join(profile, name)), [recovery]);
      }
      await shot("saving-blocked");
      await choose();
      await find("[data-confirm]").waitFor();
      assert.equal(await find("#saving").textContent(), "");
      const retried = await snapshot();
      const nextRecovery = await find(".legacy-recovery code").textContent();
      await confirm();
      const nextBackup = JSON.parse(readFileSync(nextRecovery, "utf8"));
      assert.equal(nextBackup.rows[0].draft, await input.inputValue());
      assert.deepEqual(nextBackup, { ...retried, version: 1, grants: [] });
      console.log(width, "Thrown and malformed saves blocked import until the visible draft was saved and backed up.");
      await done();
      await restart();
      assert.deepEqual(await snapshot(), { ...first, rows: [...retried.rows, ...first.rows.slice(1)] });
      assert.equal(await input.inputValue(), "Latest visible words");
      await nav();
      // A project without open chats takes no space. Reopening one brings it back.
      const groups = () => find("nav .legacy-project .project-label .clip").allTextContents();
      assert.deepEqual(await groups(), ["Field notes", "Without a project"]);
      if (width > 680) await chat("Compare routes").hover();
      await chat("Compare routes").locator("[data-action=close]").click();
      await nav();
      assert.deepEqual(await groups(), ["Field notes"]);
      await click("[data-action=closed]");
      if (width > 680) await chat("Compare routes").hover();
      await chat("Compare routes").locator("[data-action=reopen]").click();
      await click("[data-action=closed]");
      assert.deepEqual(await groups(), ["Field notes", "Without a project"]);
      assert.equal(await find(".legacy-project [data-action^=add-]").count(), 0);
      await shot("groups");
      await click("[data-action=closed]");
      await shot("closed");
      await open("Check the inlet");
      assert.match(await find("#feed").innerText(), /high tide/);
      assert.match(await find(".notice").innerText(), /Closed/);
      await shot("child");
      await click("[data-action=legacy-parent]");
      assert.match(await find("#feed").innerText(), /Which trail follows the coast/);
      await nav();
      await click("[data-action=closed]");
      const old = chat("Check the inlet");
      if (width > 680) await old.hover();
      await old.locator("[data-action=reopen]").click();
      await click("[data-action=closed]");
      await open("Check the inlet");
      await input.fill("Look at tomorrow’s tides");
      await nav();
      await find("#search").fill("Field notes high tide");
      assert.equal(await chat("Check the inlet").count(), 1);
      await find("#search").fill("");
      await open("Check the inlet");
      const edited = await snapshot();
      assert.deepEqual(edited.rows.filter((row) => row.settled).map(({ chat }) => chat.title), ["Pack for the hike"]);
      assert.deepEqual(readFileSync(path), bytes);
      const db = new DatabaseSync(path);
      db.exec(`UPDATE orchestration_v2_projection_threads SET title='Source renamed' WHERE thread_id='chat-2';
        UPDATE orchestration_v2_projection_messages SET payload_json='{"text":"Source revised"}' WHERE message_id='m07'`);
      db.close();
      await launch();
      await choose();
      await popup.getByText("Nothing new to import.").waitFor();
      assert.doesNotMatch(await popup.innerText(), /Source renamed|Check the inlet/);
      assert.equal(await find("[data-confirm]").count(), 0);
      assert.equal(backups().length, 2);
      await shot("repeat");
      await done();
      await restart();
      assert.deepEqual(await snapshot(), edited);
      assert.equal(await input.inputValue(), "Look at tomorrow’s tides");
      assert.match(await find("#feed").innerText(), /Is the crossing open/);
      await nav();
      await shot("restored");
      assert.equal(await chat("Check the inlet").count(), 1);
      await open("Check the inlet");
      chosen = join(profile, "Field notes");
      mkdirSync(chosen);
      await click("header [data-action=attach]");
      await click("#project-picker [data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      const selected = async () => {
        const saved = await snapshot();
        return saved.rows.find((row) => row.chat.id === saved.selected);
      };
      const attached = await selected();
      assert.ok(attached.chat.project.endsWith("/Field notes"));
      assert.equal(attached.chat.machineId, "local");
      assert.equal(attached.draft, "Look at tomorrow’s tides");
      await click("header [data-action=attach]");
      await click('#project-picker [data-project=""]');
      const detached = await selected();
      assert.equal(detached.chat.project, null);
      assert.deepEqual(detached.chat.legacy, attached.chat.legacy);
      assert.deepEqual(detached.chat.history, attached.chat.history);
      assert.equal(detached.chat.id, attached.chat.id);
      await nav();
      assert.equal(await find(".legacy-project .row").filter({ hasText: "Check the inlet" }).count(), 1);
      await shot("detached");
      assert.ok(calls.every((call) => call === "names"));
      const shared = chatToHost(await snapshot(), detached.chat.id);
      assert.equal(shared.route.options.remember, false);
      assert.deepEqual(shared.history, detached.chat.history);
      assert.equal(shared.route.project, null);
      assert.equal(shared.route.editable, false);
      assert.equal(shared.session, undefined);
      await open("Check the inlet");
      const originalCount = await find(".response").count();
      assert.match(await find("#compose .notice").innerText(), /Imported from Syl Code\. Your message continues it with \S+/);
      await input.press("Enter");
      // The draft was restored by a restart, so personal controls asks for the sign-in first.
      await find("#agent-settings[open] .apply").filter({ hasText: "Verify sign-in" }).click();
      await find("#agent-settings[open]").waitFor({ state: "detached" });
      assert.throws(() => readFileSync(join(bin, "calls")), { code: "ENOENT" });
      assert.equal(await input.inputValue(), "Look at tomorrow’s tides");
      await input.press("Enter");
      await find(".response").nth(originalCount).waitFor();
      const sentRequests = readFileSync(join(bin, "calls"), "utf8").trim().split("\n").map(JSON.parse);
      assert.equal(sentRequests.length, 1);
      const [sent] = sentRequests;
      assert.equal(sent.edit, false);
      assert.ok(!sent.args.includes("resume"));
      assert.match(sent.input, /Look at tomorrow’s tides/);
      // The agent gets the imported messages, as the notice above the message said.
      const texts = (input) => JSON.parse(input.split("\n")[1]).map((item) => item.text);
      const imported = detached.chat.history.map(({ text }) => text);
      assert.deepEqual(texts(sent.input), [...imported, "Look at tomorrow’s tides"]);
      assert.equal((await selected()).chat.id, detached.chat.id);
      console.log(width, "First reply continued the imported chat, with no edit grant, session or project.");
      await restart();
      assert.equal((await selected()).chat.id, detached.chat.id);
      await input.fill("Follow up on the local reply");
      await input.press("Enter");
      await find(".response").nth(originalCount + 1).waitFor();
      const latest = JSON.parse(readFileSync(join(bin, "calls"), "utf8").trim().split("\n").at(-1));
      assert.deepEqual(texts(latest.input), [...imported, "Look at tomorrow’s tides", "Read only", "Follow up on the local reply"]);
      assert.equal((await selected()).chat.id, detached.chat.id);
      console.log(width, "After restart the next prompt had the whole conversation.");

      chosen = path;
      const changed = new DatabaseSync(path);
      changed.exec(`INSERT INTO projection_projects SELECT 'new', 'New group', '/new',
        created_at, updated_at, NULL FROM projection_projects WHERE project_id = 'p1'`);
      changed.close();
      await input.fill("Draft alongside a linked reply");
      const { chat: local } = await selected();
      await launch();
      await choose();
      await find("[data-confirm]").waitFor();
      await page.evaluate(({ id, length }) => {
        const prepare = window.sylLegacy.prepare;
        window.sylLegacy.prepare = async (token) => {
          window.sylLegacy.prepare = prepare;
          const result = await prepare(token);
          if (result.value) await new Promise((resolve) => {
            window.sylAgents.run = async () => ({ answer: "Reply during recovery" });
            window.sylHost.finish = () => resolve();
            window.deliver("syl:incoming", [{ id, length, ticket: "test", text: "Linked request" }]);
          });
          return result;
        };
      }, { id: local.id, length: local.history.length });
      await click("[data-confirm]");
      await find("#legacy-import [data-undo], #legacy-import [data-choose]").waitFor();
      const updated = await snapshot();
      const row = await selected();
      assert.equal(row.chat.history.at(-1).text, "Reply during recovery");
      assert.equal(row.draft, "Draft alongside a linked reply");
      assert.equal(updated.legacyProjects.length, 3, "Do not apply an import against an outdated recovery file");
      assert.match(await popup.locator("[role=alert]").textContent(), /workspace changed/i);
      await choose();
      await find("[data-confirm]").waitFor();
      const currentRecovery = await find(".legacy-recovery code").textContent();
      const latestSave = load();
      assert.deepEqual(latestSave.rows, updated.rows);
      await confirm();
      assert.deepEqual(JSON.parse(readFileSync(currentRecovery, "utf8")), latestSave);
      assert.equal((await snapshot()).legacyProjects.length, 4);
      await click("[data-undo]");
      await find("#legacy-title").filter({ hasText: "Import undone" }).waitFor();
      assert.deepEqual(await snapshot(), updated);
      console.log(width, "A linked reply during recovery forced a new preview. The fresh backup and undo kept the reply and draft.");

      console.log(width, "preview, cancel, recovery, undo, restart, parent, reopen, search, duplicate and explicit folder checks passed");
    });
  } finally {
    process.env = original;
    rmSync(profile, { force: true, recursive: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
