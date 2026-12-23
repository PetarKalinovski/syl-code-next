import assert from "node:assert/strict";
import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { agentStatus } from "./agent-status.mjs";
import { headlessDesktop } from "./headless.mjs";
import { installStatusClis, sampleStatus } from "./status-fixture.mjs";
import { git, taskFixture } from "./task-fixture.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

// Answers a prompt and records which model and effort it was given.
const agent = `
const fs = require("node:fs");
const claude = args.includes("--output-format"), input = fs.readFileSync(0, "utf8");
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ args, input, home: process.env.CLAUDE_CONFIG_DIR }) + "\\n");
const say = (value) => console.log(JSON.stringify(value));
const id = "1657dc53-2040-489a-9d79-e66dcd6bc002", text = "Answer " + fs.readFileSync(__dirname + "/calls", "utf8").trim().split("\\n").length;
if (claude) {
  say({ type: "system", subtype: "init", session_id: id });
  say({ type: "result", subtype: "success", is_error: false, result: text, session_id: id, usage: { input_tokens: 5, output_tokens: 2 } });
} else {
  say({ type: "thread.started", thread_id: id });
  say({ type: "item.completed", item: { id: "a", type: "agent_message", text } });
  say({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 },
    rate_limits: { primary: { used_percent: 97, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 } } });
}
`;

async function exercise(width) {
  const { project, profile, cleanup } = await taskFixture();
  const dir = dirname(profile), bin = join(dir, "bin"), other = join(dir, "Garden");
  for (const name of ["bin", "work", "personal", "Garden", ".claude", ".codex"]) await mkdir(join(dir, name));
  await git(other, "init", "-b", "main");
  await symlink(gitPath, join(bin, "git"));
  await writeFile(join(bin, "agent.cjs"), "const args = process.argv.slice(2);" + agent);
  await installStatusClis(bin, { codex: join(bin, "agent.cjs"), claude: join(bin, "agent.cjs") });
  const report = (value) => writeFile(join(bin, "status.json"), JSON.stringify(value));
  await report(sampleStatus());
  await writeFile(join(profile, "agent-accounts.json"),
    JSON.stringify({ "Claude Code": { Personal: join(dir, "personal"), Work: join(dir, "work") } }));
  const env = process.env;
  process.env = { ...env, HOME: dir, PATH: bin, TMPDIR: dir };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_HOME"]) delete process.env[key];
  const lines = async (name) => (await readFile(join(bin, name), "utf8")).trim().split("\n").map(JSON.parse);
  let folder = project, time = 0, status, launch;
  try {
    await headlessDesktop({
      profile, width, choose: () => folder,
      setup(bridge) {
        const accounts = agentAccounts(profile);
        launch = () => { status = agentStatus(accounts, { now: () => Date.now() + time }); };
        launch();
        attachAgents({ ...bridge, accounts, approve: () => false,
          status: { check: (...args) => status.check(...args), models: (...args) => status.models(...args), update: (...args) => status.update(...args) } });
      },
    }, async ({ page, snapshot, capture, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const current = async () => {
        const state = await snapshot();
        return state.rows.find(({ chat }) => chat.id === state.selected)?.chat;
      };
      const nav = async () => { if (!await find("aside").isVisible()) await click("main [data-action=show]"); };
      const hide = async () => { if (width <= 680 && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const button = find("#compose [data-action=models]");
      const shows = (text) => button.and(page.locator(`[title="Choose model · ${text}"]`)).waitFor();
      const picker = find("#model-picker");
      const row = (name) => picker.getByRole("button", { name, exact: true });
      const effort = (name) => picker.locator(".efforts").getByRole("button", { name, exact: true });
      const usage = find("#usage");
      const fits = async () => assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
        "dialog[open], dialog[open] .efforts div, dialog[open] .limit, #compose .controls, #shelf button")]
        .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id || e.nodeName)), []);
      const send = async (text, number) => {
        await find("#compose textarea").fill(text);
        await click(".send");
        await find(".response").nth(number - 1).waitFor();
      };
      const attach = async (path) => {
        folder = path;
        await click("[data-action=projects]");
        await click("[data-view=open]");
        await page.locator("#project-picker").waitFor({ state: "detached" });
      };

      // The default has a name. It differs once the CLI may use its own settings.
      await shows("Codex · Test Coder · Medium");
      await attach(project);
      await shows("Codex · Test Small · High");
      assert.deepEqual([(await current()).agent.model, (await current()).agent.effort], ["", ""], "Naming the default must not choose it");
      await nav();
      assert.match(await find("#shelf [data-action=usage]").innerText(), /27% left/);
      await hide();

      await button.click();
      await row("Test Coder").waitFor();
      assert.match(await row("Default").innerText(), /Test Small · High, set in Codex/);
      assert.match(await row("Test Coder").innerText(), /For everyday work/);
      assert.deepEqual(await picker.locator(".model-list > *").evaluateAll((items) => items.map((e) => e.dataset.model ?? e.textContent)),
        ["", "test-coder", "test-small", "Older models", "test-old"]);
      assert.equal(await effort("High").getAttribute("aria-pressed"), "true");
      assert.equal(await effort("Ultra").count(), 0, "The model in use has no Ultra");
      assert.match(await picker.locator(".limit").innerText(), /Week · 27% left/);
      await fits();
      await capture("usage-picker");
      // Effort applies at once and leaves the list open for a model.
      await effort("Low").click();
      assert.deepEqual([(await current()).agent.effort, (await current()).agent.model], ["low", ""]);
      assert.equal(await effort("Low").getAttribute("aria-pressed"), "true");
      await row("Test Coder").click();
      await picker.waitFor({ state: "detached" });
      await shows("Codex · Test Coder · Low");
      await button.click();
      await effort("Ultra").click();
      await page.keyboard.press("Escape");
      await shows("Codex · Test Coder · Ultra");

      await send("Name three herbs", 1);
      const first = await current();
      assert.match(await find(".response .byline").innerText(), /Codex · Test Coder · Ultra/);
      const [call] = await lines("calls");
      assert.ok(call.args.includes("test-coder") && call.args.includes('model_reasoning_effort="ultra"'));

      // Another model of the same sign-in carries on in this chat. Its own
      // highest level replaces one it lacks.
      await button.click();
      await row("Test Small").waitFor();
      assert.equal(await picker.locator(".consequence").innerText(), "");
      await row("Test Small").click();
      await shows("Codex · Test Small · High");
      await send("Which one likes shade?", 2);
      const same = await current();
      assert.equal(same.id, first.id);
      assert.deepEqual(same.history.map(({ model }) => model), [undefined, "Test Coder · Ultra", undefined, "Test Small · High"]);
      assert.match((await lines("calls"))[1].input, /Name three herbs.*Answer 1.*Which one likes shade/s);

      // Codex said its five hours are nearly gone, before anyone asked again.
      if (width > 680) await find("#compose .limit").filter({ hasText: "5 hours: 3% left" }).waitFor();
      await nav();
      await find("#shelf [data-action=usage]").filter({ hasText: "3% left" }).waitFor();
      await hide();

      // Another provider never receives the conversation.
      await button.click();
      await click('#model-picker [data-provider="Claude Code"]');
      await row("Opus 5.6").waitFor();
      assert.match(await picker.locator(".consequence").innerText(), /starts a new chat/);
      await picker.locator("[name=account]").selectOption("Work");
      await picker.locator(".limit").filter({ hasText: "95% left" }).waitFor();
      await effort("Max").click();
      assert.equal((await current()).id, first.id, "Effort for another provider waits for its model");
      await fits();
      await row("Sonnet 5.6").click();
      await shows("Claude Code · Work · Sonnet 5.6 · High");
      assert.notEqual((await current()).id, first.id);
      // The other account sees the first chat only if it stays attached.
      assert.match(await find(".references").innerText(), /Shared with Claude Code · Work[\s\S]*Name three herbs/);
      await fits();
      await click(".references [data-action=drop-reference]");
      await send("Plan the beds", 1);
      const work = (await lines("calls")).at(-1);
      assert.equal(work.home, join(dir, "work"));
      assert.doesNotMatch(work.input, /herbs|shade/);
      assert.equal(await button.innerText().then((text) => text.includes("Claude Code")), width > 680);
      await fits();

      // New chats start with what was last used, and prefer their own project.
      await page.keyboard.press("ControlOrMeta+Shift+o");
      await shows("Claude Code · Work · Sonnet 5.6 · High");
      assert.equal((await current()).project, first.project, "A new chat stays in the open project");
      await click("[data-action=projects]");
      await click('#project-picker [data-project=""]');
      assert.equal((await current()).project, null);
      const hint = page.getByText("Choose a project to let them edit.");
      assert.equal(await hint.count(), 1);
      await attach(other);
      assert.equal((await current()).project, other);
      assert.equal(await hint.count(), 0, "This chat already has a project");
      await button.click();
      await click('#model-picker [data-provider="Codex"]');
      await row("Test Coder").click();
      await shows("Codex · Test Coder · High");
      await send("Sketch the path", 1);
      await nav();
      await click('[data-action^="add-"][title*="Notes"]');
      await shows("Claude Code · Work · Sonnet 5.6 · High");
      await nav();
      await click('[data-action^="add-"][title*="Garden"]');
      await shows("Codex · Test Coder · High");

      // Every account in one place. Two labels for one account share a section.
      await nav();
      await click("#shelf [data-action=usage]");
      await usage.locator("[role=status]").filter({ hasText: "Checked" }).waitFor();
      const sections = () => usage.locator("section").evaluateAll((items) => items.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
      const shown = await sections();
      assert.equal(shown.length, 4, shown.join("\n"));
      assert.match(shown[0], /^Codex Pro 5 hours 3% left resets .* Week 27% left resets .* 1 free reset available until /);
      assert.match(shown[1], /^Claude Code Personal Max 5 hours 14% left .* Week 74% left .* Week · Opus 94% left/);
      assert.match(shown[2], /^Claude Code Work Team Week 95% left/);
      assert.match(shown[3], /^Antigravity Week · Garden 50% left resets .* 5 hours · Garden 100% left/);
      assert.doesNotMatch(shown.join(), /example|PRIVATE/);
      await fits();
      await capture("usage-accounts");
      const next = sampleStatus();
      next.codex["account/rateLimits/read"].rateLimitsByLimitId.codex.primary.usedPercent = 2;
      next.claude = { broken: true };
      await report(next);
      time += 11_000;
      await usage.getByRole("button", { name: "Check again" }).click();
      await usage.getByText("Claude Code didn’t answer. These are the last known numbers.").first().waitFor();
      await usage.locator("[role=status]").filter({ hasText: "Checked" }).waitFor();
      const after = await sections();
      assert.match(after[0], /5 hours 98% left/);
      assert.match(after[1], /14% left/);

      // Personal is the account the CLI itself uses, and the look through that label was the later one.
      const again = async (change, note) => {
        time += 61_000;
        await change();
        await usage.getByRole("button", { name: "Check again" }).click();
        await usage.locator("[role=status]").filter({ hasText: "Checking" }).waitFor();
        await usage.locator("[role=status]").filter({ hasText: "Checked" }).waitFor();
        const shown = await sections();
        assert.equal(shown.length, 4, shown.join("\n"));
        assert.match(shown[1], note);
      };
      await again(() => {
        next.claude = sampleStatus().claude;
        next.claude.get_usage.rate_limits.five_hour.utilization = 33;
        next.claude.homes.personal.get_usage.rate_limits.five_hour.utilization = 97;
        return report(next);
      }, /^Claude Code Personal Max 5 hours 3% left (?!.*last known)/);
      // Without its CLI the account stays, with what is known and why that is old.
      await again(() => rename(join(bin, "claude"), join(bin, "claude-away")),
        /^Claude Code Personal Max 5 hours 3% left .*Claude Code isn’t installed\. These are the last known numbers\.$/);
      await capture("usage-missing");
      await page.keyboard.press("Escape");
      await usage.waitFor({ state: "detached" });
      // The sidebar says the same for a chat that uses the other label.
      await page.keyboard.press("ControlOrMeta+Shift+o");
      await button.click();
      await click('#model-picker [data-provider="Claude Code"]');
      await picker.locator(".limit").filter({ hasText: "3% left" }).waitFor();
      await row("Opus 5.6").click();
      assert.equal((await current()).agent.account, "");
      await nav();
      await find("#shelf [data-action=usage]").filter({ hasText: "3% left" }).waitFor();
      // After a reload only this label is asked about, and it still says so.
      await restart();
      await nav();
      await find("#shelf [data-action=usage]").filter({ hasText: "% left" }).waitFor();
      assert.match(await find("#shelf [data-action=usage]").innerText(), /\b3% left/);
      await hide();
      await button.click();
      await picker.locator(".limit").filter({ hasText: "% left" }).waitFor();
      assert.match(await picker.locator(".limit").innerText(), /\b3% left/);
      await page.keyboard.press("Escape");
      await rename(join(bin, "claude-away"), join(bin, "claude"));
      await nav();
      await click('[data-action^="add-"][title*="Garden"]');
      await shows("Codex · Test Coder · High");

      // A CLI that was never there has no section.
      await rename(join(bin, "agy"), join(bin, "agy-away"));
      launch();
      await restart();
      await nav();
      await click("#shelf [data-action=usage]");
      await usage.locator("[role=status]").filter({ hasText: "Checked" }).waitFor();
      assert.deepEqual((await sections()).map((text) => text.split(" ")[0]), ["Codex", "Claude", "Claude"]);
      await page.keyboard.press("Escape");
      await rename(join(bin, "agy-away"), join(bin, "agy"));

      // Without an answer the app still works and claims nothing.
      for (const name of ["codex", "claude", "agy"]) next[name] = { broken: true };
      await report(next);
      launch();
      await restart();
      await shows("Codex · test-coder");
      await nav();
      assert.equal((await find("#shelf [data-action=usage]").innerText()).trim(), "Usage");
      await find(".row").filter({ hasText: "Name three herbs" }).locator("[data-action=open]").click();
      assert.deepEqual(await find(".response .byline").evaluateAll((items) => items.map((e) => e.innerText.replace(/\s+/g, " ").trim())),
        ["Syl Codex · Test Coder · Ultra", "Syl Codex · Test Small · High"]);
      await nav();
      await click("#shelf [data-action=usage]");
      await usage.getByText("Codex didn’t answer.").waitFor();
      await usage.locator("[role=status]").filter({ hasNotText: "Checking" }).waitFor({ state: "attached" });
      assert.doesNotMatch(await usage.innerText(), /%|PRIVATE/);
      await page.keyboard.press("Escape");
      const asked = await lines("questions");
      assert.ok(asked.every(({ args }) => !args.some((arg) => /herbs|shade|beds/.test(arg))));
      console.log(width, "Named defaults, effort beside the model, one chat across models, a new chat for another account, last choice per project, usage for each account, failed reads and reload.");
    });
  } finally {
    process.env = env;
    await cleanup();
  }
}

const widths = process.env.SYL_WIDTHS?.split(",").map(Number) ?? [1170, 375];
for (const width of widths) await exercise(width);
// What a new chat starts with and which efforts it can have.
await import("./choices-smoke.mjs");
