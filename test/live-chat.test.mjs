import assert from "node:assert/strict";
import test from "node:test";
import { openChat } from "../src/live-chat.mjs";

const threadId = "chat:1";
const ref = { machineId: "fedora-1", chatId: threadId };
const text = "Move that button";
const message = { id: "intro", role: "user", threadId, text };
const snapshot = {
  snapshotSequence: 10,
  hasMoreHistory: true,
  projection: {
    thread: { id: threadId, title: "Workspace", archivedAt: null },
    messages: [message],
    runs: [],
  },
};
const event = (sequence, type, payload) => ({
  kind: "event",
  sequence,
  event: { type, threadId, payload },
});
const chunk = (...values) => ({ _tag: "Chunk", requestId: "1", values });
const sync = { kind: "synchronized" };
const success = (id) => ({
  _tag: "Exit",
  requestId: id,
  exit: { _tag: "Success", value: { sequence: 17 } },
});

function setup(t, overrides = {}) {
  const { promise: opened, resolve } = Promise.withResolvers();
  const abort = new AbortController();
  t.after(() => abort.abort());
  const sent = [],
    changes = [],
    dropped = [];
  class Socket {
    constructor() {
      resolve(this);
    }
    send(data) {
      sent.push(JSON.parse(data));
    }
    receive(...data) {
      this.onmessage({ data: JSON.stringify(data) });
    }
    close() {
      this.closed = true;
    }
  }
  const session = {
    machineId: ref.machineId,
    environmentId: "test-host",
    snapshot: async (id) => {
      assert.equal(id, threadId);
      return snapshot;
    },
    socketUrl: async () => "wss://example.invalid/ws",
    ...overrides,
  };
  const channel = openChat(
    session,
    ref,
    {
      signal: abort.signal,
      onChange: (v) => changes.push(v),
      onClose: (e) => dropped.push(e.message),
    },
    Socket,
  );
  return { opened, sent, changes, dropped, channel, abort };
}

test("only one selected host and matching live thread can open the stream", async (t) => {
  for (const mismatch of [
    { thread: { id: "other", title: "Other" } },
    { thread: { ...snapshot.projection.thread, archivedAt: "today" } },
    { messages: [{ ...message, threadId: "other" }] },
    { messages: null },
    { runs: [{ id: "pending", threadId: "other" }] },
  ]) {
    let sockets = 0;
    const { channel } = setup(t, {
      snapshot: async () => ({ ...snapshot, projection: { ...snapshot.projection, ...mismatch } }),
      socketUrl: async () => sockets++,
    });
    await assert.rejects(channel, /verify|available/);
    assert.equal(sockets, 0);
  }
  await assert.rejects(setup(t, { machineId: "pi" }).channel, /verify/);
});

test("replay, sync and live updates stay ordered and duplicate receipts and messages stay unique", async (t) => {
  const { opened, channel, changes, sent, dropped, abort } = setup(t);
  const ws = await opened;
  ws.onopen();
  assert.equal(sent[0].tag, "orchestration.subscribeThread");
  assert.equal(sent[0].payload.afterSequence, 10);
  assert.equal(sent[0].payload.threadId, threadId);
  const reply = { id: "reply", threadId, role: "assistant", text: "Here" };
  ws.receive(chunk(event(11, "message.updated", reply)));
  assert.equal(changes.length, 0);
  ws.receive(chunk(sync));
  const live = await channel;
  assert.ok(changes[0].partial);
  assert.deepEqual(
    changes[0].messages.map((x) => x.text),
    [text, "Here"],
  );
  ws.receive(
    chunk(
      event(14, "message.updated", { ...reply, text: "Here!" }),
      event(12, "message.updated", reply),
      event(16, "run.created", { id: "r", threadId, status: "running" }),
    ),
  );
  assert.equal(changes.at(-1).status, "running");
  assert.deepEqual(
    changes.at(-1).messages.map((x) => x.text),
    [text, "Here!"],
  );
  const attempt = { id: "one", text: "Thanks!" };
  const pending = live.send(attempt);
  await assert.rejects(live.send(attempt));
  assert.equal(sent.filter((x) => x.tag === "orchestration.dispatchCommand").length, 1);
  const dispatch = sent.at(-1);
  assert.deepEqual(dispatch.payload, {
    type: "message.dispatch",
    commandId: "one",
    messageId: "one",
    text: attempt.text,
    threadId,
    attachments: [],
    createdBy: "user",
    creationSource: "mobile",
    dispatchMode: { type: "queue_after_active" },
  });
  ws.receive(success("999"), success(dispatch.id), success(dispatch.id));
  await pending;
  const retry = live.send(attempt);
  assert.deepEqual(sent.at(-1).payload, dispatch.payload);
  ws.receive(success(dispatch.id), success(sent.at(-1).id));
  await retry;
  ws.receive(chunk({ kind: "snapshot", ...snapshot, snapshotSequence: 20 }));
  assert.deepEqual(
    changes.at(-1).messages.map((m) => m.text),
    [text],
  );
  abort.abort();
  assert.ok(ws.closed);
  assert.deepEqual(dropped, []);
  const count = changes.length;
  ws.receive(chunk(event(21, "message.updated", reply)));
  assert.equal(changes.length, count);
  await assert.rejects(live.send(attempt));
});

test("handoff during a delayed snapshot or interrupted send cannot deliver to a different chat", async (t) => {
  const pending = Promise.withResolvers();
  let tickets = 0;
  const opening = setup(t, { snapshot: () => pending.promise, socketUrl: async () => tickets++ });
  opening.abort.abort();
  pending.resolve(snapshot);
  await assert.rejects(opening.channel, { name: "AbortError" });
  assert.equal(tickets, 0);

  const { opened, channel, dropped, changes } = setup(t);
  const ws = await opened;
  ws.onopen();
  ws.receive(chunk(sync));
  const live = await channel;
  const sending = live.send({ id: "x", text });
  ws.receive(
    chunk(event(18, "message.updated", { ...message, threadId: "elsewhere", text: "private" })),
  );
  await assert.rejects(sending, /lost/);
  assert.ok(ws.closed);
  assert.equal(dropped.length, 1);
  assert.equal(changes.length, 1);
  assert.doesNotMatch(JSON.stringify({ dropped, changes }), /private/);
});

test("an unconfirmed send never exposes server errors and a dead subscription cannot accept sends", async (t) => {
  const { opened, channel, dropped } = setup(t);
  const ws = await opened;
  ws.onopen();
  ws.receive(chunk(sync));
  const live = await channel;
  const sent = live.send({ id: "failed", text });
  ws.receive({ _tag: "Exit", requestId: "2", exit: { _tag: "Failure", cause: "private details" } });
  await assert.rejects(sent, /unconfirmed/);
  ws.receive(chunk(event(13, "thread.archived", {})));
  assert.equal(dropped.length, 1);
  await assert.rejects(live.send({ id: "late", text }));
});

const failure = (requestId, commandId, name) => ({
  _tag: "Exit",
  requestId,
  exit: {
    _tag: "Failure",
    cause: [
      {
        _tag: "Fail",
        error: {
          _tag: "OrchestrationV2DispatchCommandError",
          commandId,
          commandType: "message.dispatch",
          cause: { name, message: "private details" },
        },
      },
    ],
  },
});

test("a matching echo resolves delivery even if the receipt fails, is late or never arrives", async (t) => {
  const { opened, channel } = setup(t);
  const ws = await opened;
  ws.onopen();
  ws.receive(chunk(sync));
  const live = await channel;
  const first = live.send({ id: "first", text });
  ws.receive(chunk(event(12, "message.updated", { ...message, id: "first" })));
  await first;
  const next = live.send({ id: "other", text });
  ws.receive(failure("2", "first", "OrchestratorDispatchError"));
  ws.receive(chunk(event(13, "message.updated", { ...message, id: "other", text: "different" })));
  ws.receive(failure("3", "other", "OrchestratorDispatchError"));
  await assert.rejects(next, /unconfirmed/);
});

test("a dispatch sequence cannot confirm a reply without its matching files", async (t) => {
  const { opened, channel, sent } = setup(t);
  const ws = await opened;
  ws.onopen();
  ws.receive(chunk(sync));
  const live = await channel;
  const attempt = { id: "with-files", text };
  const file = { name: "note.txt", type: "file", sizeBytes: 3, mimeType: "text/plain" };
  const upload = [{ ...file, id: "pending" }];
  let sequence = 10;
  for (const attachments of [[], [{ ...file, sizeBytes: 4 }], undefined]) {
    const pending = live.send(attempt, upload);
    const receipt = success(sent.at(-1).id);
    if (attachments) ws.receive(chunk(event(++sequence, "message.updated", {
      ...message, ...attempt, attachments,
    })));
    ws.receive(receipt);
    await assert.rejects(pending, /Delivery unconfirmed/);
  }
  const retry = live.send(attempt, [{ ...file, id: "new-upload" }]);
  ws.receive(chunk(event(++sequence, "message.updated", {
    ...message, ...attempt, attachments: [{ ...file, id: "stored" }],
  })), success(sent.at(-1).id));
  await retry;
});

test("only an explicit rejection of this exact command is conclusive", async (t) => {
  const { opened, channel, sent } = setup(t);
  const ws = await opened;
  ws.onopen();
  ws.receive(chunk(sync));
  const live = await channel;
  for (const [id, name, expected] of [
    ["a", "OrchestratorCommandPreviouslyRejectedError", /declined/],
    ["a", "OrchestratorProjectionError", /declined/],
    ["other", "OrchestratorCommandRejectedError", /unconfirmed/],
    ["a", "OrchestratorDispatchError", /unconfirmed/],
    ["a", "UnexpectedError", /unconfirmed/],
  ]) {
    const pending = live.send({ id: "a", text });
    ws.receive(failure(sent.at(-1).id, id, name));
    await assert.rejects(pending, expected);
  }
});
