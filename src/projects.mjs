import { resolveChatDestination } from "./destination.mjs";

function failure(error) {
  return { ok: false, error };
}

const maxFolderLength = 80;

export function folderName(value) {
  if (typeof value !== "string" || /[\\/:\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return "";
  const name = value.trim();
  if (name.length > maxFolderLength || [".", "..", "no project"].includes(name.toLowerCase())) return "";
  return name;
}

export function suggestCloneName(repository) {
  if (typeof repository !== "string" || /\p{Cc}/u.test(repository)) return "";
  const source = repository.trim();
  const prefix = source.match(/^(?:https:\/\/([^/]+)\/|git@([^:]+):)/i);
  if (prefix) {
    const host = prefix[1] ?? prefix[2];
    if (!host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) {
      return "";
    }
  }
  const parts = source
    .slice(prefix?.[0].length ?? 0)
    .replace(/\/$/, "")
    .split("/");
  if (parts.length < 2 || (!prefix && parts.length !== 2)) return "";
  if (!parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")) return "";
  return folderName(
    parts
      .at(-1)
      .replace(/\.git$/i, "")
      .slice(0, maxFolderLength),
  );
}

export function parentPath(path) {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function childPath(parent, name) {
  return parent === "/" ? "/" + name : parent + "/" + name;
}

export function folderLabel(path) {
  const name = path?.split("/").at(-1);
  if (!name || name.trim()) return name || null;
  return Array.from(name, (char) =>
    char === " " ? "␠" : "U+" + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"),
  ).join(" ");
}

export function planProject({
  machines,
  selection,
  projects,
  folders,
  parent,
  action,
  name,
  repository,
}) {
  const destination = resolveChatDestination({ machines, selection });
  if (!destination.ok) return destination;
  const { machineId } = destination;

  if (action === "clone") {
    const suggested = suggestCloneName(repository);
    if (!suggested) return failure("Enter owner/repo or an HTTPS or git@ repository address.");
    if (name === undefined) name = suggested;
  } else if (action !== "create" && action !== "open") {
    return failure("Choose whether to open, create or clone a project.");
  }

  const folder = folderName(name);
  if (!folder) {
    return failure("Use one folder name up to 80 characters. Avoid paths, . and .. or No project.");
  }
  const isParent = (item) => item.machineId === machineId && item.path === parent;
  if (!parent || (parent !== "/" && !folders.some(isParent) && !projects.some(isParent))) {
    return failure("Choose an available parent folder on this machine.");
  }
  const path = childPath(parent, folder);
  const matches = (item) =>
    item.machineId === machineId && item.path.toLowerCase() === path.toLowerCase();
  if (projects.some(matches)) return failure("This project is already on this machine.");

  const existing = folders.find(matches);
  if (action === "open") {
    if (!existing) return failure("Choose an available folder on this machine.");
  } else if (existing) {
    return failure("This folder already exists. Open it or choose another name.");
  }
  return {
    ok: true,
    project: { machineId, name: existing?.name ?? folder, path: existing?.path ?? path },
  };
}
