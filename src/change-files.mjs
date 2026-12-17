import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const helper = fileURLToPath(new URL("./change_files.py", import.meta.url));
const unavailable = "Cannot review these edits. Check the project folder and /usr/bin/python3.";

async function request(action, input, signal, snapshot) {
  signal?.throwIfAborted();
  try {
    const header = JSON.stringify(input) + "\n";
    const job = run("/usr/bin/python3", ["-I", "-S", "-B", "-X", "utf8", helper, action], {
      encoding: "buffer", signal, maxBuffer: 32 * 1024 * 1024,
      // Never interrupt a restore between moving the original and publishing the replacement.
      timeout: action === "undo" ? 0 : 5_000,
    });
    // File contents stay out of argv, environment, logs and saved workspace data.
    job.child.stdin.on("error", () => {}); // The child may exit before consuming the snapshot.
    job.child.stdin.write(header);
    job.child.stdin.end(snapshot);
    const { stdout } = await job;
    return action === "capture" ? stdout : JSON.parse(stdout);
  } catch {
    signal?.throwIfAborted();
    throw new Error(unavailable);
  }
}

export async function captureFiles(grant, signal) {
  return request("capture", { grant }, signal);
}

export async function changedFiles(grant, snapshot, paths, signal) {
  signal?.throwIfAborted();
  if (!Array.isArray(paths) || !Buffer.isBuffer(snapshot)) return { files: [], partial: true };
  if (!paths.length) return { files: [], partial: false };
  const names = paths.slice(0, 64).filter((name) => typeof name === "string" && name.length <= 1024);
  try {
    const result = await request("changes", { grant, paths: [...new Set(names)] }, signal, snapshot);
    return { files: result.files, partial: result.partial || names.length < paths.length };
  } catch {
    signal?.throwIfAborted();
    return { files: [], partial: true };
  }
}

export async function undoFile(grant, file) {
  const { error } = await request("undo", { grant, file });
  if (error) throw new Error(error);
}
