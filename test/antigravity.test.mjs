import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts, profileKey } from "../desktop/agent-accounts.mjs";
import { installAntigravity } from "../desktop/antigravity-fixture.mjs";
import { modelSuggestions, runAgent } from "../src/agents.mjs";
import { antigravityTurn } from "../src/antigravity.mjs";

test("Antigravity replays a recorded answer only after the final sign-in check and ends its input", async () => {
  // agy 1.6.1 session/load from one text-only turn. Only the session ID was
  // normalized in the captured event. Setup and end_turn below are synthetic.
  const [event] = JSON.parse(await fs.readFile(new URL("./fixtures/antigravity-ack.json", import.meta.url), "utf8"));
  const { sessionId } = event.params;
  const requests = [], updates = [];
  let dispatch, closed = 0;
  const turn = antigravityTurn({ editable: "auto", onProgress: (value) => updates.push(value) },
    "/empty", "Reply with exactly OK. Do not use tools.", {
      write(line) { requests.push(JSON.parse(line)); },
      end() { closed++; },
    }, (send) => { dispatch = send; });
  const receive = (message) => turn.write(Buffer.from(JSON.stringify(message) + "\n"));
  turn.start();
  receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
  receive({ jsonrpc: "2.0", id: 2, result: { sessionId, configOptions: [{ id: "mode", currentValue: "auto" }] } });
  assert.deepEqual(requests.map((item) => item.method), ["initialize", "session/new"]);
  receive(event);
  assert.deepEqual(updates, []);
  dispatch();
  assert.equal(requests[2].method, "session/prompt");
  assert.equal(requests[2].params.sessionId, sessionId);
  receive(event);
  assert.deepEqual(updates, [{ reset: true, delta: "OK" }]);
  assert.equal(turn.done(), false);
  receive({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
  assert.equal(turn.done(), true);
  assert.deepEqual(turn.finish(), { answer: "OK" });
  assert.equal(closed, 1);
});

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-agy-")));
  const bin = join(dir, "bin");
  const cwd = join(dir, "project");
  const home = join(dir, ".gemini", "antigravity-cli");
  for (const folder of [bin, cwd, home]) await fs.mkdir(folder, { recursive: true });
  const original = process.env;
  process.env = { PATH: bin, HOME: dir };
  t.after(async () => {
    process.env = original;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await installAntigravity(bin);
  const log = async (name) => (await fs.readFile(join(bin, name), "utf8")).trim().split("\n").map(JSON.parse);
  const flag = (name) => fs.writeFile(join(bin, name), "");
  const send = (options) => runAgent({
    provider: "Antigravity", cwd, editable: "auto", model: "orchard", effort: "low", persist: true,
    history: [{ role: "user", text: "Previous" }], text: "New message", ...options,
  });
  return { dir, home, bin, cwd, log, flag, send };
}

test("Antigravity counts a tool call once, even when only its updates arrive", () => {
  const actions = [];
  const turn = antigravityTurn({ editable: "auto", onProgress: (value) => actions.push(value.action) }, "/empty", "Go",
    { write() {}, end() {} }, (send) => send());
  const receive = (message) => turn.write(Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"));
  const sessionId = randomUUID();
  const update = (sessionUpdate, toolCallId, value) => receive({ method: "session/update", params: { sessionId, update: { sessionUpdate, toolCallId, ...value } } });
  turn.start();
  receive({ id: 1, result: { protocolVersion: 1 } });
  receive({ id: 2, result: { sessionId, configOptions: [{ id: "mode", currentValue: "auto" }] } });
  update("tool_call", "a");
  update("tool_call_update", "a", { status: "in_progress" });
  update("tool_call_update", "a", { status: "completed" });
  update("tool_call_update", "b", { status: "completed" });
  update("tool_call");
  update("tool_call_update", undefined, { status: "completed" });
  update("tool_call", "c", { parentToolCallId: "a" });
  assert.deepEqual(actions, ["Using tools", "Using tools", "Using tools"]);
  // A call without an id that has ended leaves the next one to count for itself.
  for (const status of ["completed", "failed"]) {
    actions.length = 0;
    update("tool_call");
    update("tool_call_update", undefined, { status: "in_progress" });
    update("tool_call_update", undefined, { status });
    update("tool_call_update", undefined, { status });
    update("tool_call_update", "d" + status, { status: "completed" });
    assert.deepEqual(actions, ["Using tools", "Using tools"], status);
  }
});

test("Antigravity confirms model and effort, streams one session, attaches images and resumes only its own ID", async (t) => {
  const { log, send, cwd } = await fixture(t);
  const progress = [], edits = [];
  const token = "a".repeat(64);
  const first = await send({
    tools: { url: "http://127.0.0.1:5000/mcp", token, timeout: 60 }, brief: "Coordinate",
    files: [{ name: "one.png", mimeType: "image/png", type: "image", bytes: Uint8Array.of(1), sizeBytes: 1 }],
    onProgress: (update) => progress.push(update), onFileEdit: (path) => edits.push(path),
  });
  assert.equal(first.answer, "Ready 🌱 orchard");
  assert.deepEqual(edits, ["doc.md"]);
  assert.equal(progress.map((item) => item.delta).join(""), first.answer);
  assert.deepEqual(await log("permissions"), [{ outcome: "selected", optionId: "once" }, { outcome: "cancelled" }]);
  const [call] = await log("agy-calls");
  assert.equal(call.cwd, cwd);
  assert.deepEqual(call.args, ["acp", "--stdio", "--disable-telemetry", "--sandbox"]);
  assert.equal(call.tools, true);
  assert.equal(call.envToken, false);
  assert.deepEqual(call.config, { mode: "auto", model: "orchard", thought_level: "low" });
  assert.equal(call.image, "image/png");
  assert.match(call.input, /<brief>\nCoordinate/);
  assert.match(call.input, /Previous/);
  assert.doesNotMatch(call.input, new RegExp(token));
  const resumed = await send({ sessionId: first.sessionId });
  assert.deepEqual(resumed, first);
  assert.doesNotMatch((await log("agy-calls"))[1].input, /Previous/);
  await assert.rejects(send({ sessionId: randomUUID() }), /different session/);
  const ephemeral = await send({ editable: "full", persist: false });
  assert.deepEqual(ephemeral, { answer: "Ready 🌱 orchard" });
  assert.ok((await log("agy-calls"))[2].args.includes("--dangerously-skip-permissions"));
});

test("unavailable models, a changed sign-in, unsupported access or a different CLI never receive the prompt", async (t) => {
  const { bin, log, send: ask, flag } = await fixture(t);
  let sent = 0;
  const send = (options) => ask({ onSent: () => sent++, ...options });
  await assert.rejects(send({ provider: "OpenRouter" }), /Choose Codex/);
  await assert.rejects(send({ provider: "Pi" }), /Choose Codex/);
  await assert.rejects(send({ accountHome: "/other" }), /current Antigravity/);
  await assert.rejects(send({ editable: false }), /Read only/);
  await assert.rejects(send({ model: "missing" }), /model or effort is unavailable/);
  let checks = 0;
  await assert.rejects(send({ beforeStart: () => ++checks === 1 }), /changed before sending/);
  await flag("ignore");
  await assert.rejects(send(), /did not confirm/);
  await assert.rejects(log("agy-calls"), { code: "ENOENT" });
  assert.equal(sent, 0);
  // A failure after that is another matter.
  await fs.unlink(join(bin, "ignore"));
  await flag("fail");
  await assert.rejects(send(), /agy login/);
  assert.deepEqual([(await log("agy-calls")).length, sent], [1, 1]);
});

test("canceling during the final profile lookup never dispatches an Antigravity prompt", async (t) => {
  const { send, log } = await fixture(t);
  const stop = new AbortController();
  const lookup = Promise.withResolvers(), ready = Promise.withResolvers();
  const result = send({ signal: stop.signal, preparePrompt() {
    ready.resolve();
    return lookup.promise;
  } });
  await ready.promise;
  stop.abort();
  lookup.resolve();
  await assert.rejects(result, (error) => error === stop.signal.reason);
  await assert.rejects(log("agy-calls"), { code: "ENOENT" });
});

test("Antigravity says when it can't open a session, and other refusals keep their own message", async (t) => {
  const { flag, bin, send, log } = await fixture(t);
  const sessionId = randomUUID();
  await flag("signed-out");
  await assert.rejects(send({ sessionId }), (error) => /Check agy login/.test(error.message) && !error.unopened);
  await fs.unlink(join(bin, "signed-out"));
  await flag("lost");
  await assert.rejects(send({ sessionId }), (error) => /couldn’t open this chat’s session\. Send again/.test(error.message) && error.unopened === true);
  await assert.rejects(log("agy-calls"), { code: "ENOENT" });
});

test("failed, canceled and interrupted Antigravity turns cannot publish partial replies or diagnostics", async (t) => {
  const { flag, bin, send } = await fixture(t);
  await flag("fail");
  await assert.rejects(send(), (error) => !error.message.includes("PRIVATE") && /agy login/.test(error.message));
  await fs.unlink(join(bin, "fail"));
  await flag("partial");
  await assert.rejects(send(), /without a complete reply/);
  await flag("hold-agy");
  const stop = new AbortController();
  await assert.rejects(send({
    signal: stop.signal, onProgress: ({ delta }) => { if (delta) stop.abort(); },
  }), (error) => error === stop.signal.reason);
});

test("the native CLI account and model lists stay separate from Claude and Codex", async (t) => {
  const { dir, home } = await fixture(t);
  const accounts = agentAccounts(dir);
  assert.deepEqual(await accounts.list("Antigravity"), []);
  await assert.rejects(accounts.resolve("Antigravity", "Work"), /unavailable/);
  assert.deepEqual(await modelSuggestions("Antigravity"), [{ id: "garden", name: "Garden" }, { id: "orchard", name: "Orchard" }]);
  const profile = profileKey("Antigravity", "");
  const claude = profileKey("Claude Code", "");
  await fs.writeFile(join(home, "settings.json"), "{}");
  assert.notEqual(profileKey("Antigravity", ""), profile);
  assert.equal(profileKey("Claude Code", ""), claude);
  await fs.mkdir(join(dir, ".codex"));
  await fs.writeFile(join(dir, ".codex", "models_cache.json"), JSON.stringify({ models: [
    { slug: "shown", display_name: "Shown model", visibility: "list" }, { slug: "hidden", visibility: "hide" },
    { slug: "shown", display_name: "Repeated", visibility: "list" },
    { slug: "safe", display_name: "Name\nSpoof", visibility: "list" },
    { slug: "<other>", visibility: "list" },
  ] }));
  assert.deepEqual(await modelSuggestions("Codex"), [{ id: "shown", name: "Shown model" }, { id: "safe", name: "safe" }]);
  assert.deepEqual(await modelSuggestions("Claude Code"), [
    { id: "opus", name: "Opus" }, { id: "fable", name: "Fable" }, { id: "sonnet", name: "Sonnet" }, { id: "haiku", name: "Haiku" },
  ]);
});
