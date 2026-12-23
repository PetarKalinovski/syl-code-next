import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { access, cp, mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts, profileKey } from "../desktop/agent-accounts.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { installAntigravity } from "../desktop/antigravity-fixture.mjs";
import { agentDefaults, taskAgent } from "../src/agent-options.mjs";
import { runAgent } from "../src/agents.mjs";
import { taskFixture, git } from "../desktop/task-fixture.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { attachTasks } from "../desktop/task-ipc.mjs";
import { deliverTask, stages, taskActivity, validTask, validTaskMessage } from "../src/task-data.mjs";
import { createTaskStore, createWorkspaceStore } from "../src/workspace.mjs";

async function setup(t, editable = false, beforeLaunch, linked = false) {
  const { project: main, profile, cleanup } = await taskFixture();
  t.after(cleanup);
  const project = linked ? main + "-linked" : main;
  if (linked) await git(main, "worktree", "add", "--detach", project);
  const access = projectAccess();
  const root = await access.choose(project);
  await access.perform("open", root, project);
  const projects = [{ root, path: project }];
  const chat = { id: "chat-1", taskKey: randomUUID(), machineId: "local", project, title: "Notes",
    mode: editable ? "Auto" : "Read only", model: "Codex",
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
  const runs = [];
  const hooked = new Set();
  contents.send = (name, view) => {
    assert.equal(name, "syl:task-state");
    state = structuredClone(view);
    contents.emit("update", state);
  };
  const launchEnv = { HOME: profile };
  const options = {
    contents, profile, load: store.load, store: pending, trusted: (e) => e === event,
    ipcMain: { handle(name, fn) { assert.equal(name, "syl:tasks"); invoke = fn; } },
    // Runs once per task, after its folder exists and before the last check before launch.
    async verifyGrant(...args) {
      const task = state?.tasks.findLast((row) => row.stage === "starting" && row.folder && !hooked.has(row.id));
      if (task && beforeLaunch) {
        hooked.add(task.id);
        await beforeLaunch(task.folder);
      }
      return access.verifyGrant(...args);
    },
    accounts: agentAccounts(profile),
    accountProfile: (provider, label, account, env = { HOME: profile }) => profileKey(provider, label, account, env),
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
  return { chat, project, snapshot, profile, store, pending, controller, options, runs, call, wait, start, invoke, launchEnv };
}

test("each task stage counts as waiting for the user, running or neither", () => {
  const expected = {
    starting: "running", approval: "approval", confirming: "approval", working: "running",
    redirecting: "running", stopping: "running", complete: null, failed: null, canceled: null,
  };
  assert.deepEqual([...stages.keys()].sort(), Object.keys(expected).sort());
  for (const [stage, activity] of Object.entries(expected)) assert.equal(taskActivity({ stage }), activity, stage);
});

test("parallel tasks inherit the parent, isolate real branches and keep the result exactly once through reload", async (t) => {
  const { start, wait, runs, project, call, invoke, store, snapshot, chat, options, profile } = await setup(t);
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

test("the tasks of a deleted chat stop, leave no result and keep their folder", async (t) => {
  const { chat, start, wait, runs, call, pending } = await setup(t);
  const [first, second] = [await start("Finished task"), await start("Running task")];
  await wait(first, "working");
  const { folder } = await wait(second, "working");
  const run = (text) => runs.find((entry) => entry.text === text);
  run("Finished task").resolve({ answer: "Done" });
  await wait(first, "complete");
  assert.deepEqual(await call("forget", { parentKey: randomUUID() }), {});
  assert.equal((await call("list")).tasks.length, 2);
  assert.deepEqual(await call("forget", { parentKey: chat.taskKey }), {});
  assert.ok(run("Running task").signal.aborted);
  assert.deepEqual((await call("list")).tasks, []);
  run("Running task").resolve({ answer: "Too late" });
  await new Promise(setImmediate);
  assert.deepEqual((await call("list")).tasks, []);
  assert.deepEqual(pending.load(), []);
  await access(folder.path);
});

test("tasks launch in the parent's Auto or Full access mode without approval", async (t) => {
  const { start, wait, runs, chat, store, snapshot } = await setup(t, true);
  for (const [mode, editable] of [["Auto", "auto"], ["Full access", "full"]]) {
    chat.mode = mode;
    store.save(snapshot);
    const id = await start(mode);
    await wait(id, "working");
    assert.equal(runs.at(-1).editable, editable);
    runs.at(-1).resolve({ answer: "Done" });
    await wait(id, "complete");
  }
  assert.equal(runs.length, 2);
});

test("redirect waits for a running task to settle before another attempt in the same folder", async (t) => {
  const { start, wait, call, runs } = await setup(t, true);
  const id = await start("Initial");
  const { folder } = await wait(id, "working");
  assert.equal(runs[0].editable, "auto");
  assert.equal(runs[0].text, "Initial");
  await writeFile(join(folder.path, "child.txt"), "Keep changes");
  await git(folder.path, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "commit", "--allow-empty", "-m", "Agent checkpoint");
  const checkpoint = await git(folder.path, "rev-parse", "HEAD");
  await call("redirect", { id, text: "Recheck" });
  assert.equal(runs[0].signal.aborted, true);
  assert.equal(runs.length, 1);
  runs[0].resolve({ answer: "Discard this late answer" });
  const again = await wait(id, "working");
  assert.equal(again.folder.path, folder.path);
  assert.equal(await git(folder.path, "rev-parse", "HEAD"), checkpoint);
  assert.equal(again.instruction, "Recheck");
  assert.equal(runs.length, 2);
  assert.equal(runs[1].text, "Recheck");
  runs[0].onExit();
  await call("cancel", { id });
  assert.equal(runs[1].signal.aborted, true);
  runs[1].reject(runs[1].signal.reason);
  const final = await wait(id, "canceled");
  assert.match(final.answer, /canceled/);
  assert.equal(await readFile(join(folder.path, "child.txt"), "utf8"), "Keep changes");
});

test("a replaced task folder and lower parent permissions block launches", async (t) => {
  let change;
  const { start, wait, chat, snapshot, store, controller, runs } = await setup(t, true, (folder) => change(folder));
  change = async ({ path }) => {
    await rename(path, path + "-old");
    await mkdir(path);
  };
  assert.match((await wait(await start("Moved"), "failed")).answer, /changed/);
  change = () => {
    chat.mode = "Read only";
    controller.saving(snapshot);
    store.save(snapshot);
  };
  assert.match((await wait(await start("Revoked"), "canceled")).answer, /permissions/);
  assert.equal(runs.length, 0);
});

for (const diskFull of [false, true]) {
  test("revoking edits interrupts a running task " + (diskFull ? "on disk failure" : "before saving"), async (t) => {
    const { chat, snapshot, store, controller, runs, start, wait } = await setup(t, true);
    const id = await start("Edit once");
    await wait(id, "working");
    chat.mode = "Read only";
    controller.saving(snapshot);
    assert.ok(runs[0].signal.aborted);
    if (diskFull) {
      t.mock.method(store, "save", () => { throw new Error("Disk full"); });
      assert.throws(() => store.save(snapshot), /Disk full/);
      assert.equal(store.load().rows[0].chat.mode, "Auto");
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

test("cancel before launch stops the task even when its last check finishes late", async (t) => {
  const reached = Promise.withResolvers();
  const check = Promise.withResolvers();
  const { start, wait, call, runs } = await setup(t, true, () => {
    reached.resolve();
    return check.promise;
  });
  const id = await start("Cancel me");
  await reached.promise;
  assert.deepEqual(await call("cancel", { id }), {});
  check.resolve();
  assert.match((await wait(id, "canceled")).answer, /canceled/);
  assert.equal(runs.length, 0);
});

test("a changed branch or a replaced checkout blocks launch", async (t) => {
  let change;
  const { project, start, wait, runs } = await setup(t, true, async (folder) => {
    if (change === "switch branch") {
      await git(folder.path, "switch", "-c", "other");
    } else {
      await rename(join(folder.path, ".git"), join(folder.path, ".git-old"));
      await git(folder.path, "init", "-b", folder.branch);
      await cp(join(project, ".git", "objects"), join(folder.path, ".git", "objects"), { recursive: true });
      await git(folder.path, "update-ref", "HEAD", folder.base);
    }
  });
  for (change of ["switch branch", "replace checkout"]) {
    assert.match((await wait(await start(change), "failed")).answer, /changed/);
  }
  assert.equal(runs.length, 0);
});

test("a branch tip changed before launch needs a new task", async (t) => {
  const { start, wait, runs } = await setup(t, true, async ({ path }) => {
    await git(path, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
      "commit", "--allow-empty", "-m", "Changed before launch");
    return true;
  });
  const id = await start("Check tip");
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("a linked parent cannot switch repositories before launch", async (t) => {
  const other = await taskFixture();
  t.after(other.cleanup);
  const { project, start, wait, runs } = await setup(t, true, async () => {
    await rename(join(project, ".git"), join(project, ".git-old"));
    await rename(join(other.project, ".git"), join(project, ".git"));
    return true;
  }, true);
  const id = await start("Linked parent");
  assert.match((await wait(id, "failed")).answer, /changed/);
  assert.equal(runs.length, 0);
});

test("a copy of the parent's Git directory at the same path blocks launch", async (t) => {
  const { project, start, wait, runs } = await setup(t, true, async () => {
    const metadata = join(project, ".git");
    await rename(metadata, metadata + "-old");
    await cp(metadata + "-old", metadata, { recursive: true });
    return true;
  });
  const id = await start("Same repository path");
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

test("the registered folder and branch must belong to the same worktree at launch", async (t) => {
  const { project, start, wait, runs } = await setup(t, true, async ({ path }) => {
    const sibling = path + "-other";
    await git(project, "worktree", "add", "--detach", sibling);
    const childGit = await git(path, "rev-parse", "--absolute-git-dir");
    const siblingGit = await git(sibling, "rev-parse", "--absolute-git-dir");
    await writeFile(join(childGit, "gitdir"), join(sibling, ".git") + "\n");
    await writeFile(join(siblingGit, "gitdir"), join(path, ".git") + "\n");
    return true;
  });
  const id = await start("Check registration");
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

test("default profile changes before launch invalidate the task", async (t) => {
  let change;
  const { start, wait, profile, runs, chat, store, snapshot, launchEnv } = await setup(t, true, () => change());
  for (const update of [
    () => mkdir(join(profile, ".codex")),
    () => writeFile(join(profile, ".codex", "auth.json"), "replaced before launch"),
  ]) {
    chat.agent.profile = profileKey("Codex", "", undefined, launchEnv);
    store.save(snapshot);
    change = update;
    assert.match((await wait(await start("Check the sign-in"), "failed")).answer, /account/);
  }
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

test("removing the saved parent profile before launch prevents it until verification and a new start", async (t) => {
  let remove = true;
  const { chat, store, snapshot, call, start, wait, runs } = await setup(t, true, () => {
    if (!remove) return;
    remove = false;
    delete chat.agent;
    store.save(snapshot);
  });
  const verified = chat.agent;
  const id = await start("Check my notes");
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

test("an agent starts, follows, redirects and cancels only its own chat's tasks", async (t) => {
  const { chat, controller, runs, wait } = await setup(t, true);
  const tasks = controller.agentTasks;
  const key = chat.taskKey;
  tasks.check(key, chat.id);
  assert.throws(() => tasks.check(key, "chat-2"), /parent project/);
  assert.throws(() => tasks.check(randomUUID(), chat.id), /parent project/);
  assert.throws(() => tasks.start(key, chat.id, { instruction: "Bad", effort: "maximum" }), /effort/);
  assert.throws(() => tasks.start(key, chat.id, { instruction: "Bad", model: "two words" }), /model/);
  assert.throws(() => tasks.start(key, "chat-2", { instruction: "Wrong chat" }), /parent project/);

  const first = tasks.start(key, chat.id, { instruction: "Review", model: "small-model", effort: "low" });
  assert.deepEqual(first, { id: first.id, stage: "starting", instruction: "Review", model: "small-model", effort: "low" });
  await wait(first.id, "working");
  assert.deepEqual([runs[0].model, runs[0].effort, runs[0].editable, runs[0].text], ["small-model", "low", "auto", "Review"]);
  const signal = new AbortController().signal;
  const pending = await tasks.wait(key, [first.id], 20, signal);
  assert.deepEqual(pending.map((task) => [task.stage, task.branch]), [["working", "syl/task-" + first.id]]);
  assert.throws(() => tasks.redirect(key, randomUUID(), "Elsewhere"), /No task/);
  assert.throws(() => tasks.redirect(randomUUID(), first.id, "Elsewhere"), /No task/);

  assert.equal(tasks.redirect(key, first.id, "Review again").stage, "redirecting");
  runs[0].reject(runs[0].signal.reason);
  runs[0].onExit();
  await wait(first.id, "working");
  assert.deepEqual([runs[1].text, runs[1].model], ["Review again", "small-model"]);
  const result = tasks.wait(key, undefined, 10_000, signal);
  runs[1].resolve({ answer: "Reviewed" });
  assert.deepEqual((await result).map((task) => [task.id, task.stage, task.result]), [[first.id, "complete", "Reviewed"]]);
  assert.throws(() => tasks.cancel(key, first.id), /changed/);

  const second = tasks.start(key, chat.id, { instruction: "Long job" });
  await wait(second.id, "working");
  assert.equal(runs[2].model, "");
  assert.equal(tasks.cancel(key, second.id).stage, "stopping");
  runs[2].reject(runs[2].signal.reason);
  await wait(second.id, "canceled");
  assert.deepEqual(tasks.list(key).map((task) => task.stage), ["complete", "canceled"]);
  assert.deepEqual(tasks.list(randomUUID()), []);
});

test("a wait returns when its turn ends", async (t) => {
  const { chat, controller, wait, runs } = await setup(t, true);
  const tasks = controller.agentTasks;
  const { id } = tasks.start(chat.taskKey, chat.id, { instruction: "Slow" });
  await wait(id, "working");
  const turn = new AbortController();
  const waiting = tasks.wait(chat.taskKey, [id], 60_000, turn.signal);
  turn.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(tasks.wait(chat.taskKey, [randomUUID()], 10, turn.signal), /No task/);
  runs[0].resolve({ answer: "Done" });
  await wait(id, "complete");
});

test("a chat runs at most eight unfinished tasks", async (t) => {
  const { chat, controller, runs, wait, call } = await setup(t, true);
  const tasks = controller.agentTasks;
  const ids = [];
  for (let i = 0; i < 8; i++) ids.push(tasks.start(chat.taskKey, chat.id, { instruction: "Task " + i }).id);
  assert.throws(() => tasks.start(chat.taskKey, chat.id, { instruction: "Ninth" }), /8 unfinished tasks/);
  assert.match((await call("start", { parent: chat.id, parentKey: chat.taskKey, text: "Ninth" })).error, /8 unfinished/);
  for (const id of ids) await wait(id, "working");
  runs.find((run) => run.text === "Task 0").resolve({ answer: "Done" });
  await wait(ids[0], "complete");
  const ninth = tasks.start(chat.taskKey, chat.id, { instruction: "Ninth" }).id;
  // Let every task finish so cleanup doesn't race their folders.
  await wait(ninth, "working");
  for (const run of runs) run.resolve({ answer: "Done" });
  for (const id of [...ids, ninth]) await wait(id, "complete");
});

test("tasks a draft's agent starts keep running when the draft is saved and deliver to the saved chat", async (t) => {
  const { chat, snapshot, store, controller, runs, wait, call, profile } = await setup(t, true);
  const draft = { ...chat, id: "draft-1", unsent: true, history: [] };
  delete draft.title;
  snapshot.rows = [{ chat: { ...draft, title: "" }, draft: "", inFlight: "Split the work", settled: false }];
  snapshot.selected = "draft-1";
  store.save(snapshot);
  const tasks = controller.agentTasks;
  const { id } = tasks.start(chat.taskKey, "draft-1", { instruction: "Part one" });
  await wait(id, "working");

  // The first reply saves the draft as a chat with the same key.
  const saved = { ...chat, id: "chat-2", history: [{ role: "user", text: "Split the work" }, { role: "assistant", text: "Started" }] };
  snapshot.rows = [{ chat: saved, draft: "", settled: false }];
  snapshot.selected = saved.id;
  controller.saving(snapshot);
  store.save(snapshot);
  assert.throws(() => tasks.check(chat.taskKey, "draft-1"), /parent project/);
  runs[0].resolve({ answer: "Part one done" });
  const done = await wait(id, "complete");

  assert.equal(deliverTask({ ...draft }, done), false);
  assert.equal(deliverTask(saved, done), true);
  assert.equal(saved.history.at(-1).task.parent, "chat-2");
  store.save(snapshot);
  assert.deepEqual(await call("ack", { id }), {});
  assert.deepEqual(createTaskStore(profile).load(), []);
  assert.deepEqual(tasks.list(chat.taskKey).map((task) => [task.id, task.stage, task.result]), [[id, "complete", "Part one done"]]);
});

test("a result goes only to a saved chat holding the task's key and records that chat", () => {
  const parentKey = randomUUID();
  const record = { id: randomUUID(), parentKey, provider: "Codex", instruction: "Check", stage: "complete", answer: "Done" };
  assert.ok(validTask(record));
  assert.ok(validTask({ ...record, parent: "chat-4" }));
  assert.ok(!validTask({ ...record, parent: "draft-4" }));
  assert.ok(!validTask({ ...record, model: "" }));
  const draft = { id: "draft-1", machineId: "local", unsent: true, taskKey: parentKey, history: [] };
  assert.equal(deliverTask(draft, record), false);
  assert.equal(deliverTask({ id: "chat-2", machineId: "local", taskKey: randomUUID(), history: [] }, record), false);
  const chat = { id: "chat-2", machineId: "local", taskKey: parentKey, history: [] };
  assert.equal(deliverTask(chat, record), true);
  const [message] = chat.history;
  assert.equal(message.task.parent, "chat-2");
  assert.ok(validTaskMessage(message, chat));
  assert.ok(!validTaskMessage(message, { ...chat, id: "chat-3" }));
});

test("an agent replying in a closed chat can start tasks, while delegating there still needs reopening", async (t) => {
  const { chat, snapshot, store, controller, runs, wait, call } = await setup(t, true);
  snapshot.rows[0].settled = true;
  store.save(snapshot);
  assert.match((await call("start", { parent: chat.id, parentKey: chat.taskKey, text: "Manual" })).error, /Reopen this chat first/);
  const { id } = controller.agentTasks.start(chat.taskKey, chat.id, { instruction: "From the reply" });
  await wait(id, "working");
  assert.deepEqual(await controller.agentTasks.wait(chat.taskKey, [], 60_000, new AbortController().signal), []);
  runs[0].resolve({ answer: "Done" });
  await wait(id, "complete");
});

// Runs tasks with the real runAgent and a Codex stand-in whose worker starts
// its own process group, holds the output and ends itself after 20 seconds.
async function heldTasks(t, script, holder = "setInterval(() => {}, 1000)") {
  const { chat, options, profile, store, snapshot } = await setup(t, true);
  chat.mode = "Full access";
  store.save(snapshot);
  const bin = join(profile, "bin");
  await mkdir(bin);
  await symlink(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  await writeFile(join(bin, "codex"), `#!${process.execPath}
require("node:fs").readFileSync(0);
require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(holder + "; setTimeout(() => process.exit(), 20000)")}],
  { stdio: ["ignore", "inherit", "ignore"], detached: true }).unref();
require("node:fs").writeFileSync(${JSON.stringify(join(profile, "holding"))}, "");
${script}
`, { mode: 0o700 });
  await mkdir(join(profile, "own"));
  const env = process.env;
  process.env = { HOME: profile, PATH: bin, TMPDIR: profile };
  t.after(() => { process.env = env; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = new EventEmitter();
  const run = (input) => runAgent({ ...input,
    onStart() { input.onStart?.(); events.emit("start"); },
    onExit() { input.onExit?.(); events.emit("exit"); } });
  const tasks = attachTasks({ ...options, run, store: createTaskStore(join(profile, "own")) }).agentTasks;
  const signal = new AbortController().signal;
  const stage = async (id, ms = 10) => (await tasks.wait(chat.taskKey, [id], ms, signal))[0];
  const holding = async () => {
    for (const since = Date.now(); !await access(join(profile, "holding")).then(() => true, () => false);) {
      assert.ok(Date.now() - since < 20_000, "The task's CLI never started its worker");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { tasks, chat, events, stage, holding };
}

test("a task settles 30 seconds after its CLI exits even when another process group holds the output", { timeout: 60_000 }, async (t) => {
  const lines = (...events) => events.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))});`).join("\n");
  for (const [name, script, expected, holder] of [
    ["answer", lines({ type: "item.completed", item: { type: "agent_message", text: "Answered" } }, { type: "turn.completed", usage: {} }),
      ["complete", "Answered"]],
    ["malformed JSON after exit", "", ["failed", /no complete answer/],
      `setInterval(() => {}, 1000); setTimeout(() => process.stdout.write("not json\\n"), 200)`],
    ["too much output", `process.stdout.write("x".repeat(4 * 1024 * 1024 + 1));`, ["failed", /too much output/]],
    ["exit code 7", "process.exitCode = 7;", ["failed", /couldn’t reply/]],
    ["SIGTERM", 'process.kill(process.pid, "SIGTERM");', ["failed", /couldn’t reply/]],
  ]) {
    await t.test(name, async (t) => {
      const { tasks, chat, events, stage } = await heldTasks(t, script, holder);
      const exited = once(events, "exit");
      const { id } = tasks.start(chat.taskKey, chat.id, { instruction: "Answer" });
      await exited;
      // Real time for the holder's late output.
      for (const until = Date.now() + 600; Date.now() < until;) await new Promise((resolve) => setImmediate(resolve));
      assert.equal((await stage(id)).stage, "working");
      t.mock.timers.tick(30_000);
      const task = await stage(id, 5_000);
      assert.equal(task.stage, expected[0], name);
      if (expected[1] instanceof RegExp) assert.match(task.result, expected[1]);
      else assert.equal(task.result, expected[1]);
    });
  }
});

test("a canceled task settles 30 seconds after its CLI exits despite a writer in another process group", { timeout: 60_000 }, async (t) => {
  const writer = `setInterval(() => process.stdout.write(${JSON.stringify(JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "x" } }) + "\n")}), 100)`;
  const { tasks, chat, events, stage, holding } = await heldTasks(t, "setInterval(() => {}, 1000);", writer);
  const exited = once(events, "exit");
  const { id } = tasks.start(chat.taskKey, chat.id, { instruction: "Long job" });
  await holding();
  assert.equal(tasks.cancel(chat.taskKey, id).stage, "stopping");
  await exited;
  for (const until = Date.now() + 300; Date.now() < until;) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  const task = await stage(id, 5_000);
  assert.deepEqual([task.stage, task.result], ["canceled", "Task canceled. Any changes remain in its working folder."]);
});

test("the user's redirect pins the new task provider, profile and model and rejects stale picker choices", async (t) => {
  const { chat, start, wait, call, runs, controller, profile } = await setup(t, true);
  const work = join(profile, "work");
  await mkdir(work);
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: work } }));
  const id = await start("Keep the branch");
  const first = await wait(id, "working");
  const { generation, choice: original } = (await call("list")).selections[id];
  assert.equal(original.provider, "Codex");
  const choice = { provider: "Claude Code", model: "haiku", effort: "low", account: "Work",
    profile: profileKey("Claude Code", "Work", { path: work }, { HOME: profile }) };
  const redirect = (choice) => call("redirect", { id, text: "Keep the branch", choice, generation,
    expectedParent: taskAgent(chat.model, chat.agent) });
  assert.match((await redirect({ ...choice, profile: "b".repeat(64) })).error, /sign-in changed/);
  assert.match((await redirect({ ...choice, provider: "Pi" })).error, /changed/);
  assert.equal(runs[0].signal.aborted, false);
  assert.deepEqual(await redirect(choice), {});
  assert.equal(runs[0].signal.aborted, true);
  runs[0].resolve({ answer: "Too late" });
  const next = await wait(id, "working");
  assert.deepEqual(next.folder, first.folder);
  assert.equal(runs[1].accountHome, work);
  assert.deepEqual([runs[1].provider, runs[1].model, runs[1].effort, runs[1].editable],
    ["Claude Code", "haiku", "low", "auto"]);
  assert.deepEqual(runs[1].history, []);
  assert.match((await redirect(original)).error, /changed/);
  assert.throws(() => controller.agentTasks.redirect(chat.taskKey, id, "Replace"), /Only the user/);
  assert.equal(runs[1].signal.aborted, false);
  runs[1].resolve({ answer: "Kept" });
  const done = await wait(id, "complete");
  assert.equal(done.answer, "Kept");
  assert.equal(deliverTask(chat, done), true);
  assert.equal(chat.history.at(-1).task.provider, choice.provider);
  assert.ok(!JSON.stringify(chat.history).includes(choice.profile));
});

test("a coordinator change invalidates a pending task choice at start and during redirect", async (t) => {
  const { chat, snapshot, store, start, wait, controller, call, runs } = await setup(t, true);
  chat.mission = { brief: "Keep each account separate." };
  store.save(snapshot);
  const id = await start("Do not interrupt");
  await wait(id, "working");
  const { choice, generation } = (await call("list")).selections[id];
  const before = taskAgent(chat.model, chat.agent);
  const request = { text: "From an old dialog", choice, expectedParent: before };
  const redirect = call("redirect", { ...request, id, generation });
  // The account lookup in redirect has yielded, but the task is still on its original attempt.
  chat.agent.model = "coder";
  const transfer = controller.saving(snapshot, chat.taskKey);
  store.save(snapshot);
  transfer();
  assert.match((await redirect).error, /coordinator changed/);
  const create = (expectedParent) =>
    call("start", { ...request, expectedParent, parent: chat.id, parentKey: chat.taskKey });
  assert.match((await create(before)).error, /coordinator changed/);
  assert.match((await create(undefined)).error, /coordinator changed/);
  assert.equal(runs[0].signal.aborted, false);
  assert.equal((await call("list")).tasks.length, 1);
  const updated = taskAgent(chat.model, chat.agent);
  const next = await create(updated);
  assert.ok(next.id, next.error);
  await wait(next.id, "working");
  assert.equal(runs[1].model, choice.model);
  for (const run of runs) run.resolve({ answer: "Done" });
  await wait(id, "complete");
  await wait(next.id, "complete");
});

test("a coordinator switch becomes effective on save, keeping its existing child pinned and revoking on access change", async (t) => {
  const { chat, snapshot, store, controller, runs, start, call, wait, launchEnv } = await setup(t, true);
  chat.mission = { brief: "Build the project" };
  chat.agent.model = "original";
  store.save(snapshot);
  const id = await start("Earlier task");
  await wait(id, "working");
  const earlier = structuredClone(snapshot);
  chat.model = "Antigravity";
  chat.agent = { ...agentDefaults, model: "garden", profile: profileKey("Antigravity", "", undefined, launchEnv) };
  controller.saving(snapshot, chat.taskKey); // simulate a failed write
  controller.saving(earlier);
  assert.equal(runs[0].signal.aborted, false);
  const switched = controller.saving(snapshot, chat.taskKey);
  store.save(snapshot);
  switched();
  controller.saving(snapshot);
  assert.equal(runs[0].signal.aborted, false);
  assert.deepEqual(await call("redirect", { id, text: "Again" }), {});
  runs[0].resolve({ answer: "Old" });
  await wait(id, "working");
  assert.equal(runs[1].provider, "Codex");
  assert.equal(runs[1].model, "original");
  const second = await start("Later task");
  await wait(second, "working");
  assert.equal(runs[2].provider, "Antigravity");
  assert.equal(runs[2].model, "garden");
  chat.mode = "Full access";
  controller.saving(snapshot, chat.taskKey);
  for (const run of runs.slice(1)) {
    assert.ok(run.signal.aborted);
    run.reject(run.signal.reason);
  }
  await wait(id, "canceled");
  await wait(second, "canceled");
});

test("switching to a named coordinator during Antigravity startup rechecks the parent without moving the child", async (t) => {
  const { chat, snapshot, store, options, profile, call, wait, launchEnv } = await setup(t, true);
  const bin = join(profile, "bin");
  const work = join(profile, "work");
  await mkdir(bin);
  await mkdir(work);
  await installAntigravity(bin);
  await symlink(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: work } }));
  const env = process.env;
  process.env = { HOME: profile, PATH: bin, TMPDIR: profile };
  t.after(() => { process.env = env; });
  chat.mission = { brief: "Preserve each task" };
  const original = structuredClone(chat);
  const choice = { provider: "Antigravity", model: "garden", effort: "", account: "",
    profile: profileKey("Antigravity", "", undefined, launchEnv) };
  let invalid;
  const controller = attachTasks({ ...options, run(input) {
    return runAgent({ ...input, onStart() {
      chat.model = "Claude Code";
      chat.agent = { ...agentDefaults, account: "Work", profile: invalid ? "b".repeat(64) :
        profileKey("Claude Code", "Work", { path: work }, launchEnv) };
      const transfer = controller.saving(snapshot, chat.taskKey);
      store.save(snapshot);
      transfer();
    } });
  } });
  for (invalid of [false, true]) {
    Object.assign(chat, structuredClone(original));
    store.save(snapshot);
    const text = invalid ? "Must not send" : "Keep the branch";
    const { id, error } = await call("start", { parent: chat.id, parentKey: chat.taskKey, text, choice,
      expectedParent: taskAgent(chat.model, chat.agent) });
    assert.ok(id, error);
    const task = await wait(id, invalid ? "failed" : "complete");
    assert.equal(task.provider, "Antigravity");
    assert.equal(store.load().rows[0].chat.agent.account, "Work");
    if (invalid) assert.match(task.answer, /sign-in changed/);
    else assert.equal(task.answer, "Ready 🌱 garden");
  }
  const sent = (await readFile(join(bin, "agy-calls"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(sent.length, 1);
  assert.match(sent[0].input, /Keep the branch/);
});

test("a chosen task profile cannot override parent verification, route to the Pi or increase access", async (t) => {
  const { chat, profile, call, wait, runs } = await setup(t);
  const create = (provider, profile) => call("start", { parent: chat.id, parentKey: chat.taskKey,
    text: "Inspect", choice: { provider, profile, account: "", model: "", effort: "" },
    expectedParent: taskAgent(chat.model, chat.agent) });
  assert.match((await create("Pi", chat.agent.profile)).error, /Verify/);
  assert.match((await create("OpenRouter", chat.agent.profile)).error, /Verify/);
  assert.match((await create("Antigravity", chat.agent.profile)).error, /requires/);
  const claude = profileKey("Claude Code", "", undefined, { HOME: profile });
  const { id } = await create("Claude Code", claude);
  await wait(id, "working");
  assert.equal(runs[0].editable, false);
  runs[0].resolve({ answer: "OK" });
  await wait(id, "complete");
  await mkdir(join(profile, ".codex"));
  const bad = await create("Claude Code", claude);
  assert.match((await wait(bad.id, "failed")).answer, /sign-in changed/);
  assert.equal(runs.length, 1);
});
