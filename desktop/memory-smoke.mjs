import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { taskFixture } from "./task-fixture.mjs";

const gitPath = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

// Keeps sessions in its account folder, as the CLIs do. A reply says whether
// the agent still knows the file it read in an earlier turn.
const agent = `#!${process.execPath}
const fs = require("node:fs"), { randomUUID } = require("node:crypto");
const args = process.argv.slice(2), claude = process.argv[1].endsWith("/claude");
// The keychain can hold another sign-in without a trace in any file.
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: fs.readFileSync(__dirname + "/who", "utf8"), orgId: "org" }));
  process.exit(0);
}
if (args[0] === "app-server") process.exit(1);
const input = fs.readFileSync(0, "utf8");
const home = process.env[claude ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"] ?? process.env.HOME;
const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : args.includes("resume") ? args[args.indexOf("resume") + 1] : "";
const kept = !args.includes("--ephemeral") && !args.includes("--no-session-persistence");
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ claude, home, resume, kept, texts: JSON.parse(input.trim().split("\\n").at(-1)).map((m) => m.text) }) + "\\n");
const id = resume || randomUUID(), file = home + "/sessions/" + id;
const say = (value) => console.log(JSON.stringify(value));
if (resume && !fs.existsSync(file)) {
  // As Claude Code 2.1.354 and Codex 0.177.1 do.
  if (claude) say({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: resume, startup_failure_reason: "resume_target_not_found" });
  else console.error("Error: thread/resume: thread/resume failed: no rollout found for thread id " + resume + " (code -32600)");
  process.exit(1);
}
if (fs.existsSync(__dirname + "/offline")) {
  say(claude ? { type: "system", subtype: "init", session_id: id } : { type: "thread.started", thread_id: id });
  process.exit(1);
}
if (kept) { fs.mkdirSync(home + "/sessions", { recursive: true }); fs.appendFileSync(file, "read notes.txt\\n"); }
const text = resume ? "I remember notes.txt" : "I read notes.txt";
if (claude) {
  say({ type: "system", subtype: "init", session_id: id });
  say({ type: "result", subtype: "success", is_error: false, result: text, session_id: id });
} else {
  say({ type: "thread.started", thread_id: id });
  say({ type: "item.completed", item: { id: "a", type: "agent_message", text } });
  say({ type: "turn.completed", usage: {} });
}
`;

async function exercise(width) {
  const { project, profile, cleanup } = await taskFixture();
  const dir = dirname(profile), bin = join(dir, "bin"), work = join(dir, "work");
  for (const name of ["bin", "work"]) await mkdir(join(dir, name));
  await symlink(gitPath, join(bin, "git"));
  for (const name of ["codex", "claude"]) await writeFile(join(bin, name), agent, { mode: 0o700 });
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ Codex: { Work: work } }));
  await mkdir(join(dir, ".codex"));
  for (const home of [work, join(dir, ".codex")]) await writeFile(join(home, "auth.json"), "synthetic fixture");
  await writeFile(join(bin, "who"), "first@example.invalid");
  const env = process.env;
  process.env = { ...env, HOME: dir, PATH: bin, TMPDIR: dir };
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[key];
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  const last = async () => (await calls()).at(-1);
  const sessions = join(dir, "sessions");
  try {
    await headlessDesktop({
      profile, width, choose: () => project,
      setup: (bridge) => attachAgents({ ...bridge, accounts: agentAccounts(profile), approve: () => false }),
    }, async ({ page, snapshot, capture, restart }) => {
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const current = async () => {
        const state = await snapshot();
        return state.rows.find(({ chat }) => chat.id === state.selected)?.chat;
      };
      const nav = async () => { if (!await find("aside").isVisible()) await click("main [data-action=show]"); };
      const submit = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };
      const send = async (text, number, answer) => {
        await submit(text);
        await find(".response").nth(number - 1).filter({ hasText: answer }).waitFor();
      };
      const newChat = async (name) => {
        await nav();
        await click(`[data-action^="add-"][title*="${name}"]`);
      };
      const settings = async () => {
        await click("#compose [data-action=models]");
        await click("[data-action=agent-settings]");
        await find("#agent-settings .apply:enabled").waitFor();
      };
      const keep = find("#agent-settings [name=remember]");

      // Without a project nothing is kept.
      await send("Say hello", 1, "I read");
      assert.deepEqual([(await last()).kept, (await last()).resume], [false, ""]);

      // A new project chat keeps its session, so a follow-up needs only the new message.
      await page.keyboard.press("ControlOrMeta+Shift+o");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await settings();
      assert.ok(await keep.isChecked());
      await capture("memory-settings");
      await find("#agent-settings [name=context]").selectOption("last");
      assert.ok(await keep.isDisabled() && !await keep.isChecked());
      await find("#agent-settings [name=context]").selectOption("recent");
      assert.ok(await keep.isChecked(), "Looking at shorter context must not turn it off");
      await page.keyboard.press("Escape");
      await send("Read the notes", 1, "I read");
      assert.deepEqual([(await last()).kept, (await last()).resume], [true, ""]);
      const { id } = (await current()).agentSession;
      await send("What was in them?", 2, "I remember");
      assert.deepEqual([(await last()).resume, (await last()).texts], [id, ["What was in them?"]]);
      await restart();
      await send("And after a restart?", 3, "I remember");
      assert.equal((await last()).resume, id);

      // The CLI can delete a session. Nothing ran, so the message comes back with the reason.
      await rm(sessions, { recursive: true });
      await submit("Still there?");
      const notice = find(".notice").filter({ hasText: "no longer has this chat’s session" });
      await notice.waitFor();
      assert.doesNotMatch(await notice.innerText(), /sign-in|Check the project/);
      assert.equal(await find("#compose textarea").inputValue(), "Still there?");
      await capture("memory-gone");
      await click(".send");
      await find(".response").nth(3).filter({ hasText: "I read" }).waitFor();
      assert.deepEqual((await last()).texts.filter((text) => !text.startsWith("I ")),
        ["Read the notes", "What was in them?", "And after a restart?", "Still there?"]);
      assert.notEqual((await current()).agentSession.id, id);
      // Any other failure keeps its own message.
      await writeFile(join(bin, "offline"), "");
      await submit("Anyone?");
      await find(".notice").filter({ hasText: "Check your CLI sign-in and connection" }).waitFor();
      await rm(join(bin, "offline"));
      await click(".send");
      await find(".response").nth(4).waitFor();

      // Turned off, this chat keeps nothing. The next new chat starts with it on.
      await settings();
      await keep.uncheck();
      await click("#agent-settings .apply");
      await send("Forget this", 6, "I read");
      assert.deepEqual([(await last()).kept, (await last()).resume], [false, ""]);
      await restart();
      assert.equal((await current()).agent.remember, false);
      await newChat("Notes");
      await settings();
      assert.ok(await keep.isChecked());
      await page.keyboard.press("Escape");
      // Choosing a provider for it doesn't turn it off.
      await click("#compose [data-action=models]");
      await click('#model-picker [data-provider="Claude Code"]');
      await click('#model-picker [data-model="sonnet"]:enabled');
      await send("Read with Claude", 1, "I read");
      await send("Do you know them?", 2, "I remember");
      assert.ok((await last()).claude);
      // The sign-in behind it is replaced. Its session holds the first account's conversation.
      const held = (await current()).agentSession.id, before = (await calls()).length;
      await writeFile(join(bin, "who"), "second@example.invalid");
      await submit("Who is this?");
      await find(".notice").filter({ hasText: "sign-in changed. Start a fresh session" }).waitFor();
      assert.equal((await calls()).length, before, "Nothing may reach the other account");
      assert.equal(await find("#compose textarea").inputValue(), "Who is this?");
      await capture("memory-replaced");
      await settings();
      await click("#agent-settings .fresh");
      await click("#agent-settings .apply");
      await click(".send");
      await find(".response").nth(2).filter({ hasText: "I read" }).waitFor();
      assert.deepEqual([(await last()).resume, (await current()).agentSession.id === held], ["", false]);
      await rm(sessions, { recursive: true });
      await submit("Are they still there?");
      await notice.filter({ hasText: "Claude Code" }).waitFor();
      await click(".send");
      await find(".response").nth(3).filter({ hasText: "I read" }).waitFor();

      // Another account gets a new chat. It keeps its own session there.
      const other = (await current()).agentSession.id;
      await settings();
      await find("#agent-settings [name=account]").waitFor();
      await page.keyboard.press("Escape");
      await click("#compose [data-action=models]");
      await click('#model-picker [data-provider="Codex"]');
      await find("#model-picker [name=account]").selectOption("Work");
      await click('#model-picker [data-model=""]:enabled');
      await send("Read at work", 1, "I read");
      assert.deepEqual([(await last()).home, (await last()).resume, (await last()).kept, (await last()).texts],
        [work, "", true, ["Read at work"]]);
      await send("Known at work?", 2, "I remember");
      assert.notEqual((await last()).resume, other);
      assert.equal((await readdir(join(work, "sessions"))).length, 1);
      console.log(width, "New project chats keep the agent’s session through follow-ups and a restart. A replaced sign-in never gets one. A deleted session is named and the next send carries the recent messages. Off stays off. No project keeps nothing.");
    });
  } finally {
    process.env = env;
    await cleanup();
  }
}

for (const width of (process.env.SYL_WIDTHS ?? "1170,375").split(",").map(Number)) await exercise(width);
