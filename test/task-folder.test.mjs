import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";
import { git, taskFixture } from "../desktop/task-fixture.mjs";
import { checkTaskFolder, taskFolder } from "../src/task-folder.mjs";

const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const searchPath = process.env.PATH;
const projectChanged = "The project’s Git repository changed. Open the project again before starting a task.";
const taskChanged = "The task folder or branch changed. Check the saved path before continuing.";

// Git writes a new worktree's registration in steps. Any other worktree command
// that meets the still empty commondir file stops with "failed to read". This
// stand-in holds that moment open before each "worktree add" by the real Git,
// for as long as the hold file exists. It also logs every call.
const slowGit = `#!/bin/sh
here="$(dirname "$0")"
echo "$PWD $*" >> "$here/calls"
case " $* " in *" worktree add "*)
  common="$('${realGit}' rev-parse --path-format=absolute --git-common-dir)"
  entry="$common/worktrees/half-$$"
  mkdir -p "$entry" && echo "$entry/.git" > "$entry/gitdir" && : > "$entry/commondir"
  while [ -e "$here/hold" ]; do sleep 0.02; done
  if mkdir "$here/first" 2>/dev/null; then
    # Run into another command's entry if one can exist at the same time.
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ "$(ls "$common/worktrees" | grep -c half-)" -gt 1 ] && break
      sleep 0.03
    done
  else
    sleep 0.3
  fi
  rm -r "$entry"
  '${realGit}' "$@"
  code=$?
  echo added >> "$here/calls"
  exit $code
esac
exec '${realGit}' "$@"
`;

async function until(ready, missing) {
  const deadline = Date.now() + 10_000;
  while (!await ready()) {
    assert.ok(Date.now() < deadline, missing);
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function setup(t) {
  // Another fixture's stand-in may be holding its own start right now.
  process.env.PATH = searchPath;
  const { project: path, profile, cleanup } = await taskFixture();
  const linkedPath = path + "-linked";
  await git(path, "worktree", "add", "--detach", linkedPath);
  await git(linkedPath, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "linked");
  const bin = join(profile, "bin"), hold = join(bin, "hold"), folders = join(profile, "task-folders");
  await mkdir(bin);
  await writeFile(join(bin, "git"), slowGit, { mode: 0o700 });
  process.env.PATH = bin + ":" + searchPath;
  t.after(async () => {
    await rm(hold, { force: true });
    process.env.PATH = searchPath;
    await cleanup();
  });
  const grant = async (path) => {
    const { dev, ino } = await stat(path, { bigint: true });
    return { path, device: dev.toString(), inode: ino.toString() };
  };
  const project = await grant(path), linked = await grant(linkedPath);
  let begun = 0, joined = 0;
  const start = ({ stop = new AbortController(), id = randomUUID(), from = project } = {}) => {
    const { signal } = stop;
    begun++;
    // A start last looks at its signal, then joins the queue without a pause.
    signal.throwIfAborted = () => {
      delete signal.throwIfAborted;
      joined++;
      signal.throwIfAborted();
    };
    return taskFolder(profile, from, id, signal, () => {});
  };
  const queued = () => until(() => joined === begun, "A start never joined the queue");
  const halves = async (repository) =>
    (await readdir(join(repository, "worktrees"))).filter((name) => name.startsWith("half-")).map((name) => join(repository, "worktrees", name));
  // Keep one start inside its Git command, so that everything after it waits.
  const block = async (options) => {
    await writeFile(hold, "");
    const started = start(options);
    started.catch(() => {});
    await until(async () => (await halves(join(path, ".git"))).length, "The stand-in Git never reached its half-written worktree record");
    return { started, release: () => rm(hold) };
  };
  // Put a copy in a folder's place, except for the parts to keep. The result
  // puts the original back.
  const swap = async (folder, keep = []) => {
    const original = (part) => join(folder + "-original", relative(folder, part));
    await cp(folder, folder + "-copy", { recursive: true, verbatimSymlinks: true });
    await rename(folder, folder + "-original");
    await rename(folder + "-copy", folder);
    for (const part of keep) {
      await rm(part, { recursive: true });
      await rename(original(part), part);
    }
    return async () => {
      for (const part of keep) await rename(part, original(part));
      await rm(folder, { recursive: true });
      await rename(folder + "-original", folder);
      // The stand-in removed its half-written record from the copy only.
      for (const half of await halves(join(path, ".git"))) await rm(half, { recursive: true });
    };
  };
  // Make a worktree belong to a copy of its repository.
  const repoint = async (worktree) => {
    const pointer = join(worktree, ".git"), original = await readFile(pointer, "utf8"), copy = path + "-elsewhere.git";
    await cp(join(path, ".git"), copy, { recursive: true });
    await writeFile(pointer, original.replace(join(path, ".git"), copy));
    assert.notEqual(await readFile(pointer, "utf8"), original);
    return async () => {
      await writeFile(pointer, original);
      await rm(copy, { recursive: true });
    };
  };
  const ownGit = (worktree) => git(worktree, "rev-parse", "--absolute-git-dir");
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).split("\n");
  return { path, linked, folders, start, queued, block, swap, repoint, ownGit, calls };
}

const outcomes = async (promises) => (await Promise.allSettled(promises)).map(({ status, reason }) => reason?.message ?? status);
const branches = (cwd) => git(cwd, "branch", "--list", "--format=%(refname:short)", "syl/task-*");

test("tasks started at the same moment each get their own branch", async (t) => {
  // Print it last, so a long failure report can't push it out of saved evidence.
  let outcome = "The parallel start test didn't finish";
  process.on("exit", () => console.log(outcome));
  const { path, linked, start } = await setup(t);
  // Two folders of one repository share its records, so they take turns too.
  const tips = [await git(path, "rev-parse", "HEAD"), await git(linked.path, "rev-parse", "HEAD")];
  assert.notEqual(tips[0], tips[1]);
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => start(i % 2 ? { from: linked } : {})));
  const failed = results.filter((result) => result.status === "rejected");
  outcome = failed.length ? "A task failed because others were starting" : "All tasks started, but a folder, branch or commit was wrong";
  assert.deepEqual(failed.map((result) => result.reason.message), []);
  const folders = results.map((result) => result.value);
  assert.equal(new Set(folders.map((folder) => folder.path)).size, 8);
  for (const [i, folder] of folders.entries()) {
    assert.equal(await git(folder.path, "rev-parse", "HEAD"), tips[i % 2]);
    assert.equal(await git(folder.path, "symbolic-ref", "--short", "HEAD"), folder.branch);
    assert.equal(await checkTaskFolder(folder, tips[i % 2]), tips[i % 2]);
  }
  assert.deepEqual((await branches(path)).split("\n").sort(), folders.map((folder) => folder.branch).sort());
  outcome = "All eight tasks started together got their own branch";
});

test("a running task can be checked while another one starts", async (t) => {
  const { start, block } = await setup(t);
  const running = await start();
  const { started, release } = await block();
  // A check joins the queue as soon as it is called.
  const checks = [checkTaskFolder(running, running.base), checkTaskFolder(running)];
  await release();
  assert.deepEqual(await outcomes([...checks, started]), ["fulfilled", "fulfilled", "fulfilled"]);
});

test("a task canceled while waiting leaves nothing behind, and a failed one doesn't hold up the next", async (t) => {
  const { path, folders, start, queued, block } = await setup(t);
  const taken = randomUUID(), canceled = randomUUID(), stop = new AbortController(), order = [];
  await git(path, "branch", "syl/task-" + taken);
  const { started: failing, release } = await block({ id: taken });
  failing.catch(() => order.push("failed"));
  const waiting = start({ id: canceled, stop });
  const next = start();
  next.then(() => order.push("started"), () => {});
  const outcome = outcomes([failing, waiting, next]);
  await queued();
  assert.deepEqual(await readdir(folders), [taken], "Only the task whose turn it is may have a folder");
  stop.abort(new Error("Canceled."));
  await release();
  assert.deepEqual(await outcome, ["Couldn’t prepare the branch. Check the repository and task folder.", "Canceled.", "fulfilled"]);
  assert.deepEqual(order, ["failed", "started"]);
  assert.ok(!(await branches(path)).includes(canceled));
  assert.ok(!(await readdir(folders)).includes(canceled));
});

test("a start is refused if any part of its project is replaced while it waits", async (t) => {
  const { path, linked, folders, start, queued, block, swap, repoint, ownGit } = await setup(t);
  const linkedGit = await ownGit(linked.path);
  for (const [part, replace] of [
    ["the project folder", () => swap(linked.path)],
    ["the project's own Git folder", () => swap(linkedGit)],
    ["the shared Git folder", () => swap(join(path, ".git"), [linkedGit])],
    ["the repository it belongs to", () => repoint(linked.path)],
  ]) {
    const { started, release } = await block();
    const id = randomUUID();
    const waiting = outcomes([start({ id, from: linked })]);
    await queued();
    const restore = await replace();
    await release();
    assert.deepEqual(await waiting, [projectChanged], part);
    await outcomes([started]);
    for (const repository of [path, linked.path]) assert.ok(!(await branches(repository)).includes(id), part);
    assert.ok(!(await readdir(folders)).includes(id), part);
    await restore();
    assert.equal(await checkTaskFolder(await start({ from: linked })), await git(linked.path, "rev-parse", "HEAD"), part + " is back");
  }
});

test("a check is refused if any part of the task or its project is replaced while it waits", async (t) => {
  const { path, linked, start, block, swap, repoint, ownGit, calls } = await setup(t);
  const running = await start({ from: linked });
  const linkedGit = await ownGit(linked.path), runningGit = await ownGit(running.path);
  for (const [part, replace] of [
    ["the project folder", () => swap(linked.path)],
    ["the project's own Git folder", () => swap(linkedGit)],
    ["the project's repository", () => repoint(linked.path)],
    ["the task folder", () => swap(running.path)],
    ["the task's own Git folder", () => swap(runningGit)],
    ["the task's repository", () => repoint(running.path)],
    ["the shared Git folder", () => swap(join(path, ".git"), [linkedGit, runningGit])],
  ]) {
    const { started, release } = await block();
    const before = (await calls()).length;
    const check = outcomes([checkTaskFolder(running, running.base)]);
    const restore = await replace();
    await release();
    assert.deepEqual(await check, [taskChanged], part);
    await outcomes([started]);
    const during = (await calls()).slice(before - 1);
    const read = during.findIndex((call) => call.startsWith(linked.path + " ") || call.startsWith(running.path + " "));
    assert.ok(read === -1 || during.indexOf("added") < read, "A check must not read anything before its turn");
    await restore();
    assert.equal(await checkTaskFolder(running, running.base), running.base, part + " is back");
  }
});

test("a task never writes through a folder replaced while it waits", async (t) => {
  for (const replace of [symlink, async (elsewhere, folders) => rename(elsewhere, folders)]) {
    const { path, folders, start, queued, block } = await setup(t);
    // The start in progress fails on its own, so only the waiting one could write.
    const taken = randomUUID(), elsewhere = path + "-elsewhere";
    await git(path, "branch", "syl/task-" + taken);
    const { release } = await block({ id: taken });
    const id = randomUUID();
    const waiting = outcomes([start({ id })]);
    await queued();
    await mkdir(elsewhere);
    await rename(folders, folders + "-original");
    await replace(elsewhere, folders);
    await release();
    assert.deepEqual(await waiting, [taskChanged]);
    assert.deepEqual(await readdir(folders), [], "The replacement must stay untouched");
    assert.ok(!(await branches(path)).includes(id));
  }
});

test("a slow start in one repository doesn't delay another", async (t) => {
  const slow = await setup(t);
  const { started, release } = await slow.block();
  let finished = false;
  started.then(() => { finished = true; });
  const other = await setup(t);
  assert.ok((await other.start()).branch);
  assert.equal(finished, false);
  await release();
  await started;
});
