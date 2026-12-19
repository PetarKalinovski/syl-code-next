import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts, profileKey } from "../desktop/agent-accounts.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { agentDefaults } from "../src/agent-options.mjs";
import { taskFixture, git } from "../desktop/task-fixture.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { attachTasks } from "../desktop/task-ipc.mjs";
import { deliverTask, newlyWaiting, stages, taskActivity } from "../src/task-data.mjs";
import { createTaskStore, createWorkspaceStore } from "../src/workspace.mjs";

async function setup(t, editable = false, approve = () => true, linked = false) {
  const { project: main, profile, cleanup } = await taskFixture();
  t.after(cleanup);
  const project = linked ? main + "-linked" : main;
  if (linked) await git(main, "worktree", "add", "--detach", project);
  const access = projectAccess();
  const root = await access.choose(project);
  await access.perform("open", root, project);
  const projects = [{ root, path: project }];
  const chat = { id: "chat-1", taskKey: randomUUID(), machineId: "local", project, title: "Notes",
    mode: editable ? "Ask to edit" : "Read only", model: "Codex",
    agent: { ...agentDefaults, profile: profileKey("Codex", "", undefined, { HOME: profile }) },
    history: [{ role: "user", text: "Private parent text" }] };
  const snapshot = { version: 1, projects, selected: chat.id, grants: access.remember(projects),
    rows: [{ chat, draft: "Preserved", settled: false }] };
  const store = createWorkspaceStore(profile);
  const pending = createTaskStore(profile);
  store.save(snapshot);
  const contents = new EventEmitter();
  const event = {};
  contents.isDestroyed = () => false;
  let state, invoke;
  const runs = [], decisions = [];
  contents.send = (name, view) => {
    assert.equal(name, "syl:task-state");
    state = structuredClone(view);
    contents.emit("update", state);
  };
  const launchEnv = { HOME: profile };
  const options = {
    contents, profile, load: store.load, store: pending, trusted: (e) => e === event,
    ipcMain: { handle(name, fn) { assert.equal(name, "syl:tasks"); invoke = fn; } },
    verifyGrant: access.verifyGrant,
    accounts: agentAccounts(profile),
    accountProfile: (provider, label, account, env = { HOME: profile }) => profileKey(provider, label, account, env),
    async confirm(review) { decisions.push(review); return approve(review); },
    async run(input) {
      if (input.beforeStart(launchEnv) === false) throw new Error("The account sign-in changed.");
      const control = Promise.withResolvers();
      runs.push({ ...input, ...control });
      contents.emit("launch", input);
      return control.promise;
    },
  };
  const controller = attachTasks(options);
  const call = (...args) => invoke(event, ...args);
  async function wait(id, expected) {
    while (true) {
      const row = state?.tasks.find((row) => row.id === id);
      if (row?.stage === expected) return row;
      if (row?.answer) assert.fail(row.answer);
      if (row?.stage === "working" && expected === "failed" &&
          runs.some((run) => run.cwd === row.folder.path && !run.signal.aborted)) assert.fail("Unexpected launch");
      await once(contents, "update");
    }
  }
  const start = async (text) => {
    const result = await call("start", { parent: chat.id, parentKey: chat.taskKey, text, editable: true, provider: "Other", cwd: "/" });
    assert.ok(result.id, result.error);
    return result.id;
  };
  return { chat, project, snapshot, profile, store, pending, controller, options, runs, decisions, call, wait, start, invoke, launchEnv };
}

test("each task stage counts as waiting for the user, running or neither", () => {
  const expected = {
    starting: "running", approval: "approval", confirming: "approval", working: "running",
    redirecting: "running", stopping: "running", complete: null, failed: null, canceled: null,
  };
  assert.deepEqual([...stages.keys()].sort(), Object.keys(expected).sort());
  for (const [stage, activity] of Object.entries(expected)) assert.equal(taskActivity({ stage }), activity, stage);
});

test("only a task that starts waiting for the user counts as a new approval request", () => {
  const before = [{ id: "a", stage: "approval" }, { id: "b", stage: "working" }, { id: "c", stage: "redirecting" },
    { id: "d", stage: "approval" }];
  const after = [{ id: "a", stage: "approval" }, { id: "b", stage: "approval" }, { id: "c", stage: "approval" },
    { id: "d", stage: "confirming" }, { id: "e", stage: "approval" }, { id: "f", stage: "working" }];
  assert.deepEqual(newlyWaiting(before, after).map((task) => task.id), ["b", "c", "e"]);
  assert.deepEqual(newlyWaiting(after, after), []);
});

test("parallel tasks inherit the parent, isolate real branches and keep the result exactly once through reload", async (t) => {
  const { start, wait, runs, project, call, invoke, store, snapshot, chat, decisions, options, profile } = await setup(t);
  assert.ok((await invoke({}, "start", { parent: chat.id, text: "untrusted" })).error);
  assert.ok((await call("start", { parent: "chat-9", text: "missing" })).error);
  const ids = await Promise.all([start("First task"), start("Second task")]);
  for (const id of ids) {
    const { folder } = await wait(id, "working");
    assert.equal(await git(folder.path, "branch", "--show-current"), "syl/task-" + id);
    assert.equal(await git(folder.path, "rev-parse", "HEAD"), folder.base);
    assert.equal(await readFile(join(folder.path, "notes.txt"), "utf8"), "Committed material\n");
  }
  assert.equal(runs.length, 2);
  assert.notEqual(runs[0].cwd, runs[1].cwd);
  assert.equal(decisions.length, 0);
  for (const run of runs) {
    assert.equal(run.editable, false);
    assert.equal(run.provider, "Codex");
    assert.deepEqual(run.history, []);
    run.resolve({ answer: run.text + " finished" });
  }
  await Promise.all(ids.map((id) => wait(id, "complete")));
  assert.equal(await git(project, "branch", "--show-current"), "main");
  assert.equal(await readFile(join(project, "notes.txt"), "utf8"), "Private unsaved work\n");
  assert.ok((await call("ack", { id: ids[0] })).error);
  attachTasks(options);
  const { tasks } = await call("list");
  assert.equal(tasks.length, 2);
  for (const task of tasks) {
    assert.equal(deliverTask(chat, task), true);
    assert.equal(deliverTask(chat, task), false);
    store.save(snapshot);
    assert.deepEqual(await call("ack", { id: task.id }), {});
  }
  assert.deepEqual(createTaskStore(profile).load(), []);
  const [row] = store.load().rows;
  assert.equal(row.draft, "Preserved");
  assert.equal(row.chat.history.length, 3);
});

test("redirect revokes the prior approval and waits for a running task to settle before another attempt", async (t) => {
  const { start, wait, call, decisions, runs } = await setup(t, true);
  const id = await start("Initial");
  const { approval, folder } = await wait(id, "approval");
  assert.deepEqual(await call("redirect", { id, text: "Revised" }), {});
  const next = await wait(id, "approval");
  assert.notEqual(approval, next.approval);
  assert.ok((await call("decide", { id, approval, allow: true })).error);
  assert.equal(decisions.length, 0);
  assert.deepEqual(await call("decide", { id, approval: next.approval, allow: true }), {});
  await wait(id, "working");
  assert.equal(runs[0].editable, true);
  assert.equal(runs[0].text, "Revised");
  assert.equal(decisions[0].instruction, "Revised");
  await writeFile(join(folder.path, "child.txt"), "Keep changes");
  await git(folder.path, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "commit", "--allow-empty", "-m", "Agent checkpoint");
  const checkpoint = await git(folder.path, "rev-parse", "HEAD");
  await call("redirect", { id, text: "Recheck" });
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(runs.length, 1);
  runs[0].resolve({ answer: "Discard this late answer" });
  const again = await wait(id, "approval");
  assert.equal(again.folder.path, folder.path);
  assert.equal(await git(folder.path, "rev-parse", "HEAD"), checkpoint);
  assert.equal(again.instruction, "Recheck");
  await call("decide", { id, approval: again.approval, allow: true });
  await wait(id, "working");
  assert.equal(runs.length, 2);
  runs[0].onExit();
  await call("cancel", { id });
  assert.equal(runs[1].signal.aborted, true);
  runs[1].reject(runs[1].signal.reason);
  const final = await wait(id, "canceled");
  assert.match(final.answer, /canceled/);
  assert.equal(await readFile(join(folder.path, "child.txt"), "utf8"), "Keep changes");
  assert.equal(decisions.length, 2);
});

test("decline, replaced task folder and lower parent permissions block launches", async (t) => {
  const { start, wait, call, chat, snapshot, store, controller, decisions, runs } = await setup(t, true);
  let id = await start("Decline");
  const denied = await wait(id, "approval");
  await call("decide", { id, approval: denied.approval, allow: false });
  assert.match((await wait(id, "canceled")).answer, /declined/);
  id = await start("Moved");
  const { folder, approval } = await wait(id, "approval");
  await rename(folder.path, folder.path + "-old");
  await mkdir(folder.path);
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /changed/);
  id = await start("Revoked");
  await wait(id, "approval");
  chat.mode = "Read only";
  controller.saving(snapshot);
  store.save(snapshot);
  assert.match((await wait(id, "canceled")).answer, /permissions/);
  assert.equal(runs.length, 0);
  assert.equal(decisions.length, 0);
});

for (const diskFull of [false, true]) {
  test("revoking edits interrupts a running task " + (diskFull ? "on disk failure" : "before saving"), async (t) => {
    const { chat, snapshot, store, controller, runs, start, wait, call } = await setup(t, true);
    const id = await start("Edit once");
    const { approval } = await wait(id, "approval");
    await call("decide", { id, approval, allow: true });
    await wait(id, "working");
    chat.mode = "Read only";
    controller.saving(snapshot);
    assert.ok(runs[0].signal.aborted);
    if (diskFull) {
      t.mock.method(store, "save", () => { throw new Error("Disk full"); });
      assert.throws(() => store.save(snapshot), /Disk full/);
      assert.equal(store.load().rows[0].chat.mode, "Ask to edit");
    } else {
      store.save(snapshot);
      controller.saved(snapshot);
    }
    runs[0].resolve({ answer: "Late edits" });
    assert.match((await wait(id, "canceled")).answer, /permissions/);
  });
}

test("a restart recovers interrupted work once and retires already delivered results", async (t) => {
  const { chat, snapshot, store, pending, call, runs, options } = await setup(t);
  const interrupted = { id: randomUUID(), parent: chat.id, parentKey: chat.taskKey, instruction: "Review", provider: "Codex", stage: "approval" };
  const delivered = { ...interrupted, id: randomUUID(), stage: "working" };
  pending.save([interrupted, delivered]);
  assert.ok(deliverTask(chat, { ...delivered, stage: "complete", answer: "Saved before quitting" }));
  store.save(snapshot);
  const { tasks } = await call("list");
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, interrupted.id);
  assert.equal(tasks[0].stage, "failed");
  assert.match(tasks[0].answer, /interrupted/);
  assert.deepEqual(pending.load(), tasks);
  assert.ok((await call("decide", { id: interrupted.id, approval: randomUUID(), allow: true })).error);
  assert.ok(deliverTask(chat, tasks[0]));
  store.save(snapshot);
  attachTasks(options);
  assert.deepEqual((await call("list")).tasks, []);
  assert.deepEqual(pending.load(), []);
  assert.equal(store.load().rows[0].chat.history.length, 3);
  assert.equal(runs.length, 0);
});

test("reusing a chat number cannot claim another workspace’s task", async (t) => {
  const { chat, start, wait, runs, store, call, snapshot, pending } = await setup(t);
  const other = { ...chat, taskKey: randomUUID(), history: [{ role: "user", text: "New chat" }] };
  for (const parentKey of [undefined, other.taskKey]) {
    assert.ok((await call("start", { parent: chat.id, parentKey, text: "Stale start" })).error);
  }
  const id = await start("Original task");
  await wait(id, "working");
  runs[0].resolve({ answer: "Original answer" });
  const result = await wait(id, "complete");
  assert.equal(result.parentKey, chat.taskKey);
  assert.equal(deliverTask(other, result), false);
  snapshot.rows[0].chat = other;
  store.save(snapshot);
  assert.ok((await call("ack", { id })).error);
  assert.deepEqual(pending.load(), [result]);
  assert.throws(() => pending.save([{ ...result, parentKey: "invalid" }]));
  assert.ok(deliverTask(chat, result));
  other.history.push(chat.history.at(-1));
  assert.throws(() => store.save(snapshot));
  snapshot.rows[0].chat = chat;
  store.save(snapshot);
  assert.deepEqual(await call("ack", { id }), {});
  assert.deepEqual(pending.load(), []);
});

test("each transition saves once and a failed acknowledgement keeps the result retryable", async (t) => {
  const { pending, start, wait, runs, call, chat, store, snapshot } = await setup(t);
  const writes = t.mock.method(pending, "save");
  const id = await start("Save me");
  await wait(id, "working");
  assert.equal(writes.mock.callCount(), 3);
  runs[0].resolve({ answer: "Ready" });
  const result = await wait(id, "complete");
  assert.ok(deliverTask(chat, result));
  chat.history.at(-1).task.instruction = "Another task";
  store.save(snapshot);
  assert.ok((await call("ack", { id })).error);
  chat.history.at(-1).task.instruction = result.instruction;
  store.save(snapshot);
  writes.mock.mockImplementationOnce(() => { throw new Error("Disk full"); });
  assert.match((await call("ack", { id })).error, /Disk full/);
  assert.deepEqual((await call("list")).tasks, [result]);
  assert.deepEqual(pending.load(), [result]);
  assert.deepEqual(await call("ack", { id }), {});
  assert.deepEqual(pending.load(), []);
});

test("task setup stops before creating a branch if the pending file cannot be saved", async (t) => {
  const { pending, start, wait, runs, project } = await setup(t);
  const save = pending.save;
  t.mock.method(pending, "save", (records) => {
    if (records.some((r) => r.folder && r.stage === "starting")) throw new Error("Disk full");
    save(records);
  });
  const id = await start("Remember my folder");
  assert.match((await wait(id, "failed")).answer, /Disk full/);
  assert.equal(await git(project, "branch", "--format=%(refname:short)"), "main");
  assert.equal(runs.length, 0);
});

test("cancel can withdraw a redirect while the old attempt drains, even after exit", async (t) => {
  const { start, wait, runs, call } = await setup(t);
  const id = await start("Initial");
  await wait(id, "working");
  assert.deepEqual(await call("redirect", { id, text: "Do not run this" }), {});
  runs[0].onExit();
  assert.deepEqual(await call("cancel", { id }), {});
  runs[0].resolve({ answer: "Late reply" });
  const result = await wait(id, "canceled");
  assert.match(result.answer, /canceled/);
  assert.equal(runs.length, 1);
});

test("exit without a pending redirect wins over late cancel and redirect requests", async (t) => {
  const { start, wait, runs, call } = await setup(t);
  const id = await start("Finish this");
  await wait(id, "working");
  runs[0].onExit();
  assert.ok((await call("cancel", { id })).error);
  assert.ok((await call("redirect", { id, text: "Too late" })).error);
  runs[0].resolve({ answer: "Original reply" });
  assert.equal((await wait(id, "complete")).answer, "Original reply");
  assert.equal(runs.length, 1);
});

test("cancel during native review invalidates the approval even if the dialog resolves late", async (t) => {
  const review = Promise.withResolvers();
  const opened = Promise.withResolvers();
  const { start, wait, call, runs } = await setup(t, true, ({ signal }) => {
    opened.resolve(signal);
    return review.promise;
  });
  const id = await start("Approve once");
  const { approval } = await wait(id, "approval");
  assert.deepEqual(await call("decide", { id, approval, allow: true }), {});
  const signal = await opened.promise;
  assert.ok((await call("decide", { id, approval, allow: true })).error);
  assert.deepEqual(await call("cancel", { id }), {});
  assert.ok(signal.aborted);
  await wait(id, "canceled");
  review.resolve(true);
  assert.equal(runs.length, 0);
});

test("a changed branch or a replaced checkout cannot use the original approval", async (t) => {
  const { project, start, wait, call, decisions, runs } = await setup(t, true);
  for (const change of ["switch branch", "replace checkout"]) {
    const id = await start(change);
    const { folder, approval } = await wait(id, "approval");
    if (change === "switch branch") {
      await git(folder.path, "switch", "-c", "other");
    } else {
      await rename(join(folder.path, ".git"), join(folder.path, ".git-old"));
      await git(folder.path, "init", "-b", folder.branch);
      await cp(join(project, ".git", "objects"), join(folder.path, ".git", "objects"), { recursive: true });
      await git(folder.path, "update-ref", "HEAD", folder.base);
    }
    await call("decide", { id, approval, allow: true });
    assert.match((await wait(id, "failed")).answer, /changed/);
  }
  assert.equal(decisions.length, 0);
  assert.equal(runs.length, 0);
});

test("a branch tip changed during native review needs a new task", async (t) => {
  const { start, wait, call, runs } = await setup(t, true, async ({ path }) => {
    await git(path, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
      "commit", "--allow-empty", "-m", "Changed during review");
    return true;
  });
  const id = await start("Check tip");
  const { approval } = await wait(id, "approval");
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("a linked parent cannot switch repositories during native review", async (t) => {
  const other = await taskFixture();
  t.after(other.cleanup);
  const { project, start, wait, call, runs } = await setup(t, true, async () => {
    await rename(join(project, ".git"), join(project, ".git-old"));
    await rename(join(other.project, ".git"), join(project, ".git"));
    return true;
  }, true);
  const id = await start("Linked parent");
  const { approval } = await wait(id, "approval");
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("a copy of the parent's Git directory at the same path cannot reuse approval", async (t) => {
  const { project, start, wait, call, runs } = await setup(t, true, async () => {
    const metadata = join(project, ".git");
    await rename(metadata, metadata + "-old");
    await cp(metadata + "-old", metadata, { recursive: true });
    return true;
  });
  const id = await start("Same repository path");
  const { approval } = await wait(id, "approval");
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("redirect requires the parent to still register the task branch at its folder", async (t) => {
  const { project, start, wait, call, runs } = await setup(t);
  const id = await start("Initial");
  const { folder } = await wait(id, "working");
  const metadata = await git(folder.path, "rev-parse", "--absolute-git-dir");
  await writeFile(join(metadata, "gitdir"), folder.path + "-elsewhere/.git\n");
  assert.equal(await git(folder.path, "rev-parse", "HEAD"), folder.base);
  assert.ok(!(await git(project, "worktree", "list", "--porcelain", "-z")).includes("worktree " + folder.path + "\0"));
  await call("redirect", { id, text: "Recheck" });
  runs[0].resolve({ answer: "Late reply" });
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 1);
});

test("the registered folder and branch must belong to the same worktree during review", async (t) => {
  const { project, start, wait, call, runs } = await setup(t, true, async ({ path }) => {
    const sibling = path + "-other";
    await git(project, "worktree", "add", "--detach", sibling);
    const childGit = await git(path, "rev-parse", "--absolute-git-dir");
    const siblingGit = await git(sibling, "rev-parse", "--absolute-git-dir");
    await writeFile(join(childGit, "gitdir"), join(sibling, ".git") + "\n");
    await writeFile(join(siblingGit, "gitdir"), join(path, ".git") + "\n");
    return true;
  });
  const id = await start("Check registration");
  const { approval } = await wait(id, "approval");
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("only completed task attempts replace the last reply's usage for the same sign-in", async (t) => {
  const { chat, snapshot, store, start, call, wait, runs, profile, options } = await setup(t);
  const work = join(profile, "work"), personal = join(profile, "personal");
  await mkdir(work);
  await mkdir(personal);
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ Codex: { Work: work, Personal: personal } }));
  const handlers = {};
  const contents = new EventEmitter();
  contents.send = () => {};
  attachAgents({
    contents, accounts: options.accounts, trusted: (event) => event === contents,
    ipcMain: { handle(name, fn) { handlers[name] = fn; } },
  });
  const details = (label = "Work") => handlers["syl:accounts"](contents, "Codex", label);
  chat.agent = { ...agentDefaults, account: "Work", profile: (await details()).profile };
  store.save(snapshot);

  await writeFile(join(profile, "codex"), `#!${process.execPath}
require("node:fs").readFileSync(0);
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Ready" } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 6, output_tokens: 2 },
  rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: 2000000000 } } }));
`, { mode: 0o700 });
  const env = process.env;
  try {
    process.env = { HOME: profile, PATH: profile, TMPDIR: profile };
    const reply = await handlers["syl:agent"](contents, {
      id: chat.id, machineId: "local", provider: "Codex", turnId: randomUUID(),
      options: chat.agent, project: null, history: [], text: "Check",
    });
    assert.equal(reply.answer, "Ready", reply.error);
  } finally {
    process.env = env;
  }
  const usage = (input, remaining) => ({ input, output: 2, limits: [{ minutes: 300, remaining, reset: 2_000_000_000_000 }] });
  const initial = (await details()).report;
  assert.deepEqual(initial, { ...usage(6, 88), time: initial.time });

  const id = await start("Check again");
  await wait(id, "working");
  assert.deepEqual(await call("redirect", { id, text: "Check instead" }), {});
  runs[0].resolve({ answer: "Discarded", usage: usage(12, 40) });
  await wait(id, "working");
  assert.deepEqual((await details()).report, initial);
  runs[1].resolve({ answer: "Done", usage: usage(17, 10) });
  const task = await wait(id, "complete");
  assert.equal(task.usage, undefined);
  const report = (await details()).report;
  assert.deepEqual(report, { ...usage(17, 10), time: report.time });
  assert.equal((await details("Personal")).report, undefined);

  const canceled = await start("Cancel me");
  await wait(canceled, "working");
  assert.deepEqual(await call("cancel", { id: canceled }), {});
  runs[2].resolve({ answer: "Late", usage: usage(20, 5) });
  await wait(canceled, "canceled");
  assert.deepEqual((await details()).report, report);

  const missing = await start("No counts");
  await wait(missing, "working");
  runs[3].resolve({ answer: "Done" });
  await wait(missing, "complete");
  assert.equal((await details()).report, undefined);
});

test("a named task stays on its saved profile across redirects and refuses a changed login in the same folder", async (t) => {
  const { chat, snapshot, store, start, call, wait, runs, profile } = await setup(t);
  const path = join(profile, "work");
  await mkdir(path);
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ Codex: { Work: path } }));
  await writeFile(join(path, "auth.json"), "fixture");
  chat.agent = { ...agentDefaults, account: "Work", context: "none", profile: profileKey("Codex", "Work", { path }) };
  store.save(snapshot);
  const id = await start("Work only");
  await wait(id, "working");
  assert.equal(runs[0].accountHome, path);
  assert.deepEqual(runs[0].history, []);
  assert.equal(runs[0].sessionId, undefined);
  await writeFile(join(path, "auth.json"), "replaced sign-in");
  await call("redirect", { id, text: "Keep this private" });
  runs[0].resolve({ answer: "Too late" });
  assert.match((await wait(id, "failed")).answer, /account/);
  const stale = await wait(await start("Stale parent"), "failed");
  assert.equal(stale.folder, undefined);
  assert.equal(runs.length, 1);
  assert.ok(!JSON.stringify((await call("list")).tasks).includes(chat.agent.profile));
});

test("default profile changes before or during task review invalidate approval", async (t) => {
  const { start, wait, call, profile, decisions, runs, chat, store, snapshot, launchEnv } = await setup(t, true, async () => {
    await writeFile(join(profile, ".codex", "auth.json"), "replaced during approval");
    return true;
  });
  for (const text of ["Before review", "During review"]) {
    chat.agent.profile = profileKey("Codex", "", undefined, launchEnv);
    store.save(snapshot);
    const id = await start(text);
    const { approval } = await wait(id, "approval");
    if (text === "Before review") await mkdir(join(profile, ".codex"));
    await call("decide", { id, approval, allow: true });
    assert.match((await wait(id, "failed")).answer, /account/);
  }
  assert.equal(decisions.length, 1);
  assert.equal(runs.length, 0);
});

test("a child checks the effective CLI environment at launch and the parent's context on every save", async (t) => {
  const { chat, snapshot, store, start, wait, runs, launchEnv, controller } = await setup(t);
  chat.model = "Claude Code";
  chat.agent = { ...agentDefaults, profile: profileKey(chat.model, "", undefined, launchEnv), context: "last" };
  store.save(snapshot);
  launchEnv.CLAUDE_CONFIG_DIR = join(launchEnv.HOME, "other");
  assert.match((await wait(await start("Wrong account"), "failed")).answer, /account/);
  assert.equal(runs.length, 0);
  delete launchEnv.CLAUDE_CONFIG_DIR;
  const id = await start("Right account");
  await wait(id, "working");
  assert.equal(runs[0].provider, "Claude Code");
  chat.agent.context = "none";
  controller.saving(snapshot);
  store.save(snapshot);
  controller.saved(snapshot);
  assert.ok(runs[0].signal.aborted);
  runs[0].resolve({ answer: "Ignored late result" });
  await wait(id, "canceled");
});

test("a caller cannot supply an account for agent history saved before sign-in checks", async (t) => {
  const { chat, store, snapshot, call, runs } = await setup(t);
  delete chat.agent;
  chat.history.push({ role: "assistant", text: "Older reply", provider: "Codex" });
  store.save(snapshot);
  const result = await call("start", { parent: chat.id, parentKey: chat.taskKey, text: "Wrong account", profile: "a".repeat(64) });
  assert.match(result.error, /account/);
  assert.deepEqual((await call("list")).tasks, []);
  assert.equal(runs.length, 0);
});

for (const [name, work] of Object.entries({
  "fresh copy": { draft: "" },
  "recovered draft": { draft: "Interrupted prompt" },
  "recovered queue": { draft: "", queue: ["Interrupted prompt", "Follow-up"] },
})) {
  test("direct task startup needs a saved profile on a " + name, async (t) => {
    const { chat, store, snapshot, call, project, runs, pending } = await setup(t);
    const { profile } = chat.agent;
    delete chat.agent;
    Object.assign(snapshot.rows[0], work);
    store.save(snapshot);
    const result = await call("start", { parent: chat.id, parentKey: chat.taskKey, text: "Review", profile });
    assert.equal(result.id, undefined, "Unverified " + name + " accepted a task");
    assert.match(result.error, /verify.*sign-in/i);
    assert.deepEqual((await call("list")).tasks, []);
    assert.equal(pending.load(), null);
    assert.deepEqual(store.load(), snapshot);
    assert.equal(await git(project, "branch", "--format=%(refname:short)"), "main");
    assert.equal(runs.length, 0);
  });
}

test("removing the saved parent profile during approval prevents launch until verification and a new start", async (t) => {
  const { chat, store, snapshot, call, start, wait, runs } = await setup(t, true, () => {
    delete chat.agent;
    store.save(snapshot);
    return true;
  });
  const verified = chat.agent;
  const id = await start("Check my notes");
  const { approval } = await wait(id, "approval");
  await call("decide", { id, approval, allow: true });
  assert.match((await wait(id, "failed")).answer, /sign-in|account/);
  assert.equal(runs.length, 0);
  const result = await call("start", { parent: chat.id, parentKey: chat.taskKey, text: "Retry" });
  assert.equal(result.id, undefined, "Retry accepted a task without a saved profile");
  assert.match(result.error, /verify.*sign-in/i);
  chat.agent = verified;
  chat.mode = "Read only";
  store.save(snapshot);
  assert.equal(runs.length, 0);
  const retry = await start("Retry");
  await wait(retry, "working");
  assert.equal(runs.length, 1);
  runs[0].resolve({ answer: "Ready" });
  await wait(retry, "complete");
});
