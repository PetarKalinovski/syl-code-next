import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { listsModels } from "./status-fixture.mjs";
import { installEditFixture } from "./edit-fixture.mjs";

async function exercise(width) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-edits-")));
  const env = { ...process.env };
  try {
    const project = join(dir, "Sample project");
    const profile = join(dir, "studio");
    const bin = await installEditFixture(dir);
    const sample = join(project, "sample.txt");
    const hold = join(bin, "hold");
    const fail = join(bin, "fail");
    const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
    await mkdir(project);
    await mkdir(profile);
    await writeFile(join(project, ".fixture"), bin);
    await writeFile(sample, "Original");
    await writeFile(join(project, "notes"), "Uncommitted work");
    await writeFile(join(dir, "agent-accounts.json"), JSON.stringify({
      Codex: { Studio: profile }, "Claude Code": { Studio: profile },
    }));
    Object.assign(process.env, { PATH: bin, HOME: dir, TMPDIR: dir });
    const prompts = [];
    await headlessDesktop({
      profile: dir, width, choose: () => project,
      setup(bridge) {
        const accounts = agentAccounts(dir);
        attachAgents({
          ...bridge, accounts, status: listsModels(accounts, { Codex: { "test-model": "Test Model" }, "Claude Code": { sonnet: "Sonnet" } }),
          approve: (info) => { prompts.push(info); return false; },
        });
      },
    }, async ({ page, restart, capture, snapshot }) => {
      const click = (selector) => page.locator(selector).click();
      const draft = page.locator("#compose textarea");
      const mode = () => click("[data-action=mode]");
      const access = async (value) => {
        await mode();
        const note = await page.locator("#options").innerText();
        assert.match(note, /Full access\s+Edits and commands run without checks/);
        assert.doesNotMatch(note, /asks before/);
        await click(`[data-value="${value}"]`);
      };
      const settings = async () => {
        await click("[data-action=models]");
        await click("[data-action=agent-settings]");
      };
      const configure = async (model) => {
        await settings();
        const dialog = page.locator("#agent-settings");
        await dialog.locator("select[name=account]").selectOption("Studio");
        if (model === "sonnet") await dialog.locator("[name=model]").selectOption(model);
        else {
          await dialog.locator("[name=model]").selectOption("@");
          await dialog.locator("[name=custom]").fill(model);
        }
        await dialog.locator("[name=effort]").selectOption("high");
        await dialog.locator("[name=remember]").check();
        await capture("agent-settings");
        await click("#agent-settings .apply");
      };
      const send = async (text) => {
        if (text) await draft.fill(text);
        await click(".send");
      };
      const waitReply = (count) => page.locator(".response").nth(count - 1).waitFor();
      const alert = (pattern) => page.locator(".notice").filter({ hasText: pattern }).waitFor();

      await mode();
      assert.ok(await page.locator('[data-value="Auto"]').isDisabled());
      assert.ok(await page.locator('[data-value="Full access"]').isDisabled());
      await page.keyboard.press("Escape");
      await send("Before choosing a project");
      await waitReply(1);
      assert.equal((await calls())[0].edit, false);
      assert.equal((await snapshot()).rows[0].chat.machineId, "local");
      assert.equal(prompts.length, 0);
      await click(width > 680 ? "#new" : "header [data-action=new]");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await configure("test-model");
      assert.match(await page.locator("[data-action=mode]").innerText(), /Auto/);
      await writeFile(hold, "");
      await send("Change the sample");
      await page.getByText("Reading the sample", { exact: true }).waitFor();
      assert.equal(await page.locator("header .project-link").getAttribute("title"), project);
      assert.ok(await page.locator("header .project-link").isDisabled());
      await capture("streaming");
      assert.equal(await readFile(sample, "utf8"), "Original");
      const openSidebar = async () => {
        if (width < 680) await click('header [data-action=show]');
      };
      const row = (title) => page.locator(".row").filter({ hasText: title });
      await openSidebar();
      await row("Before choosing a project").locator("[data-action=open]").click();
      await draft.fill("An unrelated draft");
      await rm(hold);
      await openSidebar();
      await row("Change the sample").locator(".turn-status").filter({ hasText: "Finished" }).waitFor({ state: "attached" });
      assert.equal(await draft.inputValue(), "An unrelated draft");
      assert.equal(await page.locator(".partial").count(), 0);
      assert.equal(await page.locator(".response > .markdown p").innerText(), "Read only");
      await row("Change the sample").locator("[data-action=open]").click();
      await waitReply(1);
      assert.equal(await readFile(sample, "utf8"), "Codex edit");
      assert.equal(await page.locator(".sent").count(), 1);
      const first = (await calls()).at(-1);
      assert.ok(first.args.includes("test-model"));
      assert.ok(first.args.some((flag) => flag.includes("high")));
      assert.equal(first.account, profile);
      assert.equal(first.cwd, project);
      assert.ok(first.args.includes("--approve-for-me"));
      await restart();
      const executable = join(bin, "codex");
      await rename(executable, executable + "-missing");
      await send("Follow up");
      await alert(/Codex isn’t installed/);
      assert.equal(await draft.inputValue(), "Follow up");
      assert.doesNotMatch(await page.locator(".notice").innerText(), /edits before retrying/);
      await restart();
      const selected = await snapshot();
      assert.ok(selected.rows.find(({ chat }) => chat.id === selected.selected).chat.agentSession);
      await rename(executable + "-missing", executable);
      await send();
      await waitReply(2);
      assert.equal(prompts.length, 0);
      assert.ok((await calls()).at(-1).args.includes("1657dc53-2040-489a-9d79-e66dcd6bc002"));
      await settings();
      await click("#agent-settings .fresh");
      await click("#agent-settings .apply");
      await send("Start fresh");
      await waitReply(3);
      assert.ok(!(await calls()).at(-1).args.includes("resume"));

      await click("[data-action=models]");
      await click('[data-provider="Claude Code"]');
      await click('[data-model=""]');
      // The other provider gets the chat so far only if the user leaves it attached.
      await click(".references [data-action=drop-reference]");
      assert.ok(await page.locator(".references").isHidden());
      assert.match(await page.locator("[data-action=mode]").innerText(), /Auto/);
      await configure("sonnet");
      await access("Full access");
      await writeFile(hold, "");
      await send("Try the other agent");
      await page.getByText("Reading the sample", { exact: true }).waitFor();
      await click('[aria-label="Stop"]');
      await alert(/Stopped.*edits before retrying/);
      assert.equal(await readFile(sample, "utf8"), "Codex edit");
      assert.equal(await draft.inputValue(), "");
      assert.match(await page.locator(".response").innerText(), /Reading the sample[\s\S]*Stopped before it finished/);
      await rm(hold);
      await writeFile(fail, "");
      const again = () => click("[data-action=try-again]");
      await again();
      await alert(/sign-in|connection|failed|couldn’t reply/i);
      assert.doesNotMatch(await page.locator(".notice").innerText(), /Private/);
      await rm(fail);
      // Each reply that had something stays. Only the last one can be tried again.
      assert.equal(await page.locator(".sent").count(), 2);
      assert.equal(await page.locator("[data-action=try-again]").count(), 1);
      await again();
      await waitReply(3);
      assert.equal(await page.locator(".ended").count(), 2);
      assert.equal(await page.locator(".sent").count(), 3);
      assert.equal(await page.locator("[data-action=try-again]").count(), 0);
      assert.equal(await readFile(sample, "utf8"), "Claude edit");
      const other = (await calls()).at(-1);
      assert.equal(other.account, profile);
      assert.doesNotMatch(other.input, /Change the sample|Start fresh|Follow up/);
      assert.ok(other.args.includes("sonnet") && other.args.includes("high"));
      assert.equal(other.args[other.args.indexOf("--permission-mode") + 1], "bypassPermissions");
      await restart();
      await send("After restart");
      await waitReply(4);
      assert.ok((await calls()).at(-1).args.includes("3e547b76-6c60-45ad-90bc-61198c636001"));
      assert.equal(await readFile(join(project, "notes"), "utf8"), "Uncommitted work");
      const count = (await calls()).length;
      await rename(profile, profile + "-gone");
      await send("Keep this message");
      await alert(/account profile/);
      await rename(profile + "-gone", profile);
      await rename(project, project + "-gone");
      await mkdir(project);
      await send();
      await alert(/folder has changed/);
      assert.equal((await calls()).length, count);
      assert.equal(await draft.inputValue(), "Keep this message");
      await click("[data-action=attach]");
      await click('[data-project=""]');
      assert.match(await page.locator("[data-action=mode]").innerText(), /Read only/);
      await restart();
      const workspace = await snapshot();
      const { chat } = workspace.rows.find(({ chat }) => chat.id === workspace.selected);
      assert.equal(workspace.rows.find(({ chat }) => chat.title === "Before choosing a project").draft, "An unrelated draft");
      assert.equal(chat.agentSession, undefined);
      assert.equal(chat.project, null);
      assert.equal(chat.machineId, "local");
      assert.equal(await draft.inputValue(), "Keep this message");
      assert.ok(await page.locator(".controls").evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      assert.deepEqual(prompts, []);
      console.log(width, "Default local read, Auto and Full access project writes without approval, streamed progress, account/model/effort, both resumptions, preserved retry on missing CLI, explicit reset, Stop, retry, missing profile, replaced project and detached draft passed.");
    });
  } finally {
    Object.assign(process.env, env);
    for (const name of ["TMPDIR", "PATH", "HOME"]) if (!(name in env)) delete process.env[name];
    await rm(dir, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
