import { snapshotTime } from "./connection-options.mjs";
import { savedCatalog, savedMessages } from "./catalog.mjs";

const validMachineId = (id) => typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,199}$/.test(id);

export class SavedAccessDenied extends Error {}

export function phoneSource(request = fetch, onDenied) {
  let known = new Map();

  async function gateway(path, options) {
    const ids = known;
    const { signal } = options;
    if (signal?.aborted) throw new Error("Request canceled. Try again.");
    let response;
    try {
      response = await request(path, options);
    } catch {
      throw new Error("Couldn’t reach Syl Connect. Check your connection and try again.");
    }
    if (response?.status === 401 || response?.status === 403) {
      if (signal?.aborted) throw new Error("Request canceled. Try again.");
      const error = new SavedAccessDenied("This device isn’t authorized for Syl Connect. Refresh chats to check access.");
      if (ids === known && ids.size) {
        known = new Map();
        onDenied?.(error.message);
      }
      throw error;
    }
    return response;
  }

  async function get(path, field, signal) {
    const response = await gateway("/syl-phone/api/" + path, {
      method: "GET",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    if (!response?.ok || response.redirected) {
      throw new Error("Syl Connect is unavailable. Try again.");
    }
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.[field])) throw new Error("Invalid reply from Syl Connect. Try again.");
    return data[field];
  }

  function checkCurrent(ids, signal) {
    if (signal?.aborted) throw new Error("Request canceled. Try again.");
    if (ids !== known) throw new Error("Chats refreshed. Choose a chat from the latest list.");
  }

  async function entriesById(signal) {
    const entries = await get("machines", "machines", signal);
    const byId = new Map();
    let ambiguous = false;
    for (const entry of entries) {
      if (!validMachineId(entry?.id)) continue;
      if (byId.has(entry.id)) {
        ambiguous = true;
        byId.set(entry.id, null);
      } else {
        byId.set(entry.id, entry);
      }
    }

    return { byId, ambiguous };
  }

  async function list(signal) {
    // Starting a refresh revokes the previous list, even if this refresh fails.
    const ids = new Map();
    known = ids;
    let { byId, ambiguous } = await entriesById(signal);
    checkCurrent(ids, signal);
    const machines = [];
    for (const entry of byId.values()) {
      if (typeof entry?.label !== "string" || !entry.label.trim() || !Array.isArray(entry.chats)) {
        continue;
      }
      const { id, label, connected } = entry;
      const catalog = savedCatalog(entry.chats);
      ambiguous ||= catalog.ambiguous;
      ids.set(id, new Set(catalog.chats.map((chat) => chat.id)));
      const snapshotAt = snapshotTime(entry.snapshotAt);
      machines.push({ id, label, connected: connected === true, chats: catalog.chats, ...(snapshotAt && { snapshotAt }) });
    }
    return { machines, ambiguous };
  }

  async function read(machineId, chatId, signal) {
    const ids = known;
    if (!ids.get(machineId)?.has(chatId)) throw new Error("Refresh and choose a chat from the list.");
    const query = new URLSearchParams({ machine: machineId, chat: chatId });
    const messages = await get("chat?" + query, "messages", signal);
    checkCurrent(ids, signal);
    return savedMessages(messages);
  }

  // Connecting must not replace the saved list behind the open reader.
  async function target(machineId, chatId, signal) {
    const ids = known;
    const missing = () => new Error("Return to chats, refresh, and select this conversation again.");
    if (!ids.get(machineId)?.has(chatId)) throw missing();
    const { byId } = await entriesById(signal);
    checkCurrent(ids, signal);
    const entry = byId.get(machineId);
    if (
      typeof entry?.label !== "string" ||
      !entry.label.trim() ||
      !Array.isArray(entry.chats) ||
      !savedCatalog(entry.chats).chats.some((chat) => chat.id === chatId)
    )
      throw missing();
    const { id, connected, hostOpen, origin, live } = entry;
    return { id, connected, hostOpen, origin, live };
  }

  // Live desktop lists come from the paired computer, including new chats that
  // have not reached the gateway’s saved index yet.
  async function machine(machineId, signal) {
    const ids = known;
    const { byId } = await entriesById(signal);
    checkCurrent(ids, signal);
    const entry = byId.get(machineId);
    if (!entry) throw new Error("Choose a connected computer in Syl Connect.");
    const { id, connected, hostOpen, origin, live, label } = entry;
    const fullLabel = typeof label === "string" ? label.trim() : "";
    return { id, connected, hostOpen, origin, live, fullLabel };
  }

  return { list, read, target, machine, entriesById, gateway };
}
