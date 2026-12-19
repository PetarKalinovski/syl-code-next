import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachRemotes } from "../desktop/remote-ipc.mjs";
import { remoteFixture } from "../desktop/remote-fixture.mjs";

function setup(t, overrides = {}, fixture = remoteFixture()) {
  const contents = new EventEmitter();
  const deliveries = [];
  const event = {};
  let invoke;
  contents.isDestroyed = () => false;
  contents.send = (name, update) => {
    assert.equal(name, "syl:remote-event");
    deliveries.push(update);
  };
  const ipcMain = { handle(name, fn) { assert.equal(name, "syl:remote"); invoke = fn; } };
  attachRemotes({ ...fixture, ...overrides, contents, trusted: (e) => event === e, ipcMain });
  const call = (...args) => invoke(event, ...args);
  const connect = async (host) => {
    const ref = { machineId: host.id, connectionId: crypto.randomUUID() };
    const result = await call("connect", ref);
    assert.equal(result.error, undefined);
    assert.equal(result.environmentId, host.environment.environmentId);
    assert.doesNotMatch(JSON.stringify(result), /secret|private/);
    return { ...ref, environmentId: result.environmentId };
  };
  const open = async (ref, chatId = "chat-1") => {
    const selection = { ...ref, chatId, watchId: crypto.randomUUID() };
    const result = await call("open", selection);
    assert.equal(result.error, undefined);
    return { selection: { ...selection, destination: result.destination }, view: result.view };
  };
  t.after(() => {
    contents.emit("destroyed");
    assert.deepEqual(fixture.errors, []);
    assert.doesNotMatch(JSON.stringify(deliveries), /secret|private/);
    for (const host of [fixture.fedora, fixture.mac, fixture.pi]) assert.equal(host.sockets.size, 0);
  });
  return { ...fixture, invoke, contents, deliveries, connect, open, call };
}

const reply = () => ({ text: "A follow-up", id: crypto.randomUUID() });
const launch = () => ({
  projectId: null, scratchId: "scratch", scratchRoot: "/scratch", model: "gpt-5", instanceId: "codex",
  messageId: crypto.randomUUID(), commandId: crypto.randomUUID(), threadId: crypto.randomUUID(),
  text: "Where are the field notes?",
});

test("only verified local nicknames persist across desktop launches, independently of the gateway", async (t) => {
  const profile = mkdtempSync(join(tmpdir(), "syl-names-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const file = join(profile, "computer-names.json");
  const { invoke, call, fedora, calls } = setup(t, { profile, hostname: "" });
  assert.ok((await invoke({}, "rename", fedora.id, "Wrong")).error);
  assert.deepEqual(await call("names"), { names: {} });
  const names = { [fedora.id]: "Studio" };
  assert.deepEqual(await call("rename", fedora.id, " Studio "), { names });
  assert.deepEqual(await setup(t, { profile }).call("names"), { names });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const [id, value] of [["../other", "Invalid"], ["pi", "x".repeat(41)], [fedora.id, "Bad\nName"], ["pi", {}]]) {
    assert.ok((await call("rename", id, value)).error);
  }
  assert.deepEqual(JSON.parse(readFileSync(file)), names);
  assert.deepEqual(await call("rename", fedora.id, ""), { names: {} });
  const unexpected = '{"unknown-host":"private"}';
  writeFileSync(file, unexpected);
  assert.ok((await call("rename", "pi", "Kitchen")).error);
  assert.equal(readFileSync(file, "utf8"), unexpected);
  assert.deepEqual(calls, []);
});

test("checking computers only reads the gateway and returns no titles, origins or credentials", async (t) => {
  const { calls, machines, fedora, mac, pi, call, invoke } = setup(t);
  const at = Date.now() - 7_200_000;
  Object.assign(fedora.machine, {
    snapshotAt: new Date(at).toISOString(), chats: [{ title: "private", text: "secret" }],
  });
  mac.machine.hostOpen = false;
  pi.machine.connected = false;
  assert.ok((await invoke({}, "status")).error);
  assert.deepEqual(calls, []);
  assert.deepEqual(await call("status"), {
    machines: [
      { id: fedora.id, state: "available", snapshotAt: at },
      { id: mac.id, state: "closed", snapshotAt: null },
      { id: pi.id, state: "offline", snapshotAt: null },
    ],
  });
  mac.machine.hostOpen = null;
  machines.push(fedora.machine, { id: "elsewhere", connected: true, origin: "secret" });
  pi.machine.connected = true;
  const status = await call("status");
  assert.deepEqual(status.machines.map((m) => m.state), ["unknown", "unknown", "available"]);
  assert.equal(status.machines[0].snapshotAt, null);
  assert.deepEqual(calls.map((c) => [c.method, c.path]), Array(2).fill(["GET", "/syl-phone/api/machines"]));
  const denied = setup(t, { request: async () => new Response("private", { status: 403 }) });
  assert.match((await denied.call("status")).error, /authorized/);
  const offline = setup(t, { request: async () => { throw new Error("secret"); } });
  assert.match((await offline.call("status")).error, /reach/);
  assert.match((await setup(t, { hostname: "" }).call("status")).error, /Configure/);
});

test("timed access is enforced before dispatch, including when a project check outlasts access", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { calls, call, connect, fedora, mac, deliveries, commands, open } = setup(t);
  const ref = { machineId: fedora.id, connectionId: crypto.randomUUID() };
  for (const minutes of [null, "15", 0, -1, 481, 1.5]) {
    assert.ok((await call("connect", { ...ref, minutes })).error);
  }
  assert.deepEqual(calls, []);
  const result = await call("connect", { ...ref, minutes: 15 });
  assert.equal(result.expiresAt, now + 900_000);
  const { selection } = await open({ ...ref, environmentId: result.environmentId });
  const other = await open(await connect(mac));
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  fedora.delayProjects = () => { entered.resolve(); return resume.promise; };
  const pending = call("reply", selection, reply());
  await entered.promise;
  now = result.expiresAt;
  resume.resolve();
  assert.ok((await pending).error);
  assert.equal(commands.length, 0);
  assert.equal(fedora.sockets.size, 0);
  assert.ok(deliveries.some((event) => event.connectionId === ref.connectionId && /expired/.test(event.error)));
  assert.ok((await call("launch", { ...selection, chatId: null }, launch())).error);
  assert.deepEqual(await call("reply", other.selection, reply()), {});
  assert.equal(commands.length, 1);
  await connect(fedora);
  assert.equal(calls.filter((c) => c.path.endsWith("/pair-machine")).length, 3);
});

test("catalog and reader compare the same text without exposing previews, including on reconnect", async (t) => {
  const { call, open, connect, fedora, deliveries } = setup(t);
  const source = fedora.histories.get("chat-1");
  const last = source.messages.at(-1);
  source.thread.latestVisibleMessage = last;
  const ref = await connect(fedora);
  const selected = await open(ref);
  const previous = selected.view.messages.at(-1);
  assert.ok(previous.revision);
  assert.equal(previous.snapshotSequence, fedora.shell.snapshotSequence);
  assert.equal(previous.sequence, undefined);
  assert.equal(previous.text, last.text);
  await call("leave", selected.selection);
  last.text = "private updated text";
  fedora.emit(source.thread);
  const next = deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  assert.ok(next.messageRevision);
  assert.notEqual(next.messageRevision, previous.revision);
  assert.equal(next.messageSequence, fedora.shell.snapshotSequence);
  assert.doesNotMatch(JSON.stringify(next), /private/);
  source.thread.title = "Updated title";
  fedora.emit(source.thread);
  const renamed = deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  assert.equal(renamed.title, source.thread.title);
  assert.equal(renamed.messageSequence, next.messageSequence);
  await call("disconnect", ref);
  const reopened = await open(await connect(fedora));
  assert.equal(reopened.view.messages.at(-1).revision, next.messageRevision);
  assert.equal(reopened.view.messages.at(-1).text, last.text);
});

test("a run update advances transcript coverage without redating a reply", async (t) => {
  const { fedora, connect, open, deliveries } = setup(t);
  const { view } = await open(await connect(fedora));
  assert.equal(view.through, fedora.shell.snapshotSequence);
  fedora.append("chat-1", "assistant", "First edit");
  const reply = deliveries.at(-1).view.messages.at(-1);
  assert.equal(reply.sequence, fedora.shell.snapshotSequence);
  const thread = [...fedora.sockets].find((s) => s.stream === "thread");
  const run = { id: "run", threadId: "chat-1", status: "running" };
  thread.chunk({ kind: "event", sequence: ++fedora.shell.snapshotSequence,
    event: { type: "run.updated", threadId: run.threadId, payload: run } });
  const current = deliveries.at(-1).view;
  assert.equal(current.through, reply.sequence + 1);
  assert.deepEqual(current.messages.at(-1), reply);
});

test("a shell snapshot reports coverage separately from the sequence of a reply", async (t) => {
  const { connect, fedora, deliveries } = setup(t);
  await connect(fedora);
  const { thread } = fedora.histories.get("chat-1");
  thread.latestVisibleMessage = { id: "reply", role: "assistant", text: "Trail" };
  thread.activityRunStatus = "running";
  fedora.shell.snapshotSequence += 2;
  const shell = [...fedora.sockets].find((s) => s.stream === "shell");
  shell.chunk({ kind: "snapshot", snapshot: fedora.shell });
  const current = () => deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  const snapshot = current();
  assert.equal(snapshot.messageSequence, undefined);
  assert.equal(snapshot.snapshotSequence, fedora.shell.snapshotSequence);
  thread.title = "Renamed";
  fedora.emit(thread);
  assert.equal(current().snapshotSequence, snapshot.snapshotSequence);
  assert.equal(current().messageSequence, undefined);
  thread.latestVisibleMessage.text += " notes";
  fedora.emit(thread);
  assert.equal(current().messageSequence, fedora.shell.snapshotSequence);
  assert.equal(current().snapshotSequence, undefined);
  thread.latestVisibleMessage = { id: "no-text", role: "assistant" };
  fedora.shell.snapshotSequence++;
  shell.chunk({ kind: "snapshot", snapshot: fedora.shell });
  assert.equal(current().messageId, "no-text");
  assert.equal(current().snapshotSequence, fedora.shell.snapshotSequence);
  assert.equal(current().messageSequence, undefined, "an ID alone cannot date the text");
});

test("one catalog update retains each changed reply once without sending earlier text", async (t) => {
  const { connect, fedora, deliveries } = setup(t);
  await connect(fedora);
  const { thread } = fedora.histories.get("chat-1");
  const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
  const edit = (id, text) => ({
    kind: "thread.updated", location: "active", sequence: ++fedora.shell.snapshotSequence,
    thread: { ...thread, latestVisibleMessage: { id, role: "assistant", text } },
  });
  const partial = edit("a", "private partial");
  const first = edit("a", "private final");
  const second = edit("b", "private reply");
  shell.chunk(partial, first, second);
  const current = () => deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  assert.equal(current().messageSequence, second.sequence);
  assert.equal(current().earlierMessages.length, 1);
  const [earlier] = current().earlierMessages;
  assert.equal(earlier.messageId, "a");
  assert.equal(earlier.messageSequence, first.sequence);
  assert.equal(earlier.firstMessageSequence, partial.sequence);
  assert.doesNotMatch(JSON.stringify(current()), /private partial|private final|private reply/);
  assert.ok(earlier.messageRevision && earlier.messageRevision !== current().messageRevision);
  thread.latestVisibleMessage = second.thread.latestVisibleMessage;
  thread.title = "Later title";
  fedora.emit(thread);
  assert.equal(current().earlierMessages, undefined, "a later status or title update cannot replay the batch");
});

test("a collapsed list update covers only the uninterrupted run of message events", async (t) => {
  const { connect, fedora, deliveries } = setup(t);
  await connect(fedora);
  const { thread } = fedora.histories.get("chat-1");
  const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
  const edit = (text) => ({
    kind: "thread.updated", location: "active", sequence: ++fedora.shell.snapshotSequence,
    thread: { ...thread, latestVisibleMessage: { id: "c", role: "assistant", text } },
  });
  const first = edit("one");
  const second = edit("two");
  const latest = edit("three");
  shell.chunk(first, second, latest);
  const current = () => deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  assert.equal(current().earlierMessages, undefined);
  assert.equal(current().messageSequence, latest.sequence);
  assert.equal(current().firstMessageSequence, first.sequence);
  fedora.shell.snapshotSequence++;
  const afterGap = edit("four");
  shell.chunk(afterGap, edit("five"));
  assert.equal(current().firstMessageSequence, afterGap.sequence);
  const renamed = edit("five");
  renamed.thread.title = "Renamed";
  shell.chunk(renamed, edit("six"));
  assert.equal(current().firstMessageSequence, undefined);
});

test("a snapshot accounts for adjacent list events in another chat on the same computer", async (t) => {
  const { connect, fedora, deliveries } = setup(t);
  await connect(fedora);
  const { thread } = fedora.histories.get("chat-1");
  const other = fedora.histories.get("other").thread;
  const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
  const snapshot = (text) => {
    thread.latestVisibleMessage = { id: "b", role: "assistant", text };
    fedora.shell.snapshotSequence++;
    shell.chunk({ kind: "snapshot", snapshot: fedora.shell });
    return deliveries.at(-1).catalog.chats.find((row) => row.id === "chat-1");
  };
  other.latestVisibleMessage = { id: "c", role: "assistant", text: "Partial" };
  fedora.emit(other);
  const first = fedora.shell.snapshotSequence;
  other.latestVisibleMessage.text = "Complete";
  fedora.emit(other);
  assert.equal(snapshot("New reply").firstMessageSequence, first);
  other.latestVisibleMessage.text += "!";
  fedora.emit(other);
  fedora.shell.snapshotSequence++;
  assert.equal(snapshot("Later reply").firstMessageSequence, undefined);
});

test("metadata in the same shell batch does not move a reply past its thread delivery", async (t) => {
  const { connect, open, fedora, deliveries } = setup(t);
  await open(await connect(fedora));
  const { thread } = fedora.histories.get("chat-1");
  const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
  const latestVisibleMessage = { id: "same", role: "assistant", text: "The next part" };
  const event = (title) => ({
    kind: "thread.updated", location: "active", sequence: ++fedora.shell.snapshotSequence,
    thread: { ...thread, title, latestVisibleMessage },
  });
  const update = event("Original");
  shell.chunk(update, event("Renamed"));
  const chat = deliveries.at(-1).catalog.chats.find((c) => c.id === thread.id);
  assert.equal(chat.title, "Renamed");
  assert.equal(chat.messageSequence, update.sequence);
});

test("a timed session rejects the first socket event after sleep even before timers run", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { call, open, fedora, deliveries, commands } = setup(t);
  const ref = { machineId: fedora.id, connectionId: crypto.randomUUID(), minutes: 60 };
  const { environmentId, expiresAt } = await call("connect", ref);
  await open({ ...ref, environmentId });
  assert.equal(expiresAt, now + 3600_000);
  now = expiresAt + 1;
  fedora.append("chat-1", "assistant", "private late answer");
  assert.equal(fedora.sockets.size, 0);
  assert.equal(commands.length, 0);
  assert.match(deliveries.at(-1).error, /expired/);
});

test("a late HTTP body cannot publish new catalog data after expiry", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const fixture = remoteFixture();
  const { call, fedora, deliveries, commands, open } = setup(t, {
    async request(url, options) {
      const response = await fixture.request(url, options);
      if (url.endsWith("/api/orchestration/shell")) {
        const decode = response.json.bind(response);
        response.json = async () => {
          const data = await decode();
          if (data.threads.some((thread) => thread.id === "late")) now += 900_001;
          return data;
        };
      }
      return response;
    },
  }, fixture);
  fedora.config.shellThreadFamilies = false;
  const ref = { machineId: fedora.id, connectionId: crypto.randomUUID(), minutes: 15 };
  const { environmentId } = await call("connect", ref);
  const { selection } = await open({ ...ref, environmentId });
  fedora.add("late", "New title after expiry", "work");
  fedora.shell.snapshotSequence++;
  assert.ok((await call("reply", selection, reply())).error);
  assert.doesNotMatch(JSON.stringify(deliveries), /New title after expiry/);
  assert.match(deliveries.at(-1).error, /expired/);
  assert.equal(fedora.sockets.size, 0);
  assert.equal(commands.length, 0);
});

for (const stream of ["shell", "thread"]) {
  test(stream + " socket closure distinguishes a network loss from an elapsed deadline", async (t) => {
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const { call, fedora, deliveries, open } = setup(t);
    for (const delta of [-1, 0, 1]) {
      const ref = { machineId: fedora.id, connectionId: crypto.randomUUID(), minutes: 15 };
      const { environmentId, expiresAt } = await call("connect", ref);
      await open({ ...ref, environmentId });
      now = expiresAt + delta;
      [...fedora.sockets].find((socket) => socket.stream === stream).drop();
      const event = deliveries.at(-1);
      assert.equal(event.connectionId, ref.connectionId);
      assert.equal(event.error, delta < 0 ? "Connection lost." : "Connection time expired.");
      if (delta >= 0) {
        assert.equal(event.watchId, undefined);
        assert.equal(fedora.sockets.size, 0);
      }
      await call("disconnect", ref);
    }
  });
}

test("a socket command timeout after sleep retires the timed connection as expired", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { fedora, call, deliveries } = setup(t);
  const ref = { machineId: fedora.id, connectionId: crypto.randomUUID(), minutes: 15 };
  const { environmentId, expiresAt } = await call("connect", ref);
  const sent = Promise.withResolvers();
  fedora.intercept = () => { sent.resolve(); return true; };
  const pending = call("setClosed", { ...ref, environmentId, chatId: "chat-1" }, true);
  await sent.promise;
  now = expiresAt + 1;
  t.mock.timers.tick(20_000);
  assert.ok((await pending).error);
  assert.equal(deliveries.at(-1).error, "Connection time expired.");
  assert.equal(fedora.sockets.size, 0);
});

test("only trusted explicit choices can pair and disconnected or ambiguous hosts never fall back", async (t) => {
  const { calls, machines, fedora, call, invoke } = setup(t);
  const ref = { machineId: fedora.id, connectionId: crypto.randomUUID() };
  assert.ok((await invoke({}, "connect", ref)).error);
  assert.ok((await call("connect", { ...ref, machineId: "foo" })).error);
  assert.deepEqual(calls, []);
  fedora.machine.connected = false;
  assert.ok((await call("connect", ref)).error);
  fedora.machine.connected = true;
  machines.push({ id: fedora.id });
  assert.ok((await call("connect", ref)).error);
  machines.pop();
  fedora.machine.origin = "https://other.test-tail.ts.net:8897";
  assert.ok((await call("connect", ref)).error);
  assert.deepEqual(calls.map((c) => c.path), Array(3).fill("/syl-phone/api/machines"));
});

test("a misconfigured gateway or mismatched session fails without exposing credentials", async (t) => {
  const invalid = setup(t, { hostname: "other.invalid/path" });
  const ref = { machineId: invalid.fedora.id, connectionId: crypto.randomUUID() };
  assert.ok((await invalid.call("connect", ref)).error);
  assert.equal(invalid.calls.length, 0);
  const { call, fedora } = setup(t);
  fedora.config.environment = { ...fedora.environment, environmentId: "wrong" };
  const result = await call("connect", ref);
  assert.ok(result.error);
  assert.doesNotMatch(result.error, /secret|private/);
  assert.equal(fedora.sockets.size, 0);
});

test("same IDs stay scoped to host, environment, open reader and latest connection", async (t) => {
  const { mac, fedora, connect, open, calls, call, commands, deliveries, contents } = setup(t);
  const a = await connect(fedora), b = await connect(mac);
  assert.equal(calls.filter(({ path }) => path.endsWith("/bounded")).length, 0);
  const { selection, view } = await open(a);
  const other = await open(b);
  assert.match(view.messages.at(-1).text, /Fedora/);
  assert.match(other.view.messages.at(-1).text, /MacBook/);
  for (const bad of [
    { machineId: mac.id }, { environmentId: b.environmentId }, { chatId: "other" },
    { watchId: other.selection.watchId }, { connectionId: b.connectionId },
  ]) assert.ok((await call("reply", { ...selection, ...bad }, reply())).error);
  assert.deepEqual(commands, []);
  const input = reply();
  assert.deepEqual(await call("reply", selection, input), {});
  const { machine, payload } = commands[0];
  assert.equal(machine, fedora.id);
  assert.equal(payload.messageId, input.id);
  assert.equal(payload.creationSource, "web");
  assert.deepEqual(payload.modelSelection, { instanceId: "codex", model: "gpt-5" });
  assert.equal(deliveries[0].watchId, selection.watchId);
  assert.equal(deliveries[0].view.messages.at(-1).text, input.text);
  fedora.append("chat-1", "assistant", "Fresh reply");
  assert.equal(deliveries.at(-1).view.messages.at(-1).text, "Fresh reply");
  await call("disconnect", a);
  const next = await connect(fedora);
  assert.notEqual(next.connectionId, a.connectionId);
  assert.ok((await call("setClosed", selection, true)).error);
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.ok((await call("reply", other.selection, reply())).error);
  assert.equal(commands.length, 1);
  assert.equal(mac.sockets.size + fedora.sockets.size, 0);
});

test("the previous reader cannot publish a delayed response or act after navigation", async (t) => {
  const { connect, fedora, open, call, commands } = setup(t);
  const ref = await connect(fedora);
  const wait = Promise.withResolvers(), started = Promise.withResolvers();
  fedora.delayRead = (id) => {
    if (id !== "chat-1") return;
    started.resolve();
    return wait.promise;
  };
  const old = { ...ref, chatId: "chat-1", watchId: crypto.randomUUID() };
  const pending = call("open", old);
  await started.promise;
  const next = await open(ref, "other");
  wait.resolve();
  assert.ok((await pending).error);
  assert.ok((await call("reply", old, reply())).error);
  assert.deepEqual(await call("reply", next.selection, reply()), {});
  assert.deepEqual(commands.map((c) => c.payload.threadId), ["other"]);
});

test("close and reopen use the host receipt and stream, and archived or changed routes block replies", async (t) => {
  const { connect, fedora, open, call, commands, deliveries } = setup(t);
  const { selection } = await open(await connect(fedora));
  const row = () => deliveries.at(-1).catalog.chats.find((c) => c.id === selection.chatId);
  assert.deepEqual(await call("setClosed", selection, true), {});
  assert.equal(row().closed, true);
  assert.ok((await call("reply", selection, reply())).error);
  assert.deepEqual(await call("setClosed", selection, false), {});
  assert.equal(row().closed, false);
  assert.equal(commands[1].payload.reason, "user");
  const { thread } = fedora.histories.get("chat-1");
  const socket = [...fedora.sockets].find((s) => s.stream === "shell");
  socket.chunk({ kind: "snapshot", resolvedRepositoryIdentityRoots: ["/work/notes"],
    snapshot: { ...fedora.shell, threads: [] } });
  thread.modelSelection = { instanceId: "syl", model: "main" };
  thread.providerInstanceId = "syl";
  fedora.emit(thread);
  assert.equal(row().readOnly, true);
  assert.ok((await call("reply", selection, reply())).error);
  fedora.emit(thread, true);
  assert.equal(row(), undefined);
  assert.ok((await call("reply", selection, reply())).error);
  assert.equal(commands.length, 2);
});

test("a new projectless chat always uses the chosen host, including explicit Pi, and commits once", async (t) => {
  const { connect, fedora, mac, pi, call, commands, open } = setup(t);
  for (const host of [fedora, mac, pi]) {
    const ref = { ...await connect(host), chatId: null };
    const input = launch();
    const result = await call("launch", ref, input);
    assert.equal(result.chatId, input.threadId);
    assert.equal(result.catalog.chats.find((row) => row.id === result.chatId).projectId, null);
    assert.deepEqual(commands.slice(-2).map((c) => [c.machine, c.tag]), [
      [host.id, "projects.ensureScratch"], [host.id, "orchestration.launchThread"],
    ]);
    const { payload } = commands.at(-1);
    assert.equal(payload.projectId, "scratch");
    assert.equal(payload.modelSelection.instanceId, "codex");
    assert.equal(payload.runtimeMode, "approval-required");
    const { view, selection } = await open(ref, result.chatId);
    assert.deepEqual(view.messages.map((m) => m.text), [input.text]);
    assert.deepEqual(await call("reply", selection, reply()), {});
    assert.equal(commands.at(-1).payload.threadId, input.threadId);
    assert.equal(commands.at(-1).machine, host.id);
  }
  assert.equal(commands.length, 9);
});

test("the selected project must still exist at its original path and support the chosen model", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const ref = { ...await connect(fedora), chatId: null };
  const input = { ...launch(), projectId: "work", workspaceRoot: "/work/notes", model: "mini" };
  for (const bad of [{ workspaceRoot: "/bad" }, { instanceId: "syl" }, { projectId: "missing" }])
    assert.ok((await call("launch", ref, { ...input, ...bad })).error);
  assert.equal(commands.length, 0);
  const result = await call("launch", ref, input);
  assert.equal(result.chatId, input.threadId);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].payload.projectId, "work");
  assert.equal(commands[0].payload.modelSelection.model, "mini");
});

test("a lost launch receipt reconciles the existing first turn without sending it again", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const original = { ...await connect(fedora), chatId: null };
  const input = launch();
  fedora.loseReceipt = true;
  const pending = await call("launch", original, input);
  assert.equal(pending.uncertain, true);
  fedora.loseReceipt = false;
  const retry = { ...await connect(fedora), chatId: null };
  assert.equal(commands.length, 2);
  assert.equal((await call("launch", retry, input)).chatId, input.threadId);
  assert.equal(commands.filter((c) => c.tag === "orchestration.launchThread").length, 1);
  const changed = await call("launch", retry, { ...input, text: "Other text" });
  assert.ok(changed.error);
  assert.equal(commands.filter((c) => c.tag === "orchestration.launchThread").length, 1);
});

test("a new scratch root is verified after provisioning, with no fallback on a mismatch", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const scratch = fedora.shell.projects.pop();
  const ref = { ...await connect(fedora), chatId: null };
  const input = { ...launch(), scratchId: null };
  fedora.intercept = ({ tag, exit }) => {
    if (tag !== "projects.ensureScratch") return;
    exit({ projectId: "work" });
    return true;
  };
  assert.ok((await call("launch", ref, input)).error);
  assert.equal(commands.length, 1);
  fedora.intercept = null;
  fedora.shell.projects.push(scratch);
  fedora.shell.snapshotSequence++;
  assert.equal((await call("launch", ref, input)).chatId, input.threadId);
  assert.equal(commands.at(-1).payload.projectId, "scratch");
});

test("a workspace move under the same scratch ID cannot redirect a first message", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const ref = { ...await connect(fedora), chatId: null };
  const input = launch();
  fedora.config.scratchWorkspaceRoot = fedora.shell.projects.at(-1).workspaceRoot = "/another/scratch";
  fedora.shell.snapshotSequence++;
  const result = await call("launch", ref, input);
  assert.ok(!commands.some((c) => c.tag === "orchestration.launchThread"), "launched in a replacement workspace");
  assert.ok(result.error);
  const next = { ...input, scratchRoot: "/another/scratch" };
  assert.equal((await call("launch", ref, next)).chatId, input.threadId);
});

test("a reader pins its verified model and rejects a changed bounded snapshot", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const ref = await connect(fedora);
  const thread = fedora.histories.get("chat-1").thread;
  thread.providerInstanceId = "syl";
  thread.modelSelection = { instanceId: "syl", model: "pi" };
  const stale = { ...ref, chatId: "chat-1", watchId: crypto.randomUUID() };
  assert.ok((await call("open", stale)).error);
  assert.ok((await call("reply", stale, reply())).error);
  assert.equal(commands.length, 0);
});

for (const [type, change] of [
  ["thread.metadata-updated", { worktreePath: "/worktrees/replacement" }],
  ["thread.runtime-mode-updated", { runtimeMode: "full-access" }],
  ["thread.interaction-mode-updated", { interactionMode: "plan" }],
  ["thread.model-selection-updated", { modelSelection: { instanceId: "codex", model: "mini" } }],
  ["thread.provider-switched", { providerInstanceId: "syl", modelSelection: { instanceId: "syl", model: "pi" } }],
]) test(type + " invalidates a reader even before the sidebar catches up", async (t) => {
  const { connect, open, fedora, call, deliveries, commands } = setup(t);
  const { selection } = await open(await connect(fedora));
  const { thread } = fedora.histories.get(selection.chatId);
  const reader = [...fedora.sockets].find((s) => s.stream === "thread");
  reader.chunk({ kind: "event", sequence: fedora.shell.snapshotSequence + 1,
    event: { type, threadId: thread.id, payload: { ...thread, ...change } } });
  const result = await call("reply", selection, reply());
  assert.equal(commands.length, 0, "sent after the host changed routing or permissions");
  assert.ok(result.error);
  assert.equal(deliveries.at(-1).watchId, selection.watchId);
  assert.ok(deliveries.at(-1).error);
});

test("a changed worktree in the bounded snapshot cannot open with the old destination", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const { thread } = fedora.histories.get("chat-1");
  thread.worktreePath = "/worktrees/original";
  const ref = await connect(fedora);
  thread.worktreePath = "/worktrees/replacement";
  const stale = { ...ref, chatId: thread.id, watchId: crypto.randomUUID() };
  assert.ok((await call("open", stale)).error, "opened a different worktree");
  assert.equal(commands.length, 0);
});

for (const [before, after] of [
  ["/worktrees/original", "/worktrees/replacement"], [null, "/worktrees/new"], ["/worktrees/old", null],
]) test("a reply cannot move from " + before + " to " + after + " without reselection", async (t) => {
  const { connect, fedora, open, call, commands } = setup(t);
  const { thread } = fedora.histories.get("chat-1");
  thread.worktreePath = before;
  const ref = await connect(fedora);
  const { selection } = await open(ref);
  thread.worktreePath = after;
  fedora.emit(thread);
  const result = await call("reply", selection, reply());
  assert.equal(commands.length, 0, "sent to the replacement worktree");
  assert.ok(result.error);
  const next = await open(ref);
  const staleDraft = { ...next.selection, destination: selection.destination };
  assert.ok((await call("reply", staleDraft, reply())).error, "sent a previous draft on a new reader");
  assert.equal(commands.length, 0);
  assert.deepEqual(await call("reply", next.selection, reply()), {});
  assert.equal(commands.length, 1);
});

for (const families of [true, false]) test(
  "before either update arrives, verify the latest " + (families ? "thread family" : "legacy shell"),
  async (t) => {
    const { fedora, connect, open, call, commands, calls, deliveries } = setup(t);
    if (!families) delete fedora.config.shellThreadFamilies;
    const { thread } = fedora.histories.get("chat-1");
    const { selection } = await open(await connect(fedora));
    for (const patch of [{ worktreePath: "/unseen" }, { runtimeMode: "full-access" }, { settledOverride: "settled" }]) {
      const original = { ...thread };
      Object.assign(thread, patch);
      fedora.shell.snapshotSequence++;
      const result = await call("reply", selection, reply());
      assert.equal(commands.length, 0, "sent ahead of a delayed change");
      assert.ok(result.error);
      const listing = deliveries.at(-1)?.catalog?.chats.find((row) => row.id === thread.id);
      assert.ok(listing, "refresh the stale sidebar for reselection");
      assert.equal(listing.worktreePath, thread.worktreePath);
      assert.equal(listing.runtimeMode, thread.runtimeMode);
      assert.equal(listing.closed, thread.settledOverride === "settled");
      Object.assign(thread, original);
      fedora.emit(thread);
    }
    const reads = calls.length;
    assert.deepEqual(await call("reply", selection, reply()), {});
    assert.equal(commands.length, 1);
    assert.ok(calls.slice(reads).every((c) => c.path === (families ? "/api/projects" : "/api/orchestration/shell")));
  },
);

test("a reply rechecks reader and sidebar changes during the last host read", async (t) => {
  const { connect, open, fedora, call, commands } = setup(t);
  const ref = await connect(fedora);
  for (const change of ["move", "leave"]) {
    const { selection } = await open(ref);
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    fedora.delayProjects = () => { started.resolve(); return resume.promise; };
    const pending = call("reply", selection, reply());
    await started.promise;
    if (change === "move") {
      const { thread } = fedora.histories.get("chat-1");
      thread.worktreePath = "/new/during-read";
      fedora.emit(thread);
    } else await call("leave", selection);
    resume.resolve();
    assert.ok((await pending).error);
    assert.equal(commands.length, 0);
  }
});

test("a project move ahead of its sidebar event blocks launch into the replacement folder", async (t) => {
  const { connect, fedora, call, commands } = setup(t);
  const ref = { ...await connect(fedora), chatId: null };
  const input = { ...launch(), projectId: "work", workspaceRoot: "/work/notes" };
  fedora.shell.projects[0].workspaceRoot = "/different";
  fedora.shell.snapshotSequence++;
  const result = await call("launch", ref, input);
  assert.equal(commands.length, 0, "launched in the changed folder");
  assert.ok(result.error);
  assert.equal((await call("launch", ref, { ...input, workspaceRoot: "/different" })).chatId, input.threadId);
});

for (const delivered of [true, false]) test(
  "a reply checks the project root with a " + (delivered ? "delivered" : "delayed") + " move event",
  async (t) => {
    const { connect, open, fedora, call, commands } = setup(t);
    const ref = await connect(fedora);
    const { selection } = await open(ref);
    const project = fedora.shell.projects[0];
    project.workspaceRoot = "/different";
    const sequence = ++fedora.shell.snapshotSequence;
    const shell = [...fedora.sockets].find((s) => s.stream === "shell");
    const move = { kind: "project.updated", sequence, project };
    if (delivered) shell.chunk(move);
    const result = await call("reply", selection, reply());
    assert.equal(commands.length, 0, "sent to a different project folder under the original ID");
    assert.ok(result.error);
    if (!delivered) shell.chunk(move);
    const reopened = await open(ref);
    assert.deepEqual(await call("reply", reopened.selection, reply()), {});
    assert.equal(commands.length, 1);
  },
);

for (const status of [401, 403]) test("an HTTP " + status + " retires only the denied host", async (t) => {
  const { connect, open, fedora, mac, call, commands, deliveries, calls } = setup(t);
  const ref = await connect(fedora);
  const other = await open(await connect(mac));
  fedora.denyRead = status;
  const failed = await call("open", { ...ref, watchId: crypto.randomUUID(), chatId: "chat-1" });
  assert.ok(failed.error);
  assert.equal(fedora.sockets.size, 0, "denied host incorrectly remained live");
  assert.ok(deliveries.some((e) => e.connectionId === ref.connectionId && e.error && !e.watchId));
  assert.equal(calls.filter((c) => c.path.endsWith("pair-machine")).length, 2);
  await open(await connect(fedora));
  assert.equal(calls.filter((c) => c.path.endsWith("pair-machine")).length, 3);
  assert.equal(commands.length, 0);
  assert.deepEqual(await call("reply", other.selection, reply()), {});
});

test("denied access before dispatch never sends, and denial after confirmation never undoes the receipt", async (t) => {
  const { connect, open, fedora, call, commands } = setup(t);
  const ref = await connect(fedora);
  const { selection } = await open(ref);
  fedora.denyProjects = true;
  assert.ok((await call("reply", selection, reply())).error);
  assert.equal(fedora.sockets.size, 0);
  assert.equal(commands.length, 0);
  fedora.denyProjects = false;
  const next = { ...await connect(fedora), chatId: null };
  const input = launch();
  fedora.delayListing = 403;
  const result = await call("launch", next, input);
  assert.equal(result.chatId, input.threadId);
  assert.equal(fedora.histories.get(input.threadId).messages.length, 1);
  assert.equal(fedora.sockets.size, 0, "a denied refresh must retire the host after a successful launch");
});
