import { savedList } from "./connection-options.mjs";

const fold = (text) => String(text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
export function terms(query) {
  return [...new Set(fold(query).trim().split(" ").filter(Boolean))];
}

export function matchesChat(words, fields, history = []) {
  const metadata = fold(fields.filter(Boolean).join(" "));
  const missing = words.filter((word) => !metadata.includes(word));
  if (!missing.length) return true;
  return history.some(({ text }) => {
    const value = fold(text);
    return missing.every((word) => value.includes(word));
  });
}

// Shows why a chat is in the results: [before, match, after] from its newest message with the
// words, or null when the title or project has them.
export function excerpt(words, fields, history = []) {
  const metadata = fold(fields.filter(Boolean).join(" "));
  const missing = words.filter((word) => !metadata.includes(word));
  if (!missing.length || matchesChat(words, fields)) return null;
  const message = history.findLast(({ text }) => matchesChat(missing, [text]));
  if (!message) return null;
  const text = message.text.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const at = text.toLowerCase().indexOf(missing[0]);
  const end = at + missing[0].length;
  const start = at <= 12 ? 0 : Math.min(at, text.indexOf(" ", at - 12) + 1);
  return [(start ? "…" : "") + text.slice(start, at), text.slice(at, end), text.slice(end, end + 120)];
}

// Cache text only for opened chats, within this individual live connection.
export function rememberLiveText(index, id, history) {
  let remaining = 65536;
  const messages = [];
  for (let i = history.length - 1; i >= 0 && remaining > 0; i--) {
    const text = (history[i].text ?? "").slice(-remaining);
    remaining -= text.length;
    if (text) messages.push({ text });
  }
  index.delete(id);
  index.set(id, messages);
  if (index.size > 12) index.delete(index.keys().next().value);
}

export function forgetRemoved(index, catalog) {
  if (!index.size) return;
  const ids = new Set(catalog.chats.map((c) => c.id));
  for (const id of index.keys()) if (!ids.has(id)) index.delete(id);
}

// An older gateway can redact every work title. Distinguish those rows without using private text as a title.
export function displayTitles(chats) {
  const groups = new Map();
  const titleOf = (chat) => chat.title.trim() || "Untitled chat";
  for (const chat of chats) {
    // Parent and project text can both be clipped on compact screens.
    const key = fold(titleOf(chat));
    const suffix = chat.id.slice(-6);
    if (!groups.has(key)) groups.set(key, { count: 0, tails: new Map() });
    const group = groups.get(key);
    group.count++;
    if (!group.tails.has(suffix)) group.tails.set(suffix, []);
    group.tails.get(suffix).push(chat.id);
  }
  const markers = new Map();
  for (const { count, tails } of groups.values()) {
    if (count < 2) continue;
    for (const [suffix, ids] of tails) {
      if (ids.length === 1) markers.set(ids[0], suffix);
      else ids.sort().forEach((id, i) => markers.set(id, id.length <= 14 ? id : (i + 1) + ". " + suffix));
    }
  }
  return chats.map((chat) => {
    const prefix = markers.get(chat.id);
    const label = [prefix, titleOf(chat), chat.parentTitle].filter(Boolean).join(" · ");
    return { ...chat, label };
  });
}

export function savedFields(machine, chat) {
  return [machine.id, machine.label, machine.fullLabel, chat.label ?? chat.title, chat.project || "No project"];
}

export function listSync(machine) {
  const { snapshotAt } = machine;
  return savedList(snapshotAt) + (snapshotAt ? " · " + new Date(snapshotAt).toLocaleString() : "");
}

export function savedCoverage(messages) {
  const count = messages.length;
  return [count ? count + (count === 1 ? " saved message" : " saved messages") : "No saved text",
    "Earlier messages may be missing", "Attachments unavailable here"].join(" · ");
}

export const batchSize = 12;
export async function searchBatch(candidates, words, read, signal) {
  if (candidates.length > batchSize || !words.length) throw new Error("Choose a search and a batch of chats.");
  const hits = new Set();
  const failed = [];
  let next = 0;
  async function worker() {
    while (next < candidates.length) {
      signal.throwIfAborted();
      const row = candidates[next++];
      const { m, chat } = row;
      try {
        const messages = await read(m.id, chat.id, signal);
        if (matchesChat(words, savedFields(m, chat), messages)) hits.add(chat);
      } catch {
        failed.push(row);
      }
      signal.throwIfAborted();
    }
  }
  await Promise.all([worker(), worker()]);
  return { hits, failed };
}

// The Pi has a list endpoint and an individual chat reader, but no text index.
// Keep only match membership for this query and fetch a bounded batch on request.
export function savedFinder(button, retryButton, status, read, update) {
  let rows = [], pending = [], retry = [], words = [], task, countChecked = 0;
  const hits = new Set();
  function cancel() {
    task?.abort();
    task = null;
    showProgress();
  }
  function showProgress() {
    button.hidden = !words.length || (!task && !pending.length);
    button.textContent = task ? "Stop search" : "Search message text (" + Math.min(batchSize, pending.length) + ")";
    retryButton.hidden = Boolean(task) || !retry.length;
    retryButton.textContent = "Retry " + Math.min(batchSize, retry.length) + " unavailable";
    const done = countChecked;
    status.textContent = !words.length ? "" :
      [task ? "Checking saved text…" : "", done ? done + " checked" : "",
        pending.length ? pending.length + " unchecked" : "",
        retry.length ? retry.length + " unavailable" : ""].filter(Boolean).join(" · ");
    status.hidden = !status.textContent;
  }
  function results() {
    return rows.filter(({ chat, listed }) => listed || hits.has(chat));
  }
  button.onclick = () => task ? cancel() : run(pending);
  retryButton.onclick = () => run(retry);
  async function run(items) {
    if (task || !items.length || !words.length) return;
    task = new AbortController();
    const { signal } = task;
    showProgress();
    const batch = items.slice(0, batchSize);
    try {
      const outcome = await searchBatch(batch, words, read, signal);
      if (signal.aborted) return;
      items.splice(0, batch.length);
      for (const chat of outcome.hits) hits.add(chat);
      countChecked += batch.length - outcome.failed.length;
      retry.push(...outcome.failed);
      task = null;
      showProgress();
      update(results());
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  function filter(machines, query, project) {
    cancel();
    words = terms(query);
    hits.clear();
    countChecked = 0;
    rows = [];
    for (const m of machines) {
      for (const [index, chat] of m.chats.entries()) {
        if (project !== undefined && project !== chat.project) continue;
        rows.push({ m, chat, index, listed: matchesChat(words, savedFields(m, chat)) });
      }
    }
    // The gateway orders each machine independently.
    rows.sort((a, b) => a.index - b.index);
    pending = rows.filter((r) => !r.listed);
    retry = [];
    showProgress();
    update(results());
  }
  return { filter, cancel };
}
