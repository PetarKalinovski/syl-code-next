import { DatabaseSync } from "node:sqlite";

const created = "2026-01-01T00:00:00.000Z";
export function legacyFixture(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT,
        created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT,
        title TEXT, created_at TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_messages(message_id TEXT PRIMARY KEY, thread_id TEXT,
        role TEXT, created_at TEXT, streaming INTEGER, payload_json TEXT);
      CREATE TABLE private_data(value TEXT);
      INSERT INTO private_data VALUES('private-token');
    `);
    const project = db.prepare("INSERT INTO projection_projects VALUES(?,?,?,?,?,?)");
    project.run("p1", "Field notes", "/private/path", created, created, null);
    project.run("p2", "No project", "/private/scratch", created, created, null);
    project.run("p3", "Unstarted work", "/private/unstarted", created, created, null);
    project.run("gone", "Deleted project", "/private/gone", created, created, created);
    const thread = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,?,?,?,?,?)");
    function chat(id, project, title, details, archived = null, deleted = null) {
      thread.run(id, project, title, created, created, archived, deleted, JSON.stringify({
        id, projectId: project, providerInstanceId: "private-account", runtimeMode: "full-access",
        activeProviderThreadId: "private-session", worktreePath: "/private/fork", ...details,
      }));
    }
    chat("chat-1", "p1", "Map the shoreline", { settledOverride: "active", settledAt: created });
    chat("chat-2", "p1", "Check the inlet", { tags: ["syl-account:private", "syl-thread:chat-1"], settledOverride: "settled" });
    chat("chat-3", "p2", "Pack for the hike", { lineage: { parentThreadId: "chat-1" } }, created);
    chat("chat-4", "p2", "Compare routes", {});
    chat("gone", "p2", "Deleted chat", {}, null, created);
    chat("orphan", "gone", "Deleted project chat", {});
    const message = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES(?,?,?,?,?,?)");
    function add(id, threadId, role, text, details = {}) {
      const payload = { id, threadId, role, text, context: { private: "private-context" }, ...details };
      message.run(id, threadId, role, created, details.streaming ? 1 : 0, JSON.stringify(payload));
    }
    add("m00", "chat-1", "user", "private-workflow", { createdBy: "system", creationSource: "server" });
    add("m02", "chat-1", "assistant", "Start at the headland.");
    add("m01", "chat-1", "user", "Which trail follows the coast?", {
      attachments: [{ id: "private-id", name: "private-map.png", url: "https://private.invalid" }],
    });
    add("m03", "chat-1", "system", "private-system");
    add("m04", "chat-1", "user", "private-agent", { createdBy: "agent" });
    add("m05", "chat-1", "assistant", "private-notice", { notification: {} });
    add("m06", "chat-1", "assistant", "private-partial", { streaming: true });
    add("m07", "chat-2", "user", "Is the crossing open?");
    add("m08", "chat-2", "assistant", "It closes at high tide.");
    add("m09", "chat-3", "user", "Remember the compass.");
    add("m10", "chat-4", "user", "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]", { attachments: [{}] });
    add("m11", "gone", "assistant", "private-deleted");
  } finally {
    db.close();
  }
}
