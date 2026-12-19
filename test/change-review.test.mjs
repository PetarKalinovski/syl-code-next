import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachReviews } from "../desktop/change-review.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { agentOutput } from "../src/agent-output.mjs";
import { lineChanges } from "../src/change-diff.mjs";

function stream(provider, events) {
  const paths = [];
  const progress = [];
  const output = agentOutput({
    provider, onFileEdit: (path) => paths.push(path), onProgress: (event) => progress.push(event),
  });
  const bytes = Buffer.from(events.map((item) => JSON.stringify(item)).join("\n"));
  for (let i = 0; i < bytes.length; i += 7) output.write(bytes.subarray(i, i + 7));
  assert.deepEqual(output.finish(), { answer: "Done" });
  assert.doesNotMatch(JSON.stringify(progress), /private/);
  return paths;
}

test("Codex reports only completed file changes before the end of a turn", () => {
  const item = { type: "file_change", status: "completed", changes: [
    { path: "private 🌱.js", kind: "add" }, { path: "other", kind: "delete" },
  ] };
  assert.deepEqual(stream("Codex", [
    { type: "item.started", item },
    { type: "item.completed", item: { ...item, status: "failed" } },
    { type: "item.completed", item: { ...item, type: "command_execution" } },
    { type: "item.completed", item },
    { type: "item.completed", item: { type: "agent_message", text: "Done" } },
    { type: "turn.completed" },
    { type: "item.completed", item },
  ]), ["private 🌱.js", "other"]);
});

test("Claude matches tool IDs, includes notebook and subagent edits and ignores failed, incomplete and read operations", () => {
  const call = (id, name) => ({
    type: "tool_use", id, name,
    input: { [name === "NotebookEdit" ? "notebook_path" : "file_path"]: "/private/" + id, content: "private" },
  });
  const result = (id, failed) => ({ type: "tool_result", tool_use_id: id, is_error: failed });
  assert.deepEqual(stream("Claude Code", [
    { type: "assistant", message: { content: [
      call("edit", "Edit"), call("fail", "Edit"), call("read", "Read"), call("new", "Write"),
      call("unconfirmed", "Write"), call("book", "NotebookEdit"),
    ] } },
    { type: "assistant", parent_tool_use_id: "task", message: { content: [call("nested", "Write"), call("look", "Read")] } },
    { type: "user", message: { content: [
      result("read"), result("fail", true), result("fail"), result("new"), result("edit", false),
      result("edit"), result("book"),
    ] } },
    { type: "user", parent_tool_use_id: "task", message: { content: [result("look"), result("nested")] } },
    { type: "result", subtype: "success", is_error: false, result: "Done" },
  ]), ["/private/new", "/private/edit", "/private/book", "/private/nested"]);
});

test("line diffs preserve numbering across hunks, missing newlines and empty files", () => {
  const lines = Array.from({ length: 42 }, (_, i) => String(i + 1));
  const before = lines.join("\n");
  lines.splice(4, 1, "five", "five and a half");
  lines[38] = "changed";
  const diff = lineChanges(before, lines.join("\n"));
  assert.equal(diff.added, 3);
  assert.equal(diff.removed, 2);
  assert.deepEqual(diff.rows.filter((row) => row.kind === "add").map((row) => row.newLine), [5, 6, 39]);
  assert.deepEqual(diff.rows.filter((row) => row.kind === "remove").map((row) => row.oldLine), [5, 38]);
  assert.ok(diff.rows.find((row) => row.skipped > 10));
  assert.deepEqual(lineChanges(null, "").rows, []);
  assert.equal(lineChanges("alpha\n", null).removed, 1);
  assert.deepEqual(lineChanges("🌱\r\n", "🌱").rows.map((row) => row.end), ["CRLF", "No final newline"]);
  assert.equal(lineChanges(null, "x\n".repeat(5000)).tooLarge, true);
});

async function fixture(t, confirm = () => true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-reviews-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "project");
  const file = join(path, "note.txt");
  await mkdir(path);
  await writeFile(file, "Starting text");
  const projects = projectAccess();
  await projects.choose(root);
  await projects.perform("open", root, path);
  const grant = await projects.verifyGrant(root, path);
  const sender = {};
  let invoke;
  const requests = [];
  const manager = attachReviews({
    ipcMain: { handle(key, handler) { assert.equal(key, "syl:review"); invoke = handler; } },
    trusted: (event) => event === sender, verifyGrant: projects.verifyGrant,
    confirmUndo: (request) => { requests.push(request); return confirm(); },
  });
  const start = () => manager.begin(grant, new AbortController().signal);
  async function change() {
    const turn = await start();
    await writeFile(file, "New text");
    turn.report(file);
    turn.report("note.txt");
    const review = await turn.finish();
    turn.release();
    return review;
  }
  function action(token, type = "read", index = 0, scope = { root, path }, source = sender) {
    return invoke(source, type, token, index, scope);
  }
  return { start, manager, projects, change, action, requests, file, path, root };
}

test("the renderer can only undo an existing reviewed file after confirmation", async (t) => {
  const { change, action, requests, file, path, root } = await fixture(t);
  const { token, files, partial } = await change();
  assert.deepEqual(files, [{ path: "note.txt", kind: "Modified" }]);
  assert.equal(partial, false);
  for (const args of [
    [token, "read", 0, undefined, {}], [token, "undo", 0, undefined, {}],
    ["made-up", "undo"], [token, "undo", "0"], [token, "undo", -1], [token, "undo", 1],
    [token, "undo", 0, { root, path: root }], [token, "write"], [token, "undo", { before: "fake" }],
  ]) assert.ok((await action(...args)).error);
  assert.deepEqual(requests, []);
  const reply = await action(token);
  assert.deepEqual(Object.keys(reply).sort(), ["diff", "undone"]);
  assert.equal(reply.diff.rows[0].text, "Starting text");
  assert.equal(reply.diff.rows[1].text, "New text");
  assert.equal((await action(token, "undo")).undone, true);
  assert.equal(await readFile(file, "utf8"), "Starting text");
  assert.deepEqual(requests, [{ path: "note.txt", project: path, remove: false }]);
  assert.equal((await action(token)).undone, true);
  assert.ok((await action(token, "undo")).error);
  assert.equal(requests.length, 1);
});

test("reporting a path outside the grant cannot expose file contents or issue a restore handle", async (t) => {
  const { root, path, start } = await fixture(t);
  const turn = await start();
  await writeFile(join(root, "outside"), "private");
  await writeFile(join(path, "unrelated"), "unreported");
  for (const invalid of [null, "../outside", join(root, "outside"), "/other", ".env", "a/../unrelated"]) {
    turn.report(invalid);
  }
  assert.deepEqual(await turn.finish(), { partial: true, files: [] });
  turn.release();
  const next = await start();
  next.report("note.txt");
  assert.equal(await next.finish(), undefined);
  next.release();
});

test("a file changed after its last edit report cannot be attributed to the reply", async (t) => {
  const { start, file, path, action } = await fixture(t);
  const other = join(path, "other.txt");
  const turn = await start();
  await writeFile(file, "Agent edit");
  await writeFile(other, "First pass");
  turn.report(file);
  turn.report(other);
  await writeFile(file, "Edited elsewhere before the agent finished");
  await writeFile(other, "Second pass");
  turn.report(other);
  const result = await turn.finish();
  turn.release();
  assert.equal(result.partial, true);
  assert.deepEqual(result.files, [{ path: "other.txt", kind: "Added" }]);
  assert.equal((await action(result.token)).diff.rows[0].text, "Second pass");
  assert.equal(await readFile(file, "utf8"), "Edited elsewhere before the agent finished");
});

test("a same-length write in the same clock tick cannot be included in a review", async (t) => {
  const { start, file } = await fixture(t);
  const turn = await start();
  // Model a clock that cannot order the report and a competing editor's write.
  const tick = Date.now() + 1000;
  t.mock.method(Date, "now", () => tick);
  writeFileSync(file, "first edit");
  turn.report(file);
  writeFileSync(file, "other edit");
  assert.equal(Date.now(), tick);
  assert.deepEqual(await turn.finish(), { files: [], partial: true });
  turn.release();
  assert.equal(await readFile(file, "utf8"), "other edit");
});

test("an unexpected deletion or recreation while the agent replies is never offered for undo", async (t) => {
  const { start, file, path } = await fixture(t);
  const other = join(path, "other.txt");
  await writeFile(other, "Older work");
  const turn = await start();
  await writeFile(file, "Agent edit");
  await unlink(other);
  turn.report(file);
  turn.report(other, true);
  await unlink(file);
  await writeFile(other, "Recreated elsewhere");
  assert.deepEqual(await turn.finish(), { files: [], partial: true });
  turn.release();
});

test("a new grant at the same path cannot adopt a review", async (t) => {
  const { change, action, requests, path, root, projects } = await fixture(t);
  const { token } = await change();
  await rename(path, path + "-old");
  await mkdir(path);
  await projects.perform("open", root, path);
  assert.match((await action(token)).error, /changed/);
  assert.match((await action(token, "undo")).error, /changed/);
  assert.equal(requests.length, 0);
});

test("overlapping edits cannot undo or assign each other's changes", async (t) => {
  const { change, action, requests, file, start } = await fixture(t);
  const { token } = await change();
  const first = await start();
  assert.match((await action(token, "undo")).error, /Wait/);
  const second = await start();
  await writeFile(file, "Concurrent edits");
  for (const turn of [first, second]) {
    turn.report(file);
    assert.deepEqual(await turn.finish(), { partial: true, files: [] });
    turn.release();
  }
  assert.equal(requests.length, 0);
  assert.equal(await readFile(file, "utf8"), "Concurrent edits");
});

test("navigation invalidates pending permission and the old review", async (t) => {
  const ready = Promise.withResolvers();
  const approved = Promise.withResolvers();
  const { change, start, action, requests, file, manager } = await fixture(t, () => {
    ready.resolve();
    return approved.promise;
  });
  const { token } = await change();
  const undo = action(token, "undo");
  await ready.promise;
  assert.match((await action(token, "undo")).error, /Wait/);
  await assert.rejects(start(), /Wait/);
  manager.clear();
  approved.resolve(true);
  assert.match((await undo).error, /available/);
  assert.ok((await action(token)).error);
  assert.equal(requests.length, 1);
  assert.equal(await readFile(file, "utf8"), "New text");
});
