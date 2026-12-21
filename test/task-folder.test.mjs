import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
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

async function setup(t) {
  const { project: path, profile, cleanup } = await taskFixture();
  await git(path, "worktree", "add", "--detach", path + "-linked");
  const bin = join(profile, "bin"), hold = join(path, ".git/hold");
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
  const project = await grant(path), linked = await grant(path + "-linked");
  const start = (signal = new AbortController().signal, id = randomUUID(), from = project) =>
    taskFolder(profile, from, id, signal, () => {});
  const half = async () => (await readdir(join(path, ".git/worktrees")).catch(() => [])).some((name) => name.startsWith("half-"));
  return { path, linked, profile, hold, start, half };
}

test("tasks started at the same moment each get their own branch", async (t) => {
  const { path, linked, start } = await setup(t);
  // Two folders of one repository share its records, so they take turns too.
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => start(undefined, undefined, i % 2 ? linked : undefined)));
  const failed = results.filter((result) => result.status === "rejected");
  console.log(failed.length ? "A task failed because others were starting" : "All eight tasks started together got their own branch");
  assert.deepEqual(failed.map((result) => result.reason.message), []);
  const folders = results.map((result) => result.value);
  assert.equal(new Set(folders.map((folder) => folder.path)).size, 8);
  for (const folder of folders) await checkTaskFolder(folder, folder.base);
  assert.equal((await git(path, "branch", "--list", "syl/task-*")).split("\n").length, 8);
});

test("a running task can be checked while another one starts", async (t) => {
  const { start } = await setup(t);
  const running = await start();
  const other = start();
  other.catch(() => {});
  const checks = await Promise.allSettled(Array.from({ length: 12 }, async (_, i) => {
    await new Promise((done) => setTimeout(done, i * 15));
    return checkTaskFolder(running, running.base);
  }));
  assert.deepEqual(checks.filter((check) => check.status === "rejected").map((check) => check.reason.message), []);
  await other;
});

test("a task canceled while waiting leaves nothing behind, and a failed one doesn't hold up the next", async (t) => {
  const { path, profile, hold, start, half } = await setup(t);
  await writeFile(hold, "");
  const first = start();
  while (!await half()) await new Promise((done) => setTimeout(done, 10));
  const taken = randomUUID(), stop = new AbortController();
  await git(path, "branch", "syl/task-" + taken);
  const canceled = start(stop.signal, "11111111-1111-4111-8111-111111111111");
  const failing = start(undefined, taken);
  const last = start();
  const outcome = Promise.allSettled([first, canceled, failing, last]);
  await new Promise((done) => setTimeout(done, 300));
  stop.abort(new Error("Canceled."));
  await rm(hold);
  assert.deepEqual((await outcome).map(({ status, reason }) => reason?.message ?? status),
    ["fulfilled", "Canceled.", "Couldn’t prepare the branch. Check the repository and task folder.", "fulfilled"]);
  assert.equal(await git(path, "branch", "--list", "syl/task-11111111*"), "");
  assert.ok(!(await readdir(join(profile, "task-folders"))).includes("11111111-1111-4111-8111-111111111111"));
});

test("a slow start in one repository doesn't delay another", async (t) => {
  const slow = await setup(t);
  await writeFile(slow.hold, "");
  const waiting = slow.start();
  while (!await slow.half()) await new Promise((done) => setTimeout(done, 10));
  const other = await setup(t);
  assert.ok((await other.start()).branch);
  await rm(slow.hold);
  await waiting;
});
