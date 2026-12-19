import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { captureFiles, changedFiles, pinEdit, undoFile } from "../src/change-files.mjs";
import { lineChanges } from "../src/change-diff.mjs";

const expired = "This review is no longer available. Check the project for current changes.";
const changed = "The original project changed. No files were modified.";
const busy = "Wait for the current project edit to finish.";
const overlaps = (a, b) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);

function relativePath(base, path) {
  if (typeof path !== "string" || !path.isWellFormed() || /[\x00-\x1f\x7f]/.test(path) ||
      path.split(sep).includes("..")) return;
  const name = isAbsolute(path) ? relative(base, path) : path.replace(/^\.\//, "");
  if (!name || isAbsolute(name) || name.split(sep).some((part) => !part || part === ".." || part === ".")) return;
  return name;
}

export function attachReviews({ ipcMain, trusted, verifyGrant, confirmUndo }) {
  const reviews = new Map();
  const editing = new Set();

  function reserveProject(path) {
    if ([...editing].some((active) => overlaps(active.path, path))) return;
    const lock = { path, exclusive: true };
    editing.add(lock);
    return () => editing.delete(lock);
  }

  async function begin(grant, signal) {
    const entry = { path: grant.path };
    for (const other of editing) {
      if (!overlaps(other.path, entry.path)) continue;
      if (other.exclusive) throw new Error(busy);
      // Two simultaneous writers cannot reliably attribute edits to one answer.
      other.overlap = entry.overlap = true;
    }
    editing.add(entry);
    const reports = new Map();
    let partial = false;
    const snapshot = !entry.overlap && await captureFiles(grant, signal).catch(() => null);
    return {
      report(path, deleted = false) {
        const name = relativePath(grant.path, path);
        if (!name || name.length > 1024 || (reports.size >= 64 && !reports.has(name))) partial = true;
        else reports.set(name, pinEdit(grant, name, deleted));
      },
      release() { editing.delete(entry); },
      async finish() {
        if (!reports.size && !partial) return;
        if (!snapshot || entry.overlap) return { files: [], partial: true };
        const names = [...reports.keys()].filter((name) => reports.get(name));
        if (names.length !== reports.size) partial = true;
        const result = await changedFiles(grant, snapshot, names, signal).catch(() => null);
        signal.throwIfAborted();
        if (!result || entry.overlap) return { files: [], partial: true };
        // A file can change again while the CLI is still composing its answer.
        const files = result.files.filter((file) => reports.get(file.path)?.(file));
        partial ||= result.partial || files.length !== result.files.length;
        if (!files.length) return partial ? { files: [], partial } : undefined;
        const token = randomUUID();
        if (reviews.size >= 16) reviews.delete(reviews.keys().next().value);
        reviews.set(token, { grant, files, undone: new Set() });
        return {
          token, partial, files: files.map(({ path, before, after }) => ({
            path, kind: before === null ? "Added" : after === null ? "Deleted" : "Modified",
          })),
        };
      },
    };
  }

  ipcMain.handle("syl:review", async (event, action, token, index, project) => {
    if (!trusted(event) || !["read", "undo"].includes(action) ||
        typeof token !== "string" || !Number.isSafeInteger(index) || index < 0) return { error: expired };
    const review = reviews.get(token);
    const file = review?.files[index];
    if (!file) return { error: expired };
    const { grant, undone } = review;
    async function verify() {
      if (grant.path !== project?.path) throw new Error(changed);
      const current = await verifyGrant(project.root, project.path);
      if (reviews.get(token) !== review) throw new Error(expired);
      if (grant.device !== current.device || grant.inode !== current.inode ||
          grant.path !== current.path) throw new Error(changed);
    }

    try {
      await verify();
      if (action === "read") {
        return { diff: lineChanges(file.before, file.after), undone: undone.has(index) };
      }
      if (undone.has(index)) return { error: "This file was already undone." };
      const release = reserveProject(grant.path);
      if (!release) return { error: busy };
      try {
        const allowed = await confirmUndo({
          project: grant.path, path: file.path, remove: file.before === null,
        });
        if (!allowed) return { cancelled: true };
        await verify();
        await undoFile(grant, file);
        undone.add(index);
        return { undone: true };
      } finally {
        release();
      }
    } catch (error) {
      return { error: error.message || "Couldn’t access the original project." };
    }
  });

  return { begin, reserveProject, clear() { reviews.clear(); } };
}
