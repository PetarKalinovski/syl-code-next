export const maxHandoffBytes = 2 * 1024 * 1024;
const maxMessages = 4096;
const invalid = () => new Error("Invalid or unsupported chat copy. Choose a valid copy and try again.");
const tooLarge = () => new Error("Chat copies can be up to 2 MiB. Choose fewer messages.");

function chatRole(role) {
  return role === "user" || role === "assistant";
}

export function portableMessages(history) {
  if (!Array.isArray(history)) return [];
  const messages = [];
  for (const m of history) {
    if (!chatRole(m?.role) || typeof m.text !== "string" || !m.text.trim()) continue;
    if (m.notification || m.idleCompaction || m.workflowScript) continue;
    if (m.role === "user" && (m.author === "Agent" || m.createdBy === "agent")) continue;
    messages.push({ role: m.role, text: m.text });
  }
  return messages;
}

function exactFields(value, fields) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Reflect.ownKeys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

function validText(text) {
  return typeof text === "string" && text.trim().length > 0 && text.isWellFormed() && !text.includes("\0");
}

export function makeHandoff({ title, history }) {
  if (title == null || (typeof title === "string" && !title.trim())) title = "Untitled chat";
  const copy = { version: 1, title, messages: portableMessages(history) };
  if (!copy.messages.length) throw new Error("Choose at least one message with text to copy.");
  encodeHandoff(copy);
  return copy;
}

export function encodeHandoff(copy) {
  if (!exactFields(copy, ["version", "title", "messages"])) throw invalid();
  const { version, title, messages } = copy;
  if (version !== 1 || !validText(title) || title.length > 512) throw invalid();
  if (!Array.isArray(messages) || !messages.length) throw invalid();
  if (messages.length > maxMessages) throw new Error("Choose up to 4,096 messages to copy.");

  const rows = [];
  let length = 0;
  for (const message of messages) {
    if (!exactFields(message, ["role", "text"])) throw invalid();
    const { role, text } = message;
    if (!chatRole(role) || !validText(text)) throw invalid();
    length += text.length;
    if (length > maxHandoffBytes) throw tooLarge();
    rows.push({ role, text });
  }
  const json = JSON.stringify({ version, title, messages: rows });
  if (new TextEncoder().encode(json).byteLength > maxHandoffBytes) throw tooLarge();
  return json;
}

export function decodeHandoff(bytes) {
  if (!(bytes instanceof Uint8Array)) throw invalid();
  if (bytes.byteLength > maxHandoffBytes) throw tooLarge();
  let copy;
  try {
    copy = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // Parser errors may include the contents of a private conversation.
    throw invalid();
  }
  encodeHandoff(copy);
  return copy;
}
