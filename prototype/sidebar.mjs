import { placeMenu } from "./confirm.mjs";
import { escape, icon } from "./icons.mjs";
import { hasUnread, markRead, markUnread, validAlias } from "../src/sidebar.mjs";

export function sectionToggle(id, label, folded) {
  const closed = folded.has(id);
  return `<button class="section-toggle" data-action="fold-section" data-id="${id}" aria-expanded="${!closed}">
    <span class="clip">${escape(label)}</span>${icon(closed ? "right" : "down", 13)}</button>`;
}

export const filters = `
  <div class="chat-filters">
    <label title="Filter chats">${icon("filter", 16)}
      <select aria-label="Filter chats" id="chat-filter">
        <option value="">All chats</option>
        <option value="pinned">Pinned</option>
        <option value="unread">Unread</option>
        <option value="running">Running</option>
        <option value="waiting">Waiting</option>
        <option value="approval">Approval</option>
      </select>
    </label>
    <button data-action="quiet" aria-label="Quiet mode"
      title="Quiet mode. Hide chat titles and previews. The open conversation stays visible.">${icon("moon", 16)}</button>
  </div>`;

// What a chat at the top is doing, then where it belongs.
export function topLine(status, place) {
  return `<span class="top-line">${status}${place ? `<small class="clip">${escape(place)}</small>` : ""}</span>`;
}

export function quietMode() {
  return document.getElementById("app").classList.contains("quiet");
}

export function isVisibleChat() {
  return isInFront() && !document.querySelector(".drawer, dialog[open]");
}

// A menu over the chat can hide a message, but not that the work stopped.
export function isInFront() {
  return document.hasFocus() && !document.hidden;
}

const ids = new WeakMap();
let serial = 0;
export function entryId(state) {
  if (!ids.has(state)) ids.set(state, ++serial);
  return ids.get(state);
}

export function displayName(state, title, draft = false) {
  if (quietMode()) return (draft ? "Draft " : "Chat ") + entryId(state);
  return state.alias || title;
}

export function markers(state) {
  return (hasUnread(state) ? '<b class="unread" role="img" aria-label="Unread"></b>' : "") +
    (state.pinned ? `<b class="pinned" role="img" aria-label="Pinned">${icon("pin", 13)}</b>` : "");
}

// Keep the original state when an incoming answer reorders the list under an open dialog.
const entries = new Map();
export function resetMenus() {
  entries.clear();
}

// A chat that isn't in the list right now can still open its menu.
export function addEntry(state, title, local = false) {
  const key = entryId(state);
  entries.set(key, { state, title, local });
  return key;
}

export function menuButton(state, title, local = false) {
  const key = addEntry(state, title, local);
  return `<button class="row-action" data-action="chat-options" data-entry-id="${key}"
    title="Chat options" aria-label="Chat options for ${escape(title)}" aria-haspopup="dialog">${icon("more", 17)}</button>`;
}

// extra: more rows, each { label, symbol, run, danger }. A row that can't be undone comes last.
export function editChat(key, refresh, { anchor, extra = [] } = {}) {
  const { state, title, local } = entries.get(Number(key));
  const row = (item) => `<button class="option${item.danger ? " danger" : ""}" data-run="${extra.indexOf(item)}" ${item.action ? `data-action="${item.action}"` : ""}>${icon(item.symbol, 16)}${escape(item.label)}</button>`;
  const next = { pinned: !state.pinned, unread: !hasUnread(state) };
  const dialog = document.createElement("dialog");
  dialog.id = "chat-options";
  dialog.setAttribute("aria-label", "Chat options");
  dialog.innerHTML = `
    <div class="heading">Chat options<button class="square" data-cancel aria-label="Cancel">${icon("close")}</button></div>
    <button class="option" data-flag="pinned">${icon("pin", 16)}${next.pinned ? "Pin" : "Unpin"} chat</button>
    <button class="option" data-flag="unread">${icon("chat", 16)}Mark ${next.unread ? "unread" : "read"}</button>
    ${extra.filter((item) => !item.danger).map(row).join("")}
    <button class="option" data-rename aria-expanded="false">${icon("write", 16)}Rename chat…</button>
    <div class="rename" hidden>
      <input maxlength="100" autocomplete="off" placeholder="Chat name" aria-label="Chat name">
      ${local ? "" : "<p>Only for this session on this computer.</p>"}
      <p role="alert"></p>
      <footer>${state.alias ? "<button data-reset>Reset name</button>" : ""}<button data-save>Save name</button></footer>
    </div>
    ${extra.filter((item) => item.danger).map(row).join("")}`;
  document.body.append(dialog);
  const input = dialog.querySelector("input");
  input.value = quietMode() ? "" : title;
  function commit() {
    dialog.close();
    refresh(local);
  }
  function rename() {
    const alias = input.value.trim();
    if (!validAlias(alias)) {
      dialog.querySelector("[role=alert]").textContent = "Enter a name on one line.";
      return input.focus();
    }
    state.alias = alias;
    commit();
  }
  input.oninput = () => { dialog.querySelector("[role=alert]").textContent = ""; };
  input.onkeydown = (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) rename();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog) return dialog.close();
    const button = event.target.closest("button");
    if (!button) return;
    const { flag, run } = button.dataset;
    if (run) {
      dialog.close();
      extra[run].run();
    } else if (flag) {
      if (flag === "unread") {
        if (next.unread) markUnread(state);
        else markRead(state);
      } else if (next[flag]) state[flag] = true;
      else delete state[flag];
      commit();
    } else if (button.hasAttribute("data-rename")) {
      const form = dialog.querySelector(".rename");
      form.hidden = !form.hidden;
      button.setAttribute("aria-expanded", String(!form.hidden));
      placeMenu(dialog, anchor);
      if (!form.hidden) input.select();
    } else if (button.hasAttribute("data-reset")) {
      delete state.alias;
      commit();
    } else if (button.hasAttribute("data-save")) rename();
    else dialog.close();
  };
  dialog.onclose = () => {
    dialog.remove();
    if (document.activeElement === document.body && !document.querySelector("dialog[open]")) {
      const trigger = document.querySelector(`nav [data-entry-id="${key}"]`);
      (trigger ?? (pointer ? null : document.querySelector("#chat-filter")))?.focus({ preventScroll: true });
    }
  };
  dialog.showModal();
  placeMenu(dialog, anchor);
}

// A click never puts the focus ring on the filter button when its row goes away.
let pointer = false;
for (const type of ["pointerdown", "keydown"])
  globalThis.addEventListener?.(type, () => { pointer = type === "pointerdown"; }, true);

const day = 86_400_000;
export function shortTime(time, now = Date.now()) {
  const age = Math.max(0, now - time);
  if (age < 60_000) return "now";
  if (age < 3_600_000) return Math.floor(age / 60_000) + "m";
  if (age < day) return Math.floor(age / 3_600_000) + "h";
  if (age < 7 * day) return Math.floor(age / day) + "d";
  const date = new Date(time);
  return date.toLocaleDateString(undefined, date.getFullYear() === new Date(now).getFullYear()
    ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" });
}

export function keepSidebarFocus() {
  const focus = document.activeElement;
  if (!focus?.closest("nav, #shelf")) return;
  const { action, remote, machine, id, index } = focus.dataset;
  const entry = focus.closest(".row")?.dataset.key;
  return () => {
    if (focus.isConnected || document.querySelector("dialog[open]")) return;
    const parent = entry
      ? document.querySelector(`nav [data-key="${entry}"]`)
      : document.querySelector("aside");
    const next = [...(parent?.querySelectorAll("button") ?? [])].find(({ dataset: data }) =>
      data.action === action && data.remote === remote && data.machine === machine &&
      data.id === id && (entry || data.index === index));
    (next ?? (pointer ? null : document.querySelector("#chat-filter")))?.focus({ preventScroll: true });
  };
}
