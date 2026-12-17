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
  const labelOf = ({ title, parentTitle }) =>
    (title.trim() || "Untitled chat") + (parentTitle ? " · " + parentTitle : "");
  const keyOf = (chat) => JSON.stringify([fold(labelOf(chat)), fold(chat.project)]);
  for (const chat of chats) {
    const key = keyOf(chat);
    const suffix = chat.id.slice(-6);
    if (!groups.has(key)) groups.set(key, { count: 0, tails: new Map() });
    const group = groups.get(key);
    group.count++;
    group.tails.set(suffix, (group.tails.get(suffix) ?? 0) + 1);
  }
  return chats.map((chat) => {
    const title = labelOf(chat);
    const { count, tails } = groups.get(keyOf(chat));
    const suffix = chat.id.slice(-6);
    const label = count === 1 ? title : title + " · " + (tails.get(suffix) === 1 ? suffix : chat.id);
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
export function savedFinder(button, status, read, update) {
  let rows = [], pending = [], retry = [], words = [], task, countChecked = 0;
  const hits = new Set();
  function cancel() {
    task?.abort();
    task = null;
    showProgress();
  }
  function showProgress() {
    const count = Math.min(batchSize, pending.length || retry.length);
    button.hidden = !words.length || !count;
    button.textContent = task ? "Stop search" :
      pending.length ? "Search message text (" + count + ")" : "Retry " + count + " unavailable";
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
  button.onclick = async () => {
    if (task) return cancel();
    const items = pending.length ? pending : retry;
    if (!items.length || !words.length) return;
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
  };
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
