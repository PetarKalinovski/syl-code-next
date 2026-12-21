import assert from "node:assert/strict";
import test from "node:test";
import { remoteFixture } from "../desktop/remote-fixture.mjs";
import { phoneDrafts } from "../src/phone-drafts.mjs";
import { phonePairing } from "../src/phone-pairing.mjs";
import { remoteHost } from "../src/remote-host.mjs";

function local() {
  const entries = new Map([["offline-home", "untouched"]]);
  const warnings = [];
  const storage = {
    getItem: (name) => entries.get(name) ?? null,
    setItem: (name, value) => entries.set(name, value),
    removeItem: (name) => entries.delete(name),
  };
  const open = () => phoneDrafts(storage, (message) => warnings.push(message));
  return { entries, warnings, storage, open };
}

test("recovery is opt-in, preserves destination and retry IDs, and drops only confirmed drafts", () => {
  const { open, entries } = local();
  let drafts = open();
  const original = {
    text: "unsent", environment: "fedora-host", access: "secret",
    destination: {
      projectId: "notes", workspaceRoot: "/notes", instanceId: "codex", model: "mini",
      id: "same", runtimeMode: "approval-required", interactionMode: "default", worktreePath: null,
      title: "secret", settings: { password: "secret" },
    },
    attempt: { id: "same-message", text: "unsent", token: "secret" },
  };
  drafts.save("fedora-1", "same", original);
  assert.equal(open().size, 0);
  assert.equal(entries.size, 1);
  assert.ok(drafts.enable());
  drafts.save("pi", "same", { text: "other host" });
  drafts.save("fedora-1", null, {
    text: "new", environment: "fedora-host", destination: {
      projectId: null, scratchRoot: "/scratch", scratchId: "scratch", model: "mini", instanceId: "codex",
    }, attempt: { threadId: "thread", commandId: "command", messageId: "message" },
  });
  drafts = open();
  assert.equal(drafts.size, 3);
  assert.equal(drafts.get("fedora-1", null).attempt.commandId, "command");
  assert.equal(drafts.get("fedora-1", null).destination.scratchId, "scratch");
  assert.deepEqual(drafts.get("fedora-1", "same").attempt, { id: "same-message", text: "unsent" });
  assert.equal(drafts.get("fedora-1", "same").destination.workspaceRoot, "/notes");
  assert.doesNotMatch(JSON.stringify([...entries]), /secret/);
  drafts.save("fedora-1", "same", { text: "" });
  assert.equal(open().get("fedora-1", "same"), undefined);
  assert.equal(open().get("pi", "same").text, "other host");
  assert.ok(drafts.erase());
  assert.deepEqual([...entries], [["offline-home", "untouched"]]);
  assert.equal(open().enabled, false);
});

test("a voluntary phone update needs a current copy and no files or pending delivery", () => {
  const { storage, open } = local();
  const drafts = open();
  assert.equal(drafts.reloadWarning, "");
  drafts.save("pi", "one", { text: "first" });
  assert.match(drafts.reloadWarning, /Enable recovery/);
  drafts.enable();
  assert.equal(drafts.reloadWarning, "");
  drafts.save("pi", "one", { text: "first", files: [{}] });
  assert.match(drafts.reloadWarning, /remove attachments/);
  drafts.save("pi", "one", { text: "first", attempt: { id: "pending" } });
  assert.match(drafts.reloadWarning, /pending delivery/);
  drafts.save("pi", "one", { text: "first" });
  const other = open();
  storage.setItem = () => { throw new Error("full"); };
  drafts.save("pi", "one", { text: "second" });
  assert.match(drafts.reloadWarning, /verify your latest drafts/);
  other.erase();
  assert.match(drafts.reloadWarning, /another tab/);
});

test("stale tabs cannot resurrect deleted text or erase a newer draft", () => {
  const { open, warnings } = local();
  const first = open();
  first.enable();
  const other = open();
  first.save("pi", "one", { text: "newer" });
  assert.equal(other.erase(), false);
  assert.equal(open().get("pi", "one").text, "newer");
  const stale = open();
  assert.ok(first.erase());
  stale.save("pi", "two", { text: "never save" });
  assert.match(warnings.at(-1), /another tab/);
  assert.equal(open().size, 0);
});

test("failed storage does not lose the open draft or report successful deletion", () => {
  const { open, storage, warnings } = local();
  const drafts = open();
  drafts.enable();
  const fail = () => { throw new Error("private browser exception"); };
  storage.setItem = storage.removeItem = fail;
  assert.equal(drafts.save("pi", "one", { text: "keep" }), false);
  assert.equal(drafts.erase(), false);
  assert.equal(drafts.get("pi", "one").text, "keep");
  assert.match(warnings.at(-1), /previous draft/);
  assert.doesNotMatch(warnings.join(" "), /private browser/);
});

function command(host) {
  const p = host.histories.get("chat-1");
  p.thread.pendingRuntimeRequest = { id: "request", kind: "command", input: "private" };
  p.runtimeRequests = [{
    id: "request", kind: "command", status: "pending", nodeId: "node", providerTurnId: "turn",
    responseCapability: { type: "live", providerSessionId: "live" }, resolvedAt: null,
  }];
  p.providerSessions = [{
    id: "live", driver: "codex", status: "running", cwd: "/work/notes", providerInstanceId: "codex",
    capabilities: { approvals: { supportsCommandApproval: true } }, token: "private",
  }];
  p.providerThreads = [{
    id: "notes-thread", appThreadId: "chat-1", driver: "codex", providerInstanceId: "codex",
    providerSessionId: "live", status: "active",
  }];
  p.providerTurns = [{
    id: "turn", providerThreadId: "notes-thread", nodeId: "root", status: "running", completedAt: null,
  }];
  p.turnItems = [{
    providerThreadId: "notes-thread",
    id: "item", type: "approval_request", requestKind: "command", requestId: "request",
    threadId: "chat-1", nodeId: "node", providerTurnId: "turn", status: "waiting",
    prompt: "node --test", reason: "Check the changes", nativeItemRef: "private",
  }];
  return p;
}

async function setup(t) {
  const f = remoteFixture();
  const pairing = phonePairing("https://" + f.hostname + ":8894", f.request, "Syl Code Next");
  const connection = new AbortController(), reader = new AbortController();
  const { signal } = reader;
  t.after(() => {
    connection.abort();
    assert.deepEqual(f.errors, []);
  });
  async function connect(host) {
    const projection = command(host);
    const session = await pairing.connect(host.machine, connection.signal);
    const live = await remoteHost(session, {
      signal: connection.signal, onCatalog() {}, onClose: (error) => assert.fail(error),
    }, f.Socket);
    const route = live.route("chat-1");
    const review = await live.reviewCommand(route, signal);
    return { live, route, review, projection };
  }
  const source = await connect(f.fedora);
  return { ...f, ...source, reader, signal, connect };
}

test("a command is scoped to the reviewed host, request and advertised one-time decisions", async (t) => {
  const { fedora, mac, live, route, review, commands, signal, connect } = await setup(t);
  assert.deepEqual(route.pending, { id: "request", kind: "command" });
  assert.doesNotMatch(JSON.stringify([live.catalog, review]), /private/);
  assert.deepEqual(review.choices.map((option) => option.decision), ["decline", "accept"]);
  const other = await connect(mac);
  await assert.rejects(other.live.respond(other.route, review, "accept", signal));
  await assert.rejects(live.respond(route, review, "acceptForSession", signal));
  await assert.rejects(live.respond(route, review, "acceptAlways", signal));
  assert.deepEqual(commands, []);
  fedora.intercept = ({ payload, exit }) => {
    const p = fedora.histories.get(payload.threadId);
    p.thread.pendingRuntimeRequest = null;
    fedora.emit(p.thread);
    exit({ sequence: fedora.shell.snapshotSequence });
    return true;
  };
  await live.respond(route, review, "decline", signal);
  assert.equal(commands.length, 1);
  const [{ machine, payload }] = commands;
  assert.equal(machine, fedora.id);
  assert.deepEqual(payload, {
    type: "runtime-request.respond", commandId: payload.commandId, requestId: "request",
    threadId: "chat-1", decision: "decline",
  });
  await assert.rejects(live.respond(route, review, "accept", signal));
  assert.equal(commands.length, 1);
});

for (const [driver, prompt] of [
  ["claudeAgent", "WebFetch: Check the latest version"],
  ["codex", "cwd /work/notes\nnetwork https example.org"],
  ["codex", " \nnetwork https example.org"],
  ["codex", "deny /work/notes/private\nnetwork"],
]) {
  test("the phone defers " + driver + " requests without an identifiable command to the host: " + prompt.trim().split("\n")[0], async (t) => {
    const { live, route, signal, projection, commands } = await setup(t);
    projection.providerSessions[0].driver = driver;
    projection.turnItems[0].prompt = prompt;
    await assert.rejects(live.reviewCommand(route, signal), /on its computer/);
    assert.deepEqual(commands, []);
  });
}

test("a fresh review refuses withdrawn, ambiguous, unsupported or changed command requests", async (t) => {
  const { fedora, live, route, review, commands, signal } = await setup(t);
  for (const change of [
    (p) => { p.thread.pendingRuntimeRequest = null; },
    (p) => { p.thread.pendingRuntimeRequest.kind = "file-read"; },
    (p) => { p.runtimeRequests[0].status = "resolved"; },
    (p) => { p.runtimeRequests[0].responseCapability.type = "message"; },
    (p) => { p.runtimeRequests.push(p.runtimeRequests[0]); },
    (p) => { p.providerSessions[0].providerInstanceId = "syl"; },
    (p) => { p.providerThreads[0].providerSessionId = "other"; },
    (p) => { p.providerThreads[0].driver = "claudeAgent"; },
    (p) => { p.providerThreads[0].providerInstanceId = "other"; },
    (p) => { p.providerThreads[0].appThreadId = "other"; },
    (p) => { p.providerThreads[0].status = "archived"; },
    (p) => { p.providerThreads.push(p.providerThreads[0]); },
    (p) => { p.providerTurns[0].providerThreadId = "other"; },
    (p) => { p.providerTurns[0].completedAt = "2026-12-17T16:00:00Z"; },
    (p) => { p.providerTurns[0].status = "interrupted"; },
    (p) => { p.providerTurns.push(p.providerTurns[0]); },
    (p) => { p.providerTurns = []; },
    (p) => { p.turnItems[0].providerTurnId = p.runtimeRequests[0].providerTurnId = null; },
    (p) => { p.providerSessions[0].capabilities.approvals.supportsCommandApproval = false; },
    (p) => { p.turnItems[0].threadId = "other"; },
    (p) => { p.turnItems[0].requestKind = "file-change"; },
    (p) => { p.turnItems[0].prompt = "different"; },
    (p) => { p.turnItems[0].prompt = "misleading\u202e"; },
    (p) => { p.turnItems[0].options = [{ decision: "acceptAlways", label: "Always" }]; },
    (p) => { p.turnItems.push(p.turnItems[0]); },
  ]) {
    change(command(fedora));
    fedora.emit(fedora.histories.get("chat-1").thread);
    await assert.rejects(live.respond(route, review, "accept", signal), String(change));
  }
  assert.deepEqual(commands, []);
});

test("a shared Codex session verifies the chat folder independently of its first project and command", async (t) => {
  const { live, route, signal, projection: p } = await setup(t);
  p.providerSessions[0].cwd = "/work/garden";
  p.providerThreads.unshift({ ...p.providerThreads[0], id: "garden-thread", appThreadId: "chat-2" });
  p.turnItems[0].prompt = "pwd\ncwd /work/notes/test";
  const review = await live.reviewCommand(route, signal);
  assert.equal(review.folder, "/work/notes");
  assert.equal(review.prompt, "pwd\ncwd /work/notes/test");
  assert.doesNotMatch(JSON.stringify(review), /garden/);
});

test("a first review needs a unique active binding for this chat, turn and session", async (t) => {
  const { live, route, signal, fedora, commands } = await setup(t);
  for (const change of [
    (p) => { p.providerThreads[0].appThreadId = "different"; },
    (p) => { p.providerThreads[0].providerSessionId = "different"; },
    (p) => { p.providerTurns[0].providerThreadId = "different"; },
    (p) => { p.providerTurns[0].id = "different"; },
    (p) => { p.providerTurns[0].status = "completed"; },
    (p) => { p.providerThreads = []; },
  ]) {
    change(command(fedora));
    await assert.rejects(live.reviewCommand(route, signal), /on its computer/);
  }
  assert.deepEqual(commands, []);
});

test("changing a shared session's chat binding or turn between reviews never dispatches", async (t) => {
  const { live, route, signal, review, fedora, commands } = await setup(t);
  for (const change of [
    (p) => { p.providerThreads[0].appThreadId = "another-chat"; },
    (p) => {
      // Even a consistent replacement in the same app chat needs a new decision.
      p.providerThreads[0].id = p.providerTurns[0].providerThreadId = p.turnItems[0].providerThreadId = "other";
    },
    (p) => {
      p.providerTurns[0].id = p.turnItems[0].providerTurnId = p.runtimeRequests[0].providerTurnId = "other";
    },
  ]) {
    change(command(fedora));
    await assert.rejects(live.respond(route, review, "accept", signal), String(change));
    assert.deepEqual(commands, []);
  }
});

test("leaving a chat during the approval preflight cancels the dispatch", async (t) => {
  const { fedora, live, route, review, commands, signal, reader } = await setup(t);
  fedora.delayRead = () => reader.abort();
  await assert.rejects(live.respond(route, review, "accept", signal));
  assert.deepEqual(commands, []);
});

test("a receipt without a changed pending request cannot confirm an approval", async (t) => {
  const { fedora, live, route, review, commands, signal } = await setup(t);
  fedora.intercept = ({ exit }) => {
    exit({ sequence: 100 });
    return true;
  };
  await assert.rejects(live.respond(route, review, "accept", signal));
  assert.equal(commands.length, 1);
});
