import { cameBack, hasUnread, includesChat, markUnread, pinnedFirst, topState } from "../src/sidebar.mjs";
import {
  addEntry, displayName, editChat, entryId, filters, isVisibleChat, keepSidebarFocus,
  markers, menuButton, quietMode, resetMenus, sectionToggle, shortTime, topLine,
} from "./sidebar.mjs";
import { confirmAction, openMenu } from "./confirm.mjs";
import { excerpt, matchesChat, terms } from "../src/saved-search.mjs";
import { searchSaved } from "./saved-search.mjs";
import { clearFiles, fileTray, readFiles } from "./attachments.mjs";
import { pickReferences, sentChips, signInName, stagedChips } from "./chat-references.mjs";
import { copyReply, fileNames, markdown, messageActions, toolDetails } from "./messages.mjs";
import { rememberWork, workLog } from "./work-log.mjs";
import { picked } from "../src/attachments.mjs";
import { describeQuote, quotable, quoteChats, quoteSummary, referenceLimits, referenceTo, sameReceiver, shareRoom } from "../src/chat-references.mjs";
import { deliverTask, isTaskParent } from "../src/task-data.mjs";
import { editMission } from "./missions.mjs";
import { taskList, taskReceipt } from "./tasks.mjs";
import { duration, stepCount, TurnQueue } from "../src/turn-queue.mjs";
import { messageDialog, queueMarkup, runningControls, statusBadge } from "./follow-ups.mjs";
import { openBranchReview } from "./branch-review.mjs";
import { rememberReview, reviewAction, openReview } from "./review.mjs";
import { showComputers, updateExportAvailability } from "./computers.mjs";
import { reviewCopy } from "./handoff.mjs";
import { dictation } from "./dictation.mjs";
import { localProviders, effortName, accessFor, accessModes, agentDefaults, editAccess, hasAgentHistory, newChatDefaults, promptHistory, sendOptions, settingsFor, taskAgent } from "../src/agent-options.mjs";
import { editAgentSettings } from "./agent-settings.mjs";
import { modelLabel, modelNames, restoreModelName } from "./agent-choice.mjs";
import { amountLeft, describeModel, effective, level, refreshStatus, resetTime, statuses, statusOf, tightest, uncheckedEffort, usableEffort, windowName } from "./agent-status.mjs";
import { meter, showUsage } from "./usage.mjs";
import { modelPicker } from "./model-picker.mjs";
import { createSession } from "../src/session.mjs";
import {
  machines,
  projects as sampleProjects,
  folders as sampleFolders,
  chats,
  settled,
} from "./sample.mjs";
import { escape, icon } from "./icons.mjs";
import { folderLabel, parentPath } from "../src/projects.mjs";
import { pickProject } from "./project-picker.mjs";
import { projectFiles } from "./project-files.mjs";
import { paint, periodAt } from "./landscape.mjs";

const local = window.sylFolders;
const mac = !local || local.platform === "darwin";
const shortcuts = mac ? { newChat: "⌘ N", search: "⌘ K" } : { newChat: "Ctrl+N", search: "Ctrl+K" };
const workspace = window.sylWorkspace;
const loaded = workspace?.load();
const saved = loaded?.value;
const restored = saved?.rows ?? [];
const legacyProjects = new Map(saved?.legacyProjects?.map((p) => [p.key, p]));
const importedName = (project) => project && (project.name === "No project" ? "Without a project" : project.name);
const importedGroup = (chat) => !chat.project && legacyProjects.get(chat.legacy?.project);
const sent = restored.filter(({ chat }) => !chat.unsent);
const session = createSession(
  local
    ? {
        machines: [{ id: "local", kind: "computer", name: local.machine, icon: "laptop", online: true }],
        chats: sent.map(({ chat }) => chat),
        localMachineId: "local",
      }
    : { machines, chats: [...chats, ...settled], localMachineId: "mac" },
);
if (!local) settled.forEach(session.settle);

const $ = (selector) => document.querySelector(selector);
const folders = local ? [] : [...sampleFolders];
const projects = local
  ? (saved?.projects ?? []).map(({ path, root }) => ({
      path,
      root,
      name: folderLabel(path) ?? "/",
      machineId: "local",
    }))
  : sampleProjects.map((project) => ({ ...project }));
const projectOf = (chat) =>
  projects.find((p) => p.path === chat.project && p.machineId === chat.machineId) ?? null;
const button = (action, label, symbol, size = 18) =>
  `<button class="square" data-action="${action}" title="${escape(label)}" aria-label="${escape(label)}">${icon(symbol, size)}</button>`;
const machine = (chat) => session.machines().find((m) => m.id === chat.machineId);
const same = (a, b) => a.id === b.id && a.machineId === b.machineId;
const isClosed = (chat) => session.list().settled.includes(chat);
const compact = matchMedia("(max-width: 680px)");
const agents = window.sylAgents;
const speech = agents && dictation();
const workByChat = new WeakMap();
const preferences = new WeakMap();
function stateOf(chat) {
  if (!preferences.has(chat)) preferences.set(chat, {});
  return preferences.get(chat);
}

const outOfSight = (chat) => current !== chat || remote?.active || !isVisibleChat() || !followLatest;
const arrived = (chat) => { if (outOfSight(chat)) markUnread(stateOf(chat), true); };

function lookAgain() {
  if (remote?.active) return remote.lookAgain();
  if (outOfSight(current) || !cameBack(stateOf(current))) return;
  sidebar();
  saveWorkspace();
}

function incoming(chat) {
  if (!chat.unsent) session.reopen(chat);
  arrived(chat);
  // The composer can quote this chat, and says how much of it goes along.
  referenceTray();
}

const activeChats = new Map();
const results = new Map();
function rememberResult(message, extra) {
  if (results.size >= 64) results.delete(results.keys().next().value);
  results.set(message, extra);
}
let tray;
function workFor(chat) {
  if (!workByChat.has(chat)) workByChat.set(chat, new TurnQueue());
  return workByChat.get(chat);
}

// A draft whose agent started tasks keeps them. Until the task list loads,
// any draft that ran with task access might.
function holdsTasks(chat) {
  return Boolean(chat.taskKey && window.sylTasks) && (!tasks?.loaded() || tasks.has(chat));
}

function trackDraft(chat) {
  if (!chat.unsent) return;
  const work = workByChat.get(chat);
  if (session.draft(chat) || work?.references.length || work?.active || work?.items.length || work?.files || holdsTasks(chat) ||
      chat.mission) drafts.add(chat);
  else drafts.delete(chat);
}

agents?.onProgress(({ id, turnId, ...update }) => {
  const chat = activeChats.get(turnId);
  if (!chat || chat.id !== id) return;
  const work = workFor(chat);
  const turn = work.active;
  if (!turn || turn.turnId !== turnId) return;
  // The agent has started, so this is now what the project was last used with.
  if (update.action === "Working" && turn.choice) {
    choices.set(chat.project, turn.choice);
    delete turn.choice;
    saveWorkspace();
  }
  if (turn.stopping) return;
  const prior = work.label;
  work.progress(update);
  if (prior !== work.label) {
    if (work.label === "Approval") {
      incoming(chat);
      saveWorkspace();
    }
    sidebar();
    if (current === chat) notice();
  }
  if (current !== chat || turn.scheduled) return;
  turn.scheduled = true;
  // Formatting grows with the text, so a long answer redraws less often.
  setTimeout(() => requestAnimationFrame(() => {
    turn.scheduled = false;
    if (current !== chat || work.active !== turn || turn.stopping || !$(".working")) return;
    const root = chat.project;
    $(".working small").textContent = modelFor(chat) + " · " + turn.action;
    const notes = $(".work-notes");
    const from = Math.min(notes.dataset.count, turn.revised ?? Infinity);
    const added = turn.notes.slice(from);
    delete turn.revised;
    if (added.length || notes.dataset.count > turn.notes.length) {
      while (notes.children.length > from) notes.lastElementChild.remove();
      notes.dataset.count = turn.notes.length;
      notes.insertAdjacentHTML("beforeend", added.map((note) => markdown(note, root)).join(""));
    }
    $(".partial").innerHTML = turn.partial ? markdown(turn.partial, root) : "";
    showElapsed();
    if (followLatest) goToLatest();
  }), Math.min(400, turn.partial.length / 100));
});

function showElapsed() {
  const turn = current && workByChat.get(current)?.active;
  const label = $(".elapsed");
  if (turn && label) label.textContent = [stepCount(turn.steps), duration(Date.now() - turn.startedAt)].filter(Boolean).join(" · ");
}
if (agents) setInterval(showElapsed, 1000);
const models = agents ? localProviders : ["Sonnet 4.6", "GPT-5.5", "Opus 4.7"];
const modelFor = (chat) => models.includes(chat.model) ? chat.model :
  agents && chat.model ? "Unavailable provider" : models[0];
const periods = { Morning: "sun", Evening: "dusk", Night: "moon" };
const folded = new Set(saved?.folded);
// Earlier versions could fold this section. It opens from the bottom row now.
folded.delete("computers");
const projectKey = (project) => project?.key ? "import:" + project.key :
  project ? (local ? project.path : JSON.stringify([project.machineId, project.path])) : "unassigned";

function toggleFold(key) {
  if (!folded.delete(key)) folded.add(key);
  sidebar();
  saveWorkspace();
}
let sidebarWidth = saved?.sidebarWidth;
const drafts = new Set();
// Restoring drafts reads it before the task list exists.
let tasks;
const recoveredWork = new WeakSet();
const log = new Map();
let serial = 0;
for (const row of restored) {
  const { chat, settled: closed } = row;
  if (row.sidebar) preferences.set(chat, { ...row.sidebar });
  if (closed && !chat.unsent) session.settle(chat);
  // A cancelled CLI may have recorded more than our last completed answer.
  if (row.inFlight) delete chat.agentSession;
  const work = workFor(chat);
  // Unsent words alone don't tie a draft to settings nobody chose for it.
  if (row.inFlight || row.queue?.length || ((row.draft || row.references) && !chat.inherited)) recoveredWork.add(work);
  session.setDraft(chat, work.restore(row));
  // It was interrupted when Syl closed, so nobody saw it stop.
  if (row.inFlight) markUnread(stateOf(chat), true);
  trackDraft(chat);
}
let current;
let computer = local ? "local" : chats[0].machineId;
let period = "Evening";
let showClosed = false;
// What was opened from the closed chats, a search or a filter keeps its row there: a chat, or
// "remote" for one on another computer.
let opened = null;
let terminalOpen = false;
let filesPanel;
let drawer;
let loadDrawer;
let query = "";
let rows = [];
let remote;
let elsewhere = saved?.elsewhere ?? {};
let navigation = 0;

export function registerRemote(mount) {
  remote = mount({
    app: $("#app"), api: window.sylRemote, localName: local.machine, sidebar,
    folded, toggleFold, home,
    // Chats on other computers that worked or weren't seen before the last restart.
    unseen: elsewhere,
    keepUnseen(chats, soon) {
      elsewhere = chats;
      if (soon) saveSoon();
      else saveWorkspace();
    },
    newChatShortcut: shortcuts.newChat,
    notice() {
      if (workByChat.get(current)?.active?.fromLink) notice();
    },
    copyHere: (source) => reviewCopy({ ...source, to: local.machine, commit: continueHere, projects }),
    shareable: () => !remote?.active && !current.unsent && !isClosed(current) ? current : null,
    showChats() {
      resetSearch();
      sidebar();
      toggleNav(true);
    },
    enter() {
      speech?.cancel();
      filesPanel?.close(false);
      navigation++;
      terminalOpen = false;
      terminal();
      opened = $("nav .results") ? "remote" : null;
      if ($("#app").classList.contains("drawer")) toggleNav(false);
      $("main").hidden = true;
    },
    back: () => openChat(current),
  });
  sidebar();
}

export function registerTerminal(loader) {
  loadDrawer = loader;
}

$("#app").innerHTML = `
  <div id="scrim" data-action="hide"></div>
  <aside aria-label="Chats">
    <div class="brand"><i>Syl</i><small>${local ? "" : "Demo"}</small>${button("hide", "Hide chats", "panel", 19)}</div>
    <button id="new" data-action="new">${icon("write", 17)}New chat<kbd>${shortcuts.newChat}</kbd></button>
    <div class="search-line">
      <label class="find">${icon("search", 17)}<input id="search" type="search" placeholder="Search chats" aria-label="Search chats"><kbd>${shortcuts.search}</kbd></label>
      ${filters}
    </div>
    <button id="review-linked" hidden>Review linked request</button>
    <nav aria-label="Conversations"></nav>
    <div id="shelf"></div>
    <div class="sidebar-grip" tabindex="0" role="separator" aria-label="Resize the sidebar" title="Drag to resize. Double-click to reset."
      aria-orientation="vertical" aria-valuemin="200" aria-valuemax="560"></div>
  </aside>
  <main>
    <header></header>
    <section id="feed" aria-label="Messages" tabindex="0"></section>
    <div id="bottom">${workspace ? '<div id="saving" role="alert" class="column"></div>' : ""}<div id="compose" class="column"></div></div>
    <section id="terminal" class="${local ? "project-terminal" : "demo-terminal"}" aria-label="${local ? "Project terminal" : "Demo terminal"}" hidden></section>
  </main>
  <dialog id="options"></dialog>
  <dialog id="zoom" aria-label="Welcome screen preview"></dialog>`;

$("#app").classList.toggle("quiet", Boolean(saved?.quiet));
$("#chat-filter").onchange = () => {
  opened = null;
  sidebar();
};

const messages = $("#feed");
messageActions(messages, {
  replyText: (index) => current.history[index]?.text,
  async read(ref) {
    const chat = current;
    const project = projectOf(chat);
    if (!project || !agents) return;
    const result = await agents.file({ path: project.path, root: project.root }, ref);
    if (current !== chat || remote?.active) return;
    return { ...result, label: local.machine + " · " + project.path };
  },
});
let followLatest = true;
function goToLatest() {
  followLatest = true;
  messages.scrollTop = messages.scrollHeight;
}
if (agents) {
  const size = () => messages.clientWidth + " " + messages.clientHeight;
  let known = size();
  messages.addEventListener("scroll", () => {
    // Another window size moves the text as well. Who was at the end stays there.
    if (followLatest && known !== (known = size())) goToLatest();
    followLatest = messages.scrollTop + messages.clientHeight >= messages.scrollHeight - 60;
    if (followLatest) lookAgain();
  });
  window.addEventListener("focus", lookAgain);
  new ResizeObserver(() => {
    known = size();
    if (followLatest) goToLatest();
  }).observe(messages);
}

// What was last sent with in each project.
const choices = new Map(saved?.choices?.map(({ project, ...choice }) => [project, choice]));
// Chats written by another account than the one their CLI is signed in to now.
const moved = new WeakSet();

let saveTimer;
let saveFailed = false;
let saveRevision = 0;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWorkspace, 350);
}

function saveWorkspace(incoming = null, switchKey) {
  if (!workspace || loaded.error) return;
  saveFailed = true;
  saveRevision++;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const unsent = new Set(drafts);
  if (current.unsent && !incoming) unsent.add(current);
  for (const chat of unsent) {
    const work = workByChat.get(chat);
    if ((chat !== current || incoming) && !session.draft(chat) && !work?.references.length && !work?.active && !work?.items.length &&
        !holdsTasks(chat) && !chat.mission)
      unsent.delete(chat);
  }
  const snapshot = {
    ...(folded.size && { folded: [...folded] }),
    ...(sidebarWidth && { sidebarWidth }),
    ...(legacyProjects.size && { legacyProjects: [...legacyProjects.values()] }),
    ...(quietMode() && { quiet: true }),
    ...(Object.keys(elsewhere).length && { elsewhere }),
    ...(choices.size && { choices: [...choices].filter(([path]) => path === null || projects.some((project) => project.path === path))
      .map(([project, choice]) => ({ project, ...choice })) }),
    projects: projects.map(({ path, root }) => ({ path, root })),
    rows: [
      ...Array.from(unsent, (chat) => ({ chat, settled: false, draft: session.draft(chat) })),
      ...(incoming ? [{ chat: incoming, settled: false, draft: "" }] : []),
      ...session.snapshot(),
    ].map((row) => {
      const state = preferences.get(row.chat);
      return {
        ...row, ...workByChat.get(row.chat)?.snapshot(),
        ...(state && Object.keys(state).length && { sidebar: state }),
      };
    }),
    selected: incoming?.id ?? current.id,
  };
  let reason = "Try again before closing Syl.";
  try {
    const result = workspace.save(snapshot, switchKey);
    if (result && Object.getPrototypeOf(result) === Object.prototype && Reflect.ownKeys(result).length === 0) {
      saveFailed = false;
    } else if (typeof result?.error === "string" && result.error.trim()) {
      reason = result.error;
    }
  } catch {
    // A disconnected bridge can throw instead of returning a workspace error.
  }
  $("#saving").textContent = saveFailed ? "Changes aren’t saved. " + reason : "";
  return !saveFailed;
}

if (workspace) {
  if (loaded.error) $("#saving").textContent = "Saving is paused. " + loaded.error;
  window.addEventListener("beforeunload", () => {
    if (saveTimer !== undefined) saveWorkspace();
  });
}

function syncSidebar() {
  const mobile = compact.matches;
  const open = mobile
    ? $("#app").classList.contains("drawer")
    : !$("#app").classList.contains("collapsed");
  $("aside").inert = !open;
  for (const main of document.querySelectorAll("main")) main.inert = mobile && open;
}

// Wide enough for long titles, or narrow to leave the chat more room. Without a width it follows the window.
function resizeSidebar(width) {
  sidebarWidth = width && Math.round(Math.max(200, Math.min(width, 560, innerWidth * 0.45)));
  if (sidebarWidth) $("#app").style.setProperty("--sidebar", sidebarWidth + "px");
  else $("#app").style.removeProperty("--sidebar");
  grip.setAttribute("aria-valuenow", String(sidebarWidth ?? $("aside").offsetWidth));
}
const grip = $(".sidebar-grip");
grip.onpointerdown = (event) => {
  if (event.button === 0) grip.setPointerCapture(event.pointerId);
};
grip.onpointermove = (event) => {
  if (grip.hasPointerCapture(event.pointerId)) resizeSidebar(event.clientX);
};
grip.onpointerup = () => saveWorkspace();
grip.ondblclick = () => {
  resizeSidebar();
  saveWorkspace();
};
grip.onkeydown = (event) => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  resizeSidebar($("aside").offsetWidth + (event.key === "ArrowRight" ? 24 : -24));
  saveWorkspace();
};
if (sidebarWidth) $("#app").style.setProperty("--sidebar", sidebarWidth + "px");

function toggleNav(visible) {
  if (compact.matches) $("#app").classList.toggle("drawer", visible);
  else $("#app").classList.toggle("collapsed", !visible);
  syncSidebar();
  $(visible ? "#new" : 'main:not([hidden]) [data-action="show"]')?.focus();
}

// The chat behind it is on screen again. Opening another one closes the sidebar before that one is there.
function closeNav() {
  toggleNav(false);
  lookAgain();
}

compact.addEventListener("change", () => {
  $("#app").classList.remove("drawer");
  syncSidebar();
  lookAgain();
});
syncSidebar();

const chatByKey = (key) => session.snapshot().find(({ chat }) => chat.linkKey === key)?.chat;
const receiverOf = (chat) => ({ provider: modelFor(chat), account: chat.agent?.account ?? "",
  ...(chat.owner && { owner: chat.owner }), ...(chat.agent?.profile && { profile: chat.agent.profile }) });
const missing = (references) => references.some(({ key }) => !chatByKey(key));

// How the chats stand now, or stood when the user pressed Send.
const quotesOf = (references) =>
  quoteChats(references.map(({ key, title, through, room }) => ({ title, through, room, chat: chatByKey(key) })));

function referenceChip({ key, title }, note) {
  const chat = chatByKey(key);
  return { key, note, gone: !chat, name: chat ? displayName(stateOf(chat), title) : quietMode() ? "Quoted chat" : title };
}

function pendingChips(references) {
  const found = references.filter(({ key }) => chatByKey(key));
  const quotes = quotesOf(found);
  return references.map((item) => referenceChip(item, found.includes(item)
    ? describeQuote(quoteSummary(quotes[found.indexOf(item)])) : "No longer on this computer. Remove it to send."));
}

const recordedChips = (references) => references?.map((item) => {
  const chip = referenceChip(item, describeQuote(item));
  return chip.gone ? { ...chip, note: chip.note + ". No longer on this computer" } : chip;
});

// The chats a message takes along, fixed when the user presses Send.
function quotedNow(chat, { references } = workFor(chat)) {
  if (!references.length) return;
  const chats = references.map((item) => ({ ...item, through: chatByKey(item.key).history.length }));
  const rooms = shareRoom(chats.map(({ key, title, through }) => ({ title, through, chat: chatByKey(key) })));
  return { to: receiverOf(chat), chats: chats.map((item, i) => ({ ...item, room: rooms[i] })) };
}

let refreshPicker;
function referenceTray() {
  refreshPicker?.();
  const tray = $("#compose .references");
  if (!tray) return;
  const { references } = workFor(current);
  tray.hidden = !references.length;
  tray.innerHTML = references.length ? `<p>Shared with ${escape(signInName(receiverOf(current)))} when you send</p>
    <div class="chat-chips">${stagedChips(pendingChips(references))}</div>` : "";
}

const projectName = (chat) => importedName(importedGroup(chat)) || folderLabel(chat.project) || "No project";
// What a search for a chat looks through, besides its messages.
const chatFields = (chat) => [chat.title, stateOf(chat).alias, displayName(stateOf(chat), "", chat.unsent),
  importedName(importedGroup(chat)), chat.project || "No project", machine(chat).name];

function chooseReferences() {
  const work = workFor(current);
  const key = (other) => other.linkKey ? work.references.findIndex((item) => item.key === other.linkKey) : -1;
  refreshPicker = pickReferences({
    agents, receiver: () => receiverOf(current),
    chats() {
      const { active, settled } = session.list();
      const closed = new Set(settled);
      return [...active, ...settled].filter((other) => !same(other, current) && quotable(other)).map((other) => ({
        chat: other, provider: modelFor(other), name: displayName(stateOf(other), other.title), fields: chatFields(other),
        place: [projectName(other), closed.has(other) && "Closed"].filter(Boolean).join(" · "),
      }));
    },
    chosen: (other) => key(other) >= 0,
    toggle(other) {
      const index = key(other);
      if (index < 0 && work.references.length >= referenceLimits.chats) return false;
      changeReferences(work, index < 0 ? [...work.references, referenceTo(other)] : work.references.toSpliced(index, 1));
    },
    closed() {
      refreshPicker = undefined;
      $("#compose textarea").focus();
    },
  });
}

const taskParent = (task) => [...session.snapshot().map((row) => row.chat), ...drafts, current]
  .find((chat) => isTaskParent(chat, task));
tasks = window.sylTasks && taskList({
  api: window.sylTasks, save: saveWorkspace, parentFor: taskParent,
  redraw() {
    for (const chat of [...drafts]) trackDraft(chat);
    sidebar();
  },
  // A draft's results wait until its first reply saves the chat.
  ready: (task) => !taskParent(task)?.unsent,
  saveResult(task) {
    const parent = taskParent(task);
    if (!parent) throw new Error("Restore the original workspace to save this result. It remains in pending-tasks.json.");
    if (deliverTask(parent, task)) {
      parent.time = Date.now();
      incoming(parent);
      if (parent === current) refreshTurn(parent);
    }
    if (!parent.history.some((message) => message.task?.id === task.id))
      throw new Error("This result is saved once the chat has its first reply.");
    return saveWorkspace();
  },
});

function activitiesOf(chat) {
  const work = workByChat.get(chat);
  const own = work?.label === "Approval" ? "approval" : work?.active ? "running" : null;
  return [own, ...tasks?.activities(chat) ?? []];
}

const placeOf = (chat) => folderLabel(chat.project) ?? importedName(importedGroup(chat)) ?? "";

// The status of a chat at the top. Its tasks can still work after its own reply.
function topStatus(chat) {
  const work = workByChat.get(chat);
  const running = tasks?.activities(chat) ?? [];
  const label = (text, state) => `<em class="turn-status" data-state="${state}">${text}</em>`;
  if (!work?.active && running.length) return running.includes("approval") ? label("Task needs approval", "Approval")
    : label(running.length === 1 ? "1 task working" : running.length + " tasks working", "Working");
  return statusBadge(work, session.draft(chat)) || (hasUnread(stateOf(chat)) ? label("Unread", "Unread") : "");
}

function row(chat, closed = false, mission = false, top, found) {
  const id = rows.push(chat) - 1;
  const host = machine(chat);
  const reference = local ? "" : host.name + (host.online ? "" : " · Offline");
  const work = workByChat.get(chat);
  const prompt = work?.active?.text || session.draft(chat) || work?.items[0]?.text || work?.files?.[0]?.name || "";
  const state = stateOf(chat);
  const title = displayName(state, chat.unsent && !chat.mission ? prompt.trim().slice(0, 72) || "New chat" : chat.title, chat.unsent);
  const badge = statusBadge(work, session.draft(chat));
  // A reply that was read needs no label on screen.
  const read = !top && !closed && work?.label === "Finished" && badge.endsWith(">Finished</em>");
  const results = Boolean(query || showClosed || $("#chat-filter").value);
  // The group above an imported chat already says so.
  const subtitle = [reference, results && placeOf(chat), chat.legacy && (results || chat.project) && "Imported", closed && !showClosed && "Closed"]
    .filter(Boolean)
    .join(" · ");
  const time = chat.age ?? (chat.time && shortTime(chat.time));
  const action = closed ? "reopen" : "close";
  const label = closed ? "Reopen" : "Close";
  const collapsed = mission && state.collapsed;
  const children = tasks?.rows(chat) ?? "";
  const summary = mission && !children && !collapsed && !top;
  const target = children ? "tasks" : "details";
  const fold = mission && (children || !top) ? `<button data-action="fold-mission" data-index="${id}" aria-expanded="${!collapsed}"
      aria-label="${collapsed ? "Expand" : "Collapse"} ${target} for ${escape(title)}" title="${collapsed ? "Show" : "Hide"} ${target}">
      ${icon(collapsed ? "right" : "down", 14)}${collapsed && children && !top ? '<b class="dot"></b>' : ""}</button>` : "";
  return `<div class="row${read ? " read" : ""}" data-key="${entryId(state)}" ${top ? `data-top="${top}"` : ""}>
    ${top ? "" : fold}
    <button data-action="open" data-index="${id}" aria-current="${!remote?.active && same(current, chat)}"
        title="${escape([title, reference || chat.project].filter(Boolean).join(" · "))}">
      <span><span class="row-name">${markers(state)}<span class="clip">${escape(title)}</span></span>${top ? topLine(topStatus(chat), placeOf(chat)) : (summary
        ? `<small class="mission-status clip">${escape([folderLabel(chat.project), modelFor(chat)].filter(Boolean).join(" · "))}</small>`
        : `<small>${escape(subtitle)}</small>`) + (found ? `<small class="found">${escape(found[0])}<mark>${escape(found[1])}</mark>${escape(found[2])}</small>` : "") + badge}</span>
      ${top || (badge && !read) ? "" : session.draft(chat) || work?.files || work?.references.length ? "<em>Draft</em>" : time ? `<time>${escape(time)}</time>` : ""}
    </button>
    ${top ? fold : ""}
    ${
      chat.unsent
        ? ""
        : `<button class="row-action" data-action="${action}" data-index="${id}"
      title="${label} chat" aria-label="${label} ${escape(title)} on ${host.name}">${icon(closed ? "reopen" : "archive", 17)}</button>`
    }${menuButton(state, title, true)}
  </div>${collapsed ? "" : children}`;
}

function importedProjects(active) {
  if (!legacyProjects.size) return "";
  const groups = new Map();
  for (const chat of active) {
    const project = importedGroup(chat);
    if (!project) continue;
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project).push(chat);
  }
  return [...legacyProjects.values()].map((project, index) => {
    const chats = groups.get(project);
    // Closed chats stay under Closed and in search. Reopening one brings its group back.
    if (!chats) return "";
    const closed = folded.has(projectKey(project));
    return `<section class="legacy-project">
      <div class="group">
        <button data-action="fold-import" data-index="${index}" aria-expanded="${!closed}">
          ${icon("archive", 17)}<span class="project-label"><span class="clip">${escape(importedName(project))}</span>
          <small>Imported · No folder</small></span>${icon(closed ? "right" : "down", 13)}
        </button>
        ${projectMenu(project, importedName(project))}
      </div>
      ${closed ? "" : `<div class="tree">${chats.map((c) => row(c)).join("")}</div>`}
    </section>`;
  }).join("");
}

const projectMenu = (project, name) => `<button class="square row-action" data-action="project-options" data-key="${escape(projectKey(project))}"
  title="Project options" aria-label="Project options for ${escape(name)}" aria-haspopup="dialog">${icon("more", 17)}</button>`;

const inProject = (project) => (chat) => !chat.mission &&
  (project ? chat.project === project.path && chat.machineId === project.machineId : chat.project === null && !importedGroup(chat));

// Projects that list no chat share one row, which opens them.
let moreProjects = false;
function projectGroups(chats) {
  const listed = [], more = [];
  projects.forEach((project, index) => (chats.some(inProject(project)) ? listed : more).push(group(project, index, chats)));
  if (chats.some(inProject(null))) listed.push(group(null, projects.length, chats));
  return listed.join("") + importedProjects(chats) + (more.length ? `<button class="more-projects" data-action="more-projects" aria-expanded="${moreProjects}">
    ${more.length} ${listed.length ? "more " : ""}${more.length === 1 ? "project" : "projects"}${icon(moreProjects ? "down" : "right", 13)}</button>${moreProjects ? more.join("") : ""}` : "");
}

function group(project, index, active) {
  const title = project?.name ?? "No project";
  const members = active.filter(inProject(project));
  const closed = folded.has(projectKey(project));
  const duplicates = project
    ? projects.filter((p) => p !== project && p.name.toLowerCase() === title.toLowerCase())
    : [];
  const sameMachine = duplicates.some((p) => p.machineId === project.machineId);
  const source = duplicates.length
    ? `<small class="clip">${machine(project).name}${sameMachine ? `<span class="clip"><bdi>${escape(parentPath(project.path))}</bdi></span>` : ""}</small>`
    : "";
  return `<section>
    <div class="group">
      <button data-action="fold" data-index="${index}" aria-expanded="${!closed}" title="${escape(project?.path ?? title)}${project ? " · " + machine(project).name : ""}">
        ${icon(project ? "folder" : "chat", 17)}<span class="project-label"><span class="clip">${escape(title)}</span>${source}</span>${members.length ? icon(closed ? "right" : "down", 13) : ""}
      </button>
      ${local && project ? projectMenu(project, title) : ""}
      ${button("add-" + index, "New chat" + (project ? " in " + project.path + " on " + machine(project).name : " without a project"), "plus", 16)}
    </div>
    ${closed || !members.length ? "" : `<div class="tree">${members.map((chat) => row(chat)).join("")}</div>`}
  </section>`;
}

// Each list keeps its own scroll position. A new one starts at the top.
let listed = { view: "active", top: 0 };
function keepScroll(view) {
  const nav = $("nav");
  if (view === listed.view) return () => {};
  if (listed.view === "active") listed.top = nav.scrollTop;
  listed.view = view;
  return () => {
    nav.scrollTop = view === "active" ? listed.top : 0;
    if (view === "active") nav.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  };
}

function sidebar() {
  const restoreFocus = keepSidebarFocus();
  resetMenus();
  rows = [];
  const category = $("#chat-filter").value;
  $("#chat-filter").classList.toggle("filtered", Boolean(category));
  $('[data-action="quiet"]').setAttribute("aria-pressed", String(quietMode()));
  const { active, settled } = session.list();
  const all = pinnedFirst([...drafts, ...active], stateOf);
  const filter = query.trim().toLowerCase();
  const restoreScroll = keepScroll(filter || (showClosed ? "closed" : category || "active"));
  if (!filter && !showClosed && !category) opened = null;
  const extra = remote?.list(filter, showClosed, category, opened === "remote");
  // A search doesn't stop the work, and the new chat page still lists it.
  const top = new Map();
  for (const chat of all) {
    const state = topState(stateOf(chat), { activities: activitiesOf(chat), open: !remote?.active && same(current, chat) });
    if (state) top.set(chat, state);
  }
  const nowMarkup = () => [...top].map(([chat, state]) => row(chat, false, Boolean(chat.mission), state)).join("") + (extra?.top ?? "");
  if (filter || showClosed || category) {
    const words = terms(filter);
    const source = filter ? [...all, ...settled] : showClosed ? settled : all;
    const found = new Map();
    const items = source.filter((chat) => {
      const work = workByChat.get(chat);
      const state = stateOf(chat);
      if (opened?.id !== chat.id && !activitiesOf(chat).some((activity) => includesChat(category, state, activity))) return false;
      if (!filter) return true;
      const fields = [...chatFields(chat), session.draft(chat), work?.active?.text];
      const history = work?.items.length ? [...work.items, ...chat.history] : chat.history;
      if (!matchesChat(words, fields, history)) return false;
      if (!quietMode()) found.set(chat, excerpt(words, [stateOf(chat).alias || chat.title, placeOf(chat)], [...history, { text: session.draft(chat) }]));
      return true;
    });
    const closed = new Set(settled);
    $("nav").innerHTML = `<div class="results">
      <div class="group"><strong>${filter ? "All results" : showClosed ? "Closed chats" : $("#chat-filter").selectedOptions[0].text + " chats"}</strong>${button("back", "Show active chats", "close", 15)}</div>
      ${extra?.coverage ? `<small class="live-coverage" role="status">${escape(extra.coverage)}</small>` : ""}
      ${(items.map((chat) => row(chat, closed.has(chat), false, undefined, found.get(chat))).join("") + (extra?.html ?? "")) || `<p>${filter ? "No chats found" : showClosed ? "Nothing is closed" : "No chats here"}</p>`}
      ${filter && window.sylRemote?.savedList ? `<button class="search-saved" data-action="search-saved" aria-haspopup="dialog">${icon("search", 16)}Search saved chats on Pi</button>` : ""}</div>`;
    // These rows aren't in the sidebar, so its own keep their positions.
    const shown = rows.length;
    nowRows.innerHTML = nowMarkup();
    rows.length = shown;
  } else {
    const now = nowMarkup();
    nowRows.innerHTML = now;
    const rest = all.filter((chat) => !top.has(chat));
    const missions = rest.filter((chat) => chat.mission);
    $("nav").innerHTML = (now && `<div class="projects-line"><span>Now</span></div><section class="now">${now}</section>`) +
      (missions.length ? `<div class="projects-line">${sectionToggle("missions", "Missions", folded)}
      <button data-action="new-mission" aria-label="New mission" title="New mission" aria-haspopup="dialog">${icon("plus", 16)}</button>
    </div>${folded.has("missions") ? "" : `<section class="missions"><div class="tree">${
      missions.map((chat) => row(chat, false, true)).join("")}</div></section>`}` : "") +
      `<div class="projects-line">${sectionToggle("projects", remote?.active ? "Projects · " + local.machine : "Projects", folded)}
      ${tasks && !missions.length ? '<button data-action="new-mission" aria-haspopup="dialog">New mission</button>' : ""}
      <button data-action="add-project" aria-label="Add project" title="Add project" aria-haspopup="dialog">${icon("plus", 16)}</button>
    </div>${folded.has("projects") ? "" :
      projectGroups(rest)}${extra?.html ?? ""}`;
  }
  const closedCount = showClosed ? all.length + (extra?.active ?? 0) : settled.length + (extra?.closed ?? 0);
  $("#shelf").innerHTML = `${extra?.computers ?? ""}${agents?.status ? '<button data-action="usage" aria-haspopup="dialog"></button>' : ""}
    <button data-action="closed" aria-pressed="${showClosed}">
    ${icon(showClosed ? "chat" : "archive", 17)}${showClosed ? "Active chats" : "Closed"}
    ${closedCount ? `<span>${closedCount}</span>` : ""}</button>`;
  usageRow();
  home();
  restoreScroll();
  restoreFocus?.();
}

// The new chat page repeats what is at the top of the sidebar, also while search results or a filter replace that.
const nowRows = document.createElement("template");
function home() {
  showBackdrop();
  const items = nowRows.content.querySelectorAll(".row:not([data-top=open])");
  const focus = document.activeElement?.closest(".home-chats button")?.dataset.key;
  const markup = Array.from(items).slice(0, 4).map((item) => {
    const { key, top } = item.dataset;
    const part = (selector) => item.querySelector(selector)?.textContent.trim();
    return `<button data-action="resume" data-key="${key}" data-top="${top}"><span class="clip">${escape(part(".row-name"))}</span>
      <small class="clip">${escape([part(".turn-status"), part(".top-line small")].filter(Boolean).join(" · "))}</small></button>`;
  }).join("");
  for (const list of document.querySelectorAll(".home-chats")) list.innerHTML = markup;
  if (focus) $(`main:not([hidden]) .home-chats [data-key="${focus}"]`)?.focus();
}

// Paint once per part of the day. The new chat page is drawn again often.
const backdrop = document.createElement("canvas");
function showBackdrop() {
  const holder = $("#remote-feed .backdrop") ?? $("#feed .backdrop");
  if (!holder) return;
  const part = periodAt(new Date());
  if (backdrop.dataset.period !== part) {
    paint(backdrop, part);
    backdrop.dataset.period = part;
  }
  if (backdrop.parentNode !== holder) holder.append(backdrop);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) showBackdrop(); });
setInterval(showBackdrop, 60_000);

// The limit this chat's next message would run into first.
function nextLimit() {
  const provider = modelFor(current);
  return tightest(statusOf(provider, current.agent?.account), effective(provider, current.agent, editAccess(current)));
}

function usageRow() {
  const row = $('#shelf [data-action="usage"]');
  if (!row) return;
  const limit = !remote?.active && current && nextLimit();
  row.innerHTML = icon("gauge", 17) + "Usage" + (limit ? meter(limit) + `<span class="left">${amountLeft(limit)} left</span>` : "");
  row.title = limit ? [modelFor(current), current.agent?.account, windowName(limit), resetTime(limit)].filter(Boolean).join(" · ") : "Limits for every account";
}

function header() {
  const turn = workByChat.get(current)?.active;
  const host = machine(current);
  $("header").innerHTML = `
    ${button("show", "Show chats", "panel", 20)}
    <div class="identity">
      ${
        current.unsent && !turn && !current.mission
          ? ""
          : `<button class="project-link" ${turn ? "disabled" : ""} data-action="attach" aria-haspopup="dialog"
         title="${escape(current.project ?? "Change project")}" aria-label="Change project, ${escape(current.project ?? "No project")}">
        <span class="clip">${escape(folderLabel(current.project) ?? "No project")}</span>${icon("right", 14)}
      </button>`
      }
      <h1 class="clip">${escape(displayName(stateOf(current), current.unsent && turn && !current.mission ? turn.text.trim().slice(0, 72) : current.title, current.unsent))}</h1>
      <div class="location"><button class="host" data-action="${local ? "computers" : "machines"}" aria-haspopup="dialog">
        <b class="dot ${host.online ? "" : "off"}"></b>${host.name}${host.online ? "" : " · Offline"}${icon("down", 14)}
      </button></div>
    </div>
    ${canBrowse() ? button("files", "Project files", "folderOpen", 19) : ""}
    ${button("terminal", "Toggle terminal", "terminal", 19)}
    ${hasRow(current) || headerItems().length ? `<button class="square" data-action="more" aria-haspopup="dialog" aria-label="More" title="More">${icon("more", 19)}</button>` : ""}
    ${button("new", "New chat", "write", 19)}`;
  if (local) updateTerminalTrigger();
  updateFilesTrigger();
}

const canBrowse = () => local?.browse && current.machineId === "local" && projectOf(current);
const hasRow = (chat) => !chat.unsent || drafts.has(chat);

// What the open chat can do, by name. A narrow window has no room for the icons of the first two.
function headerItems() {
  const run = (action) => () => headerAction(action);
  return [
    compact.matches && canBrowse() && { label: "Project files", symbol: "folderOpen", run: run("files") },
    compact.matches && { label: terminalOpen ? "Hide terminal" : "Terminal", symbol: "terminal", run: run("terminal") },
    tasks && current.project && !current.unsent && !isClosed(current) && { label: "Delegate a task…", symbol: "branch", run: run("delegate") },
    window.sylBranches && projectOf(current) && current.machineId === "local" &&
      { label: "Review branch and pull request", symbol: "repository", run: run("branch-review") },
    // Opening the Pi screen needs the click itself, which the desktop app listens for.
    window.sylComputer && { label: "Open Pi screen", symbol: "desktop", action: "computer", run() {} },
  ].filter(Boolean);
}
function headerAction(action) {
  if (action === "files") toggleFiles();
  else if (action === "terminal") toggleTerminal();
  else if (action === "delegate") delegate();
  else if (!remote?.active) openBranchReview(projectOf(current), $('header [data-action="more"]'));
}
function delegate() {
  if (!current.agent?.profile) {
    if (workByChat.get(current)?.active) return notice("Wait for the current reply or stop it before delegating.");
    return configureAgent(current, true);
  }
  tasks?.open({ parent: current });
}
const headerTrigger = (action) => {
  const trigger = $(`header [data-action="${action}"]`);
  return trigger?.offsetParent ? trigger : $('header [data-action="more"]');
};

function updateFilesTrigger() {
  const trigger = $('header [data-action="files"]');
  if (trigger) {
    trigger.setAttribute("aria-expanded", String(Boolean(filesPanel)));
    if (filesPanel) trigger.setAttribute("aria-controls", "project-files");
    else trigger.removeAttribute("aria-controls");
  }
  return trigger;
}

function toggleFiles() {
  if (filesPanel) return filesPanel.close();
  const project = projectOf(current);
  if (remote?.active || !local?.browse || project?.machineId !== "local") return;
  filesPanel = projectFiles(project, local, (restoreFocus) => {
    filesPanel = null;
    updateFilesTrigger();
    if (restoreFocus) headerTrigger("files")?.focus();
  });
  updateFilesTrigger();
}

function preview(enlarged = false) {
  return `<figure>
    <div class="tools">
      <span>${icon("file", 16)}Welcome.tsx</span>
      <div class="times">${Object.entries(periods)
        .map(
          ([name, symbol]) =>
            `<button data-action="period" data-name="${name}" aria-pressed="${period === name}">${icon(symbol, 15)}${name}</button>`,
        )
        .join("")}</div>
      ${enlarged ? button("shrink", "Close preview", "close") : button("expand", "Expand preview", "expand", 16)}
    </div>
    <div class="scene">
      <canvas aria-hidden="true"></canvas>
      <figcaption>Good ${period.toLowerCase()},<br>Petar.</figcaption>
    </div>
  </figure>`;
}

function missionCard(chat) {
  if (!chat.mission || remote?.active) return "";
  return `<div class="mission-card"><div class="mission-heading"><b>Mission brief</b>
    <button data-action="mission">Edit brief</button>
    <button data-action="delete-mission">Delete</button></div>
    <p>${escape(chat.mission.brief)}</p></div>`;
}

// The card shows one line of the brief, so saving a new one moves nothing below it.
function showBrief(chat) {
  const text = chat === current && $("#feed .mission-card p");
  if (text) text.textContent = chat.mission.brief;
}

// Where the last reply is, if it ended early. Tasks it started can have finished since.
function unfinished({ history }) {
  const at = history.findLastIndex(({ task }) => !task);
  return history[at]?.ended ? at : -1;
}

// Without the message that is being tried again and its empty reply.
function withoutLast(chat) {
  const at = unfinished(chat);
  return at < 0 ? chat.history : chat.history.toSpliced(at - 1, 2);
}

const endedLine = (ended, last) => `<div class="ended"><span>${ended === "Stopped" ? "Stopped before it finished" : "Failed before it finished"}</span>
  ${last && agents && !isClosed(current) ? `<button data-action="try-again">${icon("reopen", 14)}Try again</button>` : ""}</div>`;

function feed() {
  const running = workByChat.get(current)?.active;
  if (current.mission && current.unsent && !running) {
    $("#feed").innerHTML = `<article class="column">${missionCard(current)}</article>`;
    return;
  }
  if (current.unsent && !running) {
    $("#feed").innerHTML = `<div class="backdrop" aria-hidden="true"></div><div class="empty">
      <i>What’s on your mind?</i>
      <div class="choose">
        ${local ? "" : `<button data-action="machines">${icon(machine(current).icon)}${machine(current).name}${icon("down", 14)}</button>`}
        <button data-action="projects" title="${escape(current.project ?? "Choose project")}">${icon("folder")}<span class="clip">${escape(folderLabel(current.project) ?? (local ? "Choose project" : "No project"))}</span>${icon("down", 14)}</button>
      </div>
    <small>${!local ? "Demo · Messages stay in this tab" : current.project ? "" : "Agents can read here. Choose a project to let them edit."}</small>
      <div class="home-chats"></div></div>`;
    home();
    return;
  }
  const { history } = current;
  const last = unfinished(current);
  $("#feed").innerHTML = `<article class="column">${missionCard(current)}${history
    .map(({ role, text, provider, model, task, references, ended }, i) => {
      if (running?.again && (i === last || i === last - 1)) return "";
      const extra = results.get(history[i]);
      // Task answers refer to a separate checkout outside the parent project's grant.
      const root = agents && !task ? current.project : null;
      if (role === "user") return `<div class="sent">${markdown(text, root)}${fileNames(extra?.files)}${sentChips(recordedChips(references))}</div>`;
      return `<div class="response">
      <div class="byline"><i>Syl</i>${local ? "<small>" + escape([provider ?? "Assistant", model].filter(Boolean).join(" · ")) + "</small>" : `<time>${current.age} ago</time>`}</div>
      ${workLog(history[i], root)}${markdown(text, root)}${toolDetails(extra?.tools)}
      ${taskReceipt(task)}
      ${reviewAction(current, i, running)}
      ${ended ? endedLine(ended, i === last && !running) : ""}
      ${text ? copyReply(i) : ""}
      ${same(current, chats[0]) && i === 1 ? preview() : ""}
    </div>`;
    })
    .join("")}
  ${running ? `<div class="sent">${running.fromLink && quietMode() ? "Linked message" : markdown(running.text, agents ? current.project : null)}${running.quoted ? sentChips(pendingChips(running.quoted.chats)) : ""}</div><div class="byline working" role="status"><i>Syl</i><small>${modelFor(current)} · ${escape(running.stopping ? "Stopping" : running.action)}</small>
    <span class="elapsed" aria-hidden="true"></span></div>
    <div class="work-notes" data-count="${running.notes.length}">${running.notes.map((note) => markdown(note, current.project)).join("")}</div>
    <div class="partial">${running.partial ? markdown(running.partial, current.project) : ""}</div>` : !local && current.history.at(-1).role === "user" ? '<small class="receipt">Demo · Saved in this tab only</small>' : ""}
  </article>`;
  showElapsed();
  if ($("article canvas")) paint($("article canvas"), period);
}

function resizeComposer() {
  const input = $("#compose textarea");
  input.style.height = "auto";
  if (input.scrollHeight) input.style.height = input.scrollHeight + "px";
  const turn = workByChat.get(current)?.active;
  const send = $(".send");
  send.disabled = Boolean(tray?.render() || turn?.stopping || turn?.withFiles || missing(workFor(current).references)) || !input.value.trim();
  if (turn) {
    $('#compose [data-action="replace"]').hidden = send.disabled || Boolean(turn.handoff);
    $(".run-agent").hidden = !send.disabled && !current.mission;
  }
}

function notice(error) {
  const host = machine(current);
  const closed = isClosed(current);
  const status = $("#compose .notice");
  let message = closed ? "Reply to reopen this chat." : "";
  if (!host.online) message = `${host.name} is offline. Your draft stays here.`;
  const work = workByChat.get(current);
  if (work?.error && work.error !== work.fileError) message = work.error;
  status.textContent = (closed ? "Closed · " : "") + (error ?? message);
  if (current.legacy && !error && !work?.active && !work?.error) {
    if (status.textContent) status.append(" ");
    const { importedMessages } = current.legacy;
    status.append(!importedMessages ? "Imported copy · No message text" : current.history.length > importedMessages ? "Imported from Syl Code" :
      `Imported from Syl Code. Your message continues it with ${signInName(receiverOf(current))}.`);
    if (current.legacy.parent) {
      const link = document.createElement("button");
      link.dataset.action = "legacy-parent";
      link.textContent = "Open parent chat";
      status.append(" · ", link);
    }
  }
  const turn = work?.active;
  if (turn?.handoff && !error) {
    const { provider, options } = turn.handoff;
    status.textContent = "Next coordinator · " + [provider, options.account, modelLabel(options, provider)].filter(Boolean).join(" · ");
    if (!turn.stopping) status.insertAdjacentHTML("beforeend", ' <button data-action="keep-agent">Keep current</button>');
  }
  if (turn?.fromLink && !$("#review-linked").hidden)
    status.insertAdjacentHTML("beforeend", ' <button data-action="review-linked">Review linked request</button>');
  if (!host.online) {
    status.insertAdjacentHTML("beforeend", ' <button data-action="machines">Connection</button>');
  }
}

function agentTitle(running = false) {
  const provider = modelFor(current);
  const uses = effective(provider, current.agent, editAccess(current));
  const model = uses.name && uses.name !== uses.id ? uses.name : modelLabel(current.agent, provider) || uses.name;
  const parts = running ? [provider, model] :
    [provider, current.agent?.account, model || (agents && "Default"), effortName(uses.effort)];
  return parts.filter(Boolean).join(" · ");
}

// A phone has no room for the provider. The model usually says it anyway.
function agentLabel(running) {
  const provider = modelFor(current) + " · ";
  const title = agentTitle(running);
  const rest = title.startsWith(provider) && !title.endsWith("Default") ? title.slice(provider.length) : "";
  return rest ? `<span class="provider">${escape(provider)}</span>${escape(rest)}` : escape(title);
}

function limitNotice() {
  const limit = nextLimit();
  if (!limit || level(limit) === "fine") return "";
  return `<button data-action="usage" class="limit" data-level="${level(limit)}" aria-haspopup="dialog" title="${escape(resetTime(limit))}">${
    escape(`${windowName(limit)}: ${amountLeft(limit)} left`)}</button>`;
}

// A catalog may arrive after a chat switch or while the composer has focus.
modelNames.addEventListener("loaded", ({ detail }) => {
  if (current.agent?.profile === detail) nameModel();
});
statuses.addEventListener("changed", ({ detail }) => {
  // Another label can lead to the same account.
  if (detail.provider !== modelFor(current)) return;
  usageRow();
  nameModel();
  const row = $("#compose .controls");
  const shown = row?.querySelector(".limit");
  if (row?.querySelector('[data-action="models"]') && document.activeElement !== shown) {
    shown?.remove();
    row.querySelector('[data-action="mode"]').insertAdjacentHTML("afterend", limitNotice());
  }
});

function nameModel() {
  const button = $('#compose [data-action="models"], #compose [data-action="coordinator"]');
  if (!button) return;
  const running = button.dataset.action === "coordinator";
  const label = agentTitle(running);
  button.querySelector(".clip").innerHTML = agentLabel(running);
  button.title = (running ? "Change coordinator · " : "Choose model · ") + label;
}

function idleControls() {
  const title = agentTitle();
  return `
        <button data-action="models" aria-haspopup="dialog" title="Choose model · ${escape(title)}">${icon("model", 17)}<span class="clip">${agentLabel()}</span>${icon("down", 14)}</button>
        ${local ? `<button data-action="mode">${icon("shield", 16)}${accessFor(current)}${icon("down", 14)}</button>` : `<button data-action="mode">${icon("shield", 16)}${escape(current.mode ?? "Ask first")}${icon("down", 14)}</button>`}
        ${limitNotice()}
        ${agents ? button("dictate", "Dictate a draft", "mic", 18) : ""}
        <button data-action="send" class="send" title="${local ? "Send" : "Send demo message"}" aria-label="Send">${icon("arrow", 21)}</button>`;
}

function composer() {
  const work = workByChat.get(current);
  const turn = work?.active;
  const root = $("#compose");
  if (!root.firstChild) root.innerHTML = `
    <div class="notice" role="status"></div>
    <div class="outbox"></div>
    <div class="composer">
      <div class="references" role="group" aria-label="Quoted chats" hidden></div>
      <textarea rows="1" aria-label="Message Syl"></textarea>
      <div class="controls"></div>
    </div>`;
  if (agents && !tray) {
    tray = fileTray({
      box: root.querySelector(".composer"), retry: send,
      state() {
        const draft = workFor(current);
        const target = localTarget(current);
        return {
          draft, target: fileKey(current), localProvider: target.provider, locked: Boolean(draft.active),
          allow: !draft.active && !draft.items.length, busy: draft.active?.withFiles,
          label: fileLabel(current),
        };
      },
      changed() {
        const draft = workFor(current);
        if (draft.files && !draft.fileTarget.scope)
          draft.fileTarget.scope = agents.fileScope(localTarget(current)).catch(() => ({}));
        updateQueue();
      },
    });
  }
  notice();
  usageRow();
  $(".outbox").innerHTML = queueMarkup(work, quietMode());
  const controls = $("#compose .controls");
  controls.classList.toggle("running", Boolean(turn));
  controls.innerHTML = turn
    ? runningControls(work, modelFor(current), accessFor(current), current.mission && !turn.fromLink && !turn.withFiles
      ? agentTitle(true) : "")
    : idleControls();
  if (agents) {
    controls.insertAdjacentHTML("afterbegin", button("reference", "Reference a chat", "chat", 17));
    controls.firstChild.disabled = Boolean(turn?.withFiles);
  }
  referenceTray();
  const input = $("#compose textarea");
  input.readOnly = Boolean(turn?.withFiles);
  input.placeholder = turn?.withFiles ? "Sending files…" : turn ? "Write a follow-up…" : "Message Syl…";
  if (input.value !== session.draft(current)) input.value = session.draft(current);
  resizeComposer();
}

// A chat without a project gets a shell in the home folder.
const homeFolder = { name: "Home folder", path: "~", root: "~" };

function updateTerminalTrigger() {
  const trigger = $('header [data-action="terminal"]');
  trigger.setAttribute("aria-controls", "terminal");
  trigger.setAttribute("aria-expanded", String(terminalOpen));
  trigger.setAttribute("aria-keyshortcuts", "Control+`");
  trigger.title = "Toggle terminal (Ctrl+`)";
}

function terminal() {
  const el = $("#terminal");
  el.hidden = !terminalOpen;
  if (local) {
    updateTerminalTrigger();
    if (terminalOpen) drawer.show(machine(current), projectOf(current) ?? homeFolder);
    else drawer?.hide();
    return;
  }
  if (!terminalOpen) {
    el.replaceChildren();
    return;
  }
  el.innerHTML = `<div>${icon("terminal", 17)}Demo terminal · ${machine(current).name}
    ${button("terminal", "Close terminal", "close", 16)}</div>
    <pre></pre><label>❯ <input aria-label="Demo command" autocomplete="off" spellcheck="false"></label>`;
  $("pre").textContent = log.get(current) ?? "Sample commands only. Type help to see them.";
  $("pre").scrollTop = $("pre").scrollHeight;
  $("#terminal input").focus();
}

function runCommand(value) {
  const command = value.trim();
  const result = new Map([
    ["help", "help   pwd   ls   clear"],
    ["pwd", current.project ?? "~"],
    ["ls", current.project ? "README.md   src   tests" : "Documents   src"],
  ]);
  log.set(
    current,
    command === "clear"
      ? ""
      : $("pre").textContent +
          "\n❯ " +
          command +
          "\n" +
          (result.get(command) ?? "Try help for sample commands."),
  );
  terminal();
}

const accessNotes = {
  Auto: "The agent checks each action before it runs",
  "Full access": "Edits and commands run without checks",
  "Read only": "The agent can read files and can’t change them",
};

function menu(kind) {
  const host = machine(current);
  const dialog = $("#options");
  const choices = {
    machines: [
      current.unsent ? "Choose machine" : "Start a new chat on",
      session.machines().map((m) => m.name),
      host.name,
    ],
    models: [local ? "Choose an agent" : "Demo model", models, modelFor(current)],
    mode: local ? ["Project access", accessModes, accessFor(current)] :
      ["Demo permissions", ["Ask first", "Allow edits", "Read only"], current.mode ?? "Ask first"],
  };
  const [title, items, selected] = choices[kind];
  const note = !current.project ? "Choose a project to enable editing." : current.mission ? "A mission needs Auto or Full access to run tasks." :
    modelFor(current) === "Antigravity" ? "Antigravity needs Auto or Full access." : "";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<div class="heading">${title}${button("cancel", "Close menu", "close", 16)}</div>
    ${items
      .map((item, i) => {
        const m = kind === "machines" && session.machines()[i];
        const blocked = kind === "mode" && (item !== "Read only" ? !current.project :
          current.mission || modelFor(current) === "Antigravity");
        return `<button class="option" data-action="select" data-kind="${kind}" data-index="${i}" data-value="${item}"
          ${local && blocked ? "disabled" : ""}>
        ${m ? icon(m.icon) : ""}${local && kind === "mode" ? `<span>${item}<small>${accessNotes[item]}</small></span>` : item}
        ${m ? `<small>${m.online ? "Online" : "Offline"}</small>` : ""}
        ${item === selected && (current.unsent || !m) ? icon("check", 16) : ""}
      </button>`;
      })
      .join("")}
    ${local && kind === "mode" && note ? `<p class="mode-note">${note}</p>` : ""}
    ${
      kind === "machines"
        ? `<button class="connection" data-action="connection">
      ${host.online ? "Simulate disconnect" : "Reconnect in demo"} · ${host.name}</button>`
        : ""
    }`;
  dialog.showModal();
  dialog.querySelector(".option").focus();
}

const allChats = () => [...new Set([current, ...drafts, ...session.snapshot().map((row) => row.chat)])];

function setClosed(chat, closed) {
  if (closed) {
    workByChat.get(chat)?.pause();
    session.settle(chat);
    if (same(current, chat)) composer();
  } else session.reopen(chat);
  saveWorkspace();
  sidebar();
  if (same(current, chat)) {
    header();
    notice();
  }
}

function chatOptions(key, anchor, items = []) {
  const chat = allChats().find((item) => entryId(stateOf(item)) === Number(key));
  const closed = chat && isClosed(chat);
  editChat(key, (localChat) => {
    sidebar();
    if (localChat) {
      header();
      // Messages that quote the chat call it what the sidebar does.
      referenceTray();
      if ($("#feed .chat-chip")) feed();
      saveWorkspace();
    } else remote?.refreshTitles();
  }, { anchor, extra: chat ? [
    ...items,
    ...(chat.unsent ? [] : [{ label: closed ? "Reopen chat" : "Close chat", symbol: closed ? "reopen" : "archive", run: () => setClosed(chat, !closed) }]),
    { label: "Delete " + kindOf(chat) + "…", symbol: "trash", danger: true, run: () => confirmDelete(chat) },
  ] : [] });
}

const kindOf = (chat) => chat.mission ? "mission" : chat.unsent ? "draft" : "chat";

async function confirmDelete(chat) {
  const kind = kindOf(chat);
  const running = tasks?.running(chat) ?? 0;
  const name = displayName(stateOf(chat), chat.unsent && !chat.mission ? session.draft(chat).trim().slice(0, 72) || "New chat" : chat.title, chat.unsent);
  const sure = await confirmAction({
    title: `Delete this ${kind}?`, action: "Delete " + kind,
    text: [`“${name}” and its messages are removed from this computer. You can’t undo this.`,
      workByChat.get(chat)?.active && "It’s still working. Deleting it stops the agent.",
      running && (running === 1 ? "Its running task stops too." : `Its ${running} running tasks stop too.`),
      chat.taskKey && tasks?.has(chat) || chat.history.some((message) => message.task)
        ? "Files stay as they are, also in the folders of its tasks." : chat.project && "Files in the project stay as they are."],
  });
  if (sure) deleteChats([chat]);
}

// What still works for the chats stops. Files stay as they are.
// A chat whose reply ended since it was chosen is another object with the same state.
function deleteChats(list) {
  const states = new Set(list.map(stateOf));
  const gone = new Set(allChats().filter((chat) => states.has(stateOf(chat))));
  // In a list, go on with the next chat in it.
  const at = rows.findIndex((chat) => gone.has(chat));
  const open = gone.has(current) && current;
  const next = open && $("nav .results") && (rows.slice(at).find((chat) => !gone.has(chat)) ?? rows.slice(0, at).findLast((chat) => !gone.has(chat)));
  const imports = new Set();
  for (const chat of gone) {
    const turn = workByChat.get(chat)?.active;
    if (turn) {
      // A reply that still ends has no chat to go to.
      workFor(chat).active = null;
      activeChats.delete(turn.turnId);
      turn.fileStop?.reject(new Error("Stopped before sending."));
      agents?.stop(chat.id, turn.turnId).catch(() => {});
    }
    if (chat.taskKey) tasks?.forget(chat.taskKey);
    if (chat.legacy) imports.add(chat.legacy.key);
    session.remove(chat);
    drafts.delete(chat);
    log.delete(chat);
  }
  for (const { legacy } of allChats()) if (imports.has(legacy?.parent)) legacy.parent = null;
  // A coordinator's model isn't what the next chat should start with.
  if (open?.mission) for (const key of ["model", "agent"]) delete open[key];
  if (next) openChat(next, true, true, true);
  else if (open) start(open.machineId, open.project);
  else {
    // A chat that quotes a deleted one keeps the name without the link.
    referenceTray();
    if ($("#feed .chat-chip")) feed();
    saveWorkspace();
    sidebar();
  }
}

// Each keeps its machine, history and settings. Access starts over with the folder.
function moveChats(chats, project) {
  for (const chat of chats) {
    let next = chat;
    if (chat.unsent) chat.project = project?.path ?? null;
    else {
      const result = session.changeProject(chat, project);
      if (!result.ok) throw new Error(result.error);
      next = result.chat;
      preferences.set(next, stateOf(chat));
      if (workByChat.has(chat)) workByChat.set(next, workFor(chat));
      log.delete(chat);
      if (current === chat) current = next;
    }
    resetProjectAccess(next);
    keepFiles(next);
    // A mission runs tasks in its project. Without one it goes on as a chat.
    if (!project) delete next.mission;
  }
}

const chatCount = (count) => count === 1 ? "1 chat" : count + " chats";

function projectOptions(key, anchor) {
  const imported = [...legacyProjects.values()].find((project) => projectKey(project) === key);
  if (imported) return openMenu({ label: "Project options", anchor, items: [
    { label: "Choose a folder…", note: "Agents can then work on its chats", symbol: "folderOpen", run: () => attachImport(imported) },
    { label: "Delete its chats…", symbol: "trash", danger: true, run: () => removeImport(imported) },
  ] });
  const project = projects.find((item) => projectKey(item) === key);
  if (project) openMenu({ label: "Project options", anchor, items: [
    { label: "New chat", symbol: "write", run: () => startFromSidebar(project) },
    { label: "Remove project…", symbol: "trash", danger: true, run: () => removeProject(project) },
  ] });
}

async function removeProject(project) {
  const inside = () => allChats().filter((chat) => chat.project === project.path && chat.machineId === project.machineId);
  const chats = inside();
  const listed = chats.filter((chat) => !chat.unsent || drafts.has(chat));
  const missions = listed.filter((chat) => chat.mission).length;
  const sure = await confirmAction({
    title: `Remove ${project.name}?`, action: "Remove project",
    text: ["The folder and its files stay on this computer. You can add it again at any time.",
      listed.length && `Its ${listed.length === 1 ? "chat stays" : listed.length + " chats stay"} under No project, where agents can only read.`,
      missions && (missions === 1 ? "The mission becomes a normal chat." : "The missions become normal chats.")],
    check: listed.length && `Delete its ${chatCount(listed.length)} instead`,
  });
  if (!sure || !projects.includes(project)) return;
  if (sure.checked) deleteChats(listed);
  const working = inside().filter((chat) => activitiesOf(chat).some(Boolean));
  if (working.length) return notice(`${chatCount(working.length)} in ${project.name} still ${working.length === 1 ? "works" : "work"}. Stop ${working.length === 1 ? "it" : "them"} first.`);
  filesPanel?.close(false);
  const rest = inside();
  moveChats(rest, null);
  projects.splice(projects.indexOf(project), 1);
  folded.delete(projectKey(project));
  choices.delete(project.path);
  if (rest.length && !remote?.active && !current.project) return openChat(current);
  sidebar();
  saveWorkspace();
}

const importedChats = (project) => allChats().filter((chat) => importedGroup(chat) === project);

function attachImport(imported) {
  pickProject({
    machines: session.machines(), projects, folders, local, machineId: "local", selected: null, locked: true, required: true,
    accept(machineId, project, added, pending) {
      const kept = keepProject(project, added, pending);
      const chats = importedChats(imported);
      if (chats.some((chat) => workByChat.get(chat)?.active)) return notice("Stop the reply in this project first.");
      moveChats(chats, kept);
      if (folded.delete(projectKey(imported))) folded.add(projectKey(kept));
      folded.delete("projects");
      if (chats.length && !remote?.active && current.project === kept.path) return openChat(current);
      sidebar();
      saveWorkspace();
    },
  });
}

async function removeImport(imported) {
  const chats = importedChats(imported);
  const closed = chats.filter(isClosed).length;
  if (await confirmAction({
    title: `Delete the ${chatCount(chats.length)} of ${importedName(imported)}?`, action: "Delete " + chatCount(chats.length),
    text: [closed && (closed === chats.length ? "All of them are closed." : `${closed} of them ${closed === 1 ? "is" : "are"} closed.`),
      "They are removed from this computer. You can’t undo this. The originals in Syl Code stay."],
  })) deleteChats(chats);
}

function resetSearch() {
  query = "";
  $("#chat-filter").value = "";
  $("#search").value = "";
  showClosed = false;
  opened = null;
}

function focusChatRow(index = 0) {
  ($('.row [data-action="open"][data-index="' + index + '"]') ??
    $('.row [data-remote="open"], .row [data-remote="linked"]') ?? $("#shelf button")).focus();
}

async function continueHere(copy, project = null) {
  if (loaded.error) throw new Error("Restore workspace saving before copying a chat.");
  if (project) {
    if (!projects.includes(project) || project.machineId !== "local") throw new Error("Choose a local project.");
    await local.verify(project.root, project.path);
  }
  const result = session.continueHere(copy, (chat) => {
    if (!saveWorkspace(chat)) throw new Error("Couldn’t save this copy.");
  }, project);
  if (!result.ok) throw new Error(result.error);
  openChat(result.chat, false);
  return true;
}

// inList: opened from the list that is in the sidebar, which stays as it is.
function openChat(chat, persist = true, read = true, inList = false) {
  speech?.cancel();
  filesPanel?.close(false);
  navigation++;
  remote?.leave();
  $("main").hidden = false;
  if (read) delete stateOf(chat).unread;
  current = chat;
  updateExportAvailability(chat);
  if (machine(chat).kind !== "pi") computer = chat.machineId;
  terminalOpen = false;
  if ($("#app").classList.contains("drawer")) toggleNav(false);
  if (inList) opened = chat;
  else resetSearch();
  sidebar();
  header();
  feed();
  terminal();
  tray?.dispose();
  tray = null;
  $("#compose").replaceChildren();
  composer();
  restoreModelName(agents, modelFor(chat), chat.agent);
  refreshStatus(agents, modelFor(chat), chat.agent?.account);
  goToLatest();
  if (chat.unsent && !compact.matches) $("#compose textarea").focus();
  if (persist) saveWorkspace();
}

// Right after a start the effort can't be checked yet. A CLI that hangs can't
// hold a message for long.
async function knowDefault(provider, agent) {
  if (!uncheckedEffort(provider, agent)) return;
  let timer;
  await Promise.race([refreshStatus(agents, provider, agent.account), new Promise((done) => { timer = setTimeout(done, 3_000); })]);
  clearTimeout(timer);
}

// Another model can stand behind Default, or have other effort levels. Nobody
// knows whose chat an unverified one is, so there the user has to choose.
function fitAgent(chat) {
  if (!agents || !chat.agent) return true;
  const effort = usableEffort(modelFor(chat), chat.agent, editAccess(chat));
  if (effort === chat.agent.effort) return true;
  if (chat.unverified) return false;
  chat.agent = { ...chat.agent, effort };
  delete chat.agentSession;
  return true;
}

// A new chat starts with what was last used in the same project, or else
// with what the open chat uses.
function lastChoice(project) {
  if (!agents) return;
  const last = choices.get(project);
  if (last) return { model: last.model, agent: renewed(last.agent) };
  // Behind a chat on another computer the last local one isn't open. Antigravity can't work without a project.
  if (remote?.active || current?.machineId !== "local" || !current.agent || (!project && modelFor(current) === "Antigravity")) return;
  return { model: modelFor(current), agent: renewed(reusable(current.agent)) };
}

const renewed = (agent) => ({ ...newChatDefaults, ...agent, remember: (agent.context ?? "recent") === "recent" });

// Without a name the first message binds the sign-in in use by then.
function reusable({ profile, remember, ...agent }) {
  return { ...agent, ...(agent.account && profile && { profile }) };
}

function start(machineId = computer, project = null, model, agent, mode) {
  const picked = Boolean(model);
  if (!picked) ({ model, agent } = lastChoice(project) ?? {});
  if (agents) agent ??= { ...newChatDefaults };
  let id;
  do {
    id = "draft-" + ++serial;
  } while ([...drafts].some((chat) => chat.id === id));
  openChat({
    id,
    machineId,
    project,
    title: "New chat",
    ...(model && { model }),
    ...(agent && { agent }),
    ...(mode && { mode }),
    history: [],
    unsent: true,
    // Nobody chose this model for the draft. It is saved, because the settings alone can't show it.
    ...(!picked && { inherited: true }),
  });
  fitAgent(current);
}

function startMission({ title, project, choice, mode, brief, kickoff }) {
  folded.delete("missions");
  const { provider, ...options } = choice;
  start(project.machineId, project.path, provider, { ...newChatDefaults, ...options });
  Object.assign(current, { title, mode, mission: { brief } });
  session.setDraft(current, kickoff);
  if (compact.matches) toggleNav(false);
  send();
}

// Stays in the open project, unless that is on a computer new chats don't start on.
function newChat() {
  if (remote?.active) return remote.start();
  start(computer, current.machineId === computer ? projectOf(current)?.path : undefined);
}

// Opens the chat above or below in the sidebar, also in search results and Closed.
function stepChat(step) {
  const rows = [...$("nav").querySelectorAll(".row :is([data-action=open], [data-remote=open])")].filter((row) => row.offsetParent);
  const at = rows.findIndex((row) => row.getAttribute("aria-current") === "true");
  rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : at + step]?.click();
}

async function startFromSidebar(project) {
  if (local && project) {
    const prior = navigation;
    try {
      await local.verify(project.root, project.path);
    } catch (error) {
      if (navigation !== prior) return;
      if (remote?.active) openChat(current);
      if (compact.matches) closeNav();
      return notice(error.message);
    }
    if (navigation !== prior || $("dialog[open]")) return;
  }
  folded.delete(projectKey(project));
  start(project?.machineId, project?.path);
}

// Each project has its own access and session. The chat keeps its settings.
function resetProjectAccess(chat) {
  if (!agents) return;
  delete chat.mode;
  delete chat.agentSession;
}

function setDraftDestination(machineId, project) {
  if (current.machineId !== machineId || current.project !== project) {
    log.delete(current);
    // A choice nobody made for this chat gives way to the one last used in the project.
    const open = current.inherited && !hasContent(current);
    resetProjectAccess(current);
    if (open && choices.has(project)) Object.assign(current, lastChoice(project));
  }
  const text = session.draft(current);
  session.setDraft(current, "");
  current.machineId = machineId;
  current.project = project;
  session.setDraft(current, text);
  keepFiles(current);
  openChat(current);
}

async function importChats() {
  const { showImport } = await import("../desktop/legacy-dialog.mjs");
  let revision;
  showImport({
    flush() {
      if (!workspace || loaded.error) return false;
      if ((saveFailed || saveTimer !== undefined) && !saveWorkspace()) return false;
      revision = saveRevision;
      return true;
    },
    add({ projects, rows }) {
      // A linked reply can arrive while the recovery file is being written.
      if (revision !== saveRevision || saveTimer !== undefined)
        throw new Error("The workspace changed. Preview this copy again.");
      const remember = () => projects.forEach((p) => legacyProjects.set(p.key, p));
      const forget = () => projects.forEach((p) => legacyProjects.delete(p.key));
      remember();
      let undo;
      try {
        undo = session.importCopies(rows, saveWorkspace);
      } catch (error) {
        forget();
        throw error;
      }
      sidebar();
      return () => {
        forget();
        try {
          undo();
        } catch (error) {
          remember();
          throw error;
        }
        sidebar();
      };
    },
  });
}

// Keeps a folder chosen in the picker, and returns its project.
function keepProject(project, added, pending) {
  if (!added) return project;
  folders.push(...pending);
  projects.unshift({ ...project });
  return projects[0];
}

// A fresh grant can point to a different directory at the same path.
function recheckTerminal() {
  if (!local || !terminalOpen) return;
  drawer.hide();
  terminal();
}

// A mission runs on this computer, so its folder comes from here.
function chooseMissionFolder(selected, done, leave) {
  pickProject({
    machines: session.machines(), projects, folders, local,
    machineId: "local", selected: selected?.path ?? null, locked: true, required: true, leave,
    accept(machineId, project, added, pending) {
      const kept = keepProject(project, added, pending);
      if (projectOf(current) === kept) {
        filesPanel?.close(false);
        recheckTerminal();
      }
      sidebar();
      saveWorkspace();
      done(kept);
    },
  });
}

function chooseProject(action) {
  const locked = action === "attach";
  const fresh = !locked && (remote?.active || !current.unsent);
  if (!fresh && workByChat.get(current)?.active) return notice("Stop the reply before changing projects.");
  // A mission runs tasks on this computer, so it keeps its machine and a project.
  const mission = !fresh && current.mission;
  pickProject({
    machines: session.machines(),
    projects,
    folders,
    local,
    machineId: fresh ? computer : current.machineId,
    selected: fresh ? undefined : current.project,
    locked: locked || Boolean(mission),
    required: Boolean(mission),
    importChats: local && window.sylLegacy && action === "add-project" ? importChats : undefined,
    reconnect(id) {
      session.setOnline(id, true);
      sidebar();
      header();
      notice();
      return session.machines();
    },
    accept(machineId, project, added, pending) {
      filesPanel?.close(false);
      if (added || fresh) {
        folded.delete("projects");
        folded.delete(projectKey(project));
      }
      keepProject(project, added, pending);
      const path = project?.path ?? null;
      if (fresh) start(machineId, path);
      else if (mission && path === null) return notice("A mission needs a project.");
      else if (!locked || (mission && current.unsent)) setDraftDestination(machineId, path);
      else {
        if (current.project === path) {
          recheckTerminal();
          return saveWorkspace();
        }
        const result = session.changeProject(current, project);
        if (!result.ok) return notice(result.error);
        log.delete(current);
        if (workByChat.has(current)) workByChat.set(result.chat, workFor(current));
        preferences.set(result.chat, stateOf(current));
        resetProjectAccess(result.chat);
        keepFiles(result.chat);
        openChat(result.chat);
        $(".project-link").focus({ preventScroll: true });
      }
    },
  });
}

function needsVerification(chat) {
  const work = workByChat.get(chat);
  return !chat.agent?.profile && Boolean(chat.agent?.account || work?.items.length || recoveredWork.has(work));
}

function applyCoordinator(chat, { provider, options, reset }) {
  const previous = { model: chat.model, agent: chat.agent, agentSession: chat.agentSession, owner: chat.owner, unverified: chat.unverified };
  const work = workFor(chat);
  work.pause();
  // A coordinator with another sign-in takes the mission over.
  if (moved.has(chat) || modelFor(chat) !== provider || settingsFor(chat).account !== options.account) {
    delete chat.owner;
    delete chat.unverified;
    reset = true;
  }
  chat.model = provider;
  chat.agent = options;
  if (reset) delete chat.agentSession;
  if (saveWorkspace(null, chat.taskKey)) {
    moved.delete(chat);
    keepFiles(chat);
    tasks?.parentChanged(chat.taskKey);
    return true;
  }
  Object.assign(chat, previous);
  return false;
}

function chooseModel(chat, anchor) {
  const initial = taskAgent(modelFor(chat), settingsFor(chat));
  const work = workFor(chat);
  // Another sign-in never receives this conversation.
  const separate = !chat.mission && hasContent(chat);
  // Another account wrote it than the one in use now, or nobody knows which one did.
  const foreign = () => moved.has(chat) || (separate && chat.unverified);
  if (foreign()) delete initial.profile;
  const active = () => current === chat && !remote?.active && !work.active;
  modelPicker({
    agents, initial, anchor, editable: editAccess(chat), mission: chat.mission, separate,
    picked() {
      if (!$("dialog[open]") && !remote?.active) $("#compose textarea").focus();
    },
    usage: () => showUsage(agents),
    settings(choice) {
      if (active()) configureAgent(chat, needsVerification(chat), choice);
    },
    apply(choice) {
      if (!active()) return "The chat changed. Open the model picker again.";
      // The menu stays open after a new effort, so compare with what is set by now.
      const previous = settingsFor(chat);
      const { provider, ...fields } = choice;
      const same = initial.provider === provider && initial.account === choice.account;
      // A conversation from before sign-in checks can't show which account it belongs to.
      const verified = same && !foreign() && (previous.profile || !separate);
      if (needsVerification(chat) || (same && previous.profile && previous.profile !== choice.profile)) {
        configureAgent(chat, needsVerification(chat), choice);
        return;
      }
      if (verified && previous.model === choice.model && previous.effort === choice.effort) {
        // A click on what is already set makes it the user's choice.
        if (chat.inherited) {
          delete chat.inherited;
          saveWorkspace();
        }
        return true;
      }
      const options = { ...previous, ...fields };
      if (chat.mission) {
        if (!applyCoordinator(chat, { provider, options, reset: true }))
          return "Restore saving before switching the coordinator.";
      } else if (separate && !verified) {
        startAgentChat(chat, provider, renewed(options));
        return;
      } else {
        chat.model = provider;
        chat.agent = options;
        delete chat.agentSession;
        delete chat.inherited;
        if (!same && editAccess(chat)) delete chat.mode;
        keepFiles(chat);
        saveWorkspace();
      }
      refreshStatus(agents, provider, choice.account);
      refreshTurn(chat);
      return true;
    },
  });
}

// Another provider or account can't continue the conversation itself. What was typed
// comes along, with the chat so far as a reference the user can take off again.
function startAgentChat(chat, provider, options) {
  const mode = chat.project && !editAccess(chat) ? "Read only" : undefined;
  const text = session.draft(chat);
  const { references } = workFor(chat);
  clearComposer(chat);
  trackDraft(chat);
  start(chat.machineId, chat.project, provider, options, mode);
  session.setDraft(current, text);
  const known = !quotable(chat) || provider === "Antigravity" || references.length >= referenceLimits.chats ||
    references.some(({ key }) => key === chat.linkKey);
  changeReferences(workFor(current), known ? references : [referenceTo(chat), ...references]);
}

function configureAgent(chat, verify = needsVerification(chat), selected) {
  const provider = modelFor(chat);
  const work = workFor(chat);
  const turn = work.active;
  if (turn && (!chat.mission || turn.withFiles || turn.fromLink || turn.stopping)) return;
  editAgentSettings({
    agents, provider, chat, hasContent: hasContent(chat), moved: moved.has(chat), unverified: chat.unverified, verify,
    initial: selected, pending: turn?.handoff, running: Boolean(turn), queued: Boolean(work.items.length),
    save(options, separate, forget, chosen, when) {
      if (current !== chat || remote?.active || work.active !== turn || turn?.stopping || turn?.withFiles)
        return "This reply changed. Reopen settings to make a new choice.";
      if (chat.mission) {
        const change = { provider: chosen, options, reset: forget, restart: when === "restart" };
        if (turn) {
          turn.handoff = change;
          work.pause();
          if (change.restart) stopTurn(chat, turn);
          else updateQueue();
        } else {
          if (!applyCoordinator(chat, change)) return "Restore saving before switching the coordinator.";
          refreshTurn(chat);
        }
        return;
      }
      if (separate) return startAgentChat(chat, chosen, options);
      if (editAccess(chat) && (chosen !== provider || options.account !== settingsFor(chat).account)) delete chat.mode;
      if (chosen !== provider) chat.model = chosen;
      if (forget) delete chat.agentSession;
      delete chat.inherited;
      chat.agent = options;
      keepFiles(chat);
      saveWorkspace();
      composer();
      $("#compose textarea").focus();
    },
  });
}

function hasContent(chat) {
  const work = workByChat.get(chat);
  // A new, never-sent draft can follow the user's model choice. A restored
  // draft or a failed turn stays with the chat and account it came from.
  return Boolean((!chat.unsent && hasAgentHistory(chat)) || (work?.composing(session.draft(chat)) && recoveredWork.has(work)) ||
    work?.items.length || holdsTasks(chat));
}

function select({ kind, index, value }) {
  if (kind === "machines") {
    const id = session.machines()[index].id;
    if (!current.unsent) return start(id);
    return setDraftDestination(id, id === current.machineId ? current.project : null);
  }
  if (kind === "models") {
    current.model = value;
  } else {
    if (agents && accessFor(current) !== value) delete current.agentSession;
    current.mode = value;
    fitAgent(current);
  }
  keepFiles(current);
  saveWorkspace();
  composer();
  $("#compose textarea").focus();
}

function recordAnswer(chat, text, project, model, response) {
  const reopened = isClosed(chat);
  const result = session.send({
    ref: chat.unsent ? null : chat,
    selection: { machineId: chat.machineId, source: "user" },
    project, text, model,
  });
  if (!result.ok) return result;
  preferences.set(result.chat, stateOf(chat));
  const next = result.chat;
  if (local) next.time = Date.now();
  // It isn't closed any more, so show it where it is now.
  if (reopened && same(current, chat)) showClosed = false;
  if (response) {
    if (response.files) rememberResult(next.history.at(-1), { files: response.files });
    if (response.references) next.history.at(-1).references = response.references;
    next.history.push({ role: "assistant", text: response.answer, provider: model, ...(response.model && { model: response.model }),
      ...(response.ended && { ended: response.ended }) });
    if (response.tools) rememberResult(next.history.at(-1), { tools: response.tools });
    rememberWork(next.history.at(-1), response.work);
    if (response.review) rememberReview(next, response.review);
    next.agent = chat.agent;
    next.agentSession = response.session;
    if (response.owner) {
      if (!chat.owner && !chat.mission && chat.history.some(({ provider, task }) => provider && !task)) next.partly = true;
      next.owner = response.owner;
      delete next.unverified;
    } else if (response.unverified) next.unverified = true;
    workByChat.set(next, workFor(chat));
  }
  drafts.delete(chat);
  session.setDraft(chat, "");
  next.mode = chat.mode;
  next.taskKey ??= chat.taskKey;
  if (chat.mission) Object.assign(next, { mission: chat.mission, title: chat.title });
  // Only the saved chat may hold the key, or the workspace would have two parents.
  if (chat.unsent) delete chat.taskKey;
  if (log.has(chat)) {
    log.set(next, log.get(chat));
    log.delete(chat);
  }
  return result;
}

function refreshTurn(chat, jump = false) {
  trackDraft(chat);
  sidebar();
  if (current !== chat) return;
  const position = messages.scrollTop;
  updateExportAvailability(chat);
  header();
  feed();
  composer();
  if (jump || followLatest) goToLatest();
  else messages.scrollTop = position;
}

window.sylHost?.onMessage(({ id, length, ticket, text }) => {
  const chat = session.list().active.find((row) => row.id === id && row.machineId === "local");
  // An open picker can replace the chat or reset its session before an answer arrives.
  const configuring = chat === current && $("#project-picker[open], #options[open], #model-picker[open], #agent-settings[open]");
  if (!chat || configuring || needsVerification(chat) || chat.history.length !== length ||
      workFor(chat).active || workFor(chat).items.length || workFor(chat).files)
    return window.sylHost.finish(ticket, "declined");
  runTurn(chat, { text }, undefined, ticket);
});

function localTarget(chat) {
  const project = projectOf(chat);
  return {
    machineId: chat.machineId, provider: modelFor(chat), editable: editAccess(chat),
    id: chat.id, options: sendOptions(chat, modelFor(chat)), project: project && { path: project.path, root: project.root },
  };
}

// The first send binds the verified sign-in. The host checks that profile
// itself, so binding it must not make staged files look misdirected.
const fileLabel = (chat) => [machine(chat).name, chat.title, chat.project ?? "No project", modelFor(chat),
  chat.agent?.account, modelLabel(chat.agent, modelFor(chat)), accessFor(chat)].filter(Boolean);
// The user changed where this message goes, so its files go there too. The tray names the place.
function keepFiles(chat) {
  const work = workByChat.get(chat);
  if (!work?.files || work.active) return;
  work.fileTarget = { key: fileKey(chat), label: fileLabel(chat), scope: agents.fileScope(localTarget(chat)).catch(() => ({})) };
}
function fileKey(chat) {
  const target = localTarget(chat);
  const { profile, ...options } = target.options;
  return JSON.stringify({ ...target, options });
}

// A new chat learns its sign-in at Send and its account with the first reply.
// Every message meant for it until then is for that account: the one being sent,
// one that replaces it, the queued ones and the one a dialog shows.
function knowReceiver(chat) {
  const { active, items, shown } = workFor(chat);
  const now = receiverOf(chat);
  for (const quoted of [active?.quoted, active?.replacement?.quoted, shown, ...items.map((item) => item.quoted)])
    if (quoted && sameReceiver(quoted.to, now)) quoted.to = now;
}

// again: a reply that ended without a word is replaced, so its message isn't there twice.
async function runTurn(chat, { text, quoted, again = false }, expectedScope, linkTicket, withFiles = false) {
  const work = workFor(chat);
  if (chat === current) speech?.cancel();
  const turn = work.begin(text, Boolean(linkTicket), quoted);
  if (!turn) return;
  turn.again = again;
  delete work.retry;
  turn.withFiles = withFiles;
  activeChats.set(turn.turnId, chat);
  const project = projectOf(chat);
  const model = modelFor(chat);
  // From here on the message belongs to these settings, also when it fails.
  delete chat.inherited;
  refreshTurn(chat, !expectedScope);
  let response;
  let requested = false;
  // File reads can't be aborted. Race each preparation step so a late read
  // cannot start the next file or update a retry's progress.
  if (withFiles) turn.fileStop = Promise.withResolvers();
  const prepare = (task) => turn.fileStop ? Promise.race([task, turn.fileStop.promise]) : task;
  try {
    if (chat.project && !project) throw new Error("Choose this project again.");
    // A message can wait in the queue while another coordinator takes over.
    if (quoted && !sameReceiver(quoted.to, receiverOf(chat)))
      throw new Error("This message quotes chats for another account. Check who receives them, then send it again.");
    knowReceiver(chat);
    if (quoted && missing(quoted.chats))
      throw new Error("A quoted chat is no longer on this computer. Remove it from the message, then send it again.");
    const quotes = quoted && quotesOf(quoted.chats);
    if (!saveWorkspace()) throw new Error("Restore saving before sending.");
    await prepare(knowDefault(model, settingsFor(chat)));
    if (turn.stopping || work.active !== turn) throw new Error("Stopped before sending.");
    const { effort } = settingsFor(chat);
    if (!fitAgent(chat)) {
      throw new Error("Nothing was sent. This model has no " + effortName(effort) +
        " effort, and Syl doesn’t know which account this chat belongs to. Choose another effort.");
    }
    // The user didn't change this setting, so what was queued under the old one still goes out.
    const expectedEffort = settingsFor(chat).effort === effort ? undefined : effort;
    // It stays set for the next message.
    const unchecked = uncheckedEffort(model, chat.agent);
    if (!saveWorkspace()) throw new Error("Restore saving before sending.");
    const options = settingsFor(chat);
    if (!options.profile) {
      if (!chat.unsent && hasAgentHistory(chat))
        throw new Error("This chat predates sign-in checks. Choose an account in agent settings to start a new chat.");
      const { profile, error } = await agents.accounts(model, options.account);
      if (!profile) throw new Error(error || "Check your CLI account.");
      if (turn.stopping || work.active !== turn) throw new Error("Stopped before sending.");
      chat.agent = { ...options, profile };
      knowReceiver(chat);
      if (!saveWorkspace()) throw new Error("Restore saving before sending.");
    }
    let files;
    const target = localTarget(chat);
    const uses = effective(model, unchecked ? { ...chat.agent, effort: "" } : chat.agent, target.editable);
    turn.uses = describeModel({ ...uses, name: uses.name || modelLabel(chat.agent, model) });
    if (withFiles) {
      const prior = navigation;
      delete work.fileError;
      const { scope } = await prepare(work.fileTarget.scope);
      if (!scope || work.fileTarget.key !== fileKey(chat))
        throw new Error("Check the project and account, then select the files again.");
      expectedScope = scope;
      const selected = () => navigation === prior && current === chat && !remote?.active &&
        !turn.stopping && work.active === turn && fileKey(chat) === work.fileTarget.key;
      files = await readFiles(work, {
        current: selected, update: tray.render, read: (file) => prepare(file.arrayBuffer()),
      });
      if (!selected()) throw new Error("Stopped before sending. Check your destination.");
      work.fileProgress = "Sending to " + model + "…";
      if (current === chat) tray.render();
      delete turn.fileStop;
    }
    // The agent can start tasks from this turn. They find this chat by its key.
    if (editAccess(chat) && chat.machineId === "local" && !chat.taskKey) {
      chat.taskKey = crypto.randomUUID();
      if (!saveWorkspace()) throw new Error("Restore saving before sending.");
    }
    if (!chat.mission && chat.machineId === "local") turn.choice = { model, agent: reusable(chat.agent) };
    requested = true;
    const run = () => agents.run({
      ...target, ...(unchecked && { leaveEffort: true }), owner: chat.owner, turnId: turn.turnId, expectedScope, expectedEffort, linkTicket, files, taskKey: chat.taskKey, brief: chat.mission?.brief,
      quotes,
      history: promptHistory(turn.again ? withoutLast(chat) : chat.history), text,
    });
    response = await run();
    // The CLI no longer has the session and did nothing. The same message goes on from the chat itself.
    if (response.unopened && !turn.stopping && !linkTicket && work.active === turn) {
      delete chat.agentSession;
      if (saveWorkspace()) response = await run();
    }
    if (withFiles && (response.answer || response.interrupted)) response.files = work.files.map(picked);
    if (quotes) response.references = quoted.chats.map(({ key, title }, i) => ({ key, title, ...quoteSummary(quotes[i]) }));
  } catch (error) {
    response = turn.stopping && !requested
      ? { stopped: true, error: "Stopped before sending." }
      : { error: error.message, interrupted: requested };
  } finally {
    activeChats.delete(turn.turnId);
  }
  // A retiring renderer must not overwrite recovery data or start another turn.
  if (work.active !== turn || response.abandoned) return;
  const draft = session.draft(chat);
  // An agent that never got the message still has the session it had.
  if (response.interrupted || response.unopened) delete chat.agentSession;
  else if (!response.answer) response.session = chat.agentSession;
  if (response.moved) moved.add(chat);
  else if (response.answer) moved.delete(chat);
  // Once the agent had the message, it stays in the chat with whatever the agent wrote, and so does
  // one that was stopped for the next. Only a coordinator that is replaced gets it again, and a
  // linked sender keeps its own copy.
  const kept = !response.answer && !linkTicket && !(turn.handoff?.restart && response.stopped) &&
    ((response.interrupted && !response.unopened) || (response.stopped && work.steers));
  if (response.answer || kept) {
    response.model = turn.uses;
    const written = kept ? { answer: work.written(), ended: response.stopped ? "Stopped" : "Failed",
      work: { ...work.record(""), notes: [] } } : { work: work.record(response.answer) };
    const old = turn.again ? unfinished(chat) : -1;
    if (old > 0) chat.history.splice(old - 1, 2);
    const result = recordAnswer(chat, text, project, model, { ...response, ...written });
    if (result.ok) {
      if (current === chat) current = result.chat;
      chat = result.chat;
      knowReceiver(chat);
      if (kept) {
        response.kept = true;
        const message = chat.history.at(-2);
        // Trying again sends the same part of the same chats, to the same account.
        if (quoted) message.quoted = quoted;
        // Files aren't saved, only that there were some.
        if (withFiles) {
          message.files = work.files.length;
          work.retry = { files: work.files, fileTarget: work.fileTarget };
        }
      } else incoming(chat);
    } else {
      response = { error: result.error };
    }
  }
  if (withFiles) {
    if (response.answer || response.kept) clearFiles(work);
    else work.unsentFiles = work.fileError = response.error || "The files weren’t sent.";
  }
  const result = work.finish(turn, response, draft);
  if (result.draft || work.items.length) recoveredWork.add(work);
  session.setDraft(chat, result.draft);
  if (response.answer) refreshStatus(agents, model, chat.agent?.account, 60_000);
  if (turn.handoff) {
    // Finish records any reply that won the race, or restores the unsent text.
    // A stop acknowledgement alone is never enough to resend it.
    result.advance = false;
    work.pause();
    if (!applyCoordinator(chat, turn.handoff)) {
      work.error = "Couldn’t save the new coordinator. Your previous settings are still selected.";
    } else if (turn.handoff.restart && response.stopped && response.scope && !response.answer) {
      if (work.items.length) work.items.shift();
      else clearComposer(chat);
      work.pause();
      return runTurn(chat, turn);
    } else if (turn.handoff.restart && response.answer) {
      work.error = "The reply finished before Stop. The new coordinator will handle the next message.";
    }
  }
  // A draft that just became a chat can now take its task results.
  if (response.answer || response.kept) tasks?.deliverReady();
  // Whoever declines a request or stops a reply here has seen it end. A linked sender can also withdraw one.
  if (!response.answer && !result.advance && !response.declined && !(response.stopped && turn.stopping)) arrived(chat);
  if (linkTicket) {
    const saved = saveWorkspace();
    const status = !saved ? "unknown" : response.answer ? "sent" : response.stopped ? "stopped" :
      response.declined ? "declined" : "failed";
    window.sylHost.finish(linkTicket, status);
    if (!saved && result.advance) {
      work.pause();
      return refreshTurn(chat);
    }
  }
  // A linked receipt saves the finished turn. Keep the follow-up in that snapshot
  // until it moves directly into the next turn’s in-flight save.
  if (result.advance) return runTurn(chat, work.items.shift(), result.scope);
  refreshTurn(chat);
  if (!linkTicket) saveWorkspace();
}

// Why a message failed matters until its text or the chats it quotes change.
function clearStatus(work) {
  if (work.active || work.paused || !(work.error || work.status)) return false;
  work.error = "";
  work.status = "";
  notice();
  return true;
}

function changeReferences(work, references) {
  work.references = references;
  clearStatus(work);
  // The files say why they weren't sent as well. A problem with a file itself stays.
  if (work.fileError === work.unsentFiles) delete work.fileError;
  updateQueue();
}

function updateQueue() {
  trackDraft(current);
  composer();
  sidebar();
  saveWorkspace();
}

function clearComposer(chat) {
  session.setDraft(chat, "");
  workFor(chat).references = [];
}

function send() {
  const chat = current;
  const text = session.draft(chat);
  if (!text.trim() || tray?.render() || missing(workFor(chat).references)) return;
  if (!agents) {
    const result = recordAnswer(chat, text, projectOf(chat), modelFor(chat));
    if (!result.ok) return notice(result.error);
    openChat(result.chat);
  } else {
    const work = workFor(chat);
    if (!work.active && needsVerification(chat)) return configureAgent(chat);
    const quoted = quotedNow(chat);
    if (work.active && (work.files || !work.enqueue(text, quoted))) return;
    if (work.active?.handoff) work.pause();
    clearComposer(chat);
    if (work.active) updateQueue();
    else runTurn(chat, { text, quoted }, undefined, undefined, Boolean(work.files));
  }
  if (!terminalOpen) $("#compose textarea").focus();
}

function tryAgain(chat) {
  const work = workFor(chat);
  const at = unfinished(chat);
  if (work.active || at < 0) return;
  const [message, reply] = chat.history.slice(at - 1);
  const { text, quoted } = message;
  if (quoted && missing(quoted.chats)) return notice("A quoted chat is no longer on this computer. Write the message again.");
  if (work.retry && work.files) return notice("Send or remove the attached files first.");
  if (message.files && !work.retry && !work.files)
    return notice(`Attach ${message.files === 1 ? "its file" : `its ${message.files} files`} again, then choose Try again. Syl doesn’t keep files after a restart.`);
  if (needsVerification(chat)) return configureAgent(chat);
  if (work.retry) {
    Object.assign(work, work.retry);
    keepFiles(chat);
  }
  runTurn(chat, { text, quoted, again: !reply.text }, undefined, undefined, Boolean(message.files));
}

// taken: removes the replacement from where it was written.
function stopTurn(chat, turn, replacement, taken) {
  const work = workFor(chat);
  if (replacement?.quoted && missing(replacement.quoted.chats)) return notice("A quoted chat is no longer on this computer. Remove it from the message first.");
  if (current !== chat || !work.stop(turn, replacement)) return;
  taken?.();
  if (turn.fileStop) return turn.fileStop.reject(new Error("Stopped before sending."));
  refreshTurn(chat);
  saveWorkspace();
  agents.stop(chat.id, turn.turnId).catch(() => {
    if (work.active !== turn) return;
    turn.stopping = false;
    if (turn.handoff?.restart) delete turn.handoff;
    if (turn.replacement) work.items.unshift(turn.replacement);
    delete turn.replacement;
    work.pause();
    work.error = "Couldn’t confirm Stop. Check the current reply before trying again.";
    refreshTurn(chat);
    saveWorkspace();
  });
}

function queueAction(action, index) {
  const chat = current;
  const work = workFor(chat);
  const turn = work.active;
  if (action === "stop") return stopTurn(chat, turn);
  if (turn?.handoff && ["replace", "queue-send", "queue-toggle"].includes(action))
    return notice("Wait for the coordinator change or choose Keep current.");
  if (action === "replace")
    return stopTurn(chat, turn, { text: session.draft(chat), quoted: quotedNow(chat) }, () => clearComposer(chat));
  if (!work.items.length) return;
  if (action === "queue-send") {
    const take = () => work.items.splice(index, 1)[0];
    if (turn) return stopTurn(chat, turn, work.items[index], take);
    if (needsVerification(chat)) return configureAgent(chat);
    return runTurn(chat, take());
  }
  if (action === "queue-toggle") {
    if (turn?.stopping) return;
    if (work.paused) {
      if (!turn && needsVerification(chat)) return configureAgent(chat);
      work.paused = false;
      if (!turn) return runTurn(chat, work.items.shift());
    } else work.pause();
    updateQueue();
  } else if (action === "queue-edit") {
    const item = work.items[index];
    const { quoted } = item, to = receiverOf(chat);
    // Saving sends the quoted chats to whoever this dialog names. A reply can
    // end behind it and show whose account that is.
    const shown = work.shown = { to };
    const elsewhere = quoted && !sameReceiver(quoted.to, to);
    messageDialog(work, item.text, (value, keys) => {
      if (value !== item.text || elsewhere || quoted?.chats.some(({ key }) => !keys.has(key))) work.changed(work.items.indexOf(item));
      item.text = value;
      const chats = quoted?.chats.filter(({ key }) => keys.has(key));
      if (chats?.length) item.quoted = { to: shown.to, chats };
      else delete item.quoted;
      updateQueue();
    }, quoted && {
      receiver: `Shares these chats with ${signInName(to)}.` + (!elsewhere ? "" :
        quoted.to.provider === to.provider && quoted.to.account === to.account ? " They were meant for the account signed in before." :
          ` They were meant for ${signInName(quoted.to)}.`),
      chips: pendingChips(quoted.chats),
    });
  } else if (action === "queue-remove") {
    work.remove(index);
    updateQueue();
  }
}

async function toggleTerminal() {
  if (remote?.active) return;
  if (!terminalOpen && local) {
    const project = projectOf(current);
    if (!machine(current)?.online || current.machineId !== "local") {
      return notice("This computer is unavailable. Reconnect before opening a terminal.");
    }
    const chat = current;
    if (!drawer) {
      try {
        const create = await loadDrawer();
        if (remote?.active || chat !== current || projectOf(current) !== project || terminalOpen || $("dialog[open]")) return;
        drawer ??= create($("#terminal"), window.sylTerminal);
      } catch {
        return notice("Couldn’t load the terminal. Check the desktop installation.");
      }
    }
  }
  terminalOpen = !terminalOpen;
  terminal();
  if (!terminalOpen) {
    resizeComposer();
    headerTrigger("terminal")?.focus();
  }
}

function changePeriod(name) {
  period = name;
  document.querySelectorAll("figure").forEach((figure) => {
    figure.querySelectorAll("[data-name]").forEach((button) => {
      button.setAttribute("aria-pressed", button.dataset.name === period);
    });
    figure.querySelector("figcaption").innerHTML = `Good ${period.toLowerCase()},<br>Petar.`;
    paint(figure.querySelector("canvas"), period);
  });
}

$("#app").addEventListener("click", (event) => {
  const other = event.target.closest("[data-remote]");
  if (other) return remote?.act(other);
  const target = event.target.closest("[data-action]");
  if (!target) {
    if (event.target.matches("dialog")) event.target.close();
    return;
  }
  const { action, index, name } = target.dataset;
  if (target.closest("#options")) $("#options").close();
  if (action === "add-project" || action === "attach" || action === "projects")
    return chooseProject(action);
  if (action.startsWith("add-")) {
    const project = projects[Number(action.slice(4))];
    return startFromSidebar(project);
  }
  switch (action) {
    case "quiet":
      $("#app").classList.toggle("quiet");
      sidebar();
      header();
      composer();
      if (workByChat.get(current)?.active?.fromLink || $("#feed .chat-chip")) feed();
      remote?.refreshTitles();
      saveWorkspace();
      break;
    case "chat-options":
      chatOptions(target.dataset.entryId, target);
      break;
    case "review-linked":
      $("#review-linked").click();
      break;
    case "hide":
      closeNav();
      break;
    case "show":
      toggleNav(true);
      break;
    case "open":
      openChat(rows[index], true, true, Boolean($("nav .results")));
      break;
    case "more-projects":
      moreProjects = !moreProjects;
      sidebar();
      break;
    case "resume": {
      if ($("nav .results")) {
        resetSearch();
        sidebar();
      }
      $(`nav [data-key="${target.dataset.key}"] :is([data-action=open], [data-remote=open], [data-remote=linked])`)?.click();
      break;
    }
    case "new":
      newChat();
      break;
    case "legacy-parent": {
      const parent = current.legacy?.parent;
      const { active, settled } = session.list();
      const chat = parent && [...active, ...settled].find((c) => c.legacy?.key === parent);
      if (chat) openChat(chat);
      break;
    }
    case "fold-section":
      toggleFold(target.dataset.id);
      break;
    case "fold-mission": {
      const state = stateOf(rows[index]);
      if (state.collapsed) delete state.collapsed;
      else state.collapsed = true;
      sidebar();
      saveWorkspace();
      break;
    }
    case "fold-import":
    case "fold": {
      const project = action === "fold-import" ? [...legacyProjects.values()][index] : projects[index] ?? null;
      toggleFold(projectKey(project));
      break;
    }
    case "back":
    case "closed": {
      const wasClosed = showClosed;
      resetSearch();
      showClosed = action === "closed" && !wasClosed;
      sidebar();
      if (event.detail === 0) focusChatRow();
      break;
    }
    case "close":
    case "reopen": {
      const chat = rows[index];
      // From the open chat, not from its row in the list.
      if (action === "reopen" && !target.closest("aside")) showClosed = false;
      const keyboard = target.matches(":focus-visible");
      setClosed(chat, action === "close");
      if (keyboard) {
        const position = rows.indexOf(chat);
        const next = position < 0 ? Math.min(index, rows.length - 1) : position;
        focusChatRow(next);
      }
      break;
    }
    case "review": {
      const chat = current;
      if (workByChat.get(chat)?.active) return;
      openReview(chat, Number(index), projectOf(chat), target, (text) => {
        if (chat !== current || workByChat.get(chat)?.active) return;
        const input = $("#compose textarea");
        if (terminalOpen && !input.getClientRects().length) toggleTerminal();
        input.value += (input.value ? "\n\n" : "") + text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        saveWorkspace();
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      break;
    }
    case "more": {
      const items = headerItems();
      if (hasRow(current)) chatOptions(addEntry(stateOf(current), displayName(stateOf(current), current.title, current.unsent), true), target, items);
      else openMenu({ label: "More", anchor: target, items });
      break;
    }
    case "task":
      tasks?.open({ id: target.dataset.id });
      break;
    case "new-mission":
      editMission({
        projects: projects.filter((project) => project.machineId === "local"), selected: remote?.active ? undefined : projectOf(current), providers: models,
        pickFolder: chooseMissionFolder, save: startMission,
      });
      break;
    case "mission": {
      // The first reply replaces the draft with a saved chat that keeps this object.
      const mission = current.mission;
      editMission({ brief: mission.brief, save({ brief }) {
        const chat = [current, ...drafts, ...session.snapshot().map((row) => row.chat)].find((c) => c.mission === mission);
        if (!chat) return "This mission changed. Open it again to edit the brief.";
        chat.mission = { brief };
        if (saveWorkspace()) return showBrief(chat);
        chat.mission = mission;
        return "Restore saving before changing the brief.";
      } });
      break;
    }
    case "project-options":
      projectOptions(target.dataset.key, target);
      break;
    case "delete-mission":
      confirmDelete(current);
      break;
    case "files":
    case "terminal":
      headerAction(action);
      break;
    case "search-saved":
      searchSaved({ query, projects, commit: continueHere });
      break;
    case "usage":
      showUsage(agents);
      break;
    case "reference":
      chooseReferences();
      break;
    case "drop-reference": {
      const work = workFor(current);
      changeReferences(work, work.references.filter(({ key }) => key !== target.dataset.key));
      $("#compose textarea").focus();
      break;
    }
    case "open-reference": {
      const chat = chatByKey(target.dataset.key);
      if (chat) openChat(chat);
      break;
    }
    case "computers":
      showComputers(() => current, continueHere, remote?.fromSaved, remote?.manage, remote?.connections, projects);
      break;
    case "dictate": {
      const chat = current;
      const input = $("#compose textarea");
      speech.start(input, () => chat === current && !remote?.active && !workByChat.get(chat)?.active);
      break;
    }
    case "coordinator":
      configureAgent(current);
      break;
    case "keep-agent": {
      const turn = workFor(current).active;
      if (turn && !turn.stopping) delete turn.handoff;
      updateQueue();
      break;
    }
    case "models":
      if (agents) return chooseModel(current, target);
      menu(action);
      break;
    case "mode":
    case "machines":
      menu(action);
      break;
    case "select":
      select(target.dataset);
      break;
    case "connection":
      session.setOnline(current.machineId, !machine(current).online);
      sidebar();
      header();
      composer();
      $("#compose textarea").focus();
      break;
    case "try-again":
      tryAgain(current);
      break;
    case "stop":
    case "replace":
    case "queue-edit":
    case "queue-send":
    case "queue-remove":
    case "queue-toggle":
      queueAction(action, Number(index));
      break;
    case "send":
      send();
      break;
    case "expand":
      $("#zoom").innerHTML = preview(true);
      $("#zoom").showModal();
      paint($("#zoom canvas"), period);
      break;
    case "shrink":
      $("#zoom").close();
      break;
    case "period":
      changePeriod(name);
      break;
  }
});

// The same menu as behind the dots.
$("aside").addEventListener("contextmenu", (event) => {
  const options = event.target.closest(".row, .group")?.querySelector("[data-action=chat-options], [data-action=project-options]");
  if (!options) return;
  event.preventDefault();
  if (options.dataset.action === "chat-options") chatOptions(options.dataset.entryId, { left: event.clientX, bottom: event.clientY });
  else projectOptions(options.dataset.key, { left: event.clientX, bottom: event.clientY });
});
$("aside").addEventListener("keydown", (event) => {
  if (!["Delete", "Backspace"].includes(event.key) || event.repeat || !event.target.matches(".row [data-action=open]")) return;
  event.preventDefault();
  confirmDelete(rows[event.target.dataset.index]);
});

$("#zoom").addEventListener("close", () => $("#zoom").replaceChildren());
$("#app").addEventListener("input", (event) => {
  const input = event.target;
  if (input.id === "search") {
    query = input.value;
    showClosed = false;
    sidebar();
  }
  if (input.matches("#compose textarea")) {
    const work = workByChat.get(current);
    const cleared = work && clearStatus(work);
    const prior = session.draft(current);
    session.setDraft(current, input.value);
    if (workspace) saveSoon();
    trackDraft(current);
    if (
      cleared ||
      Boolean(prior) !== Boolean(input.value) ||
      query ||
      (current.unsent && !work?.active && prior.slice(0, 72) !== input.value.slice(0, 72))
    )
      sidebar();
    resizeComposer();
  }
});

if (local) {
  document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.code !== "Backquote" || event.isComposing || $("dialog[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggleTerminal();
  }, true);
}

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.target.closest?.(".project-terminal")) return;
  const key = event.key.toLowerCase();
  if (key === "escape" && event.repeat) return event.preventDefault();
  if ($("dialog[open]")) {
    // Chromium otherwise clears the search field instead of canceling the top dialog.
    const dialog = event.target.closest?.("dialog[open]");
    if (key === "escape" && event.target.type === "search" && dialog?.requestClose) {
      event.preventDefault();
      dialog.requestClose();
    }
    return;
  }
  if ((event.metaKey || event.ctrlKey) && key === "k") {
    event.preventDefault();
    toggleNav(true);
    $("#search").select();
  // On a Mac Ctrl+N moves the cursor down a line.
  } else if (((event.metaKey || event.ctrlKey) && event.shiftKey && key === "o") ||
      ((mac ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey && key === "n")) {
    event.preventDefault();
    if (!event.repeat) newChat();
  } else if ((mac ? event.metaKey : event.ctrlKey) && event.shiftKey && !event.altKey && ["BracketLeft", "BracketRight"].includes(event.code)) {
    event.preventDefault();
    stepChat(event.code === "BracketLeft" ? -1 : 1);
  } else if (key === "escape") {
    if (filesPanel && !event.target.closest("aside")) {
      event.preventDefault();
      filesPanel.close();
    } else if ((query || showClosed || $("#chat-filter").value) && !$("aside").inert) {
      event.preventDefault();
      const leavingList = event.target.closest("nav, #shelf");
      if (query || showClosed) {
        query = $("#search").value = "";
        showClosed = false;
      } else $("#chat-filter").value = "";
      sidebar();
      if (leavingList) focusChatRow();
    } else if ($("#app").classList.contains("drawer")) closeNav();
    else if (terminalOpen) toggleTerminal();
  } else if (key === "enter" && event.target.matches("#terminal input")) {
    runCommand(event.target.value);
  } else if (key === "enter" && !event.shiftKey && event.target.matches("#compose textarea")) {
    event.preventDefault();
    if (!event.repeat && !$(".send").disabled) send();
  }
});

// Other apps use the same limits, so look again when the user comes back.
if (agents?.status) window.addEventListener("focus", () => refreshStatus(agents, modelFor(current), current.agent?.account));

if (saved) {
  openChat(restored.find(({ chat }) => chat.id === saved.selected).chat, true, false);
  // Only the user's own mark stays on a chat that is on screen again.
  lookAgain();
}
else if (local) start();
else openChat(chats[0]);
