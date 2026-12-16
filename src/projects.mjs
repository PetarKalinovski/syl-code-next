import { resolveChatDestination } from "./destination.mjs";

function failure(error) {
  return { ok: false, error };
}

function folderName(value) {
  if (typeof value !== "string" || /[\\/:\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return "";
  const name = value.trim();
  if (name.length > 80 || [".", "..", "no project"].includes(name.toLowerCase())) return "";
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
  const parts = source.slice(prefix?.[0].length ?? 0).replace(/\/$/, "").split("/");
  if (parts.length < 2 || (!prefix && parts.length !== 2)) return "";
  if (!parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")) return "";
  return folderName(parts.at(-1).replace(/\.git$/i, ""));
}

export function planProject({ machines, selection, projects, folders, action, name, repository }) {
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
  const matches = (item) =>
    item.machineId === machineId && item.name.toLowerCase() === folder.toLowerCase();
  if (projects.some(matches)) return failure("This project is already on this machine.");

  const existing = folders.find(matches);
  if (action === "open") {
    if (!existing) return failure("Choose an available folder on this machine.");
  } else if (existing) {
    return failure("This folder already exists. Open it or choose another name.");
  }
  return { ok: true, project: { machineId, name: existing?.name ?? folder } };
}
