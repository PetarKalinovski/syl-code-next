import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { git, taskFixture } from "../desktop/task-fixture.mjs";
import { checkTaskFolder, taskFolder } from "../src/task-folder.mjs";

const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const searchPath = process.env.PATH;

// Git writes a new worktree's registration in steps. Any other worktree command
// that meets the still empty commondir file stops with "failed to read". This
// stand-in holds that moment open before each "worktree add" by the real Git.
const slowGit = `#!/bin/sh
case " $* " in *" worktree add "*)
  common="$('${realGit}' rev-parse --path-format=absolute --git-common-dir)"
  entry="$common/worktrees/half-$$"
  mkdir -p "$entry" && echo "$entry/.git" > "$entry/gitdir" && : > "$entry/commondir"
  while [ -e "$common/hold" ]; do sleep 0.02; done
  if mkdir "$common/first" 2>/dev/null; then
    # Run into another command's entry if one can exist at the same time.
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ "$(ls "$common/worktrees" | grep -c half-)" -gt 1 ] && break
      sleep 0.03
    done
  else
    sleep 0.3
  fi
  rm -r "$entry"
esac
exec '${realGit}' "$@"
`;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function setup(t) {
  const { project: path, profile, cleanup } = await taskFixture();
  const linkedPath = path + "-linked";
  await git(path, "worktree", "add", "--detach", linkedPath);
  await git(linkedPath, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "linked");
  const bin = join(profile, "bin"), hold = join(path, ".git/hold"), folders = join(profile, "task-folders");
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
  const start = ({ signal = new AbortController().signal, id = randomUUID(), from = project } = {}) =>
    taskFolder(profile, from, id, signal, () => {});
  // Keep one start inside its Git command, so that everything after it waits.
  const block = async (options) => {
    await writeFile(hold, "");
    const started = start(options);
    started.catch(() => {});
    const deadline = Date.now() + 10_000;
    while (!(await readdir(join(path, ".git/worktrees"))).some((name) => name.startsWith("half-"))) {
      assert.ok(Date.now() < deadline, "The stand-in Git never reached its half-written worktree record");
      await pause(10);
    }
    return { started, release: () => rm(hold) };
  };
  return { path, linked, folders, start, block };
}

const outcomes = async (promises) => (await Promise.allSettled(promises)).map(({ status, reason }) => reason?.message ?? status);
const branches = (cwd) => git(cwd, "branch", "--list", "--format=%(refname:short)", "syl/task-*");

test("tasks started at the same moment each get their own branch", async (t) => {
  const { path, linked, start } = await setup(t);
  // Two folders of one repository share its records, so they take turns too.
  const tips = [await git(path, "rev-parse", "HEAD"), await git(linked.path, "rev-parse", "HEAD")];
  assert.notEqual(tips[0], tips[1]);
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => start(i % 2 ? { from: linked } : {})));
  const failed = results.filter((result) => result.status === "rejected");
  console.log(failed.length ? "A task failed because others were starting" : "All eight tasks started together got their own branch");
  assert.deepEqual(failed.map((result) => result.reason.message), []);
  const folders = results.map((result) => result.value);
  assert.equal(new Set(folders.map((folder) => folder.path)).size, 8);
  for (const [i, folder] of folders.entries()) {
    assert.equal(await git(folder.path, "rev-parse", "HEAD"), tips[i % 2]);
    assert.equal(await git(folder.path, "symbolic-ref", "--short", "HEAD"), folder.branch);
    assert.equal(await checkTaskFolder(folder, tips[i % 2]), tips[i % 2]);
  }
  assert.deepEqual((await branches(path)).split("\n").sort(), folders.map((folder) => folder.branch).sort());
});

test("a running task can be checked while another one starts", async (t) => {
  const { start, block } = await setup(t);
  const running = await start();
  const { started, release } = await block();
  const checks = [checkTaskFolder(running, running.base), checkTaskFolder(running)];
  await pause(200);
  await release();
  assert.deepEqual(await outcomes([...checks, started]), ["fulfilled", "fulfilled", "fulfilled"]);
});

test("a task canceled while waiting leaves nothing behind, and a failed one doesn't hold up the next", async (t) => {
  const { path, folders, start, block } = await setup(t);
  const taken = randomUUID(), canceled = randomUUID(), stop = new AbortController(), order = [];
  await git(path, "branch", "syl/task-" + taken);
  const { started: failing, release } = await block({ id: taken });
  failing.catch(() => order.push("failed"));
  const waiting = start({ id: canceled, signal: stop.signal });
  const next = start();
  next.then(() => order.push("started"), () => {});
  const outcome = outcomes([failing, waiting, next]);
  await pause(300);
  assert.deepEqual(await readdir(folders), [taken], "Only the task whose turn it is may have a folder");
  stop.abort(new Error("Canceled."));
  await release();
  assert.deepEqual(await outcome, ["Couldn’t prepare the branch. Check the repository and task folder.", "Canceled.", "fulfilled"]);
  assert.deepEqual(order, ["failed", "started"]);
  assert.ok(!(await branches(path)).includes(canceled));
  assert.ok(!(await readdir(folders)).includes(canceled));
});

test("a repository replaced while a task waits is never changed", async (t) => {
  const refused = "The project’s Git repository changed. Open the project again before starting a task.";
  for (const replace of [
    // The same path now holds a copy of the repository.
    async ({ path }) => {
      await cp(join(path, ".git"), path + "-copy.git", { recursive: true });
      await rename(join(path, ".git"), path + "-original.git");
      await rename(path + "-copy.git", join(path, ".git"));
    },
    // The linked folder now belongs to a copy elsewhere.
    async ({ path, linked }) => {
      await cp(join(path, ".git"), path + "-copy.git", { recursive: true });
      await writeFile(join(linked.path, ".git"), "gitdir: " + path + "-copy.git/worktrees/Notes-linked\n");
    },
  ]) {
    const fixture = await setup(t);
    const { path, linked, folders, start, block } = fixture;
    const { started, release } = await block();
    const id = randomUUID();
    const waiting = outcomes([start({ id, from: linked })]);
    await pause(300);
    await replace(fixture);
    await release();
    assert.deepEqual(await waiting, [refused]);
    await outcomes([started]);
    for (const repository of [path, linked.path]) assert.ok(!(await branches(repository)).includes(id));
    assert.ok(!(await readdir(folders)).includes(id));
  }
});

test("a task folder replaced while its check waits is refused", async (t) => {
  const { path, start, block } = await setup(t);
  const running = await start();
  const { started, release } = await block();
  const check = outcomes([checkTaskFolder(running, running.base)]);
  await pause(300);
  await cp(join(path, ".git"), path + "-copy.git", { recursive: true });
  await writeFile(join(running.path, ".git"), "gitdir: " + path + "-copy.git/worktrees/" + running.path.split("/").at(-1) + "\n");
  await release();
  assert.deepEqual(await check, ["The task folder or branch changed. Check the saved path before continuing."]);
  assert.equal((await started).parent, path);
});

test("a slow start in one repository doesn't delay another", async (t) => {
  const slow = await setup(t);
  const { started, release } = await slow.block();
  const other = await setup(t);
  assert.ok((await other.start()).branch);
  assert.equal(await Promise.race([started.then(() => "finished"), pause(50).then(() => "waiting")]), "waiting");
  await release();
  await started;
});
