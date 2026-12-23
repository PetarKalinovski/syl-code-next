import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { legacyFixture } from "../desktop/legacy-fixture.mjs";
import { attachLegacyImport } from "../desktop/legacy-ipc.mjs";
import { localCopies, newRecords, readLegacyCopy } from "../src/legacy-import.mjs";
import { createSession } from "../src/session.mjs";
import { TurnQueue } from "../src/turn-queue.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";

function start(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "legacy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = join(root, "next");
  const path = join(root, "copy #? 100%.sqlite");
  fs.mkdirSync(profile);
  legacyFixture(path);
  const store = createWorkspaceStore(profile);
  const project = { path: "/private/path", root: "/private/path" };
  const original = {
    version: 1,
    selected: "chat-1",
    projects: [project],
    grants: [{ ...project, inode: "1", device: "2" }],
    rows: [{
      chat: {
        machineId: "local", id: "chat-1", project: project.path, title: "Map the shoreline",
        history: [{ role: "user", text: "Original local message" }],
      },
      settled: false, draft: "Unsent text", queue: ["Later"],
    }],
  };
  store.save(original);
  const contents = new EventEmitter();
  const event = { sender: contents };
  let invoke;
  const dialog = { showOpenDialog: async () => ({ filePaths: [path] }) };
  attachLegacyImport({
    win: {}, contents, profile, load: store.load, dialog, trusted: (e) => e === event,
    ipcMain: { handle(name, handler) { assert.equal(name, "syl:legacy"); invoke = handler; } },
  });
  return { root, profile, path, store, original, contents, dialog,
    request: (action, token = "ticket", from = event, index) => invoke(from, action, token, index) };
}

function update(path, sql) {
  const db = new DatabaseSync(path);
  try { db.exec(sql); } finally { db.close(); }
}

function merged(saved, { rows, projects }) {
  return {
    ...saved, rows: [...saved.rows, ...rows], legacyProjects: [...(saved.legacyProjects ?? []), ...projects],
  };
}

test("a copied WAL-format v2 database stays byte-identical, without creating a journal or sidecars", async (t) => {
  const { root, path } = start(t);
  fs.chmodSync(path, 0o400);
  const before = fs.readFileSync(path);
  const files = fs.readdirSync(root);
  const stamp = fs.statSync(path, { bigint: true }).ctimeNs;
  const reading = readLegacyCopy(path);
  assert.deepEqual(fs.readdirSync(root), files);
  const result = await reading;
  assert.deepEqual(fs.readFileSync(path), before);
  assert.equal(fs.statSync(path, { bigint: true }).ctimeNs, stamp);
  assert.deepEqual(fs.readdirSync(root), files);
  assert.deepEqual(result.projects.map((p) => p.name), ["Field notes", "No project", "Unstarted work"]);
  const [parent, child, archived, empty] = result.chats;
  assert.deepEqual(result.chats.map((c) => c.settled), [false, true, true, false]);
  assert.deepEqual(parent.history, [
    { role: "user", text: "Which trail follows the coast?" },
    { role: "assistant", text: "Start at the headland." },
  ]);
  assert.equal(child.legacy.parent, parent.legacy.key);
  assert.equal(archived.legacy.parent, parent.legacy.key);
  assert.deepEqual(empty.history, []);
  assert.equal(result.skipped, 6);
  assert.equal(result.attachments, 2);
  assert.doesNotMatch(JSON.stringify(result), /private|deleted|full-access|syl-account|agentSession|instanceId/i);
});

test("rejects live homes, sidecars, links, the wrong schema, views and invalid payloads without leaking data", async (t) => {
  const { root, path } = start(t);
  const source = join(root, ".t3", "userdata", "statev2.sqlite");
  fs.mkdirSync(dirname(source), { recursive: true });
  fs.copyFileSync(path, source);
  await assert.rejects(readLegacyCopy(source), /separate copy/);
  const link = join(root, "link.sqlite");
  fs.symlinkSync(path, link);
  await assert.rejects(readLegacyCopy(link), /separate copy/);
  fs.unlinkSync(link);
  fs.linkSync(path, link);
  await assert.rejects(readLegacyCopy(link), /separate copy/);
  fs.unlinkSync(link);
  for (const file of [path + "-shm", path + "-wal", path + "-journal", join(root, "environment-id")]) {
    fs.writeFileSync(file, "private marker");
    await assert.rejects(readLegacyCopy(path), /separate copy/);
    assert.equal(fs.readFileSync(file, "utf8"), "private marker");
    fs.unlinkSync(file);
  }
  const bad = join(root, "bad.sqlite");
  fs.writeFileSync(bad, "private marker");
  await assert.rejects(readLegacyCopy(bad), /complete Syl Code/);
  update(path, `UPDATE orchestration_v2_projection_messages SET payload_json='{"private marker"}' WHERE message_id='m01'`);
  await assert.rejects(readLegacyCopy(path), (error) => {
    assert.doesNotMatch(error.message, /private|legacy-|marker/);
    return true;
  });
  update(path, `DROP TABLE orchestration_v2_projection_messages;
    CREATE VIEW orchestration_v2_projection_messages AS SELECT 'chat-1' thread_id, 'a' message_id,
      0 streaming, 0 created_at, 'user' role, '{"text":"private marker"}' payload_json`);
  await assert.rejects(readLegacyCopy(path), /complete Syl Code/);
});

test("a preview is read-only, bound to the trusted window, and superseded by cancel, navigation or another preview", async (t) => {
  const { profile, request, contents, dialog, store, original } = start(t);
  assert.match((await request("preview", "ticket", {})).error, /unavailable/);
  const { value } = await request("preview");
  assert.equal(value.chats.length, 4);
  assert.equal(value.projects.length, 3);
  assert.doesNotMatch(JSON.stringify(value.chats), /coast|private|key|session|selection|model/i);
  assert.deepEqual(fs.readdirSync(profile), ["workspace.json"]);
  const read = (index = 0) => request("sample", "ticket", undefined, index);
  assert.equal((await read()).value[0].text, "Which trail follows the coast?");
  assert.match((await read(-1)).error, /unavailable/);
  assert.match((await request("sample", "other", undefined, 0)).error, /unavailable/);
  assert.match((await request("prepare", "wrong")).error, /Preview/);
  assert.match((await request("prepare", "ticket", {})).error, /unavailable/);
  await request("cancel");
  assert.match((await read()).error, /unavailable/);
  assert.match((await request("prepare")).error, /Preview/);
  await request("preview");
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.match((await request("prepare")).error, /Preview/);
  await request("preview", "older");
  await request("preview");
  assert.match((await request("prepare", "older")).error, /Preview/);
  dialog.showOpenDialog = async () => ({ canceled: true });
  assert.deepEqual(await request("preview", "canceled"), {});
  assert.match((await request("prepare")).error, /Preview/);
  assert.deepEqual(fs.readdirSync(profile), ["workspace.json"]);
  assert.deepEqual(store.load(), original);
});

test("scheduled and system-created workflow prompts count as skipped and stay out of excerpts and imports", async (t) => {
  const { path, request } = start(t);
  update(path, `INSERT INTO orchestration_v2_projection_messages
    VALUES ('scheduled', 'chat-1', 'user', '2020-01-01', 0,
      '{"text":"private schedule","createdBy":"user","scheduledTaskId":"task-1"}')`);
  const { value } = await request("preview");
  assert.equal(value.skipped, 7);
  assert.equal(value.chats[0].messages, 2);
  const excerpt = (await request("sample", "ticket", undefined, 0)).value;
  assert.equal(excerpt.length, 2);
  assert.doesNotMatch(JSON.stringify(excerpt), /private schedule|private-workflow/);
  const { rows } = (await request("prepare")).value;
  assert.deepEqual(rows[0].chat.history, excerpt);
});

test("the scan limit includes messages omitted from the import", async (t) => {
  const { path, request } = start(t);
  update(path, `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<200001)
    INSERT INTO orchestration_v2_projection_messages
    SELECT 'extra-'||i, 'chat-1', 'system', '2026-02-01', 0, '{}' FROM ids`);
  assert.match((await request("preview")).error, /200,000 records/);
  assert.match((await request("prepare")).error, /Preview/);
});

test("cancel during a scan is silent but a changed database still reports an error", async (t) => {
  const { path, profile, request } = start(t);
  update(path, `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1024)
    INSERT INTO orchestration_v2_projection_messages
    SELECT 'extra-'||i, 'chat-1', 'user', '2026-02-01', 0, '{"text":"Extra message"}' FROM ids`);

  const reading = request("preview");
  // The resolved picker starts the scan in a microtask, before its first batch resumes.
  await setImmediate();
  await request("cancel");
  assert.deepEqual(await reading, {});
  assert.match((await request("prepare")).error, /Preview/);

  const changed = request("preview", "changed");
  await setImmediate();
  fs.renameSync(path, path + ".old");
  fs.copyFileSync(path + ".old", path);
  assert.match((await changed).error, /database changed/);
  assert.match((await request("prepare", "changed")).error, /Preview/);
  assert.deepEqual(fs.readdirSync(profile), ["workspace.json"]);
});

test("recovery precedes import, never overwrites an existing name, and restores the exact prior workspace", async (t) => {
  const { profile, original, request, path, store } = start(t);
  const existing = (await request("preview")).value.recovery;
  fs.writeFileSync(existing, "keep me");
  assert.match((await request("prepare")).error, /recovery/);
  assert.equal(fs.readFileSync(existing, "utf8"), "keep me");
  assert.deepEqual(store.load(), original);
  const { recovery } = (await request("preview")).value;
  assert.equal(dirname(recovery), profile);
  fs.unlinkSync(path);
  const { value } = await request("prepare");
  assert.match((await request("prepare")).error, /Preview/);
  assert.equal(fs.statSync(recovery).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(recovery)), original);
  assert.deepEqual(store.load(), original);
  const next = merged(original, value);
  store.save(next);
  assert.deepEqual(store.load(), next);
  assert.deepEqual(next.grants, original.grants);
  assert.deepEqual(next.projects, original.projects);
  assert.deepEqual(next.rows[0], original.rows[0]);
  assert.equal(next.selected, "chat-1");
  for (const { chat } of value.rows) {
    assert.equal(chat.machineId, "local");
    assert.equal(chat.project, null);
    assert.notEqual(chat.id, "chat-1");
    assert.equal(chat.legacy.importedMessages, chat.history.length);
    assert.deepEqual(Object.keys(chat).sort(), ["history", "id", "legacy", "machineId", "project", "title"]);
  }
  fs.copyFileSync(recovery, join(profile, "workspace.json"));
  assert.deepEqual(createWorkspaceStore(profile).load(), original);
});

test("recovery during a linked reply keeps the local draft and pauses the follow-up without replaying the reply", async (t) => {
  const { original, store, request } = start(t);
  original.rows[0].inFlight = { source: "link" };
  store.save(original);
  const { recovery } = (await request("preview")).value;
  const { value } = await request("prepare");
  store.save(merged(original, value));
  const [row] = JSON.parse(fs.readFileSync(recovery)).rows;
  assert.deepEqual(row, original.rows[0]);
  const work = new TurnQueue();
  assert.equal(work.restore(row), "Unsent text");
  assert.match(work.error, /linked reply was interrupted/);
  assert.equal(work.paused, true);
  assert.deepEqual(work.snapshot(), { ended: { status: "Stopped", error: work.error, source: "link" }, queue: ["Later"] });
});

test("replies, draft edits, reopening and a moved source file cannot duplicate an old record", async (t) => {
  const { root, original, path, store, request } = start(t);
  await request("preview");
  const result = merged(original, (await request("prepare")).value);
  const child = result.rows[2];
  child.settled = false;
  child.draft = "Local draft";
  child.chat.history.push({ role: "user", text: "Local reply" });
  child.chat.project = original.projects[0].path;
  store.save(result);
  update(path, `UPDATE orchestration_v2_projection_threads SET title='Renamed';
    UPDATE projection_projects SET title='Moved';
    UPDATE orchestration_v2_projection_messages SET payload_json='{"text":"Edited"}' WHERE message_id='m02'`);
  const repeat = await request("preview");
  assert.equal(repeat.value.recovery, null);
  assert.equal(repeat.value.duplicates, 4);
  assert.equal(repeat.value.knownProjects, 3);
  assert.match((await request("prepare")).error, /Preview/);
  const moved = join(root, "moved.sqlite");
  fs.renameSync(path, moved);
  assert.deepEqual(newRecords(await readLegacyCopy(moved), store.load()), { projects: [], chats: [] });
  assert.deepEqual(store.load(), result);
  update(moved, `UPDATE orchestration_v2_projection_threads SET created_at='2026-02-01' WHERE thread_id='chat-4'`);
  const delta = newRecords(await readLegacyCopy(moved), store.load());
  assert.equal(delta.chats.length, 1);
  assert.equal(delta.projects.length, 0);
  const next = merged(result, localCopies(delta, result));
  store.save(next);
  assert.deepEqual(store.load().rows[2], child);
});

test("import and recovery preserve local task receipts and enforce their original parent", async (t) => {
  const { original, store, request } = start(t);
  original.rows[0].chat.taskKey = crypto.randomUUID();
  original.rows[0].chat.history.push({
    role: "assistant", text: "Checked the route", provider: "Codex",
    task: {
      id: "ff13f02c-b214-4c2d-a841-71306717d541", parent: "chat-1",
      parentKey: original.rows[0].chat.taskKey, provider: "Codex",
      stage: "complete", instruction: "Check the route",
    },
  });
  store.save(original);
  const { recovery } = (await request("preview")).value;
  const next = merged(original, (await request("prepare")).value);
  store.save(next);
  assert.deepEqual(JSON.parse(fs.readFileSync(recovery)), original);
  assert.deepEqual(store.load().rows[0], original.rows[0]);
  const invalid = structuredClone(next);
  invalid.rows[0].chat.history.at(-1).task.parent = next.rows[1].chat.id;
  assert.throws(() => store.save(invalid), /invalid workspace/);
  assert.deepEqual(store.load().rows[0], original.rows[0]);
});

test("workspace validation rejects forged permissions, duplicate IDs and invalid imported references", async (t) => {
  const { store, original, path } = start(t);
  const valid = merged(original, localCopies(await readLegacyCopy(path), original));
  store.save(valid);
  for (const change of [
    (w) => w.legacyProjects.push(w.legacyProjects[0]),
    (w) => w.legacyProjects[0].path = "/private/path",
    (w) => w.legacyProjects[0].name = "\u202eunsafe",
    (w) => w.rows[1].chat.legacy.permissions = "all",
    (w) => delete w.rows[1].chat.legacy.importedMessages,
    (w) => w.rows[1].chat.legacy.importedMessages = -1,
    (w) => w.rows[1].chat.legacy.importedMessages = w.rows[1].chat.history.length + 1,
    (w) => w.rows[1].chat.legacy.key = w.rows[2].chat.legacy.key,
    (w) => w.rows[1].chat.legacy.project = "missing",
    (w) => w.rows[1].chat.legacy.parent = "missing",
    (w) => w.rows[1].chat.legacy.parent = w.rows[1].chat.legacy.key,
    (w) => w.rows[1].chat.legacy = null,
    (w) => w.rows[4].chat.unsent = true,
  ]) {
    const data = structuredClone(valid);
    change(data);
    assert.throws(() => store.save(data), /invalid workspace/);
    assert.deepEqual(store.load(), valid);
  }
});

test("the session restores both lists on a failed save and an undo keeps unrelated incoming replies", async (t) => {
  const { original, path } = start(t);
  const local = original.rows[0].chat;
  const session = createSession({
    machines: [{ id: "local", kind: "computer", online: true }],
    localMachineId: "local", chats: [local],
  });
  const { rows } = localCopies(await readLegacyCopy(path), original);
  const before = session.snapshot();
  assert.throws(() => session.importCopies(rows, () => false), /save/);
  assert.deepEqual(session.snapshot(), before);
  let save = true;
  const undo = session.importCopies(rows, () => save);
  session.send({ ref: local, text: "A different chat" });
  session.setDraft(local, "Another draft");
  save = false;
  assert.throws(undo, /undo/);
  assert.equal(session.list().settled.length, 2);
  assert.equal(session.list().active.length, 3);
  save = true;
  undo();
  assert.equal(session.list().settled.length, 0);
  assert.equal(session.list().active.length, 1);
  assert.equal(session.list().active[0].history.at(-1).text, "A different chat");
  assert.equal(session.draft(local), "Another draft");
});

test("a changed workspace or damaged file invalidates the preview without writing a recovery copy", async (t) => {
  const { original, profile, request, store } = start(t);
  const stale = (await request("preview")).value;
  const changed = structuredClone(original);
  changed.rows[0].draft = "Changed before confirmation";
  store.save(changed);
  assert.match((await request("prepare")).error, /changed/);
  assert.equal(fs.existsSync(stale.recovery), false);
  assert.deepEqual(store.load(), changed);
  const next = (await request("preview")).value;
  fs.writeFileSync(join(profile, "workspace.json"), "private-corruption");
  const failed = await request("prepare");
  assert.match(failed.error, /workspace/);
  assert.doesNotMatch(failed.error, /private-corruption/);
  assert.equal(fs.existsSync(next.recovery), false);
});

test("a thrown save error never leaves uncommitted copies in memory or hides copies after a failed undo", async (t) => {
  const { original, path } = start(t);
  const session = createSession({ machines: [], localMachineId: "local", chats: [original.rows[0].chat] });
  const { rows } = localCopies(await readLegacyCopy(path), original);
  let error = true;
  const persist = () => {
    if (error) throw new Error("private-failure");
    return true;
  };
  const before = session.snapshot();
  assert.throws(() => session.importCopies(rows, persist), /save/);
  assert.deepEqual(session.snapshot(), before);
  error = false;
  const undo = session.importCopies(rows, persist);
  const committed = session.snapshot();
  error = true;
  assert.throws(undo, /undo/);
  assert.deepEqual(session.snapshot(), committed);
});
