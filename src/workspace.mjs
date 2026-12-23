import { validTask, validTaskMessage } from "./task-data.mjs";
import { validAlias } from "./sidebar.mjs";
import { endings } from "./turn-queue.mjs";
import { validQuoted, validReferences, validSentReferences } from "./chat-references.mjs";
import { localProviders, replyLabelLimit, validMission, validOptions, validSession, validSessionId } from "./agent-options.mjs";
import { computers, connectionName } from "./connection-options.mjs";
import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";

function fields(value, allowed) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.keys(value).every((key) => allowed.includes(key));
}

function directory(path) {
  if (typeof path !== "string" || !path.isWellFormed() || path.includes("\0")) return false;
  return isAbsolute(path) && resolve(path) === path;
}

function decimal(value) {
  return typeof value === "string" && /^\d+$/.test(value);
}

function validMessage(message, parent) {
  return (
    fields(message, ["role", "text", "provider", "model", "task", "references", "ended", "quoted", "files"]) &&
    // What trying a message again needs: the chats it quoted for whom, and how many files it had.
    ((message.quoted === undefined && message.files === undefined) || message.role === "user") &&
    (message.quoted === undefined || validQuoted(message.quoted)) &&
    (message.files === undefined || (Number.isSafeInteger(message.files) && message.files > 0)) &&
    // A reply that was stopped or failed keeps what it had, which can be nothing.
    (message.ended === undefined || (["Stopped", "Failed"].includes(message.ended) && message.role === "assistant" &&
      message.provider !== undefined && message.task === undefined)) &&
    (message.references === undefined || (message.role === "user" && validSentReferences(message.references))) &&
    (message.task === undefined || validTaskMessage(message, parent)) &&
    (message.provider === undefined || localProviders.includes(message.provider)) &&
    (message.model === undefined || (message.provider !== undefined && typeof message.model === "string" &&
      message.model.length > 0 && message.model.length <= replyLabelLimit)) &&
    typeof message.text === "string" &&
    (message.role === "user" || message.role === "assistant")
  );
}

function validChat(chat, projects) {
  if (
    !fields(chat, ["id", "machineId", "project", "title", "history", "model", "mode", "unsent", "agent", "agentSession", "owner", "taskKey", "legacy", "mission", "inherited", "unverified", "partly", "linkKey", "time"]) ||
    chat.machineId !== "local" ||
    typeof chat.id !== "string" ||
    typeof chat.title !== "string" ||
    (chat.project !== null && !projects.has(chat.project)) ||
    (chat.model !== undefined && typeof chat.model !== "string") ||
    (chat.mode !== undefined && typeof chat.mode !== "string") ||
    (chat.agent !== undefined && !validOptions(chat.agent)) ||
    (chat.owner !== undefined && (chat.unsent || typeof chat.owner !== "string" || !/^[a-f0-9]{64}$/.test(chat.owner))) ||
    // Nobody could say which account wrote it, so it has no owner.
    (chat.unverified !== undefined && (chat.unverified !== true || chat.unsent || chat.owner !== undefined)) ||
    // Its account is known by now, but not who wrote the replies before.
    (chat.partly !== undefined && (chat.partly !== true || chat.unsent)) ||
    // Only a draft can still have a model nobody chose for it.
    (chat.inherited !== undefined && (chat.inherited !== true || !chat.unsent)) ||
    // When its last message was saved. Older chats don't have it.
    (chat.time !== undefined && (!Number.isSafeInteger(chat.time) || chat.time < 0)) ||
    (chat.taskKey !== undefined && !validSessionId(chat.taskKey)) ||
    (chat.linkKey !== undefined && (chat.unsent || !validSessionId(chat.linkKey))) ||
    // A mission runs tasks, so it needs a project and write access.
    (chat.mission !== undefined && (!validMission(chat.mission) || chat.project === null || chat.mode === "Read only")) ||
    (chat.agentSession !== undefined && (!chat.agent?.remember || !chat.project || chat.unsent || !validSession(chat.agentSession))) ||
    !Array.isArray(chat.history)
  )
    return false;

  if (chat.unsent === true) return /^draft-[1-9]\d*$/.test(chat.id) && chat.history.length === 0;
  return (
    chat.unsent === undefined &&
    /^chat-[1-9]\d*$/.test(chat.id) &&
    (chat.history.length > 0 || chat.legacy !== undefined) &&
    chat.history.every((m) => validMessage(m, chat))
  );
}

function validPrompt(text) {
  return typeof text === "string" && text.trim().length > 0;
}

// A message that waits or is being sent. One that quotes chats keeps them with it.
function validPending(value) {
  return validPrompt(value) || (fields(value, ["text", "quoted"]) && validPrompt(value.text) && validQuoted(value.quoted));
}

function legacyKey(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validImports(value) {
  const projects = new Set();
  const chats = new Set();
  if (value.legacyProjects !== undefined) {
    if (!Array.isArray(value.legacyProjects)) return false;
    for (const p of value.legacyProjects) {
      if (!fields(p, ["name", "key"]) || !legacyKey(p.key) || projects.has(p.key) ||
          typeof p.name !== "string" || !p.name.trim() || p.name.length > 4096 ||
          !p.name.isWellFormed() || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(p.name)) return false;
      projects.add(p.key);
    }
  }
  for (const { chat } of value.rows) {
    const item = chat.legacy;
    if (item === undefined) continue;
    if (chat.unsent || !fields(item, ["key", "project", "parent", "importedMessages"]) ||
        !Number.isSafeInteger(item.importedMessages) || item.importedMessages < 0 ||
        item.importedMessages > chat.history.length ||
        !legacyKey(item.key) || chats.has(item.key) || !projects.has(item.project) ||
        item.parent === item.key) return false;
    chats.add(item.key);
  }
  return value.rows.every(({ chat }) => chat.legacy?.parent == null || chats.has(chat.legacy.parent));
}

function validSidebar(state) {
  return fields(state, ["alias", "pinned", "unread", "collapsed"]) &&
    (state.collapsed === undefined || state.collapsed === true) &&
    (state.alias === undefined || validAlias(state.alias)) &&
    (state.pinned === undefined || state.pinned === true) &&
    validUnread(state.unread);
}

// Made by the user, or because nobody was looking.
const validUnread = (mark) => mark === undefined || mark === true || mark === "automatic";

// Chats on other computers that work or need a look, by [computer, environment, chat].
function validElsewhere(chats) {
  const known = new Set(computers.map(([id]) => id));
  const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 512;
  return fields(chats, Object.keys(chats ?? {})) && Object.entries(chats).every(([key, marks]) => {
    try {
      const ids = JSON.parse(key);
      return Array.isArray(ids) && ids.length === 3 && known.has(ids[0]) && ids.every(validId) && JSON.stringify(ids) === key &&
        fields(marks, ["known", "unseen", "blank", "loaded", "unread", "approval", "surfaced", "run"]) && validUnread(marks.unread) &&
        [marks.known, marks.unseen, marks.blank].every((ids) => ids === undefined || (Array.isArray(ids) && ids.length > 0 &&
          ids.every(validId) && new Set(ids).size === ids.length)) &&
        [marks.loaded, marks.surfaced].every((mark) => mark === undefined || mark === true) &&
        (marks.approval === undefined || validId(marks.approval)) && [undefined, "read", "unread"].includes(marks.run);
    } catch {
      return false;
    }
  });
}

function validWorkspace(value) {
  if (
    !fields(value, ["version", "projects", "rows", "selected", "grants", "legacyProjects", "quiet", "folded", "choices", "elsewhere", "sidebarWidth"]) ||
    (value.sidebarWidth !== undefined && !(Number.isInteger(value.sidebarWidth) && value.sidebarWidth >= 200 && value.sidebarWidth <= 560)) ||
    (value.elsewhere !== undefined && !validElsewhere(value.elsewhere)) ||
    (value.quiet !== undefined && typeof value.quiet !== "boolean") ||
    value.version !== 1 ||
    !Array.isArray(value.projects) ||
    !Array.isArray(value.grants) ||
    !Array.isArray(value.rows)
  )
    return false;

  const projects = new Map();
  for (const project of value.projects) {
    if (!fields(project, ["path", "root"])) return false;
    const { path, root } = project;
    if (!directory(root) || !directory(path) || projects.has(path)) return false;
    if (path !== root && !path.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
    projects.set(path, root);
  }

  // What was last used in each project, and without one.
  if (value.choices !== undefined) {
    const chosen = new Set();
    if (!Array.isArray(value.choices)) return false;
    for (const choice of value.choices) {
      if (!fields(choice, ["project", "model", "agent"]) || chosen.has(choice.project) ||
          (choice.project !== null && !projects.has(choice.project)) || !localProviders.includes(choice.model) ||
          !fields(choice.agent, ["model", "effort", "account", "profile", "context"]) ||
          !validOptions({ ...choice.agent, remember: false })) return false;
      chosen.add(choice.project);
    }
  }

  const granted = new Set();
  for (const grant of value.grants) {
    if (
      !fields(grant, ["path", "root", "device", "inode"]) ||
      !projects.has(grant.path) ||
      projects.get(grant.path) !== grant.root ||
      granted.has(grant.path) ||
      !decimal(grant.device) ||
      !decimal(grant.inode)
    )
      return false;
    granted.add(grant.path);
  }

  const ids = new Set();
  const keys = new Set();
  const links = new Set();
  for (const row of value.rows) {
    if (
      !fields(row, ["chat", "settled", "draft", "inFlight", "ended", "queue", "sidebar", "references"]) ||
      (row.sidebar !== undefined && !validSidebar(row.sidebar)) ||
      (row.queue !== undefined && (!Array.isArray(row.queue) || !row.queue.length || !row.queue.every(validPending))) ||
      (row.references !== undefined && !validReferences(row.references)) ||
      typeof row.settled !== "boolean" ||
      typeof row.draft !== "string" ||
      !validChat(row.chat, projects) ||
      (row.inFlight !== undefined && !validPending(row.inFlight) &&
        (row.chat.unsent || !fields(row.inFlight, ["source"]) || row.inFlight.source !== "link")) ||
      (row.ended !== undefined && (row.inFlight !== undefined || !fields(row.ended, ["status", "error", "source"]) ||
        (row.ended.source !== undefined && row.ended.source !== "link") ||
        !endings.has(row.ended.status) || !validPrompt(row.ended.error))) ||
      // A draft whose agent started tasks, or a mission's, stays until it is sent or discarded.
      (row.chat.unsent && (row.settled || (!row.draft && !row.references && !row.inFlight && !row.queue && !row.chat.taskKey &&
        !row.chat.mission && row.chat.id !== value.selected))) ||
      ids.has(row.chat.id) || keys.has(row.chat.taskKey) || links.has(row.chat.linkKey)
    )
      return false;
    ids.add(row.chat.id);
    if (row.chat.taskKey) keys.add(row.chat.taskKey);
    if (row.chat.linkKey) links.add(row.chat.linkKey);
  }
  if (!ids.has(value.selected) || !validImports(value)) return false;
  if (value.folded === undefined) return true;
  const choices = new Set(["missions", "projects", "computers", "unassigned", ...projects.keys(),
    ...computers.map(([id]) => "computer:" + id),
    ...(value.legacyProjects ?? []).map((p) => "import:" + p.key)]);
  return Array.isArray(value.folded) && value.folded.every((key) => choices.delete(key));
}

export function createWorkspaceStore(profileDirectory) {
  return profileStore(profileDirectory, "workspace", validWorkspace,
    "Cannot save an invalid workspace. Check the chat and project data.");
}

export function createTaskStore(profileDirectory) {
  const valid = (rows) => Array.isArray(rows) && rows.every(validTask) &&
    new Set(rows.map((record) => record.id)).size === rows.length;
  return profileStore(profileDirectory, "pending-tasks", valid, "Check pending task data.");
}

export function createComputerNamesStore(profileDirectory) {
  const allowed = computers.map(([id]) => id);
  const valid = (names) => fields(names, allowed) &&
    Object.values(names).every((name) => name && name === connectionName(name));
  return profileStore(profileDirectory, "computer-names", valid, "Check the computer names and try again.");
}

function profileStore(profileDirectory, name, valid, invalid) {
  const filename = name + ".json";
  const file = join(profileDirectory, filename);

  function load() {
    let bytes;
    try {
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      try {
        if (!fs.fstatSync(fd).isFile()) throw new Error();
        bytes = fs.readFileSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (error.code === "ENOENT") return null;
      if (error.code === "ELOOP") {
        throw new Error("Replace the " + filename + " symbolic link with a regular file.");
      }
      throw new Error("Cannot read " + filename + ". Check the file and its permissions.");
    }

    try {
      const value = isUtf8(bytes) && JSON.parse(bytes.toString());
      if (valid(value)) return value;
    } catch {
      // Parse errors can include private chat text.
    }
    throw new Error(
      "Invalid or unsupported " + filename + ". Back it up and restore a valid file before restarting.",
    );
  }

  function save(snapshot) {
    // A direct save or damage since the last load must not replace an unreadable file.
    load();
    let json;
    try {
      json = JSON.stringify(snapshot);
      if (!valid(JSON.parse(json))) throw new Error();
    } catch {
      throw new Error(invalid);
    }

    const temporary = join(profileDirectory, "." + name + "-" + randomUUID() + ".tmp");
    try {
      fs.writeFileSync(temporary, json, { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(temporary, file);
    } catch (error) {
      if (error.code !== "EEXIST") {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          // Preserve the original save failure if cleanup is also denied.
        }
      }
      throw new Error(
        "Cannot save " + filename + ". Check free space and folder permissions, then try again.",
      );
    }
  }

  return { load, save };
}
