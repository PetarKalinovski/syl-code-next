import { validChatId } from "./catalog.mjs";

const slot = "syl-code-next.phone-drafts.v1";
const key = (machine, chat) => JSON.stringify([machine, chat]);
const fields = (input, names) => Object.fromEntries(names.map((name) => [name, input[name]]));
const selection = ["projectId", "workspaceRoot", "instanceId", "model"];

// Explicitly select the text, destination and retry IDs. Never serialize a live
// session, a catalog entry, a transcript or a provider's model options.
function record(machine, chat, draft) {
  const { text, environment, destination, attempt } = draft;
  const value = { text, environment };
  if (draft.files?.length || draft.missingFiles === true) value.missingFiles = true;
  if (destination) value.destination = fields(destination, chat === null
    ? [...selection, "scratchId", "scratchRoot"]
    : [...selection, "id", "runtimeMode", "interactionMode", "worktreePath"]);
  if (attempt) value.attempt = fields(attempt, chat === null
    ? ["threadId", "messageId", "commandId"] : ["id"]);
  return [machine, chat, value];
}

function restore(row) {
  const [machine, chat, value] = row;
  if (!validChatId(machine) || !(chat === null || validChatId(chat)) ||
      typeof value?.text !== "string" || !value.text ||
      (value.environment !== undefined && !validChatId(value.environment))) throw new Error();
  const [, , draft] = record(machine, chat, value);
  const { destination, attempt } = draft;
  if (destination && (!draft.environment ||
      (chat !== null && destination.id !== chat) ||
      !Object.values(destination).every((v) => v == null || typeof v === "string"))) throw new Error();
  if (attempt) {
    if (!destination || !Object.values(attempt).every(validChatId)) throw new Error();
    attempt.text = draft.text;
  }
  return [machine, chat, draft];
}

export function phoneDrafts(storage, warn) {
  const drafts = new Map();
  let previous = null;
  let conflict = false, damaged = false;
  const changed = "Drafts changed in another tab. Copy unsaved text before reloading.";
  const unreadable = "Couldn’t recover phone drafts. Remove the damaged copy under Drafts.";
  const failed = () => warn("Couldn’t save changes to this browser. Keep this tab open. A previous draft may remain.");
  try {
    previous = storage?.getItem(slot) ?? null;
    if (previous !== null) {
      const entries = JSON.parse(previous).map(restore);
      for (const [machine, chat, draft] of entries) drafts.set(key(machine, chat), draft);
    }
  } catch {
    damaged = previous !== null;
    if (damaged) warn(unreadable);
  }

  const serialized = () => JSON.stringify([...drafts].filter(([, draft]) => draft.text).map(([id, draft]) =>
    record(...JSON.parse(id), draft)));

  function write(enabled) {
    try {
      if (!storage) throw new Error();
      // A stale tab must not resurrect cleared drafts or erase another edit.
      if (storage.getItem(slot) !== previous) {
        conflict = true;
        warn(changed);
        return false;
      }
      const data = enabled ? serialized() : null;
      if (enabled) storage.setItem(slot, data);
      else storage.removeItem(slot);
      previous = data;
      damaged = false;
      warn("");
      return true;
    } catch {
      failed();
      return false;
    }
  }

  return {
    get enabled() { return previous !== null; },
    get size() { return drafts.size; },
    get reloadWarning() {
      if (conflict) return changed;
      if (damaged) return unreadable;
      for (const draft of drafts.values()) {
        if (draft.attempt) return "Check pending delivery in the original chat before reloading.";
        if (draft.files?.length) return "Send or remove attachments before reloading. Recovery saves text only.";
      }
      if (previous === null) return drafts.size ? "Enable recovery in Drafts or finish sending before reloading." : "";
      try {
        if (storage.getItem(slot) !== previous) return changed;
        if (serialized() === previous) return "";
      } catch {}
      return "Couldn’t verify your latest drafts. Keep this tab open and copy your unsaved text.";
    },
    entries() {
      return [...drafts].map(([id, draft]) => {
        const [machine, chat] = JSON.parse(id);
        return { machine, chat, text: draft.text, unconfirmed: Boolean(draft.attempt) };
      });
    },
    get(machine, chat) { return drafts.get(key(machine, chat)); },
    save(machine, chat, draft) {
      const id = key(machine, chat);
      if (draft.text || draft.files?.length) drafts.set(id, draft);
      else drafts.delete(id);
      return previous === null || (!conflict && !damaged && write(true));
    },
    remove(machine, chat) {
      const id = key(machine, chat);
      const draft = drafts.get(id);
      if (!draft) return false;
      drafts.delete(id);
      if (previous !== null && (damaged || !write(true))) {
        drafts.set(id, draft);
        return false;
      }
      return true;
    },
    enable() { return write(true); },
    erase() {
      if (previous !== null && !write(false)) return false;
      drafts.clear();
      return true;
    },
  };
}
