import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createLocalFolders } from "./local-folders.mjs";
import { suggestCloneName } from "./projects.mjs";

const run = promisify(execFile);
const helper = fileURLToPath(new URL("./clone_at.py", import.meta.url));
const githubName = /^\w[\w-]*\/(?!\.{1,2}$)[\w.-]+$/;

export function gitEnvironment() {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  // A Finder launch can have only system tools. Preserve deliberately restricted PATHs.
  if (process.platform === "darwin" && process.versions.electron && paths.includes("/usr/bin")) {
    paths.push("/opt/homebrew/bin", join(homedir(), ".local/bin"), "/usr/local/bin");
  }
  return {
    ...process.env,
    PATH: paths.join(delimiter) || "/dev/null",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
  };
}

function cancelled() {
  return new DOMException("Request cancelled.", "AbortError");
}

export async function listRepositories(signal) {
  if (signal?.aborted) throw cancelled();
  const env = gitEnvironment();
  const gh = env.PATH.split(delimiter).map((dir) => join(dir, "gh")).find(existsSync);
  const args = [
    "api",
    "--hostname", "github.com",
    "--paginate",
    "user/repos?visibility=all&affiliation=owner,collaborator,organization_member&per_page=100&sort=updated",
    "--jq", ".[].full_name",
  ];
  let output;
  try {
    if (!gh) throw new Error();
    const request = run(gh, args, { env, signal, timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
    request.child.stdin?.end();
    output = (await request).stdout;
  } catch {
    if (signal?.aborted) throw cancelled();
    throw new Error("Could not list repositories. Install gh and check gh auth status on github.com.");
  }
  const names = output.split(/\r?\n/).filter(Boolean);
  if (names.some((name) => !githubName.test(name))) {
    throw new Error("GitHub returned an invalid repository name.");
  }
  return [...new Set(names)];
}

function remote(repository) {
  if (!suggestCloneName(repository)) return;
  const source = repository.trim().replace(/\/$/, "");
  if (githubName.test(source)) {
    return source.replace(/\.git$/i, "") + ".git";
  }
  if (/^https:\/\//i.test(source)) return "https://" + source.slice(8);
  if (/^git@[^:]+:[^-]/i.test(source)) return "git@" + source.slice(4);
}

export async function cloneRepository({ repository, parent, name, signal }, scope) {
  if (signal?.aborted) throw cancelled();
  if (signal != null && !(signal instanceof AbortSignal)) {
    throw new Error("Could not start the clone request.");
  }
  const source = remote(repository);
  if (!source) throw new Error("Enter owner/repo or an HTTPS or git@ repository address.");
  const folders = scope ?? (await createLocalFolders(parent));
  const destination = name === undefined ? suggestCloneName(repository) : name;

  async function cloneAt(parts) {
    if (signal?.aborted) throw cancelled();
    const args = ["-I", "-S", "-B", "-X", "utf8", helper, source, ...parts];
    const job = run("/usr/bin/python3", args, { env: gitEnvironment() });
    // Wait for the helper to reap Git and remove its private staging directory before returning.
    const stop = () => job.child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    let code;
    try {
      code = (await job).stdout.trim();
    } catch {
      if (signal?.aborted) throw cancelled();
      throw new Error("Cannot run the clone helper. Check that /usr/bin/python3 is installed.");
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    if (code === "CANCELLED") throw cancelled();
    if (code === "NO_GIT") throw new Error("Install Git on this computer to clone a repository.");
    if (code === "GIT_FAILED") {
      throw new Error("Could not clone. Check the repository address, your access and connection.");
    }
    return code;
  }

  return folders.create(scope ? parent : folders.root, [destination], cloneAt);
}
