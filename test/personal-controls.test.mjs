import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts, profileKey } from "../desktop/agent-accounts.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { attachDictation } from "../desktop/dictation-permission.mjs";
import { installEditFixture } from "../desktop/edit-fixture.mjs";
import { chatToHost, hostedChat } from "../src/hosted-chat.mjs";
import { agentDefaults, chatContext, hasAgentHistory, keepsSession, newChatDefaults, sendOptions, settingsFor, validOptions } from "../src/agent-options.mjs";
import { agentOutput } from "../src/agent-output.mjs";

test("context limits stay independent of permissions and cannot resume a larger CLI history", () => {
  const prior = Array.from({ length: 40 }, (_, n) => ({ text: String(n) }));
  assert.deepEqual(chatContext(prior, "none"), []);
  assert.deepEqual(chatContext(prior, "last"), prior.slice(-2));
  assert.deepEqual(chatContext(prior), prior.slice(-20));
  assert.equal(settingsFor({}), agentDefaults);
  // A draft saved before sessions were kept says nothing, so it stays off.
  assert.equal(settingsFor({ unsent: true, project: "/work" }), agentDefaults);
  const keeps = (changes, provider = "Codex", project = "/work") => keepsSession({ ...newChatDefaults, ...changes }, provider, project);
  assert.deepEqual([keeps(), keeps({}, "Claude Code"), keeps({ remember: false }), keeps({ context: "last" }), keeps({}, "Codex", null),
    keeps({}, "Antigravity")], [true, true, false, false, false, false]);
  // The setting itself stays with the chat.
  const chat = { project: null, agent: { ...newChatDefaults } };
  assert.deepEqual([sendOptions(chat, "Codex").remember, chat.agent.remember], [false, true]);
  assert.equal(sendOptions({ ...chat, project: "/work" }, "Codex").remember, true);
  assert.equal(sendOptions({ project: "/work" }, "Codex").remember, false);
  for (const context of ["none", "last", "recent"]) {
    assert.ok(validOptions({ ...agentDefaults, context }));
    assert.equal(validOptions({ ...agentDefaults, context, remember: true }), context === "recent");
  }
  for (const context of [null, "pi", "", ["recent"]]) assert.ok(!validOptions({ ...agentDefaults, context }));
  for (const profile of [null, "short", {}, ["a".repeat(64)]]) assert.ok(!validOptions({ ...agentDefaults, profile }));
});

test("reviewed text can choose its first provider, while old local replies require a fresh account", async (t) => {
  const chat = {
    id: "chat-1", machineId: "local", title: "Older notes", project: null,
    history: [{ role: "user", text: "Question" }, { role: "assistant", text: "Answer" }],
    model: "Claude Code",
  };
  assert.equal(hasAgentHistory(chat), false);
  const current = () => chatToHost({ rows: [{ chat }] }, chat.id);
  assert.deepEqual(current().route.options, agentDefaults);
  const host = hostedChat(current(), { dispatch() {}, changed() {}, stop() {} });
  t.after(host.close);
  const signal = new AbortController().signal;
  const device = await host.request("join", host.invite(), {}, signal);
  chat.agent = { ...settingsFor(chat), profile: "a".repeat(64) };
  host.update(current());
  const view = await host.request("view", device.token, {}, signal);
  assert.equal(view.view.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(view), /aaaaaa|profile|context/);
  chat.agent.profile = "b".repeat(64);
  host.update(current());
  assert.deepEqual(await host.request("view", device.token, {}, signal), { error: "ended" });
  delete chat.agent;
  chat.history.at(-1).provider = "Codex";
  assert.equal(hasAgentHistory(chat), true);
});

function decode(provider, events) {
  const stream = agentOutput({ provider });
  const bytes = Buffer.from(events.map((event) => JSON.stringify(event)).join("\n"));
  stream.write(bytes.subarray(0, 13));
  stream.write(bytes.subarray(13));
  return stream.finish();
}

test("report only the completed agent’s input and output counts and explicitly supplied limit windows", () => {
  const text = { type: "item.completed", item: { type: "agent_message", text: "OK" } };
  const usage = { input_tokens: 0, output_tokens: 83, private: "secret", cached_input_tokens: 13 };
  const window = { used_percent: 14, window_minutes: 300, resets_at: 2_000_000_000 };
  const event = { type: "turn.completed", usage, rate_limits: { primary: window } };
  assert.deepEqual(decode("Codex", [text, event]), {
    answer: "OK", usage: { input: 0, output: 83, limits: [{ minutes: 300, remaining: 86, reset: 2_000_000_000_000 }] },
  });
  const limit = { type: "rate_limit_event", rate_limit_info: {
    rateLimitType: "seven_day", utilization: 1, resetsAt: 2_000_000_000,
  } };
  const result = { type: "result", subtype: "success", is_error: false, result: "OK", usage };
  assert.deepEqual(decode("Claude Code", [limit, result]), {
    answer: "OK", usage: { input: 0, output: 83, limits: [{ minutes: 10080, remaining: 0, reset: 2_000_000_000_000 }] },
  });
  assert.deepEqual(decode("Claude Code", [{ ...limit, parent_tool_use_id: "child" }, result]).usage.limits, []);
  assert.equal(decode("Claude Code", [limit, { ...result, is_error: true }]), undefined);
  for (const value of [null, 1.2, -1, "500", Number.MAX_SAFE_INTEGER + 1]) {
    const bad = { ...event, usage: { ...usage, input_tokens: value }, rate_limits: { primary: { ...window, resets_at: value } } };
    assert.deepEqual(decode("Codex", [text, bad]), { answer: "OK" });
  }
  for (const used_percent of [-0.1, 100.1, "20", true, null]) {
    const rate_limits = { primary: { ...window, used_percent } };
    assert.deepEqual(decode("Codex", [text, { ...event, rate_limits }]).usage.limits, []);
  }
});

test("Claude limit percentages keep exact hundredths and fractional amounts", () => {
  const remaining = (utilization) => decode("Claude Code", [
    { type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", utilization, resetsAt: 2_000_000_000 } },
    { type: "result", subtype: "success", is_error: false, result: "OK" },
  ]).usage.limits[0].remaining;
  for (let used = 0; used <= 100; used++) {
    assert.equal(remaining(used / 100), 100 - used, "Used " + used + "%");
  }
  assert.equal(remaining(0.5525), 44.75);
  assert.equal(remaining(0.9975), 0.25);
});

test("environment-backed sign-ins cannot carry remembered history across desktop launches", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "syl-synthetic-sign-in-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { HOME: root, OPENAI_API_KEY: "synthetic" };
  const key = profileKey("Codex", "", undefined, env);
  assert.equal(profileKey("Codex", "", undefined, env), key);
  assert.notEqual(profileKey("Codex", "", undefined, { HOME: root }), key);
  const next = await import("../desktop/agent-accounts.mjs?second-launch");
  assert.notEqual(next.profileKey("Codex", "", undefined, env), key);
  assert.equal(next.profileKey("Codex", "Work", { path: root }, env),
    profileKey("Codex", "Work", { path: root }, env));
});

test("the microphone grant requires the focused local page, expires and authorizes only one audio request", () => {
  const contents = new EventEmitter();
  const page = "file:///synthetic/desktop/index.html";
  let request, check, invoke, clock = 0, focused = true;
  contents.isFocused = () => focused;
  contents.mainFrame = { url: page };
  contents.session = {
    setPermissionRequestHandler(handler) { request = handler; },
    setPermissionCheckHandler(handler) { check = handler; },
  };
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  attachDictation({
    contents, page, now: () => clock, trusted: (event) => event === sender,
    ipcMain: { handle(name, handler) { assert.equal(name, "syl:dictation"); invoke = handler; } },
  });
  const id = randomUUID();
  function permits(patch = {}, who = contents, type = "media") {
    let allowed;
    request(who, type, (value) => { allowed = value; }, {
      isMainFrame: true, requestingUrl: page, securityOrigin: "file://", mediaTypes: ["audio"], ...patch,
    });
    return allowed;
  }
  assert.equal(check(), false);
  assert.equal(invoke({}, id, true), false);
  assert.equal(invoke(sender, "bad", true), false);
  assert.equal(permits(), false);
  focused = false;
  assert.equal(invoke(sender, id, true), false);
  focused = true;
  assert.equal(invoke(sender, id, true), true);
  for (const detail of [
    { isMainFrame: false }, { requestingUrl: page + "?extra" }, { securityOrigin: "https://example.invalid" },
    { mediaTypes: ["audio", "video"] }, { mediaTypes: ["video"] }, { mediaTypes: [] }, { mediaTypes: null },
  ]) assert.equal(permits(detail), false);
  assert.equal(permits({}, {}), false);
  assert.equal(permits({}, contents, "display-capture"), false);
  assert.equal(permits(), true);
  assert.equal(permits(), false);
  for (const name of ["blur", "did-start-navigation", "render-process-gone", "destroyed"]) {
    assert.ok(invoke(sender, id, true));
    contents.emit(name);
    assert.equal(permits(), false);
  }
  invoke(sender, id, true);
  invoke(sender, id, false);
  assert.equal(permits(), false);
  invoke(sender, id, true);
  clock += 8000;
  assert.equal(permits(), false);
});

test("only the local page's main frame may write sanitized clipboard data", () => {
  const contents = new EventEmitter();
  const page = "file:///synthetic/desktop/index.html";
  let request;
  contents.isFocused = () => true;
  contents.mainFrame = { url: page };
  contents.session = { setPermissionRequestHandler(handler) { request = handler; }, setPermissionCheckHandler() {} };
  attachDictation({ contents, page, trusted: () => true, ipcMain: { handle() {} } });
  function permits(patch = {}, who = contents, type = "clipboard-sanitized-write") {
    let allowed;
    request(who, type, (value) => { allowed = value; }, { isMainFrame: true, requestingUrl: page, ...patch });
    return allowed;
  }
  assert.equal(permits(), true);
  assert.equal(permits({ isMainFrame: false }), false);
  assert.equal(permits({ requestingUrl: "https://example.invalid/" }), false);
  assert.equal(permits({}, {}), false);
  assert.equal(permits({}, contents, "clipboard-read"), false);
  assert.equal(permits({ mediaTypes: ["audio"] }, contents, "media"), false, "Copying grants no microphone");
  contents.mainFrame.url = "https://example.invalid/";
  assert.equal(permits(), false);
});

test("a mapped sign-in pins a turn and account report across labels, remaps, login changes and queued sends", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-account-test-")));
  const env = process.env;
  process.env = { HOME: root, PATH: await installEditFixture(root), TMPDIR: root };
  t.after(() => { process.env = env; return rm(root, { recursive: true, force: true }); });
  const work = join(root, "fixture-team"), personal = join(root, "fixture-private");
  for (const folder of [work, personal]) {
    await mkdir(folder);
    await writeFile(join(folder, "auth.json"), "synthetic");
  }
  const profiles = (Work = work, Personal = personal) =>
    writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work, Personal } }));
  await profiles();
  const contents = new EventEmitter();
  contents.send = () => {};
  const handlers = {};
  attachAgents({
    contents, accounts: agentAccounts(root), trusted: (event) => event === contents,
    ipcMain: { handle(name, callback) { handlers[name] = callback; } },
  });
  const details = (account) => handlers["syl:accounts"](contents, "Codex", account);
  const prior = await details("Work");
  assert.match(prior.profile, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(prior), /fixture-team|synthetic/);
  assert.notEqual((await details("Personal")).profile, prior.profile);
  const options = { ...agentDefaults, account: "Work", profile: prior.profile, context: "none" };
  const send = (patch = {}) => handlers["syl:agent"](contents, {
    id: "chat-1", turnId: randomUUID(), machineId: "local", provider: "Codex", project: null,
    options, history: [{ role: "assistant", text: "private history" }], text: "Check", ...patch,
  });
  const first = await send();
  assert.equal(first.answer, "Read only");
  assert.match((await send({ options: { ...options, account: "Personal" } })).error, /sign-in changed/);
  assert.match((await send({ expectedScope: first.scope, options: { ...options, context: "recent" } })).error, /changed/);
  await profiles(personal, work);
  assert.match((await send()).error, /sign-in changed/);
  await profiles(work, work);
  assert.match((await details("Personal")).error, /separate/);
  await profiles();
  await writeFile(join(work, "auth.json"), "different synthetic fixture");
  assert.notEqual((await details("Work")).profile, prior.profile);
  assert.match((await send({ expectedScope: first.scope })).error, /sign-in changed/);
  const calls = (await readFile(join(process.env.PATH, "calls"), "utf8")).trim().split("\n");
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0]).account, work);
  assert.doesNotMatch(calls[0], /private history/);
});
