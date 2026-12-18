import { includesChat, pinnedFirst } from "../src/sidebar.mjs";
import {
  displayName, editChat, entryId, filters, isVisibleChat, keepSidebarFocus,
  markers, menuButton, quietMode, resetMenus,
} from "./sidebar.mjs";
import { matchesChat, terms } from "../src/saved-search.mjs";
import { searchSaved } from "./saved-search.mjs";
import { TurnQueue } from "../src/turn-queue.mjs";
import { messageDialog, queueMarkup, runningControls, statusBadge } from "./follow-ups.mjs";
import { rememberReview, reviewAction, openReview } from "./review.mjs";
import { showComputers, updateExportAvailability } from "./computers.mjs";
import { reviewCopy } from "./handoff.mjs";
import { editAgentSettings } from "./agent-settings.mjs";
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
import { paint } from "./landscape.mjs";

const local = window.sylFolders;
const workspace = window.sylWorkspace;
const loaded = workspace?.load();
const saved = loaded?.value;
const restored = saved?.rows ?? [];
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
  ? (saved?.projects ?? []).map(({ path, root }, tone) => ({
      path,
      root,
      tone,
      name: folderLabel(path) ?? "/",
      machineId: "local",
    }))
  : sampleProjects.map((project, tone) => ({ ...project, tone }));
const projectOf = (chat) =>
  projects.find((p) => p.path === chat.project && p.machineId === chat.machineId) ?? null;
const button = (action, label, symbol, size = 18) =>
  `<button class="square" data-action="${action}" title="${escape(label)}" aria-label="${escape(label)}">${icon(symbol, size)}</button>`;
const machine = (chat) => session.machines().find((m) => m.id === chat.machineId);
const same = (a, b) => a.id === b.id && a.machineId === b.machineId;
const isClosed = (chat) => session.list().settled.includes(chat);
const compact = matchMedia("(max-width: 680px)");
const agents = window.sylAgents;
const workByChat = new WeakMap();
const preferences = new WeakMap();
function stateOf(chat) {
  if (!preferences.has(chat)) preferences.set(chat, {});
  return preferences.get(chat);
}

function incoming(chat) {
  if (!chat.unsent) session.reopen(chat);
  if (current !== chat || remote?.active || !isVisibleChat() || !followLatest) stateOf(chat).unread = true;
}

const activeChats = new Map();
function workFor(chat) {
  if (!workByChat.has(chat)) workByChat.set(chat, new TurnQueue());
  return workByChat.get(chat);
}

function trackDraft(chat) {
  if (!chat.unsent) return;
  const work = workByChat.get(chat);
  if (session.draft(chat) || work?.active || work?.items.length) drafts.add(chat);
  else drafts.delete(chat);
}

const accessFor = (chat) => chat.project && chat.mode === "Ask to edit" ? "Ask to edit" : "Read only";

agents?.onProgress(({ id, turnId, action, delta, reset, deferred }) => {
  const chat = activeChats.get(turnId);
  if (!chat || chat.id !== id) return;
  const work = workFor(chat);
  const turn = work.active;
  if (!turn || turn.turnId !== turnId || turn.stopping) return;
  const prior = work.label;
  if (action) turn.action = action;
  if (prior !== work.label) {
    if (work.label === "Approval") {
      turn.deferred = deferred;
      incoming(chat);
      saveWorkspace();
    }
    sidebar();
    if (current === chat) notice();
  }
  if (reset) turn.partial = "";
  if (delta) turn.partial += delta;
  if (current !== chat || turn.scheduled) return;
  turn.scheduled = true;
  requestAnimationFrame(() => {
    turn.scheduled = false;
    if (current !== chat || work.active !== turn || turn.stopping || !$(".working")) return;
    $(".working small").textContent = modelFor(chat) + " · " + turn.action;
    $(".partial").textContent = turn.partial;
    if (followLatest) goToLatest();
  });
});
const models = agents ? ["Codex", "Claude Code"] : ["Sonnet 4.6", "GPT-5.5", "Opus 4.7"];
const modelFor = (chat) => (models.includes(chat.model) ? chat.model : models[0]);
const periods = { Morning: "sun", Evening: "dusk", Night: "moon" };
const folded = new Set();
const drafts = new Set();
const log = new Map();
let serial = 0;
for (const row of restored) {
  const { chat, settled: closed } = row;
  if (row.sidebar) preferences.set(chat, { ...row.sidebar });
  if (closed && !chat.unsent) session.settle(chat);
  // A cancelled CLI may have recorded more than our last completed answer.
  if (row.inFlight) delete chat.agentSession;
  session.setDraft(chat, workFor(chat).restore(row));
  trackDraft(chat);
}
let current;
let computer = local ? "local" : chats[0].machineId;
let period = "Evening";
let showClosed = false;
let terminalOpen = false;
let drawer;
let loadDrawer;
let query = "";
let rows = [];
let remote;
let navigation = 0;

export function registerRemote(mount) {
  remote = mount({
    app: $("#app"), api: window.sylRemote, localName: local.machine, sidebar,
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
      navigation++;
      terminalOpen = false;
      terminal();
      resetSearch();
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
    <div class="brand"><i>Syl</i><small>${local ? "Local" : "Demo"}</small>${button("hide", "Hide chats", "panel", 19)}</div>
    <button id="new" data-action="new">${icon("write", 17)}New chat<kbd>⇧ ⌘ O</kbd></button>
    <label class="find">${icon("search", 17)}<input id="search" type="search" placeholder="Search chats" aria-label="Search chats"><kbd>⌘ K</kbd></label>
    ${filters}
    <button id="review-linked" hidden>Review linked request</button>
    <nav aria-label="Conversations"></nav>
    <div id="shelf"></div>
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
$("#chat-filter").onchange = () => sidebar();

const messages = $("#feed");
let followLatest = true;
function goToLatest() {
  followLatest = true;
  messages.scrollTop = messages.scrollHeight;
}
if (agents) {
  messages.addEventListener("scroll", () => {
    followLatest = messages.scrollTop + messages.clientHeight >= messages.scrollHeight - 60;
  });
  new ResizeObserver(() => {
    if (followLatest && workByChat.get(current)?.active) goToLatest();
  }).observe(messages);
}

let saveTimer;
function saveWorkspace(incoming = null) {
  if (!workspace || loaded.error) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const unsent = new Set(drafts);
  if (current.unsent && !incoming) unsent.add(current);
  const snapshot = {
    ...(quietMode() && { quiet: true }),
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
  const { error } = workspace.save(snapshot);
  $("#saving").textContent = error ? "Changes aren’t saved. " + error : "";
  return !error;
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

function toggleNav(visible) {
  if (compact.matches) $("#app").classList.toggle("drawer", visible);
  else $("#app").classList.toggle("collapsed", !visible);
  syncSidebar();
  $(visible ? "#new" : 'main:not([hidden]) [data-action="show"]')?.focus();
}

compact.addEventListener("change", () => {
  $("#app").classList.remove("drawer");
  syncSidebar();
});
syncSidebar();

function row(chat, closed = false) {
  const id = rows.push(chat) - 1;
  const host = machine(chat);
  const reference = host.name + (host.online ? "" : " · Offline");
  const work = workByChat.get(chat);
  const prompt = work?.active?.text || session.draft(chat) || work?.items[0]?.text || "";
  const state = stateOf(chat);
  const title = displayName(state, chat.unsent ? prompt.trim().slice(0, 72) || "New chat" : chat.title, chat.unsent);
  const badge = statusBadge(work, session.draft(chat));
  const project = quietMode() && chat.project ? folderLabel(chat.project) : chat.project;
  const subtitle = [reference, (query || showClosed || $("#chat-filter").value) && project, closed && !showClosed && "Closed"]
    .filter(Boolean)
    .join(" · ");
  const action = closed ? "reopen" : "close";
  const label = closed ? "Reopen" : "Close";
  return `<div class="row" data-key="${entryId(state)}">
    <button data-action="open" data-index="${id}" aria-current="${!remote?.active && same(current, chat)}"
        title="${escape(title)} · ${reference}">
      <span><span class="row-name">${markers(state)}<span class="clip">${escape(title)}</span></span><small>${escape(subtitle)}</small>${badge}</span>
      ${badge ? "" : session.draft(chat) ? "<em>Draft</em>" : `<time>${chat.age ?? "Now"}</time>`}
    </button>
    ${
      chat.unsent
        ? ""
        : `<button class="row-action" data-action="${action}" data-index="${id}"
      title="${label} chat" aria-label="${label} ${escape(title)} on ${host.name}">${icon(action, 17)}</button>${menuButton(state, title, true)}`
    }
  </div>`;
}

function group(project, index, active) {
  const title = project?.name ?? "No project";
  const members = active.filter((c) =>
    project ? c.project === project.path && c.machineId === project.machineId : c.project === null,
  );
  const closed = folded.has(project);
  const duplicates = project
    ? projects.filter((p) => p !== project && p.name.toLowerCase() === title.toLowerCase())
    : [];
  const sameMachine = duplicates.some((p) => p.machineId === project.machineId);
  const source = duplicates.length
    ? `<small class="clip">${machine(project).name}${sameMachine ? `<span class="clip"><bdi>${escape(parentPath(project.path))}</bdi></span>` : ""}</small>`
    : "";
  return `<section>
    <div class="group tone${project ? project.tone % 3 : 3}">
      <button data-action="fold" data-index="${index}" aria-expanded="${!closed}" title="${escape(project?.path ?? title)}${project ? " · " + machine(project).name : ""}">
        ${icon(project ? "folder" : "chat", 17)}<span class="project-label"><span class="clip">${escape(title)}</span>${source}</span>${icon(closed ? "right" : "down", 13)}
      </button>
      ${button("add-" + index, "New chat" + (project ? " in " + project.path + " on " + machine(project).name : " without a project"), "plus", 16)}
    </div>
    ${closed ? "" : `<div class="tree">${members.map((chat) => row(chat)).join("") || "<small>All caught up</small>"}</div>`}
  </section>`;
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
  const extra = remote?.list(filter, showClosed, category);
  if (filter || showClosed || category) {
    const words = terms(filter);
    const source = filter ? [...all, ...settled] : showClosed ? settled : all;
    const items = source.filter((chat) => {
      const work = workByChat.get(chat);
      const activity = work?.label === "Approval" ? "approval" : work?.active ? "running" : null;
      const state = stateOf(chat);
      if (!includesChat(category, state, activity)) return false;
      return !filter || matchesChat(words, [chat.title, state.alias, displayName(state, "", chat.unsent),
        chat.project || "No project", machine(chat).name,
        session.draft(chat), work?.active?.text], work?.items.length ? [...work.items, ...chat.history] : chat.history);
    });
    const closed = new Set(settled);
    $("nav").innerHTML = `<div class="results">
      <div class="group"><strong>${filter ? "All results" : showClosed ? "Closed chats" : "Active chats"}</strong>${button("back", "Show active chats", "close", 15)}</div>
      ${extra?.coverage ? `<small class="live-coverage" role="status">${escape(extra.coverage)}</small>` : ""}
      ${filter && window.sylRemote?.savedList ? `<button class="search-saved" data-action="search-saved" aria-haspopup="dialog">${icon("search", 16)}Search saved chats on Pi</button>` : ""}
      ${(items.map((chat) => row(chat, closed.has(chat))).join("") + (extra?.html ?? "")) || "<p>No chats found</p>"}</div>`;
  } else {
    $("nav").innerHTML = `<div class="projects-line">Projects${remote?.active ? " · " + escape(local.machine) : ""}
      <button data-action="add-project" aria-label="Add project" aria-haspopup="dialog">${icon("plus", 15)}Add</button>
    </div>${[...projects, null].map((p, i) => group(p, i, all)).join("")}${extra?.html ?? ""}`;
  }
  $("#shelf").innerHTML = `<button data-action="closed" aria-pressed="${showClosed}">
    ${icon(showClosed ? "chat" : "archive", 17)}${showClosed ? "Active chats" : "Closed"}
    <span>${showClosed ? all.length + (extra?.active ?? 0) : settled.length + (extra?.closed ?? 0)}</span></button>`;
  restoreFocus?.();
}

function header() {
  const turn = workByChat.get(current)?.active;
  const host = machine(current);
  $("header").innerHTML = `
    ${button("show", "Show chats", "panel", 20)}
    <div class="identity">
      ${
        current.unsent && !turn
          ? ""
          : `<button class="project-link" ${turn ? "disabled" : ""} data-action="attach" aria-haspopup="dialog"
         title="${escape(current.project ?? "Change project")}" aria-label="Change project, ${escape(current.project ?? "No project")}">
        <span class="clip">${escape(folderLabel(current.project) ?? "No project")}</span>${icon("right", 14)}
      </button>`
      }
      <h1 class="clip">${escape(displayName(stateOf(current), current.unsent && turn ? turn.text.trim().slice(0, 72) : current.title, current.unsent))}</h1>
      <div class="location"><button class="host" data-action="${local ? "computers" : "machines"}" aria-haspopup="dialog">
        <b class="dot ${host.online ? "" : "off"}"></b>${host.name}${host.online ? "" : " · Offline"}${icon("down", 14)}
      </button></div>
    </div>
    ${button("terminal", "Toggle terminal", "terminal", 19)}
    ${button("new", "New chat", "write", 19)}`;
  if (local) updateTerminalTrigger();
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

function feed() {
  const running = workByChat.get(current)?.active;
  if (current.unsent && !running) {
    $("#feed").innerHTML = `<div class="empty">
      <i>What’s on your mind?</i>
      <div class="choose">
        ${local ? "" : `<button data-action="machines">${icon(machine(current).icon)}${machine(current).name}${icon("down", 14)}</button>`}
        <button data-action="projects" title="${escape(current.project ?? "Choose project")}">${icon("folder")}<span class="clip">${escape(folderLabel(current.project) ?? (local ? "Choose project" : "No project"))}</span>${icon("down", 14)}</button>
      </div>
    <small>${local ? "The selected agent receives your message and recent chat history." : "Demo · Messages stay in this tab"}</small></div>`;
    return;
  }
  $("#feed").innerHTML = `<article class="column">${current.history
    .map(({ role, text, provider }, i) => {
      if (role === "user") return `<p class="sent">${escape(text)}</p>`;
      return `<div class="response">
      <div class="byline"><i>Syl</i>${local ? "<small>" + escape(provider ?? "Assistant") + "</small>" : `<time>${current.age} ago</time>`}</div>
      <p>${escape(text)}</p>
      ${reviewAction(current, i, running)}
      ${same(current, chats[0]) && i === 1 ? preview() : ""}
    </div>`;
    })
    .join("")}
  ${running ? `<p class="sent">${running.fromLink && quietMode() ? "Linked message" : escape(running.text)}</p><div class="byline working" role="status"><i>Syl</i><small>${modelFor(current)} · ${escape(running.stopping ? "Stopping" : running.action)}</small></div><p class="partial">${escape(running.partial)}</p>` : !local && current.history.at(-1).role === "user" ? '<small class="receipt">Demo · Saved in this tab only</small>' : ""}
  </article>`;
  if ($("article canvas")) paint($("article canvas"), period);
}

function resizeComposer() {
  const input = $("#compose textarea");
  input.style.height = "auto";
  if (input.scrollHeight) input.style.height = input.scrollHeight + "px";
  const turn = workByChat.get(current)?.active;
  const send = $(".send");
  send.disabled = Boolean(turn?.stopping) || !input.value.trim();
  if (turn) {
    $('#compose [data-action="replace"]').hidden = send.disabled;
    $(".run-agent").hidden = !send.disabled;
  }
}

function notice(error) {
  const host = machine(current);
  const closed = isClosed(current);
  const status = $("#compose .notice");
  let message = closed ? "Reply to reopen this chat." : "";
  if (!host.online) message = `${host.name} is offline. Your draft stays here.`;
  status.textContent = (closed ? "Closed · " : "") + (error ?? (workByChat.get(current)?.error || message));
  const turn = workByChat.get(current)?.active;
  if (turn?.deferred && !turn.stopping)
    status.insertAdjacentHTML("beforeend", ' <button data-action="review-turn">Review edit request</button>');
  if (turn?.fromLink && !$("#review-linked").hidden)
    status.insertAdjacentHTML("beforeend", ' <button data-action="review-linked">Review linked request</button>');
  if (!host.online) {
    status.insertAdjacentHTML("beforeend", ' <button data-action="machines">Connection</button>');
  }
}

function idleControls() {
  const agentLabel = [modelFor(current), current.agent?.model, current.agent?.effort,
    current.agent?.account].filter(Boolean).join(" · ");
  return `
        <button data-action="models" title="${escape(agentLabel)}">${icon("model", 17)}<span class="clip">${escape(agentLabel)}</span>${icon("down", 14)}</button>
        ${local ? `<button data-action="mode">${icon("shield", 16)}${accessFor(current)}${icon("down", 14)}</button>` : `<button data-action="mode">${icon("shield", 16)}${escape(current.mode ?? "Ask first")}${icon("down", 14)}</button>`}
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
      <textarea rows="1" aria-label="Message Syl"></textarea>
      <div class="controls"></div>
    </div>`;
  notice();
  $(".outbox").innerHTML = queueMarkup(work, quietMode());
  const controls = $("#compose .controls");
  controls.classList.toggle("running", Boolean(turn));
  controls.innerHTML = turn
    ? runningControls(modelFor(current), accessFor(current), turn.stopping)
    : idleControls();
  const input = $("#compose textarea");
  input.placeholder = turn ? "Write a follow-up…" : "Message Syl…";
  if (input.value !== session.draft(current)) input.value = session.draft(current);
  resizeComposer();
}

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
    if (terminalOpen) drawer.show(machine(current), projectOf(current));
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
    mode: local ? ["Project access", ["Read only", "Ask to edit"], accessFor(current)] :
      ["Demo permissions", ["Ask first", "Allow edits", "Read only"], current.mode ?? "Ask first"],
  };
  const [title, items, selected] = choices[kind];
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<div class="heading">${title}${button("cancel", "Close menu", "close", 16)}</div>
    ${items
      .map((item, i) => {
        const m = kind === "machines" && session.machines()[i];
        return `<button class="option" data-action="select" data-kind="${kind}" data-index="${i}" data-value="${item}"
          ${local && item === "Ask to edit" && !current.project ? "disabled" : ""}>
        ${m ? icon(m.icon) : ""}${item}
        ${m ? `<small>${m.online ? "Online" : "Offline"}</small>` : ""}
        ${item === selected && (current.unsent || !m) ? icon("check", 16) : ""}
      </button>`;
      })
      .join("")}
    ${local && kind === "models" ? '<button class="connection" data-action="agent-settings">Account, model &amp; effort</button>' : ""}
    ${local && kind === "mode" ? `<p class="mode-note">${current.project
        ? "Syl asks before each message that can change project files."
        : "Choose a project to enable editing."}</p>` : ""}
    ${
      kind === "machines"
        ? `<button class="connection" data-action="connection">
      ${host.online ? "Simulate disconnect" : "Reconnect in demo"} · ${host.name}</button>`
        : ""
    }`;
  dialog.showModal();
  dialog.querySelector(".option").focus();
}

function resetSearch() {
  query = "";
  $("#chat-filter").value = "";
  $("#search").value = "";
  showClosed = false;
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

function openChat(chat, persist = true, read = true) {
  navigation++;
  remote?.leave();
  $("main").hidden = false;
  if (read) delete stateOf(chat).unread;
  current = chat;
  updateExportAvailability(chat);
  if (machine(chat).kind !== "pi") computer = chat.machineId;
  terminalOpen = false;
  if ($("#app").classList.contains("drawer")) toggleNav(false);
  folded.delete(projectOf(chat));
  resetSearch();
  sidebar();
  header();
  feed();
  terminal();
  $("#compose").replaceChildren();
  composer();
  goToLatest();
  if (chat.unsent && !compact.matches) $("#compose textarea").focus();
  if (persist) saveWorkspace();
}

function start(machineId = computer, project = null) {
  let id;
  do {
    id = "draft-" + ++serial;
  } while ([...drafts].some((chat) => chat.id === id));
  openChat({
    id,
    machineId,
    project,
    title: "New chat",
    history: [],
    unsent: true,
  });
}

async function startFromSidebar(project) {
  if (local && project) {
    const prior = navigation;
    try {
      await local.verify(project.root, project.path);
    } catch (error) {
      if (navigation !== prior) return;
      if (remote?.active) openChat(current);
      if (compact.matches) toggleNav(false);
      return notice(error.message);
    }
    if (navigation !== prior || $("dialog[open]")) return;
  }
  start(project?.machineId, project?.path);
}

function resetProjectAccess(chat) {
  if (!agents) return;
  delete chat.mode;
  delete chat.agentSession;
  if (chat.agent) chat.agent = { ...chat.agent, remember: false };
}

function setDraftDestination(machineId, project) {
  if (current.machineId !== machineId || current.project !== project) {
    log.delete(current);
    resetProjectAccess(current);
  }
  const text = session.draft(current);
  session.setDraft(current, "");
  current.machineId = machineId;
  current.project = project;
  session.setDraft(current, text);
  openChat(current);
}

function chooseProject(action) {
  const locked = action === "attach";
  const fresh = !locked && (remote?.active || !current.unsent);
  if (!fresh && workByChat.get(current)?.active) return notice("Stop the reply before changing projects.");
  pickProject({
    machines: session.machines(),
    projects,
    folders,
    local,
    machineId: fresh ? computer : current.machineId,
    selected: fresh ? undefined : current.project,
    locked,
    reconnect(id) {
      session.setOnline(id, true);
      sidebar();
      header();
      notice();
      return session.machines();
    },
    accept(machineId, project, added, pending) {
      if (added) {
        folders.push(...pending);
        projects.unshift({ ...project, tone: projects.length });
      }
      const path = project?.path ?? null;
      if (fresh) start(machineId, path);
      else if (!locked) setDraftDestination(machineId, path);
      else {
        if (current.project === path) {
          // A fresh grant can point to a different directory at the same path.
          if (local && terminalOpen) {
            drawer.hide();
            terminal();
          }
          return saveWorkspace();
        }
        const result = session.changeProject(current, project);
        if (!result.ok) return notice(result.error);
        log.delete(current);
        if (workByChat.has(current)) workByChat.set(result.chat, workFor(current));
        preferences.set(result.chat, stateOf(current));
        resetProjectAccess(result.chat);
        openChat(result.chat);
        $(".project-link").focus({ preventScroll: true });
      }
    },
  });
}

function select({ kind, index, value }) {
  if (kind === "machines") {
    const id = session.machines()[index].id;
    if (!current.unsent) return start(id);
    return setDraftDestination(id, id === current.machineId ? current.project : null);
  }
  if (kind === "models") {
    if (agents && modelFor(current) !== value) {
      delete current.agent;
      delete current.agentSession;
      delete current.mode;
    }
    current.model = value;
  } else {
    if (agents && accessFor(current) !== value) delete current.agentSession;
    current.mode = value;
  }
  saveWorkspace();
  composer();
  $("#compose textarea").focus();
}

function recordAnswer(chat, text, project, model, response) {
  const result = session.send({
    ref: chat.unsent ? null : chat,
    selection: { machineId: chat.machineId, source: "user" },
    project, text, model,
  });
  if (!result.ok) return result;
  preferences.set(result.chat, stateOf(chat));
  const next = result.chat;
  if (response) {
    next.history.push({ role: "assistant", text: response.answer, provider: model });
    if (response.review) rememberReview(next, response.review);
    next.agent = chat.agent;
    next.agentSession = response.session;
    workByChat.set(next, workFor(chat));
  }
  drafts.delete(chat);
  session.setDraft(chat, "");
  next.mode = chat.mode;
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
  const configuring = chat === current && $("#project-picker[open], #options[open], #agent-settings[open]");
  if (!chat || configuring || chat.history.length !== length || workFor(chat).active || workFor(chat).items.length)
    return window.sylHost.finish(ticket, "declined");
  runTurn(chat, text, undefined, ticket);
});

async function runTurn(chat, text, expectedScope, linkTicket) {
  const work = workFor(chat);
  const turn = work.begin(text, Boolean(linkTicket));
  if (!turn) return;
  activeChats.set(turn.turnId, chat);
  const project = projectOf(chat);
  const model = modelFor(chat);
  refreshTurn(chat, !expectedScope);
  let response;
  let requested = false;
  try {
    if (chat.project && !project) throw new Error("Choose this project again.");
    if (!saveWorkspace()) throw new Error("Restore saving before sending.");
    requested = true;
    response = await agents.run({
      id: chat.id, turnId: turn.turnId, expectedScope, linkTicket,
      machineId: chat.machineId, provider: model,
      editable: accessFor(chat) === "Ask to edit",
      options: chat.agent,
      project: project && { path: project.path, root: project.root },
      history: chat.history, text,
    });
  } catch (error) {
    response = { error: error.message, interrupted: requested };
  } finally {
    activeChats.delete(turn.turnId);
  }
  // A retiring renderer must not overwrite recovery data or start another turn.
  if (work.active !== turn || response.abandoned) return;
  const draft = session.draft(chat);
  if (response.interrupted) delete chat.agentSession;
  if (response.answer) {
    const result = recordAnswer(chat, text, project, model, response);
    if (result.ok) {
      if (current === chat) current = result.chat;
      chat = result.chat;
      incoming(chat);
    } else {
      response = { error: result.error };
    }
  }
  const result = work.finish(turn, response, draft);
  session.setDraft(chat, result.draft);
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
  if (result.advance) return runTurn(chat, work.items.shift().text, result.scope);
  refreshTurn(chat);
  if (!linkTicket) saveWorkspace();
}

function updateQueue() {
  trackDraft(current);
  composer();
  sidebar();
  saveWorkspace();
}

function send() {
  const chat = current;
  const text = session.draft(chat);
  if (!text.trim()) return;
  if (!agents) {
    const result = recordAnswer(chat, text, projectOf(chat), modelFor(chat));
    if (!result.ok) return notice(result.error);
    openChat(result.chat);
  } else {
    const work = workFor(chat);
    if (work.active && !work.enqueue(text)) return;
    session.setDraft(chat, "");
    if (work.active) updateQueue();
    else runTurn(chat, text);
  }
  if (!terminalOpen) $("#compose textarea").focus();
}

function stopTurn(chat, turn, replacement) {
  const work = workFor(chat);
  if (current !== chat || !work.stop(turn, replacement)) return;
  if (replacement) session.setDraft(chat, "");
  refreshTurn(chat);
  saveWorkspace();
  agents.stop(chat.id, turn.turnId).catch(() => {
    if (work.active !== turn) return;
    turn.stopping = false;
    if (turn.replacement) work.items.unshift({ text: turn.replacement });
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
  if (action === "replace") {
    const text = session.draft(chat);
    if (!turn || turn.stopping || !text.trim()) return;
    return messageDialog(work, text, true, () => stopTurn(chat, turn, text));
  }
  if (!work.items.length) return;
  if (action === "queue-toggle") {
    if (turn?.stopping) return;
    if (work.paused) {
      work.paused = false;
      if (!turn) return runTurn(chat, work.items.shift().text);
    } else work.pause();
    updateQueue();
  } else if (action === "queue-edit") {
    const item = work.items[index];
    messageDialog(work, item.text, false, (value) => {
      item.text = value;
      updateQueue();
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
    if (!project) return notice("Choose a project to open a terminal on this computer.");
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
    $('header [data-action="terminal"]').focus();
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
      if (workByChat.get(current)?.active?.fromLink) feed();
      remote?.refreshTitles();
      saveWorkspace();
      break;
    case "chat-options":
      editChat(target.dataset.entryId, (localChat) => {
        sidebar();
        if (localChat) {
          header();
          saveWorkspace();
        } else remote?.refreshTitles();
      });
      break;
    case "review-linked":
      $("#review-linked").click();
      break;
    case "review-turn": {
      const turn = workByChat.get(current)?.active;
      if (!turn?.deferred || turn.stopping) return;
      const chat = current;
      turn.deferred = false;
      notice();
      agents.reviewTurn(chat.id, turn.turnId).catch(() => false).then((opened) => {
        if (opened || workByChat.get(chat)?.active !== turn) return;
        turn.deferred = true;
        if (current === chat) notice("Couldn’t open the request. Try again.");
      });
      break;
    }
    case "hide":
      toggleNav(false);
      break;
    case "show":
      toggleNav(true);
      break;
    case "open":
      openChat(rows[index]);
      break;
    case "new":
      if (remote?.active) return remote.start();
      start();
      break;
    case "fold": {
      const project = projects[index] ?? null;
      if (!folded.delete(project)) folded.add(project);
      sidebar();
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
      const keyboard = target.matches(":focus-visible");
      if (action === "close") {
        workByChat.get(chat)?.pause();
        session.settle(chat);
        if (same(current, chat)) composer();
      } else session.reopen(chat);
      saveWorkspace();
      sidebar();
      if (same(current, chat)) notice();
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
    case "terminal":
      toggleTerminal();
      break;
    case "search-saved":
      searchSaved({ query, projects, commit: continueHere });
      break;
    case "computers":
      showComputers(() => current, continueHere, remote?.fromSaved, remote?.manage, remote?.connections, projects);
      break;
    case "agent-settings":
      editAgentSettings({
        agents, provider: modelFor(current), chat: current,
        save() {
          saveWorkspace();
          composer();
          $("#compose textarea").focus();
        },
      });
      break;
    case "mode":
    case "models":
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
    case "stop":
    case "replace":
    case "queue-edit":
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
    const clearStatus = work && !work.active && !work.paused && (work.error || work.status);
    if (clearStatus) {
      work.error = "";
      work.status = "";
      notice();
    }
    const prior = session.draft(current);
    session.setDraft(current, input.value);
    if (workspace) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveWorkspace, 350);
    }
    trackDraft(current);
    if (
      clearStatus ||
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
  } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && key === "o") {
    event.preventDefault();
    if (remote?.active) return remote.start();
    start();
  } else if (key === "escape") {
    if ((query || showClosed || $("#chat-filter").value) && !$("aside").inert) {
      event.preventDefault();
      const leavingList = event.target.closest("nav, #shelf");
      if (query || showClosed) {
        query = $("#search").value = "";
        showClosed = false;
      } else $("#chat-filter").value = "";
      sidebar();
      if (leavingList) focusChatRow();
    } else if ($("#app").classList.contains("drawer")) toggleNav(false);
    else if (terminalOpen) toggleTerminal();
  } else if (key === "enter" && event.target.matches("#terminal input")) {
    runCommand(event.target.value);
  } else if (key === "enter" && !event.shiftKey && event.target.matches("#compose textarea")) {
    event.preventDefault();
    if (!event.repeat && !$(".send").disabled) send();
  }
});

if (saved) openChat(restored.find(({ chat }) => chat.id === saved.selected).chat, true, false);
else if (local) start();
else openChat(chats[0]);
