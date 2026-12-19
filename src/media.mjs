// Only inline, non-document formats. The server also checks the physical file.
const types = new Map(Object.entries({
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  gif: "image/gif", avif: "image/avif", mp4: "video/mp4", m4v: "video/mp4",
  webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg", m4a: "audio/mp4",
  mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac",
  aac: "audio/aac", opus: "audio/ogg", weba: "audio/webm",
}));
const allowed = new Set(types.values());
const fileType = (name) => types.get(/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase());
const safe = (s) => typeof s === "string" && s.trim() && s.trim() === s &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/u.test(s);

function attachment(a) {
  if ((a?.type !== "image" && a?.type !== "file") || typeof a.id !== "string" ||
      !/^[\w-]{1,128}$/.test(a.id) || !safe(a.name) || a.name.length > 255 ||
      a.name.includes("/") || !Number.isSafeInteger(a.sizeBytes) || a.sizeBytes < 1 ||
      typeof a.mimeType !== "string") return;
  const declared = a.mimeType.split(";")[0].trim().toLowerCase();
  const mimeType = declared === "application/octet-stream" ? fileType(a.name) : declared;
  if (!allowed.has(mimeType) || (a.type === "image" && !mimeType.startsWith("image/"))) return;
  return { id: a.id, name: a.name, mimeType, sizeBytes: a.sizeBytes };
}

export function mediaPath(raw, root) {
  if (!safe(root) || !root.startsWith("/") || root.startsWith("//") || root === "/" ||
      !safe(raw) || raw.length > 3072) return;
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return;
  }
  const prefix = root.replace(/\/+$/, "") + "/";
  if (path.startsWith(prefix)) path = path.slice(prefix.length);
  if (path.startsWith("./")) path = path.slice(2);
  if (!safe(path) || path.length > 1024 || /[?#:%]/.test(path) || !fileType(path) ||
      path.split("/").some((part) => !safe(part) || part.length > 255 || /^[.~]/.test(part))) return;
  return path;
}

export function messageMedia(message, workspaceRoot) {
  const media = [];
  if (Array.isArray(message.attachments)) {
    for (const a of message.attachments.slice(0, 100)) {
      const item = attachment(a);
      if (item && !media.some((m) => m.id === item.id)) media.push(item);
    }
  }
  if (workspaceRoot && typeof message.text === "string") {
    for (const link of message.text.matchAll(/\]\((?:<([^<>\n]+)>|([^()\n]+))\)/g)) {
      if (media.length >= 100) break;
      const path = mediaPath(link[1] ?? link[2], workspaceRoot);
      if (path && !media.some((m) => m.path === path))
        media.push({ path, name: path.split("/").at(-1), mimeType: fileType(path) });
    }
  }
  return media;
}

export function sameMedia(a, b) {
  return Boolean(a && b && ["id", "path", "name", "mimeType", "sizeBytes"].every((k) => a[k] === b[k]));
}

export function mediaResource(item, root) {
  if (item.id) return {
    _tag: "attachment", attachmentId: item.id, fileName: item.name,
    mimeType: item.mimeType, disposition: "inline",
  };
  // The draft-workspace-file path checks symlink containment for video and audio
  // too. media-file accepts absolute paths outside the workspace.
  if (!item.path || mediaPath(item.path, root) !== item.path) throw new Error("Invalid preview.");
  return { _tag: "draft-workspace-file", cwd: root, path: item.path };
}
