import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { chatToHost } from "../src/hosted-chat.mjs";
import { remoteCatalog } from "../src/remote-catalog.mjs";
import { includesChat, observeRemote, pinnedFirst } from "../src/sidebar.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";

test("sidebar choices survive restart without changing the original chat, history or shared title", (t) => {
  const profile = mkdtempSync(join(tmpdir(), "syl-sidebar-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const store = createWorkspaceStore(profile);
  const chat = { id: "chat-1", machineId: "local", project: null, title: "Original",
    history: [{ role: "user", text: "Original" }] };
  const row = { chat, draft: "Keep", settled: false, sidebar: { alias: "Local only", pinned: true, unread: true } };
  const data = { version: 1, projects: [], grants: [], selected: chat.id, quiet: true, rows: [row] };
  store.save(data);
  const restored = createWorkspaceStore(profile).load();
  assert.deepEqual(restored, data);
  const shared = chatToHost(restored, chat.id);
  assert.equal(shared.title, chat.title);
  assert.doesNotMatch(JSON.stringify(shared), /Local only|pinned|unread|quiet/);
  for (const sidebar of [
    null, { alias: "  " }, { alias: "x\ny" }, { alias: "\u202Etest" }, { alias: "a".repeat(101) },
    { unread: "yes" }, { pinned: 1 }, { machineId: "pi" }, { approved: true },
  ]) assert.throws(() => store.save({ ...data, rows: [{ ...row, sidebar }] }), /invalid/);
  assert.throws(() => store.save({ ...data, quiet: "yes" }), /invalid/);
  assert.deepEqual(store.load(), data);
});

test("pinning is stable within a group and filters distinguish working from blocked", () => {
  const all = [{}, { pinned: true }, { unread: true }, { pinned: true, unread: true }];
  assert.deepEqual(pinnedFirst(all, (row) => row), [all[1], all[3], all[0], all[2]]);
  assert.deepEqual(all.filter((row) => includesChat("unread", row)), [all[2], all[3]]);
  assert.deepEqual(all.filter((row) => includesChat("pinned", row)), [all[1], all[3]]);
  for (const activity of ["approval", "running"]) {
    assert.ok(includesChat(activity, null, activity));
    assert.equal(includesChat(activity, null, null), false);
  }
  assert.equal(includesChat("running", {}, "approval"), false);
  assert.equal(includesChat("approval", {}, "running"), false);
  assert.equal(includesChat("approval", {}, "waiting"), false);
  assert.equal(includesChat("running", {}, "waiting"), false);
  assert.ok(includesChat("waiting", {}, "waiting"));
  assert.ok(includesChat("waiting", {}, "approval"));
  assert.equal(includesChat("waiting", {}, "running"), false);
  assert.equal(includesChat("waiting", {}, null), false);
});

test("live metadata carries activity and message identity without previews or command text", () => {
  const session = { machineId: "fedora-1", environmentId: "test" };
  const config = { environment: { ...session, orchestrationProtocolVersion: 2, platform: { os: "linux" } },
    providers: [], settings: { providerInstances: {}, projectSettingsOverrides: {} } };
  const thread = {
    id: "chat-1", title: "Project", projectId: "work", providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "test" }, updatedAt: "2026-12-17T00:00:00Z",
    settledOverride: "settled", archivedAt: null, deletedAt: null, worktreePath: null,
    latestVisibleMessage: { role: "assistant", id: "m1", text: "private draft" }, status: "running",
  };
  const get = () => remoteCatalog(session, { schemaVersion: 1, snapshotSequence: 1, archivedThreads: [],
    projects: [{ id: "work", title: "Work", workspaceRoot: "/work" }], threads: [thread] }, config).chats[0];
  const state = {};
  const receive = () => {
    const item = get();
    assert.doesNotMatch(JSON.stringify(item), /private/);
    observeRemote(state, item, false);
    return item;
  };
  assert.equal(receive().activity, "running");
  thread.activityRunStatus = "waiting";
  assert.equal(receive().activity, "waiting");
  delete thread.activityRunStatus;
  thread.status = "waiting";
  assert.equal(receive().activity, "waiting");
  thread.title = "Only the title changed";
  thread.status = "idle";
  assert.equal(receive().activity, undefined);
  assert.ok(!state.unread && !state.surfaced);
  thread.latestVisibleMessage.id = "m2";
  assert.equal(receive().messageId, "m2");
  assert.ok(state.surfaced && state.unread);
  delete state.unread;
  delete state.surfaced;
  receive();
  assert.ok(!state.unread && !state.surfaced);
  thread.activityRunStatus = "waiting";
  thread.pendingRuntimeRequest = { id: "pending", kind: "command", command: "private command" };
  assert.equal(receive().activity, "approval");
  assert.ok(state.surfaced && state.unread);
  delete state.unread;
  delete state.surfaced;
  receive();
  assert.ok(!state.unread && !state.surfaced);
  thread.pendingRuntimeRequest.id = "next-request";
  receive();
  assert.ok(state.surfaced && state.unread, "A new request can replace the old one without an idle update");
  thread.settledOverride = "active";
  receive();
  assert.ok(!state.surfaced);
});

test("a delayed message already seen here cannot undo Mark read or Hide here", () => {
  const state = {};
  const receive = (messageId) => observeRemote(state, { closed: true, messageId }, false);
  receive("original");
  receive("first");
  receive("second");
  assert.ok(state.unread && state.surfaced);
  delete state.unread;
  delete state.surfaced;
  receive("first");
  receive("second");
  assert.ok(!state.unread && !state.surfaced);
  const other = {};
  observeRemote(other, { closed: true, messageId: "original" }, false);
  observeRemote(other, { closed: true, messageId: "first" }, false);
  assert.ok(other.unread && other.surfaced, "Message IDs are local to each source and chat");
  receive("third");
  assert.ok(state.unread && state.surfaced);
});

test("quiet local approvals need an explicit review for this turn and still require native consent", async () => {
  const handlers = {};
  const contents = new EventEmitter();
  contents.send = (name, event) => contents.emit(name, event);
  const event = {};
  const approvals = [];
  attachAgents({
    contents, trusted: (sender) => event === sender, quiet: () => true,
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } },
    verifyGrant: async () => ({ path: "/test", inode: "2", device: "1" }),
    accounts: { resolve: async () => null },
    approve(info, signal, text) { approvals.push(text); return false; },
  });
  const id = "chat-1";
  const ask = async (turnId) => {
    const waiting = once(contents, "syl:progress");
    const result = handlers["syl:agent"](event, {
      id, turnId, machineId: "local", project: { path: "/test", root: "/test" },
      provider: "Codex", editable: true, text: "Edit", history: [],
    });
    assert.deepEqual(await waiting, [{ id, turnId, action: "Waiting for approval", deferred: true }]);
    return { result };
  };
  const stale = randomUUID();
  const first = await ask(stale);
  assert.equal(handlers["syl:stop"](event, id, stale), true);
  assert.equal((await first.result).stopped, true);
  const current = randomUUID();
  const second = await ask(current);
  const review = handlers["syl:review-turn"];
  assert.equal(review({}, id, current), false);
  assert.equal(review(event, id, stale), false);
  assert.equal(review(event, "chat-2", current), false);
  assert.deepEqual(approvals, []);
  assert.equal(review(event, id, current), true);
  assert.equal(review(event, id, current), false);
  assert.equal((await second.result).declined, true);
  assert.deepEqual(approvals, ["Edit"]);
});
