import { icon, escape } from "../prototype/icons.mjs";
import { displayTitles, listSync, savedFinder } from "../src/saved-search.mjs";
import { describeMachines } from "../src/phone-labels.mjs";
import { phoneSource } from "../src/phone.mjs";
import { sampleRequest } from "./sample.mjs";
import { phoneReader } from "./reader.mjs";
import { phoneDrafts } from "../src/phone-drafts.mjs";
import { phoneWorkspace } from "./workspace.mjs";
import { watchWorkspaceUpdates } from "./updates.mjs";

const source = phoneSource(__DEMO__ ? sampleRequest : undefined, denied);
const find = (selector) => document.querySelector(selector);
const name = (chat) => chat.title.trim() || "Untitled chat";
const projectName = (chat) => chat.project || "No project";
const label = (m) => escape(m.label);
const badge = (m) =>
  `<span class="device ${m.icon}">${icon(m.icon, 20)}<i class="${m.connected ? "online" : "offline"}" role="img" aria-label="${m.connected ? "Connected" : "Offline"}"></i></span>`;

find("main").innerHTML = `
<p id="storage-note" role="alert" hidden></p>
<section id="inbox" aria-label="Saved chats">
  <header>
    <div class="top"><i class="wordmark">Syl</i><h1>Saved chats</h1>${__DEMO__ ? '<small class="preview">Preview</small>' : ""}
    <button id="refresh" aria-label="Refresh chats">${icon("refresh", 19)}</button></div>
    <div class="search">${icon("search", 19)}
      <input type="search" aria-label="Search chats" placeholder="Search chats and projects" enterkeyhint="search" spellcheck="false" autocomplete="off">
      <button id="clear" aria-label="Clear search" hidden>${icon("close", 17)}</button>
    </div>
    <nav aria-label="Filter by machine"></nav>
    <div class="filters"><span id="count" role="status"></span>
      <label id="project">${icon("folder", 16)}<span></span>${icon("down", 14)}
        <select aria-label="Filter by project"></select>
      </label>
    </div>
  </header>
  <div id="text-search"><button hidden></button><button hidden></button><small hidden role="status"></small></div>
  <div id="results" tabindex="-1"></div>
  <footer id="dock" hidden>
    <button data-view="live">${icon("desktop")}Live chats</button>
    <button data-view="drafts">Drafts</button>
    <button data-view="new" class="primary">${icon("write")}New chat</button>
  </footer>
</section>
<section id="workspace" aria-label="Live workspace" hidden>
</section>
<section id="reader" aria-label="Conversation" hidden>
  <header><div class="top">
    <button id="back" aria-label="Back to chats">${icon("back", 22)}</button>
    <button id="identity" aria-haspopup="dialog" aria-controls="chat-info"></button>
    <small id="mode"></small>
    <button id="disconnect" aria-label="Disconnect from live chat" hidden><i></i>Live ${icon("close", 15)}</button>
    <button id="download" aria-label="Save chat file" aria-haspopup="dialog" hidden>${icon("save", 20)}</button>
  </div></header>
  <article tabindex="0" aria-label="Messages"></article>
  <footer>
    <div id="reader-actions">
      <small id="policy" hidden></small>
      <button id="review-command" hidden>Review command</button>
      <button id="update-chat" hidden>Use updated chat</button>
      <button id="edit-attempt" hidden>Edit draft</button>
      <button id="settle-chat" hidden></button>
    </div>
    <div id="delivery" role="status" hidden></div>
    <div id="compose">
      <textarea rows="1" autocomplete="off" dir="auto"></textarea>
      <button id="connect">Connect</button>
      <button id="send" hidden>${icon("arrow", 21)}</button>
    </div>
  </footer>
</section>
<dialog id="approval" aria-labelledby="approval-title"></dialog>
<dialog id="chat-info" aria-labelledby="info-title">
  <div class="info-header">
    <strong></strong>
    <button aria-label="Close chat details">${icon("close", 19)}</button>
  </div>
  <h2 id="info-title" dir="auto"></h2>
  <dl>
    <dt>Computer</dt><dd><bdi id="info-machine"></bdi><small id="info-id"></small></dd>
    <dt>Project</dt><dd id="info-project" dir="auto"></dd>
    <dt id="info-sync-label">On Pi</dt><dd id="info-sync"></dd>
  </dl>
  <p id="route-info" hidden></p>
  <button id="more-chats"></button>
</dialog>`;

// Some phone keyboards shrink only the visible viewport, leaving the layout full height.
const viewport = window.visualViewport;
if (viewport) {
  const main = find("main");
  const resize = () => {
    if (viewport.scale !== 1) return;
    const article = find("article");
    const atEnd = article.scrollHeight - article.clientHeight - article.scrollTop < 48;
    main.style.height = viewport.height + "px";
    main.style.top = viewport.offsetTop + "px";
    if (atEnd) article.scrollTop = article.scrollHeight;
  };
  viewport.addEventListener("resize", resize);
  viewport.addEventListener("scroll", resize);
  resize();
}
const inbox = find("#inbox");
const reader = find("#reader");
const details = find("#chat-info");
const list = find("#results");
const search = find("input");
const project = find("select");
const nav = find("nav");
const work = find("#workspace");
const drafts = phoneDrafts(__DEMO__ ? null : {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
}, (text) => {
  find("#storage-note").textContent = text;
  find("#storage-note").hidden = !text;
});
const workspace = __DEMO__ ? null : phoneWorkspace(work, source, drafts, (m, chat, link) => {
  currentRead = { m, chat, link };
  history.pushState({ reading: true }, "");
  read();
});
const conversation = phoneReader(reader, source, trackDialog, drafts, workspace);
let dialogSerial = 0;
let dismissDialog;

// Browser Back should leave the underlying stream and draft alone.
function trackDialog(action, closed, dismiss) {
  dismissDialog = dismiss;
  const serial = ++dialogSerial;
  const state = { reading: true, action, serial };
  if (history.state?.action) history.replaceState(state, "");
  else history.pushState(state, "");
  closed.then(() => {
    if (serial === dialogSerial) dismissDialog = null;
    if (history.state?.serial === serial) history.back();
  });
}

let catalog = { machines: [], ambiguous: false };
let machineId = null;
let currentRead;
let stopReading;
let projectFilter;

function state(text, action = "", retry) {
  list.innerHTML = `<div class="empty"><p role="status">${escape(text)}</p>${action ? "<button>" + escape(action) + "</button>" : ""}</div>`;
  if (action) list.querySelector("button").onclick = retry;
}

const finder = savedFinder(find("#text-search button"), find("#text-search button + button"), find("#text-search small"),
  (id, chat, signal) => source.read(id, chat, AbortSignal.any([signal, AbortSignal.timeout(20000)])), renderResults);
function results() {
  const machines = catalog.machines.filter((m) => machineId === null || m.id === machineId);
  finder.filter(machines, search.value, projectFilter);
}
function updateDraftBadge(row) {
  row.classList.toggle("draft", conversation.hasDraft(row.dataset.machineId, row.dataset.chatId));
}
function renderResults(rows) {
  const machine = catalog.machines.find((m) => m.id === machineId);
  find("#clear").hidden = !search.value;
  find("#count").textContent =
    rows.length +
    (rows.length === 1 ? " chat" : " chats") +
    (machine ? (machine.connected ? " · Connected" : " · Offline") : "");
  list.innerHTML = "";
  list.scrollTop = 0;
  if (!rows.length) {
    if (machineId && !machine) state("This machine is unavailable. Choose another machine.");
    else if (search.value || projectFilter !== undefined)
      state("No matching chats", "Clear filters", () => {
        search.value = "";
        projectFilter = undefined;
        filters();
      });
    else state("No saved chats yet.");
  }
  if (catalog.ambiguous)
    list.insertAdjacentHTML(
      "afterbegin",
      '<p class="notice">Conflicting entries are hidden. Refresh to check again.</p>',
    );
  for (const { m, chat, listed } of rows) {
    const row = document.createElement("button");
    row.className = "chat";
    row.dataset.machineId = m.id;
    row.dataset.chatId = chat.id;
    updateDraftBadge(row);
    row.innerHTML = `${badge(m)}<span class="text"><strong dir="auto">${escape(chat.label)}</strong>
      <small><bdi>${label(m)}</bdi>${m.connected ? "" : "<span>·</span>Offline"}<span>·</span><bdi>${escape(projectName(chat))}</bdi></small>${listed ? "" : '<small class="text-hit">Text match</small>'}</span>${icon("right", 16)}`;
    row.onclick = () => {
      currentRead = { m, chat, row, top: list.scrollTop };
      history.pushState({ reading: true }, "");
      read();
    };
    list.append(row);
  }
}

function filters() {
  currentRead = null;
  const groups = catalog.machines.filter((m) => machineId === null || m.id === machineId);
  const projects = [...new Set(groups.flatMap((m) => m.chats.map((c) => c.project)))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (!projects.includes(projectFilter)) projectFilter = undefined;
  project.replaceChildren(new Option("All projects"));
  for (const value of projects) project.add(new Option(value || "No project"));
  project.selectedIndex = projects.indexOf(projectFilter) + 1;
  project.onchange = () => {
    projectFilter = projects[project.selectedIndex - 1];
    find("#project span").textContent = project.selectedOptions[0].text;
    currentRead = null;
    results();
  };
  find("#project").hidden = !projects.length;
  find("#project span").textContent = project.selectedOptions[0].text;
  for (const button of nav.children) {
    const selected = (button.dataset.machine ?? null) === machineId;
    button.setAttribute("aria-pressed", String(selected));
    if (selected) button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  results();
}

function reset() {
  currentRead = null;
  catalog = { machines: [], ambiguous: false };
  finder.filter([], "");
  search.disabled = true;
  find("#dock").hidden = true;
  find("#project").hidden = find("#clear").hidden = true;
  nav.replaceChildren();
  project.replaceChildren();
  find("#count").textContent = "";
}

function updateDock() {
  if (!workspace) return;
  find("#dock").hidden = search.disabled && !drafts.enabled && !drafts.size;
  for (const button of find("#dock").children)
    button.disabled = search.disabled && button.dataset.view !== "drafts";
}

function denied(message) {
  if (!reader.hidden || !work.hidden) {
    leaveReader();
    workspace?.stop();
    work.hidden = true;
    inbox.hidden = false;
    history.replaceState(null, "");
  }
  reset();
  updateDock();
  state(message, "Refresh", refresh);
}

async function refresh() {
  reset();
  find("#refresh").disabled = true;
  state("Loading saved chats…");
  try {
    catalog = await source.list(AbortSignal.timeout(20000));
    catalog.machines = describeMachines(catalog.machines);
    for (const m of catalog.machines) m.chats = displayTitles(m.chats);
    for (const m of [null, ...catalog.machines]) {
      const button = document.createElement("button");
      if (m) {
        button.dataset.machine = m.id;
        button.title = m.fullLabel;
      }
      button.textContent = m?.label ?? "All";
      if (m) button.insertAdjacentHTML("afterbegin", icon(m.icon, 16));
      button.onclick = () => {
        if ((m?.id ?? null) === machineId) return;
        machineId = m?.id ?? null;
        projectFilter = undefined;
        filters();
      };
      nav.append(button);
    }
    search.disabled = false;

    filters();
  } catch (error) {
    state(error.message, "Try again", refresh);
  } finally {
    updateDock();
    find("#refresh").disabled = false;
  }
}

function leaveReader() {
  if (details.open) details.close();
  stopReading?.();
  stopReading = null;
  reader.hidden = true;
}

function read() {
  finder.cancel();
  leaveReader();
  const entry = currentRead;
  const { m, chat, link } = entry;
  work.hidden = true;
  inbox.hidden = true;
  reader.hidden = false;
  const identity = (machine, project = projectName(chat)) => {
    if (currentRead !== entry) return;
    entry.project = project;
    if (details.open) details.querySelector("#info-project").textContent = project;
    const button = find("#identity");
    button.setAttribute("aria-label", "Chat details on " + machine.label);
    button.setAttribute(
      "aria-description",
      (machine.connected ? "Connected" : "Offline") + " · " + project,
    );
    button.innerHTML = `${badge(machine)}<span><strong>${label(machine)}${machine.connected ? "" : " · Offline"}</strong><small>${escape(project)}</small></span>${icon("down", 14)}`;
  };
  identity(m);
  find("#back").focus({ preventScroll: true });
  stopReading = conversation.open(m, chat, name(chat), identity, link);
}

function showDetails() {
  if (reader.hidden || !currentRead || details.open) return;
  const { m, chat } = currentRead;
  details.querySelector(".info-header strong").innerHTML = icon(m.icon, 20) + label(m);
  find("#info-title").textContent = find("article h1")?.textContent || chat.label || name(chat);
  find("#info-machine").textContent = m.fullLabel;
  find("#info-id").textContent = m.id;
  details.querySelector("#info-project").textContent = currentRead.project;
  find("#info-sync-label").hidden = find("#info-sync").hidden = Boolean(currentRead.link);
  find("#info-sync").textContent = currentRead.link ? "" :
    listSync(m) + ". Saved text may omit earlier messages. Attachments unavailable here.";
  find("#more-chats").textContent = currentRead.link ? "Back to live chats" : "Show " + m.label + " chats";
  details.showModal();
  const closed = new Promise((resolve) => {
    details.onclose = () => {
      // Forward can reopen the panel before the previous close event arrives.
      if (!details.open) resolve();
    };
  });
  trackDialog("details", closed);
}

find("#identity").onclick = showDetails;
details.querySelector(".info-header button").onclick = () => details.close();
find("#more-chats").onclick = () => {
  if (!currentRead || currentRead.browse) return;
  if (currentRead.link) return history.go(-2);
  currentRead.browse = true;
  history.go(-2);
};

function showWorkspace(goal) {
  if (!work.hidden) return;
  finder.cancel();
  inbox.hidden = true;
  if (!reader.hidden) {
    leaveReader();
    workspace.resume();
    return;
  }
  workspace.show(catalog, goal);
}

function showInbox() {
  // A reload or filter change can leave a Forward entry without a chat.
  if (history.state?.reading || history.state?.workspace) history.replaceState(null, "");
  if (!work.hidden || (!reader.hidden && currentRead?.link)) {
    leaveReader();
    currentRead = null;
    workspace.stop();
    work.hidden = true;
    inbox.hidden = false;
    if (!search.disabled) list.querySelectorAll(".chat").forEach(updateDraftBadge);
    return;
  }
  if (reader.hidden) return;
  leaveReader();
  updateDraftBadge(currentRead.row);
  inbox.hidden = false;
  if (currentRead.browse) {
    machineId = currentRead.m.id;
    projectFilter = undefined;
    search.value = "";
    filters();
    nav.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    return;
  }
  list.scrollTop = currentRead.top;
  currentRead.row.focus({ preventScroll: true });
  const row = currentRead.row.getBoundingClientRect();
  const viewport = list.getBoundingClientRect();
  if (row.bottom <= viewport.top || row.top >= viewport.bottom)
    currentRead.row.scrollIntoView({ block: "nearest" });
}

history.scrollRestoration = "manual";
showInbox();
window.addEventListener("popstate", (e) => {
  if (e.state?.workspace && workspace && (e.state.workspace === "drafts" || !search.disabled)) return showWorkspace(e.state.workspace);
  if (!e.state?.reading || !currentRead) return showInbox();
  // A Forward entry can outlive its live connection or a switch to New chat.
  if (reader.hidden && currentRead.link && !workspace.canResume(currentRead.link)) return history.back();
  if (reader.hidden) read();
  const dialog = find("dialog[open]");
  if (!e.state.action && dismissDialog) dismissDialog();
  else if (!e.state.action) dialog?.close();
  else if (!dialog && (e.state.action === "approval" || e.state.action === "preview")) history.back();
  else if (!dialog && e.state.action === "details") showDetails();
  else if (!dialog && e.state.action === "download") {
    const download = find("#download");
    if (download.hidden) history.back();
    else download.click();
  }
});
for (const button of find("#dock").children) button.onclick = () => {
  currentRead = null;
  history.pushState({ workspace: button.dataset.view }, "");
  showWorkspace(button.dataset.view);
};
find("#back").onclick = () => history.back();
const checkUpdate = __DEMO__ ? null : watchWorkspaceUpdates(inbox, drafts);
find("#refresh").onclick = () => {
  checkUpdate?.();
  refresh();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && (!reader.hidden || !work.hidden) && !find("dialog[open]")) history.back();
});
search.oninput = () => {
  currentRead = null;
  results();
};
search.onkeydown = (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    search.blur();
    list.querySelector(".chat")?.focus();
  }
};
find("#clear").onclick = () => {
  search.value = "";
  currentRead = null;
  results();
  search.focus();
};

if (__DEMO__ || (location.protocol === "https:" && location.pathname.startsWith("/syl-phone/")))
  refresh();
else {
  find("header").hidden = true;
  state("Open this page through Syl Connect. For sample chats, open phone-demo.html.");
}
