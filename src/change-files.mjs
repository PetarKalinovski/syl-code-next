import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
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

// Pin metadata before returning to the CLI stream. Waiting for another task,
// even within the same millisecond, can attribute a later write to this tool.
export function pinEdit(grant, name, deleted) {
  const parts = name.split("/");
  if (parts.length > 24 || Buffer.byteLength(name) > 1024 ||
      parts.some((part) => !part || part.startsWith("."))) return;
  let path = grant.path;
  const directories = [];
  try {
    for (const part of parts) {
      const parent = lstatSync(path, { bigint: true });
      if (!parent.isDirectory() || String(parent.dev) !== grant.device ||
          (!directories.length && String(parent.ino) !== grant.inode)) return;
      directories.push(String(parent.ino));
      path = join(path, part);
    }
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (deleted) {
      if (info) return;
    } else if (!info?.isFile() || info.nlink !== 1n || String(info.dev) !== grant.device) return;
    return ({ parents, version }) => {
      if (!directories.every((inode, i) => parents[i]?.[1] === inode)) return false;
      if (deleted) return version === null;
      if (!version) return false;
      const [device, inode, , mode, links, size, modified, changed] = version;
      return device === grant.device && inode === String(info.ino) &&
        mode === Number(info.mode) && links === Number(info.nlink) && size === Number(info.size) &&
        modified === String(info.mtimeNs) && changed === String(info.ctimeNs);
    };
  } catch {
    return;
  }
}

export async function previewFile(grant, path) {
  return request("preview", { grant, path });
}

export async function browseProject(grant, path, directory, signal) {
  if (typeof path !== "string" || path.length > 1024 || typeof directory !== "boolean")
    throw new Error("Choose a file or folder within this project.");
  try {
    return await request("browse", { grant, path, directory }, signal);
  } catch {
    signal?.throwIfAborted();
    throw new Error(directory ? "Cannot open this folder. Check the path and folder permissions."
      : "Preview unavailable. Choose a readable UTF-8 file up to 256 KB or a PNG, JPEG, GIF or WebP up to 4 MB.");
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
