import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, extname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { portableMessages } from "./handoff.mjs";

class ImportError extends Error {}

const tables = [
  "projection_projects",
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_messages",
];
const missingText = "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]";

function inspect(path) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || extname(path).toLowerCase() !== ".sqlite" ||
      /\/(?:\.t3|\.syl|Syl Code)\/(?:userdata|data|state)(?:\/|$)/i.test(realpathSync(path)) ||
      ["-wal", "-shm", "-journal"].some((suffix) => lstatSync(path + suffix, { throwIfNoEntry: false })) ||
      lstatSync(dirname(path) + "/environment-id", { throwIfNoEntry: false })) {
    throw new ImportError("Choose a separate copy of statev2.sqlite. Quit the old app before copying the database.");
  }
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs].join("-");
}

// The fork keeps its machine ID outside the database. Creation time distinguishes
// reused IDs across machines without tying imports to a filename or mutable title.
function identity(kind, id, created) {
  if (typeof id !== "string" || !id.trim() || typeof created !== "string" || !created.trim()) throw new Error();
  return createHash("sha256").update(JSON.stringify([kind, id, created])).digest("hex");
}

function label(text) {
  if (typeof text !== "string" || text.length > 4096 || !text.isWellFormed()) throw new Error();
  return text.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, " ").trim();
}

function payload(json) {
  const data = JSON.parse(json);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
  return data;
}

async function collect(db, signal) {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table' AND rootpage>0");
  if (!tables.every((name) => table.get(name))) throw new Error();

  const projects = new Map();
  const threads = new Map();
  let size = 0;
  let scanned = 0;
  let skipped = 0;
  let attachments = 0;
  function* records(sql) {
    for (const row of db.prepare(sql).iterate()) {
      if (++scanned > 200_000) throw new ImportError("This copy exceeds the limit of 200,000 records.");
      yield row;
    }
  }
  function count(text) {
    size += Buffer.byteLength(text);
    if (size > 64 * 1024 * 1024) throw new ImportError("This copy exceeds the limit of 64 MiB of text.");
  }

  for (const row of records(`SELECT project_id, title, created_at FROM projection_projects
      WHERE deleted_at IS NULL ORDER BY updated_at DESC, project_id`)) {
    const key = identity("project", row.project_id, row.created_at);
    if (projects.has(row.project_id)) throw new Error();
    const name = label(row.title) || "Untitled project";
    count(name);
    projects.set(row.project_id, { key, name });
  }

  for (const row of records(`SELECT thread_id, project_id, title, created_at, archived_at, payload_json
      FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY updated_at DESC, thread_id`)) {
    const project = projects.get(row.project_id);
    if (!project) continue;
    const key = identity("chat", row.thread_id, row.created_at);
    if (threads.has(row.thread_id)) throw new Error();
    const title = label(row.title) || "Untitled chat";
    count(title);
    const data = payload(row.payload_json);
    const tag = data.tags?.find((v) => typeof v === "string" && v.startsWith("syl-thread:"));
    const parent = tag?.slice("syl-thread:".length) || data.lineage?.parentThreadId;
    const settled = row.archived_at !== null || ["settled", true].includes(data.settledOverride);
    threads.set(row.thread_id, { title, settled, history: [], legacy: { key, project: project.key, parent } });
  }
  for (const [id, { legacy }] of threads) {
    legacy.parent = legacy.parent === id ? null : threads.get(legacy.parent)?.legacy.key ?? null;
  }

  let position = 0;
  for (const row of records(`SELECT thread_id, role, streaming, payload_json
      FROM orchestration_v2_projection_messages ORDER BY thread_id, created_at, message_id`)) {
    if (++position % 256 === 0) await setImmediate(undefined, { signal });
    const thread = threads.get(row.thread_id);
    if (!thread) continue;
    if (row.streaming || !["user", "assistant"].includes(row.role)) {
      skipped++;
      continue;
    }
    const data = payload(row.payload_json);
    if (typeof data.text !== "string" || !data.text.isWellFormed() || data.text.includes("\0") ||
        (data.role !== undefined && data.role !== row.role) ||
        (data.threadId !== undefined && data.threadId !== row.thread_id)) throw new Error();
    if (Array.isArray(data.attachments)) attachments += data.attachments.length;
    const [message] = portableMessages([{ ...data, role: row.role }]);
    if (!message || (row.role === "user" && data.createdBy === "system") || data.scheduledTaskId != null ||
        data.linkedSender || data.senderThreadId || data.delegatedCompletion ||
        data.text.replace(/^Ultrathink:\s*/i, "") === missingText) {
      skipped++;
      continue;
    }
    count(message.text);
    thread.history.push(message);
  }
  return { projects: [...projects.values()], chats: [...threads.values()], skipped, attachments };
}

export async function readLegacyCopy(path, signal) {
  try {
    const stamp = inspect(path);
    // Even a read-only SQLite connection can otherwise touch WAL sidecars.
    const url = pathToFileURL(path).href + "?mode=ro&immutable=1";
    const db = new DatabaseSync(url, { readOnly: true, allowExtension: false });
    try {
      const data = await collect(db, signal);
      if (inspect(path) !== stamp) throw new ImportError("The database changed. Choose a fresh copy.");
      return data;
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("Couldn’t read this copy. Choose a complete Syl Code statev2.sqlite database.");
  }
}

export function newRecords(copy, saved) {
  const projectKeys = new Set(saved.legacyProjects?.map((p) => p.key));
  const chatKeys = new Set(saved.rows.map(({ chat }) => chat.legacy?.key));
  const projects = copy.projects.filter((p) => !projectKeys.has(p.key));
  const chats = copy.chats.filter((c) => !chatKeys.has(c.legacy.key));
  return { projects, chats };
}

export function localCopies({ projects, chats }, saved) {
  const ids = new Set(saved.rows.map(({ chat }) => chat.id));
  let serial = 0;
  const rows = chats.map(({ title, history, settled, legacy }) => {
    let id;
    do id = "chat-" + ++serial; while (ids.has(id));
    const chat = { id, title, history, machineId: "local", project: null,
      legacy: { ...legacy, importedMessages: history.length } };
    return { chat, settled, draft: "" };
  });
  return { projects, rows };
}
