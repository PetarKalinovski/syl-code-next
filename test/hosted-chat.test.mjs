import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { hostedChat, chatToHost } from "../src/hosted-chat.mjs";
import { joinChat } from "../src/next-client.mjs";
import { deliverTask } from "../src/task-data.mjs";
import { TurnQueue } from "../src/turn-queue.mjs";
import { agentDefaults } from "../src/agent-options.mjs";

function saved() {
  const project = "/private/owner/Cloud";
  const chat = {
    machineId: "local", id: "chat-1", project, title: "Weather", model: "Codex", mode: "Ask to edit",
    agent: { ...agentDefaults, model: "gpt", account: "private-account", remember: true },
    agentSession: { scope: "a".repeat(64), id: randomUUID() },
    history: [{ role: "user", text: "Will it rain?" }, { role: "assistant", text: "Yes.", provider: "Codex" }],
  };
  return {
    grants: [{ root: "/private/owner", path: project, device: "123", inode: "9999" }],
    rows: [{ chat, draft: "unpublished" }, { chat: { ...chat, id: "chat-2", title: "Not for sharing" } }],
  };
}
function fixture(t, snapshot = saved()) {
  let now = 0;
  const inbox = [];
  let stops = 0;
  const current = () => chatToHost(structuredClone(snapshot), "chat-1");
  const host = hostedChat(current(), {
    now: () => now, dispatch: (request) => inbox.push(request), changed() {}, stop() { stops++; },
  });
  t.after(host.close);
  // Current clients declare that they can show access levels when they join.
  const call = (action, key, body = action === "join" ? { accessLevels: true } : {}) =>
    host.request(action, key, body, new AbortController().signal);
  return {
    host, inbox, call, snapshot, stops: () => stops, update: () => host.update(current()),
    advance: (minutes) => { now += minutes * 60_000; },
    join: () => call("join", host.invite()),
  };
}

test("a linked device sees that a reply was stopped", async (t) => {
  const snapshot = saved();
  snapshot.rows[0].chat.history.push(
    { role: "user", text: "And then?" }, { role: "assistant", text: "", provider: "Codex", ended: "Stopped" },
    { role: "user", text: "Again" }, { role: "assistant", text: "Half of", provider: "Codex", ended: "Failed" });
  const { join } = fixture(t, snapshot);
  const { view } = await join();
  assert.deepEqual(view.messages.slice(-4).map(({ text }) => text), ["And then?", "(Stopped)", "Again", "Half of\n\n(Failed)"]);
});

test("only an active local chat with its original folder grant qualifies", () => {
  for (const change of [{ machineId: "pi" }, { model: "Other" }, { unsent: true }, { project: "/unknown" }]) {
    const snapshot = saved();
    Object.assign(snapshot.rows[0].chat, change);
    assert.equal(chatToHost(snapshot, "chat-1"), undefined);
  }
  const snapshot = saved();
  const row = snapshot.rows[0];
  // Saved chats from before Auto said "Ask to edit" or nothing.
  for (const [mode, editable] of [
    ["Ask to edit", "auto"], [undefined, "auto"], ["Auto", "auto"], ["Full access", "full"], ["Read only", false],
  ]) {
    row.chat.mode = mode;
    assert.equal(chatToHost(snapshot, "chat-1").route.editable, editable, String(mode));
  }
  row.chat.project = null;
  assert.equal(chatToHost(snapshot, "chat-1").route.editable, false);
  row.settled = true;
  assert.equal(chatToHost(snapshot, "chat-1"), undefined);
  assert.equal(chatToHost(null, "chat-1"), undefined);
});

test("a client that can't show access levels joins only Read only chats and keeps the link unused", async (t) => {
  const { host, call } = fixture(t);
  const invitation = host.invite();
  // An older client sends an empty join body.
  assert.deepEqual(await call("join", invitation, {}), { error: "outdated" });
  assert.equal(host.count, 0);
  assert.ok(host.access().invitation, "the refused join used up the invitation");
  const joined = await call("join", invitation);
  assert.equal(joined.view.editable, "auto");
  assert.equal(host.count, 1);
  const readOnly = saved();
  readOnly.rows[0].chat.mode = "Read only";
  const older = fixture(t, readOnly);
  assert.equal((await older.call("join", older.host.invite(), {})).view.editable, false);
  assert.equal(older.host.count, 1);
});

test("clients see saved messages and labels only, even with a busy or queued turn", async (t) => {
  const snapshot = saved();
  Object.assign(snapshot.rows[0], { queue: ["secret"], inFlight: "still running" });
  const { join, inbox, call } = fixture(t, snapshot);
  const { view, token } = await join();
  assert.deepEqual(view, {
    revision: 1, title: "Weather", busy: true, earlier: false, editable: "auto", receipt: null, expiresAt: 28_800_000,
    project: "Cloud", agent: "Codex · gpt",
    messages: [{ role: "user", text: "Will it rain?" }, { role: "assistant", text: "Yes." }],
  });
  assert.equal((await call("reply", token, { id: randomUUID(), version: 1, text: "No" })).error, "stale");
  assert.deepEqual(inbox, []);
});

test("recent history is bounded and signals when older text is omitted", async (t) => {
  const snapshot = saved();
  const history = snapshot.rows[0].chat.history;
  for (let i = 0; i < 70; i++) history.push({ role: "user", text: String(i) });
  const { join, update, call } = fixture(t, snapshot);
  const { view, token } = await join();
  assert.equal(view.messages.length, 60);
  assert.equal(view.messages[0].text, "10");
  assert.equal(view.earlier, true);
  history.push({ role: "assistant", text: "x".repeat(200000) });
  update();
  const last = (await call("view", token)).view;
  assert.equal(last.messages.length, 1);
  assert.ok(last.messages[0].text.startsWith("…"));
});

test("invitations expire, rotate and are consumed exactly once", async (t) => {
  const { host, call, join, stops, advance } = fixture(t);
  const old = host.invite();
  const next = host.invite();
  assert.equal((await call("join", old)).error, "ended");
  assert.equal((await call("view", next)).error, "ended");
  const { token } = await call("join", next);
  assert.equal((await call("join", next)).error, "ended");
  const another = host.invite();
  advance(10);
  assert.equal((await call("join", another)).error, "ended");
  assert.ok((await call("view", token)).view);
  const other = await join();
  await call("leave", token);
  assert.equal((await call("view", token)).error, "ended");
  assert.equal(host.count, 1);
  advance(470);
  assert.equal((await call("view", other.token)).error, "ended");
  assert.equal(stops(), 1);
  assert.throws(host.invite);
});

test("device controls expose no credentials, distinguish replacement links and preserve other readers", async (t) => {
  const { host, call, stops } = fixture(t);
  const key = host.invite({ name: "Work phone", minutes: 15 });
  const { invitation } = host.access();
  assert.equal(invitation.name, "Work phone");
  assert.equal(invitation.minutes, 15);
  assert.equal(invitation.until, 600_000);
  assert.ok(!JSON.stringify(host.access()).includes(key));
  const a = await call("join", key);
  const [device] = host.access().paired;
  assert.notEqual(device.id, invitation.id);
  assert.ok(!JSON.stringify(host.access()).includes(a.token));
  assert.deepEqual(await call("view", device.id), { error: "ended" });
  assert.equal(host.revoke(invitation.id), false);
  assert.equal(host.rename(device.id, "  Phone  "), true);
  assert.equal(host.access().paired[0].name, "Phone");
  assert.throws(() => host.invite({ name: "phone" }), /name/);
  assert.throws(() => host.invite({ minutes: -1 }), /duration/);
  const old = host.invite();
  const canceled = host.access().invitation;
  const replacement = host.invite();
  assert.equal(host.revoke(canceled.id), false);
  assert.equal(host.revoke(host.access().invitation.id), true);
  for (const token of [old, replacement]) assert.equal((await call("join", token)).error, "ended");
  const b = await call("join", host.invite());
  assert.equal(host.rename(device.id, host.access().paired[1].name), false);
  const waiting = call("view", a.token, { after: a.view.revision });
  assert.equal(host.revoke(device.id), true);
  assert.deepEqual(await waiting, { closed: true });
  assert.equal((await call("view", a.token)).error, "ended");
  assert.equal((await call("reply", a.token)).error, "ended");
  assert.equal(host.revoke(device.id), false);
  assert.equal((await call("view", b.token)).view.revision, b.view.revision,
    "removing another device unexpectedly invalidated an unchanged chat");
  const reply = await call("reply", b.token, { id: randomUUID(), text: "Still open", version: b.view.revision });
  assert.equal(reply.view.receipt.status, "working");
  assert.equal(host.revoke(host.access().paired[0].id), true);
  assert.equal(stops(), 1);
});

test("time starts on redemption, ends before a late claim, and never extends the share", async (t) => {
  const { host, advance, call, inbox, stops, join } = fixture(t);
  const b = await join();
  const key = host.invite({ minutes: 15 });
  advance(9);
  const a = await call("join", key);
  assert.equal(a.view.expiresAt, 24 * 60_000);
  advance(14);
  const text = "Too late";
  await call("reply", a.token, { text, version: a.view.revision, id: randomUUID() });
  advance(1);
  assert.equal(host.claim(inbox[0].ticket, "chat-1", text), undefined);
  assert.equal((await call("view", a.token)).error, "ended");
  assert.equal((await call("view", b.token)).view.busy, false);
  advance(453);
  const last = host.invite({ minutes: 60 });
  assert.equal(host.access().invitation.until, 480 * 60_000);
  const c = await call("join", last);
  assert.equal(c.view.expiresAt, 480 * 60_000);
  advance(3);
  assert.equal((await call("view", c.token)).error, "ended");
  assert.equal(stops(), 1);
});

test("the host enforces the device limit even if a stale panel requests another invitation", async (t) => {
  const { host, join, call } = fixture(t);
  const a = await join();
  for (let index = 1; index < 8; index++) await join();
  assert.throws(() => host.invite(), /Revoke/);
  assert.equal(host.count, 8);
  assert.equal(host.revoke(host.access().paired[1].id), true);
  assert.ok((await join()).view);
  assert.ok((await call("view", a.token)).view);
});

test("an idle device expires on its own timer and the next deadline stays armed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { host, call, stops, advance } = fixture(t);
  await call("join", host.invite({ minutes: 15 }));
  const b = await call("join", host.invite({ minutes: 60 }));
  host.invite({ minutes: 60 });
  advance(10);
  t.mock.timers.tick(600_000);
  assert.equal(host.access().invitation, undefined);
  assert.equal(host.count, 2);
  advance(5);
  t.mock.timers.tick(300_000);
  assert.equal(host.count, 1);
  assert.ok((await call("view", b.token)).view);
  advance(45);
  t.mock.timers.tick(45 * 60_000);
  assert.equal(stops(), 1);
});

test("a status change does not retransmit history and a saved answer refreshes it", async (t) => {
  const snapshot = saved();
  snapshot.rows[0].chat.history[1].text = "x".repeat(80000);
  const { host, inbox, update } = fixture(t, snapshot);
  const sizes = [];
  const client = await joinChat("https://desktop.team.ts.net:8899/#join=" + host.invite(),
    async (url, { headers, signal, body }) => {
      const method = new URL(url).pathname.split("/").at(-1);
      const result = await host.request(method, headers.Authorization.slice(7), JSON.parse(body), signal);
      sizes.push(Buffer.byteLength(JSON.stringify(result)));
      return Response.json(result);
    });
  const res = await client.reply({ text: "Continue", id: randomUUID(), version: client.view.revision });
  assert.equal(res.view.messages[1].text.length, 80000);
  assert.ok(sizes[0] > 80000);
  assert.ok(sizes[1] < 512, "resent saved messages for a busy indicator");
  snapshot.rows[0].chat.history.push({ role: "user", text: "Continue" }, { role: "assistant", text: "Updated" });
  update();
  const added = (await client.read(res.view.revision)).view;
  assert.equal(added.messages.at(-1).text, "Updated");
  host.finish(inbox[0].ticket, "sent");
  const done = (await client.read(added.revision)).view;
  assert.equal(done.receipt.status, "sent");
  assert.equal(done.messages.at(-1).text, "Updated");
  assert.ok(sizes[3] < 512);
  await client.leave();
});

test("a dropped response or two simultaneous senders cannot start the same turn twice", async (t) => {
  const { host, join, call, inbox, snapshot, update } = fixture(t);
  const a = await join();
  const b = await join();
  const body = { id: randomUUID(), version: 1, text: "Why?", machineId: "pi", editable: false };
  const read = call("view", b.token, { after: 1 });
  const [first, second, retry] = await Promise.all([
    call("reply", a.token, body), call("reply", b.token, body), call("reply", a.token, body),
  ]);
  assert.deepEqual(retry, first);
  assert.equal(second.error, "stale");
  assert.equal(second.view.receipt, null);
  assert.equal((await read).view.busy, true);
  assert.deepEqual(first.view.receipt, { id: body.id, status: "working" });
  const { ticket } = inbox[0];
  assert.deepEqual(inbox, [{ id: "chat-1", length: 2, text: "Why?", ticket }]);
  assert.ok(!host.claim(ticket, "chat-2", "Why?"));
  assert.ok(!host.claim(ticket, "chat-1", "Other text"));
  assert.ok(host.claim(ticket, "chat-1", "Why?"));
  assert.ok(!host.claim(ticket, "chat-1", "Why?"));
  assert.equal((await call("reply", a.token, { ...body, text: "Different" })).error, "invalid");
  host.finish(randomUUID(), "sent");
  snapshot.rows[0].chat.history.push({ role: "user", text: "Why?" }, { role: "assistant", text: "Clouds." });
  update();
  host.finish(ticket, "sent");
  const sent = (await call("reply", a.token, body)).view;
  assert.equal(sent.receipt.status, "sent");
  assert.equal(sent.busy, false);
  assert.equal(sent.messages.at(-1).text, "Clouds.");
  assert.equal((await call("reply", b.token, body)).error, "stale");
  assert.equal(inbox.length, 1);
});

function completedTask(parent, answer) {
  return {
    id: randomUUID(), parent: parent.id, parentKey: parent.taskKey, provider: "Codex",
    instruction: "Check weather", stage: "complete", answer,
  };
}

async function linkedTurn(t, text, taskKey = randomUUID()) {
  const { join, call, host, inbox, snapshot, update } = fixture(t);
  const { token, view } = await join();
  const reply = { id: randomUUID(), version: view.revision, text };
  await call("reply", token, reply);
  const [{ ticket, id, length }] = inbox;
  const row = snapshot.rows[0];
  row.chat.taskKey = taskKey;
  row.inFlight = { source: "link" };
  update();
  const read = async () => (await call("view", token)).view;
  return {
    chat: row.chat, inbox, length, reply, read, update,
    claim: () => host.claim(ticket, id, text),
    retry: () => call("reply", token, reply),
    finish(status) {
      delete row.inFlight;
      update();
      host.finish(ticket, status);
      return read();
    },
  };
}

test("a task result before claim still invalidates the original linked request", async (t) => {
  const turn = await linkedTurn(t, "Should I bring a coat?");
  assert.ok(deliverTask(turn.chat, completedTask(turn.chat, "Rain likely.")));
  turn.update();
  assert.equal(turn.claim(), undefined);
  assert.equal((await turn.finish("declined")).receipt.status, "declined");
});

test("a linked reply is confirmed once after task results arrive during the turn", async (t) => {
  const turn = await linkedTurn(t, "Should I bring a coat?");
  assert.ok(turn.claim());
  const answers = ["Rain likely.", "High winds."];
  for (const answer of answers) {
    assert.ok(deliverTask(turn.chat, completedTask(turn.chat, answer)));
    turn.update();
    const interim = await turn.read();
    assert.equal(interim.busy, true);
    assert.deepEqual(interim.receipt, { id: turn.reply.id, status: "working" });
    assert.deepEqual(interim.messages.at(-1), { role: "assistant", text: answer });
  }
  const pair = [{ role: "user", text: turn.reply.text }, { role: "assistant", text: "Yes, a raincoat." }];
  turn.chat.history.push(...pair);
  const done = await turn.finish("sent");
  assert.deepEqual(done.messages.slice(turn.length), [...answers.map((text) => ({ role: "assistant", text })), ...pair]);
  assert.deepEqual(done.receipt, { id: turn.reply.id, status: "sent" });
  assert.equal(done.busy, false);
  assert.deepEqual((await turn.retry()).view.receipt, done.receipt);
  assert.equal(turn.inbox.length, 1);
});

test("only valid task results can precede the exact linked turn and none can stand in for its answer", async (t) => {
  const parent = { id: "chat-1", machineId: "local", taskKey: randomUUID(), history: [] };
  assert.ok(deliverTask(parent, completedTask(parent, "Task done.")));
  const [result] = parent.history;
  const user = { role: "user", text: "Why?" };
  const answer = { role: "assistant", text: "Clouds." };
  for (const messages of [
    [answer, user, answer],
    [result, { ...user, text: "Unrelated" }, answer, user, answer],
    [{ ...result, task: { ...result.task, parent: "chat-2" } }, user, answer],
    [{ ...result, task: { ...result.task, parentKey: randomUUID() } }, user, answer],
    [{ ...result, task: { ...result.task, stage: "working" } }, user, answer],
    [{ ...result, task: { ...result.task, id: "invalid" } }, user, answer],
    [{ ...result, provider: "Claude Code" }, user, answer],
    [result, user],
    [user, result],
  ]) {
    const turn = await linkedTurn(t, user.text, parent.taskKey);
    assert.ok(turn.claim());
    turn.chat.history.push(...messages);
    assert.equal((await turn.finish("sent")).receipt.status, "unknown", JSON.stringify(messages));
  }
});

test("task completion cannot turn a failed or declined linked reply into a success", async (t) => {
  for (const status of ["failed", "declined", "stopped", "unknown"]) {
    const turn = await linkedTurn(t, "Will it?");
    assert.ok(turn.claim());
    assert.ok(deliverTask(turn.chat, completedTask(turn.chat, "Task done.")));
    assert.equal((await turn.finish(status)).receipt.status, status);
  }
});

test("missing persistence never confirms delivery and invalid input never runs", async (t) => {
  const { host, join, call, inbox } = fixture(t);
  const { token } = await join();
  for (const text of ["", " ", {}, "\udabc", "X".repeat(131073)]) {
    assert.equal((await call("reply", token, { id: randomUUID(), version: 1, text })).error, "invalid");
  }
  assert.equal(inbox.length, 0);
  await call("reply", token, { id: randomUUID(), version: 1, text: "Will it?" });
  host.finish(inbox[0].ticket, "sent");
  assert.equal((await call("view", token)).view.receipt.status, "unknown");
});

test("closing the chat, changing its scope or clearing a remembered session revokes waiting clients", async (t) => {
  for (const change of [
    (s) => { s.rows[0].settled = true; },
    (s) => { s.grants[0].inode = "10000"; },
    (s) => { s.rows[0].chat.mode = "Read only"; },
    (s) => { s.rows[0].chat.agent.account = "other"; },
    (s) => { delete s.rows[0].chat.agentSession; },
  ]) {
    const { join, call, snapshot, update, stops } = fixture(t);
    const { token, view } = await join();
    const waiting = call("view", token, { after: view.revision });
    change(snapshot);
    update();
    assert.equal(stops(), 1);
    assert.deepEqual(await waiting, { closed: true });
    assert.deepEqual(await call("view", token), { error: "ended" });
  }
});

test("sharing survives the first delegation but closes if another chat takes the same number", async (t) => {
  const { join, call, snapshot, update, stops } = fixture(t);
  const { token } = await join();
  const chat = snapshot.rows[0].chat;
  chat.taskKey = randomUUID();
  update();
  assert.equal(stops(), 0);
  assert.ok(!JSON.stringify(await call("view", token)).includes(chat.taskKey));
  chat.taskKey = randomUUID();
  update();
  assert.equal(stops(), 1);
  assert.deepEqual(await call("view", token), { error: "ended" });
});

test("a reload marks a linked turn interrupted without putting its text in the local composer or queue", () => {
  for (const draft of ["", "Keep this draft"]) {
    const work = new TurnQueue();
    work.begin("Guest message", true);
    if (draft) work.enqueue("Local follow-up");
    const saved = work.snapshot();
    assert.doesNotMatch(JSON.stringify(saved), /Guest message/);
    const restored = new TurnQueue();
    assert.equal(restored.restore({ ...saved, draft }), draft);
    assert.equal(restored.status, "Stopped");
    assert.deepEqual(restored.items, draft ? [{ text: "Local follow-up" }] : []);
    assert.equal(restored.paused, Boolean(draft));
  }
});

test("stopping a linked message keeps the owner's draft and never queues the guest text", () => {
  const work = new TurnQueue();
  const turn = work.begin("From phone", true);
  work.enqueue("My own follow-up");
  assert.deepEqual(work.finish(turn, { stopped: true }, "Local draft"), { draft: "Local draft" });
  assert.deepEqual(work.items, [{ text: "My own follow-up" }]);
  assert.equal(work.paused, true);
});

for (const replace of [false, true]) {
  const kind = replace ? "confirmed replacement" : "queued follow-up";
  test("a linked completion snapshot keeps the " + kind + " until the next launch", () => {
    const work = new TurnQueue();
    const turn = work.begin("Guest message", true);
    if (!replace) work.enqueue("Local next");
    work.enqueue("Later");
    if (replace) assert.ok(work.stop(turn, { text: "Local next" }));
    const result = work.finish(turn, { scope: "approved", ...(replace ? { stopped: true } : { answer: "Done" }) },
      "Local draft");
    const restored = new TurnQueue();
    assert.equal(restored.restore({ draft: result.draft, ...work.snapshot() }), "Local draft");
    assert.deepEqual(restored.snapshot(), { queue: ["Local next", "Later"] }, "lost the next local message");
    assert.equal(restored.paused, true);
    assert.equal(restored.active, null);
  });
}

test("linked devices never see which chats were quoted or what they said", async (t) => {
  const snapshot = saved();
  const [row] = snapshot.rows;
  const key = randomUUID();
  row.chat.linkKey = randomUUID();
  row.chat.history[0].references = [{ key, title: "Private plans", messages: 3, total: 9 }];
  row.references = [{ key, title: "Private plans" }];
  row.queue = [{ text: "secret", quoted: { to: { provider: "Codex", account: "" }, chats: [{ key, title: "Private plans", through: 9, room: 400 }] } }];
  const { join } = fixture(t, snapshot);
  const { view } = await join();
  assert.equal(view.busy, true);
  assert.deepEqual(view.messages, [{ role: "user", text: "Will it rain?" }, { role: "assistant", text: "Yes." }]);
  assert.doesNotMatch(JSON.stringify(view), /Private plans|secret|references|linkKey/);
  assert.ok(!JSON.stringify(view).includes(key));
});
