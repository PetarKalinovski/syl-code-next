import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { withCloneFixture } from "./git-fixture.mjs";
import { fromHeader, headlessDesktop } from "./headless.mjs";
import { attachTerminals } from "./terminal-ipc.mjs";

for (const width of [1170, 390]) {
  await withCloneFixture(async ({ dir, root, target, parent }) => {
    const bin = await installEditFixture(dir);
    Object.assign(process.env, {
      PATH: bin + ":" + dir + ":/usr/bin:/bin",
      SHELL: "/bin/sh", ENV: "/dev/null", HISTFILE: "/dev/null", PS1: "$ ",
    });
    delete process.env.BASH_ENV;
    delete process.env.PROMPT_COMMAND;
    let choice = parent;
    await headlessDesktop({
      profile: dir, width, choose: () => choice,
      setup(bridge) {
        attachTerminals(bridge);
        attachAgents({ ...bridge, accounts: agentAccounts(dir), approve: () => assert.fail("A local edit asked for approval") });
      },
    }, async ({ page, capture, restart, snapshot }) => {
      const click = (selector) => page.locator(selector).click();
      const draft = page.locator("#compose textarea");
      const panel = page.locator("#terminal");
      const toggle = () => fromHeader(page, "terminal");
      const output = panel.locator(".shell-display:not([hidden]) .xterm-rows");
      const ready = () => panel.locator(".xterm-helper-textarea:focus").waitFor({ state: "attached" });
      const displayed = async (text) => {
        try {
          await output.filter({ hasText: text }).waitFor();
        } catch (error) {
          console.error(await panel.innerText());
          throw error;
        }
      };
      const command = async (text) => {
        await ready();
        await page.keyboard.type(text);
        await page.keyboard.press("Enter");
      };
      const open = async () => { await toggle(); await ready(); };
      const hide = () => click("#terminal [data-action=terminal]");
      const chooseFolder = async (action = "projects") => {
        await click(`[data-action=${action}]`);
        await click("[data-view=open]");
        await page.locator("#project-picker").waitFor({ state: "detached" });
      };
      // Without a project the shell starts in the home folder.
      await open();
      assert.equal(await panel.locator(".terminal-project").innerText(), "Home folder");
      await command("test \"$PWD\" -ef \"$HOME\" && echo home-$(echo OK)");
      await displayed("home-OK");
      await hide();
      await open();
      await displayed("home-OK");
      await hide();
      const denied = await page.evaluate(() => window.sylTerminal.start({
        machineId: "fedora", project: { root: "/", path: "/" }, cols: 80, rows: 24, id: "foreign",
      }));
      assert.match(denied.error, /this computer/);
      await draft.fill("Make the sample change");
      await click("[data-action=projects]");
      await click("[data-view=clone]");
      await page.locator("#project-picker [type=search]").fill("canvas");
      await click('[data-repo="studio/canvas"]');
      await click(".parent");
      await click("#project-picker .confirm");
      await page.locator("[name=folder]").fill("My canvas");
      await click("#project-picker .confirm");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      assert.equal(await draft.inputValue(), "Make the sample change");
      await writeFile(join(target, ".fixture"), bin);
      await writeFile(join(target, "notes.txt"), "Personal notes");
      await click("[data-action=mode]");
      await click('[data-value="Auto"]');
      await click(".send");
      await page.locator(".response").waitFor();
      assert.equal(await readFile(join(target, "sample.txt"), "utf8"), "Codex edit");
      await draft.fill("Keep the next question");
      await open();
      assert.equal(await panel.locator(".terminal-project").getAttribute("title"), target);
      await command("echo folder-${PWD##*/}");
      await displayed("folder-My canvas");
      await command("export SYL_DEMO=canvas");
      await command("git --no-pager diff -- sample.txt");
      await displayed("+Codex edit");
      await command("test \"$(cat sample.txt)\" = 'Codex edit' && echo test-$(echo OK)");
      await displayed("test-OK");
      await capture("project-terminal");
      assert.equal(await page.locator('header [data-action=terminal]').getAttribute("aria-expanded"), "true");
      await displayed("test-OK");
      assert.equal(await draft.inputValue(), "Keep the next question");
      assert.equal(await page.locator(".sent").count(), 1);

      await page.keyboard.press("Control+Backquote");
      assert.ok(await panel.isHidden());
      await page.keyboard.press("Control+Backquote");
      await ready();
      await displayed("+Codex edit");
      await command("echo saved-$SYL_DEMO");
      await displayed("saved-canvas");
      await panel.locator(".xterm-helper-textarea:focus").evaluate((input) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "echo paste-$(echo OK)");
        input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
      });
      await page.keyboard.press("Enter");
      await displayed("paste-OK");
      const dimensions = async (marker) => {
        await command('echo ' + marker + '-$(stty size)');
        await displayed(new RegExp(marker + "-[0-9]+ [0-9]+"));
        return (await output.innerText()).match(new RegExp(marker + "-([0-9]+) ([0-9]+)")).slice(1).map(Number);
      };
      const before = await dimensions("before");
      const grip = panel.locator(".terminal-grip");
      await grip.focus();
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await panel.locator(".shell-display:not([hidden]) .xterm-screen").click();
      const after = await dimensions("after");
      assert.ok(after[0] > before[0] && after[1] === before[1]);
      await command("trap 'echo got-$(echo INT)' INT");
      await command("echo waiting-$(echo now); read answer");
      await displayed("waiting-now");
      await page.keyboard.press("Control+c");
      await displayed("got-INT");
      await command("echo continued-$(echo ok)");
      await displayed("continued-ok");
      await page.keyboard.type("echo kept-$(echo un");

      await click(width > 680 ? "#new" : "header [data-action=new]");
      assert.ok(await panel.isHidden());
      choice = join(root, "Work", "Existing");
      await chooseFolder();
      await open();
      await command("echo second-${SYL_DEMO:-clean}");
      await displayed("second-clean");
      assert.doesNotMatch(await output.innerText(), /saved-canvas/);
      await command("exit 7");
      await panel.getByText("Exit 7", { exact: true }).waitFor();
      await click(".shell-action");
      await ready();
      await command("echo restarted-$(echo ok)");
      await displayed("restarted-ok");
      await click(".shell-action");
      await panel.getByRole("button", { name: "Confirm end" }).click();
      await panel.getByRole("button", { name: "Restart", exact: true }).waitFor();

      // Hold the startup reply while the user leaves and the project is replaced.
      await page.evaluate(() => {
        const start = window.sylTerminal.start;
        window.sylTerminal.start = async (request) => {
          window.sylTerminal.start = start;
          const result = await start(request);
          await new Promise((resolve) => { window.releaseStartup = resolve; });
          return result;
        };
      });
      await click(".shell-action");
      await page.waitForFunction(() => Boolean(window.releaseStartup));
      await hide();
      await rename(choice, choice + "-original");
      await mkdir(choice);
      await toggle();
      await page.evaluate(() => window.releaseStartup());
      await panel.locator(".terminal-note").filter({ hasText: /changed/ }).waitFor();

      if (width < 680) await click("header [data-action=show]");
      await page.locator(".row").filter({ hasText: "Make the sample change" }).locator("[data-action=open]").click();
      await open();
      await displayed("continued-ok");
      await command("sent)");
      await displayed("kept-unsent");
      await command("echo first-$SYL_DEMO");
      await displayed("first-canvas");
      await rename(target, target + "-original");
      await mkdir(target);
      await writeFile(join(target, "replacement.txt"), "replacement");
      choice = target;
      await chooseFolder("attach");
      const warning = panel.locator(".terminal-note");
      await warning.filter({ hasText: /changed/ }).waitFor();
      assert.ok(await panel.isVisible());
      await capture("terminal-replaced-folder");
      await panel.locator(".shell-display:not([hidden]) .xterm-screen").click();
      await page.keyboard.type("echo stale > should-not-exist");
      await page.keyboard.press("Enter");
      await hide();
      await toggle();
      await panel.locator(".terminal-note").filter({ hasText: /changed/ }).waitFor();
      assert.equal(await draft.inputValue(), "Keep the next question");
      await click(".shell-action");
      await panel.getByRole("button", { name: "Confirm end" }).click();
      await panel.getByRole("button", { name: "Restart", exact: true }).click();
      await ready();
      await command("test -f replacement.txt && echo replacement-$(echo OK)");
      await displayed("replacement-OK");
      await command("export SYL_DEMO=fresh");
      await chooseFolder("attach");
      await ready();
      await command("echo reselected-$SYL_DEMO");
      await displayed("reselected-fresh");
      for (const path of [target, target + "-original"]) {
        await assert.rejects(readFile(join(path, "should-not-exist")), { code: "ENOENT" });
      }
      // Choosing the replaced folder for a mission rechecks the open shell too.
      await rename(target, target + "-second");
      await mkdir(target);
      if (width < 680) await click("main [data-action=show]");
      await click("[data-action=new-mission]");
      await click("#mission-brief .add-folder");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await click("#mission-brief footer [data-dismiss]");
      if (width < 680) await click("aside [data-action=hide]");
      await warning.filter({ hasText: /changed/ }).waitFor();
      await hide();
      await restart();
      assert.ok(await panel.isHidden());
      assert.equal(await draft.inputValue(), "Keep the next question");
      assert.equal(await page.locator(".sent").count(), 1);
      assert.equal(await readFile(join(target + "-original", "notes.txt"), "utf8"), "Personal notes");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /first-canvas|saved-canvas/);
      console.log(width, "Real local clone → Auto edit fixture without approval → shell diff, file check, unsent draft kept. Paste, Ctrl+C, resize, hide, project isolation, exit, restart, partial input, stale grants during startup and same-path reselection, saved chat and draft passed.");
    });
  });
}
