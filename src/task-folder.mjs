import { execFile } from "node:child_process";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep, delimiter } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { validSessionId } from "./agent-options.mjs";

const exec = promisify(execFile);
const changed = () => new Error("The task folder or branch changed. Check the saved path before continuing.");

async function git(cwd, ...args) {
  const child = exec("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    cwd, timeout: 90000, maxBuffer: 512 * 1024,
    env: {
      PATH: (process.env.PATH || "").split(delimiter).filter(isAbsolute).join(delimiter) || "/dev/null",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
      GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C",
    },
  });
  child.child.stdin.end();
  return (await child).stdout.replace(/\n$/, "");
}

async function identity(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || await realpath(path) !== path) throw changed();
  return { root: path, path, device: info.dev.toString(), inode: info.ino.toString() };
}

async function checkIdentity(expected) {
  const current = await identity(expected.path);
  if (current.device !== expected.device || current.inode !== expected.inode) throw changed();
}

// The folders that make up a checkout: its files, its own Git folder and the one
// it shares with other worktrees. Normal Git use never replaces any of them.
async function checkout(path) {
  const [root, own, common] = await Promise.all(["--show-toplevel", "--git-dir", "--git-common-dir"]
    .map((name) => git(path, "rev-parse", "--path-format=absolute", name)));
  if (root !== path) throw changed();
  return { folder: await identity(root), own: await identity(own), common: await identity(common) };
}

async function checkCheckout(expected) {
  if (!isDeepStrictEqual(await checkout(expected.folder.path), expected)) throw changed();
}

// Git reads every registered worktree when it adds or lists one, and stops if
// another command is still writing its entry. Tasks sharing a repository take turns.
const turns = new Map();
async function inTurn(repository, work) {
  const turn = (turns.get(repository) ?? Promise.resolve()).then(work);
  const settled = turn.catch(() => {});
  turns.set(repository, settled);
  try {
    return await turn;
  } finally {
    if (turns.get(repository) === settled) turns.delete(repository);
  }
}

export async function taskFolder(profile, project, id, signal, remember) {
  if (!validSessionId(id)) throw new Error("Invalid task ID.");
  const home = join(await realpath(profile), "task-folders");
  const fromProject = relative(project.path, home);
  if (fromProject !== ".." && !fromProject.startsWith(".." + sep))
    throw new Error("Choose a project outside the Syl Code Next profile.");
  const branch = "syl/task-" + id;
  const path = join(home, id);
  let base, source;
  try {
    source = await checkout(project.path);
    base = await git(project.path, "rev-parse", "--verify", "HEAD^{commit}");
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw new Error();
  } catch {
    throw new Error("Open the top folder of a local Git repository with a commit first.");
  }

  await mkdir(home, { recursive: true, mode: 0o700 });
  const folders = await identity(home);
  signal.throwIfAborted();
  return inTurn(source.common.path, async () => {
    // Nothing checked before the wait still counts. The task may have been
    // canceled, or the project or the folder for tasks replaced.
    signal.throwIfAborted();
    try {
      await checkIdentity(project);
      await checkCheckout(source);
    } catch {
      throw new Error("The project’s Git repository changed. Open the project again before starting a task.");
    }
    await checkIdentity(folders);
    await mkdir(path, { mode: 0o700 });
    const folder = await identity(path);
    signal.throwIfAborted();
    remember({ path, branch, base });
    // Let Git finish registration even on cancel. Never automatically remove a
    // worktree, including a partial one that may already contain user edits.
    try {
      await git(project.path, "worktree", "add", "--no-track", "-b", branch, path, base);
      const task = await checkout(path);
      if (!isDeepStrictEqual([task.folder, task.common], [folder, source.common])) throw changed();
      return { ...folder, base, branch, source, task };
    } catch {
      throw new Error("Couldn’t prepare the branch. Check the repository and task folder.");
    }
  });
}

export async function checkTaskFolder(folder, expectedHead) {
  const { path, base, branch, source, task } = folder;
  const ref = "refs/heads/" + branch;
  try {
    // Check everything in one turn, so nothing can go stale during a wait.
    return await inTurn(source.common.path, async () => {
      await checkCheckout(source);
      await checkCheckout(task);
      const head = await git(path, "rev-parse", "--verify", "HEAD^{commit}");
      if ((expectedHead && head !== expectedHead) ||
          await git(path, "symbolic-ref", "--quiet", "--no-recurse", "HEAD") !== ref) throw changed();
      if (!expectedHead) await git(path, "merge-base", "--is-ancestor", base, head);
      const worktrees = await git(source.folder.path, "worktree", "list", "--porcelain", "-z");
      if (!worktrees.split("\0\0").some((record) => {
        const fields = record.split("\0");
        return fields[0] === "worktree " + path && fields.includes("branch " + ref) && fields.includes("HEAD " + head);
      })) throw changed();
      return head;
    });
  } catch {
    throw changed();
  }
}
