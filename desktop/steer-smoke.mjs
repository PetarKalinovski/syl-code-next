import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { signInAnswer } from "./sign-in-fixture.mjs";
import { listsModels } from "./status-fixture.mjs";
import { taskFixture } from "./task-fixture.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";

// Changing an agent's direction while it works: stopping it with messages waiting, sending one
// of them now, and stopping for a new one. What it wrote has to stay, and the next message has to
// reach the same session. "Long …" works until it is stopped, anything else gets an answer.
const session = { Codex: "1657dc53-2040-489a-9d79-e66dcd6bc002", "Claude Code": "3e547b76-6c60-45ad-90bc-61198c636001" };
const agent = `#!${process.execPath}
${signInAnswer}const fs = require("node:fs");
const claude = process.argv[1].endsWith("/claude");
const input = fs.readFileSync(0, "utf8");
const messages = JSON.parse(input.slice(input.indexOf("Answer the last user message")).split("\\n")[1]).map(({ text }) => text);
const text = messages.at(-1);
const args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ messages, session: args[args.indexOf(claude ? "--resume" : "resume") + 1 || args.length] }) + "\\n");
const emit = (value) => console.log(JSON.stringify(value));
const id = claude ? "${session["Claude Code"]}" : "${session.Codex}";
let n = 0;
function say(value, phase) {
  if (!claude) return emit({ type: "item.completed", item: { type: "agent_message", text: value, phase } });
  const event = (event) => emit({ type: "stream_event", event });
  event({ type: "message_start", message: { id: "m" + ++n, role: "assistant", content: [] } });
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: value } });
}
emit(claude ? { type: "system", subtype: "init", session_id: id } : { type: "thread.started", thread_id: id });
if (/^Long/.test(text) || text === "Start the mission.") {
  say("I read the loader.", "commentary");
  if (!claude) emit({ type: "item.completed", item: { type: "command_execution", id: "c1", aggregated_output: "ok", exit_code: 0 } });
  fs.writeFileSync("notes-" + process.pid + ".txt", "half");
  say("The second score looks wrong", "commentary");
  setInterval(() => {}, 1000);
} else if (claude) {
  say("Done: " + text);
  emit({ type: "result", subtype: "success", is_error: false, result: "Done: " + text, session_id: id });
} else {
  say("Done: " + text, "final_answer");
  emit({ type: "turn.completed", usage: {} });
}
`;

const cases = {
  async "Stop with a message waiting keeps the reply and goes on with that message"({ page, provider, find, click, capture, calls, working, queue, mission, submit, answered, history, current }) {
    if (provider === "Codex") await mission("Long evaluation");
    else await submit("Long evaluation");
    const first = provider === "Codex" ? "Start the mission." : "Long evaluation";
    await working();
    await queue("Only the second score");
    await queue("Then sum it up");
    await capture("steer-queued");
    await click("[data-action=stop]");
    await answered("Only the second score");
    await answered("Then sum it up");
    // Nothing else was clicked. The stopped message and everything written until then are still there.
    assert.deepEqual((await history()).map(({ role, text, ended }) => [role, text, ended]), [
      ["user", first, undefined], ["assistant", "I read the loader.\n\nThe second score looks wrong", "Stopped"],
      ["user", "Only the second score", undefined], ["assistant", "Done: Only the second score", undefined],
      ["user", "Then sum it up", undefined], ["assistant", "Done: Then sum it up", undefined],
    ]);
    assert.match(await find(".response").first().innerText(), /I read the loader\.[\s\S]*The second score looks wrong[\s\S]*Stopped before it finished/);
    assert.equal(await find(".follow-ups").count(), 0);
    assert.equal(await find("#compose textarea").inputValue(), "");
    // The same session, told what it may have missed, and only once.
    const [, second, third] = await calls();
    assert.deepEqual([second.session, second.messages], [session[provider], [first,
      "I read the loader.\n\nThe second score looks wrong\n\n[The user stopped this reply.]", "Only the second score"]]);
    assert.deepEqual([third.session, third.messages], [session[provider], ["Then sum it up"]]);
    assert.equal((await current()).chat.agentSession.id, session[provider]);
    await page.evaluate(() => document.querySelector("#feed").scrollTo(0, 0));
    await capture("steer-done");
  },
  async "A waiting message can go now, and the others stay in order"({ find, click, calls, working, queue, submit, answered, history }) {
    await submit("Long question");
    await working();
    for (const text of ["One", "Two", "Three"]) await queue(text);
    await click('[aria-label="Send follow-up 2 now"]');
    for (const text of ["Two", "One", "Three"]) await answered(text);
    assert.deepEqual((await history()).filter(({ role }) => role === "user").map(({ text }) => text), ["Long question", "Two", "One", "Three"]);
    assert.equal((await calls()).length, 4);

    // A paused queue stays paused, also after Stop. One of its messages can still go.
    await submit("Long again");
    await working();
    await queue("Four");
    await queue("Five");
    await click('[aria-label="Pause queue"]');
    await click("[data-action=stop]");
    await find("[data-action=try-again]").waitFor();
    assert.deepEqual(await find(".queue-edit .clip").allTextContents(), ["Four", "Five"]);
    assert.equal((await calls()).length, 5);
    await click('[aria-label="Send follow-up 2 now"]');
    await answered("Five");
    assert.deepEqual(await find(".queue-edit .clip").allTextContents(), ["Four"]);
    await click('[aria-label="Resume queue"]');
    await answered("Four");
    assert.equal((await calls()).length, 7);
  },
  async "Stop & send asks nothing, and the queue goes on after it"({ page, provider, find, click, calls, working, queue, submit, answered, history }) {
    await submit("Long question");
    await working();
    await queue("Later");
    await find("#compose textarea").fill("Look at the title instead");
    await click("[data-action=replace]");
    assert.equal(await find("dialog[open]").count(), 0);
    await answered("Look at the title instead");
    await answered("Later");
    assert.equal(await find("#compose textarea").inputValue(), "");
    assert.deepEqual((await history()).filter(({ role }) => role === "user").map(({ text }) => text), ["Long question", "Look at the title instead", "Later"]);
    assert.ok((await calls()).slice(1).every((call) => call.session === session[provider]));

    // Stopped the moment it was sent, nothing is lost either.
    const before = (await history()).length;
    await find("#compose textarea").fill("Long shot");
    await page.evaluate(() => {
      document.querySelector(".send").click();
      const input = document.querySelector("#compose textarea");
      input.value = "Something short";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("[data-action=replace]").click();
    });
    await answered("Something short");
    const now = (await history()).slice(before);
    assert.deepEqual(now.map(({ text }) => text).filter(Boolean).filter((text) => !text.startsWith("I read")), ["Long shot", "Something short", "Done: Something short"]);
    assert.deepEqual([(await calls()).at(-1).messages[0], (await calls()).at(-1).session], ["Long shot", session[provider]]);
  },
  async "After Stop you can write, try again or restart, and the agent still knows what it did"({ provider, find, click, calls, working, submit, answered, restart, history }) {
    await submit("Long question");
    await working();
    await click("[data-action=stop]");
    await find("[data-action=try-again]").waitFor();
    assert.equal(await find("#compose textarea").inputValue(), "");
    await restart();
    assert.match(await find(".response").innerText(), /The second score looks wrong/);
    await click("[data-action=try-again]");
    await working();
    assert.deepEqual([(await calls()).at(-1).session, (await calls()).at(-1).messages.at(-1)], [session[provider], "Long question"]);
    await click("[data-action=stop]");
    await find("[data-action=try-again]").waitFor();
    await submit("Check the title");
    await answered("Check the title");
    const last = (await calls()).at(-1);
    assert.equal(last.session, session[provider]);
    assert.deepEqual(last.messages.filter((text) => !text.startsWith("I read")), ["Long question", "Long question", "Check the title"]);
    assert.equal((await history()).at(-1).text, "Done: Check the title");
  },
};

async function exercise(width, provider, name, check) {
  const { profile, project, cleanup } = await taskFixture();
  const dir = join(profile, "..");
  const bin = join(dir, "steer-fixture");
  await mkdir(bin);
  for (const file of ["codex", "claude"]) await writeFile(join(bin, file), agent, { mode: 0o700 });
  const env = { ...process.env };
  Object.assign(process.env, { PATH: [bin, "/usr/bin", "/bin"].join(":"), HOME: dir, TMPDIR: dir });
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[key];
  let server;
  try {
    await headlessDesktop({ profile, width, choose: () => project, setup(bridge) {
      const accounts = agentAccounts(dir);
      const controller = attachTasks({ ...bridge, profile, accounts });
      server = taskTools(controller.agentTasks);
      bridge.saved = controller.saving;
      attachAgents({ ...bridge, accounts, taskTools: server, status: listsModels(accounts, {}), approve: () => assert.fail("No approval expected") });
    } }, async (desk) => {
      const { page, snapshot } = desk;
      page.setDefaultTimeout(5000);
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const submit = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
      };
      const current = async () => { const saved = await snapshot(); return saved.rows.find(({ chat }) => chat.id === saved.selected); };
      await click("[data-action=projects]");
      await click("#project-picker [data-view=open]");
      await find("#project-picker").waitFor({ state: "detached" });
      if (provider !== "Codex") {
        await click("#compose [data-action=models]");
        await click(`#model-picker [data-provider="${provider}"]`);
        await click('#model-picker [data-model="sonnet"]:enabled');
        await find("#model-picker").waitFor({ state: "detached" });
      }
      await check({
        ...desk, provider, find, click, submit, current,
        history: async () => (await current()).chat.history,
        calls: async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse),
        working: () => find(".partial").filter({ hasText: "The second score looks wrong" }).waitFor(),
        async queue(text) {
          await submit(text);
          await find(".queue-edit").filter({ hasText: text }).waitFor();
        },
        answered: (text) => find(".response").filter({ hasText: "Done: " + text }).waitFor(),
        async mission(brief) {
          await nav();
          await find("[data-action=new-mission]").first().click();
          await find("#mission-brief [name=brief]").fill(brief);
          await click("#mission-brief .apply:enabled");
          await find("#mission-brief").waitFor({ state: "detached" });
        },
      });
    });
  } finally {
    server?.close();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await cleanup();
  }
  console.log(width, provider + ":", name + ".");
}

let failed = 0;
for (const width of (process.env.SYL_WIDTHS ?? "1170 375").split(/[ ,]+/).map(Number))
  for (const provider of Object.keys(session))
    for (const [name, check] of Object.entries(cases)) {
      if (process.env.SYL_CASE && !name.includes(process.env.SYL_CASE)) continue;
      await exercise(width, provider, name, check).catch((error) => {
        failed++;
        console.error(width, provider, "FAILED: " + name + "\n" + error.stack.split("\n").filter((line) => !line.includes("node_modules")).slice(0, 14).join("\n"));
      });
    }
if (failed) process.exitCode = 1;
