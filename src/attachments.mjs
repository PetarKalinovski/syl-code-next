import { LiveAccessDenied } from "./phone-pairing.mjs";

const mib = 1024 * 1024;
export const limits = { files: 8, totalMiB: 20, imageMiB: 10, textKiB: 128 };
const images = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const pending = /^pending-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:-[a-z0-9]{1,10})?$/i;

export function frameTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const minutes = Math.floor(ms / 60000);
  const pad = (num) => String(num).padStart(2, "0");
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes) +
    ":" + pad(Math.floor(ms / 1000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}

export function fileInfo({ name, type, sizeBytes, mimeType }) {
  if (typeof name !== "string" || !name || name !== name.trim() || name.length > 255 ||
      name === "." || name === ".." || /[\\/\p{Cc}\p{Cf}\p{Zp}\p{Zl}]/u.test(name) ||
      typeof mimeType !== "string" || mimeType.length > 100 || !/^[\w.+-]+\/[\w.+-]+$/.test(mimeType))
    throw new Error("Choose a file with a plain name and a valid file type.");
  if (type !== (images.has(mimeType) ? "image" : "file"))
    throw new Error("The attachment type changed. Choose the file again.");
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) throw new Error("Choose a nonempty file.");
  if (type === "image" && sizeBytes > limits.imageMiB * mib) throw new Error("Choose an image up to 10 MiB.");
  return { name, type, sizeBytes, mimeType };
}

export function picked(file) {
  const mimeType = file.type?.toLowerCase().split(";")[0] || "application/octet-stream";
  if (mimeType.startsWith("image/") && !images.has(mimeType) && mimeType !== "image/svg+xml")
    throw new Error("Use PNG, JPEG, GIF or WebP for photos.");
  return fileInfo({ name: file.name, type: images.has(mimeType) ? "image" : "file", sizeBytes: file.size, mimeType });
}

// IPC copies the bytes, so bound the whole selection before reading even the first file.
export function checkFiles(files) {
  if (!Array.isArray(files) || files.length > limits.files) throw new Error("Attach up to eight files.");
  if (files.reduce((n, file) => n + fileInfo(file).sizeBytes, 0) > limits.totalMiB * mib)
    throw new Error("Choose files totaling up to 20 MiB.");
}

export function checkedBytes(files) {
  checkFiles(files);
  return files.map((file) => {
    const { bytes } = file;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== file.sizeBytes)
      throw new Error("Couldn’t read the whole file. Select it again.");
    return { ...fileInfo(file), bytes };
  });
}

export function messageFiles(message) {
  if (!Array.isArray(message?.attachments)) return [];
  return message.attachments.slice(0, 100).flatMap((item) => {
    try { return [fileInfo(item)]; } catch { return []; }
  });
}

export function confirmsFiles(received, expected) {
  return !expected?.length || (received?.length === expected.length && expected.every((file, index) =>
    ["name", "type", "sizeBytes", "mimeType"].every((field) => file[field] === received[index][field])));
}

export class UploadFailed extends Error {
  constructor() {
    super("Upload failed. Check file support on this host.");
  }
}

// The host copies a pending upload during dispatch. Its signed URL never leaves
// this call. A disconnected host sweeps any pending copies we couldn't release.
export async function withUploads(session, call, files, { signal, check, progress }, dispatch) {
  if (files === undefined) return dispatch([]);
  const attachments = [];
  const issued = [];
  try {
    try {
      const selection = checkedBytes(files);
      if (!selection.length) throw new UploadFailed();
      for (const { bytes, ...metadata } of selection) {
        signal.throwIfAborted();
        await check();
        signal.throwIfAborted();
        progress?.(attachments.length, selection.length);
        const { attachmentId, expiresAt, relativeUrl } = await call("attachments.createUploadUrl", metadata);
        if (typeof attachmentId !== "string" || !pending.test(attachmentId) || issued.includes(attachmentId) ||
            !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new UploadFailed();
        issued.push(attachmentId);
        await check({ issued: true });
        signal.throwIfAborted();
        await session.upload(relativeUrl, bytes, signal);
        signal.throwIfAborted();
        attachments.push({ id: attachmentId, ...metadata });
        progress?.(attachments.length, selection.length);
      }
    } catch (error) {
      if (error instanceof LiveAccessDenied) throw error;
      throw new UploadFailed();
    }
    return await dispatch(attachments);
  } finally {
    for (const attachmentId of issued)
      void call("attachments.delete", { attachmentId }).catch(() => {});
  }
}
