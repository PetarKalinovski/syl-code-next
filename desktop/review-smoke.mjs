import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { withCloneFixture } from "./git-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";

const original = [
  "export function pageTitle(note) {",
  "  const suffix = 'Studio';",
  "  const title = note.title;",
  "  return [title, suffix].join(' · ');",
  "}", "",
].join("\n");

const edits = `
  if (claude && text.includes("Write a long file")) {
    const file_path = process.cwd() + "/long.txt";
    emit({ type: "assistant", message: { content: [
      { type: "tool_use", id: "long", name: "Write", input: { file_path } },
    ] } });
    fs.writeFileSync(file_path, "x\\n".repeat(1201));
    emit({ type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "long", content: "Done" },
    ] } });
    reply = "Added a long file.";
  } else if (claude) {
    const file_path = process.cwd() + "/src/title.js";
    emit({ type: "assistant", message: { content: [
      { type: "tool_use", id: "edit", name: "Edit", input: { file_path } },
    ] } });
    fs.writeFileSync(file_path, "export const title = '<button>Example</button>';\\n");
    emit({ type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "edit", content: "Done" },
    ] } });
    reply = "Updated the title example.";
  } else {
    const prior = fs.readFileSync("src/title.js", "utf8");
    fs.writeFileSync("src/title.js", prior.replace("note.title;", "note.title?.trim() || 'Untitled';"));
    fs.writeFileSync("src/empty.js", "export const empty = 'Untitled';\\n");
    fs.unlinkSync("legacy.txt");
    fs.writeFileSync("unrelated.txt", "Independent edits");
    emit({ type: "item.completed", item: { type: "file_change", status: "completed", changes: [
      { path: "src/title.js", kind: "update" }, { path: "src/empty.js", kind: "add" },
      { path: "legacy.txt", kind: "delete" },
    ] } });
    reply = "Blank titles now display as Untitled. I kept your custom suffix and removed the old placeholder.";
  }
`;

for (const width of [1170, 390]) {
  await withCloneFixture(async ({ dir, parent }) => {
    const project = join(parent, "Notes");
    const bin = await installEditFixture(dir, edits);
    const title = join(project, "src/title.js");
    const added = join(project, "src/empty.js");
    const deleted = join(project, "legacy.txt");
    const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: project, encoding: "utf8" });
    await mkdir(join(project, "src"), { recursive: true });
    await writeFile(join(project, ".fixture"), bin);
    await writeFile(deleted, "My older work\n");
    const staged = original.replace("Studio", "Home");
    await writeFile(title, staged);
    git("init", "--quiet");
    git("add", "src/title.js");
    await writeFile(title, original);
    Object.assign(process.env, { PATH: bin, TMPDIR: dir });
    const confirmations = [];
    let allow = false;
    let duringUndo;
    await headlessDesktop({
      width, profile: dir, choose: () => project,
      setup(bridge) {
        attachAgents({
          ...bridge, accounts: agentAccounts(dir), approve: () => assert.fail("A local edit asked for approval"),
          async confirmUndo(data) {
            confirmations.push(data);
            await duringUndo?.();
            return allow;
          },
        });
      },
    }, async ({ page, capture, restart, snapshot }) => {
      const click = (s) => page.locator(s).click();
      const draft = page.locator("#compose textarea");
      const send = async (text) => {
        await draft.fill(text);
        await click(".send");
      };
      const edit = async () => {
        await click("[data-action=mode]");
        await click('[data-value="Auto"]');
      };
      const links = page.locator(".review-action");
      const panel = page.locator("#change-review");
      const close = async () => {
        await click("#change-review [data-close]");
        await panel.waitFor({ state: "detached" });
      };
      const choose = async (i) => {
        await click("#change-review [data-file='" + i + "']");
        await panel.locator("[data-undo]").waitFor();
      };
      const addedLine = panel.locator(".diff-line.add").first();
      const undo = () => click("#change-review [data-undo]");
      const undone = () => panel.locator(".diff-path").filter({ hasText: /Undone/ }).waitFor();
      const noOverflow = async () => {
        for (const region of [panel, panel.locator(".diff-body")]) {
          assert.ok(await region.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        }
      };
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await edit();
      await send("Give blank notes a better page title");
      await links.first().waitFor();
      assert.equal((await links.first().innerText()).trim(), "3 files changed");
      await draft.fill("Keep the keyboard shortcut too.");
      await capture("answer-changes");
      await links.first().click();
      await addedLine.waitFor();
      assert.match(await addedLine.innerText(), /trim/);
      assert.match(await panel.innerText(), /Studio/);
      assert.doesNotMatch(await panel.innerText(), /Independent edits|unrelated.txt|Home/);
      assert.equal(await panel.locator("[data-file]").count(), 3);
      await noOverflow();
      await capture("change-review");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert.ok(await links.first().evaluate((e) => document.activeElement === e));
      assert.equal(await draft.inputValue(), "Keep the keyboard shortcut too.");
      await links.first().click();
      await addedLine.click();
      await panel.locator("textarea").fill("Should whitespace count as empty?");
      await noOverflow();
      await panel.locator("[data-add]").evaluate((b) => Promise.all(b.getAnimations().map((a) => a.finished)));
      await capture("line-comment");
      await page.setViewportSize({ width: width === 390 ? 360 : 712, height: 390 });
      await noOverflow();
      await page.waitForFunction(() => {
        const line = document.querySelector(".diff-line[aria-pressed=true]").getBoundingClientRect();
        const area = document.querySelector(".diff-body").getBoundingClientRect();
        return line.top >= area.top - 1 && line.bottom <= area.bottom + 1;
      });
      await capture("short-review");
      await page.setViewportSize({ width, height: 820 });
      await click("[data-add]");
      await panel.waitFor({ state: "detached" });
      const commented = await draft.inputValue();
      assert.match(commented, /^Keep the keyboard shortcut too\.\n\nsrc\/title.js · Added line 3/);
      assert.match(commented, /trim.*\nShould whitespace count as empty\?/);
      await links.first().click();
      await panel.locator(".diff-line.remove").click();
      await click("[data-explain]");
      await panel.waitFor({ state: "detached" });
      const explained = await draft.inputValue();
      assert.ok(explained.startsWith(commented));
      assert.match(explained, /Please explain.*\nsrc\/title.js · Removed line 3\n> .*note.title;/);
      assert.equal(await page.locator(".sent").count(), 1);
      await links.first().click();
      await undo();
      await panel.locator("[data-undo]:enabled").waitFor();
      assert.deepEqual(confirmations, [{ project, path: "src/title.js", remove: false }]);
      assert.match(await readFile(title, "utf8"), /Untitled/);
      allow = true;
      await undo();
      await undone();
      assert.equal(await readFile(title, "utf8"), original);
      assert.equal(git("show", ":src/title.js"), staged);
      await choose(1);
      await undo();
      await undone();
      assert.equal(confirmations.at(-1).remove, true);
      await assert.rejects(readFile(added), { code: "ENOENT" });
      await choose(2);
      await undo();
      await undone();
      assert.equal(await readFile(deleted, "utf8"), "My older work\n");
      assert.equal(await readFile(join(project, "unrelated.txt"), "utf8"), "Independent edits");
      await close();
      assert.equal(await draft.inputValue(), explained);
      if (width < 680) await click("header [data-action=show]");
      await click(".row [aria-current=true] + [data-action=close]");
      await click("[data-action=closed]");
      await click("[data-action=reopen]");
      await click("[data-action=closed]");
      await click(".row [data-action=open]");
      await links.first().click();
      await undone();
      assert.deepEqual(await panel.locator("[data-file] small").allInnerTexts(), ["Undone", "Undone", "Undone"]);
      await close();
      assert.equal(await draft.inputValue(), explained);
      await click("[data-action=models]");
      await click('[data-provider="Claude Code"]');
      await click('[data-model=""]');
      // What was typed comes along to the new chat, with the chat so far attached.
      assert.equal(await draft.inputValue(), explained);
      await click(".references [data-action=drop-reference]");
      await click("[data-action=mode]");
      await click('[data-value="Read only"]');
      await send("Read this first");
      await page.locator(".response").waitFor();
      assert.equal(await links.count(), 0);
      await edit();
      await send("Update the example");
      await links.first().waitFor();
      assert.equal((await links.first().innerText()).trim(), "1 file changed");
      const selectChat = async (title) => {
        if (width < 680) await click("header [data-action=show]");
        await page.locator(".row").filter({ hasText: title }).locator("[data-action=open]").click();
      };
      await selectChat("Give blank notes");
      assert.equal(await draft.inputValue(), "");
      await links.first().click();
      await undone();
      assert.match(await panel.innerText(), /legacy.txt/);
      await close();
      await draft.fill("");
      await selectChat("Read this first");
      await links.first().click();
      await addedLine.waitFor();
      assert.equal(await panel.locator("code button").count(), 0);
      assert.match(await addedLine.innerText(), /<button>Example<\/button>/);
      duringUndo = () => writeFile(title, "Changed in another editor");
      await undo();
      await panel.locator("[role=alert]").filter({ hasText: /newer|changed/ }).waitFor();
      assert.equal(await readFile(title, "utf8"), "Changed in another editor");
      await capture("undo-conflict");
      await close();
      const saved = JSON.stringify(await snapshot());
      assert.doesNotMatch(saved, /Studio|legacy.txt|<button>|review|Undone/);
      duringUndo = undefined;
      await send("Write a long file");
      await links.nth(1).click();
      const longFile = join(project, "long.txt");
      await panel.locator(".diff-body").filter({ hasText: /Too many lines/ }).waitFor();
      assert.equal((await readFile(longFile)).length, 2402);
      assert.ok(await panel.locator("[data-undo]").isVisible(), "A captured large change still needs Undo");
      await undo();
      await undone();
      assert.deepEqual(confirmations.at(-1), { project, path: "long.txt", remove: true });
      await assert.rejects(readFile(longFile), { code: "ENOENT" });
      await close();
      await links.nth(1).click();
      await undone();
      assert.ok(await panel.locator("[data-undo]").isHidden());
      await close();
      await rename(project, project + "-old");
      await mkdir(project);
      await links.first().click();
      await panel.locator("[role=alert]").filter({ hasText: /changed/ }).waitFor();
      assert.ok(await panel.locator("[data-undo]").isHidden());
      await close();
      await restart();
      assert.equal(await links.count(), 0);
      assert.equal(await page.locator(".sent").count(), 3);
      console.log(width, "Real staged + unstaged Git files. Both fixture agents, per-answer diffs, safe literal code, comment and explanation drafts, return to answer, close and reopen chat, cancel, restore modified/deleted/new files, undo on oversized inline diff, conflict during confirmation, stale project, private reload passed.");
    });
  });
}
