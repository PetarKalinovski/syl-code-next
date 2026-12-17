import { rememberReview, reviewAction, openReview } from "./review.mjs";
import { showComputers, updateExportAvailability } from "./computers.mjs";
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
const waiting = new Set();
const progress = new WeakMap();
const accessFor = (chat) => chat.project && chat.mode === "Ask to edit" ? "Ask to edit" : "Read only";

agents?.onProgress(({ id, action, delta, reset }) => {
  const chat = [...waiting].find((item) => item.id === id);
  if (!chat) return;
  const entry = progress.get(chat);
  if (action) entry.action = action;
  if (reset) entry.text = "";
  if (delta) entry.text += delta;
  if (current !== chat || entry.scheduled) return;
  entry.scheduled = true;
  requestAnimationFrame(() => {
    entry.scheduled = false;
    if (current !== chat || progress.get(chat) !== entry || !$(".working")) return;
    const feed = $("#feed");
    const atEnd = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 60;
    $(".working small").textContent = modelFor(chat) + " · " + entry.action;
    $(".partial").textContent = entry.text;
    if (atEnd) feed.scrollTop = feed.scrollHeight;
  });
});
const failures = new WeakMap();
const models = agents ? ["Codex", "Claude Code"] : ["Sonnet 4.6", "GPT-5.5", "Opus 4.7"];
const modelFor = (chat) => (models.includes(chat.model) ? chat.model : models[0]);
const periods = { Morning: "sun", Evening: "dusk", Night: "moon" };
const folded = new Set();
const drafts = new Set();
const log = new Map();
let serial = 0;
for (const { chat, settled: closed, draft } of restored) {
  if (closed && !chat.unsent) session.settle(chat);
  if (chat.unsent && draft) drafts.add(chat);
  session.setDraft(chat, draft);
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

export function registerTerminal(loader) {
  loadDrawer = loader;
}

$("#app").innerHTML = `
  <div id="scrim" data-action="hide"></div>
  <aside aria-label="Chats">
    <div class="brand"><i>Syl</i><small>${local ? "Local" : "Demo"}</small>${button("hide", "Hide chats", "panel", 19)}</div>
    <button id="new" data-action="new">${icon("write", 17)}New chat<kbd>⇧ ⌘ O</kbd></button>
    <label class="find">${icon("search", 17)}<input id="search" type="search" placeholder="Search chats" aria-label="Search chats"><kbd>⌘ K</kbd></label>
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

let saveTimer;
function saveWorkspace(incoming = null) {
  if (!workspace || loaded.error) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const unsent = new Set(drafts);
  if (current.unsent && !incoming) unsent.add(current);
  const snapshot = {
    projects: projects.map(({ path, root }) => ({ path, root })),
    rows: [
      ...Array.from(unsent, (chat) => ({ chat, settled: false, draft: session.draft(chat) })),
      ...(incoming ? [{ chat: incoming, settled: false, draft: "" }] : []),
      ...session.snapshot(),
    ],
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
  $("main").inert = mobile && open;
}

function toggleNav(visible) {
  if (compact.matches) $("#app").classList.toggle("drawer", visible);
  else $("#app").classList.toggle("collapsed", !visible);
  syncSidebar();
  $(visible ? "#new" : '[data-action="show"]').focus();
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
  const title = chat.unsent ? session.draft(chat).trim().slice(0, 72) || "New chat" : chat.title;
  const subtitle = [reference, (query || showClosed) && chat.project, closed && !showClosed && "Closed"]
    .filter(Boolean)
    .join(" · ");
  const action = closed ? "reopen" : "close";
  const label = closed ? "Reopen" : "Close";
  return `<div class="row">
    <button data-action="open" data-index="${id}" aria-current="${same(current, chat)}"
        title="${escape(title)} · ${reference}">
      <span><span class="clip">${escape(title)}</span><small>${escape(subtitle)}</small></span>
      ${waiting.has(chat) ? "<em>Working</em>" : session.draft(chat) ? "<em>Draft</em>" : `<time>${chat.age ?? "Now"}</time>`}
    </button>
    ${
      chat.unsent
        ? ""
        : `<button class="row-action" data-action="${action}" data-index="${id}"
      title="${label} chat" aria-label="${label} ${escape(title)} on ${host.name}">${icon(action, 17)}</button>`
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
  rows = [];
  const { active, settled } = session.list();
  const all = [...drafts, ...active];
  const filter = query.trim().toLowerCase();
  if (filter || showClosed) {
    const items = filter
      ? [...all, ...settled].filter((c) =>
          [c.title, c.project, machine(c).name, session.draft(c), ...c.history.map((m) => m.text)].some(
            (value) => value?.toLowerCase().includes(filter),
          ),
        )
      : settled;
    const closed = new Set(settled);
    $("nav").innerHTML = `<div class="results">
      <div class="group"><strong>${filter ? "All results" : "Closed chats"}</strong>${button("back", "Show active chats", "close", 15)}</div>
      ${items.map((chat) => row(chat, closed.has(chat))).join("") || "<p>No chats found</p>"}</div>`;
  } else {
    $("nav").innerHTML = `<div class="projects-line">Projects
      <button data-action="add-project" aria-label="Add project" aria-haspopup="dialog">${icon("plus", 15)}Add</button>
    </div>${[...projects, null].map((p, i) => group(p, i, all)).join("")}`;
  }
  $("#shelf").innerHTML = `<button data-action="closed" aria-pressed="${showClosed}">
    ${icon(showClosed ? "chat" : "archive", 17)}${showClosed ? "Active chats" : "Closed"}
    <span>${showClosed ? all.length : settled.length}</span></button>`;
}

function header() {
  const host = machine(current);
  $("header").innerHTML = `
    ${button("show", "Show chats", "panel", 20)}
    <div class="identity">
      ${
        current.unsent && !waiting.has(current)
          ? ""
          : `<button class="project-link" ${waiting.has(current) ? "disabled" : ""} data-action="attach" aria-haspopup="dialog"
         title="${escape(current.project ?? "Change project")}" aria-label="Change project, ${escape(current.project ?? "No project")}">
        <span class="clip">${escape(folderLabel(current.project) ?? "No project")}</span>${icon("right", 14)}
      </button>`
      }
      <h1 class="clip">${escape(current.unsent && waiting.has(current) ? session.draft(current).trim().slice(0, 72) : current.title)}</h1>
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
  const running = waiting.has(current);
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
  ${running ? `<p class="sent">${escape(session.draft(current))}</p><div class="byline working" role="status"><i>Syl</i><small>${modelFor(current)} · ${escape(progress.get(current)?.action ?? "Working")}</small></div><p class="partial">${escape(progress.get(current)?.text ?? "")}</p>` : !local && current.history.at(-1).role === "user" ? '<small class="receipt">Demo · Saved in this tab only</small>' : ""}
  </article>`;
  if ($("article canvas")) paint($("article canvas"), period);
}

function resizeComposer() {
  const input = $("#compose textarea");
  input.style.height = "auto";
  if (input.scrollHeight) input.style.height = input.scrollHeight + "px";
  $(".send").disabled = !waiting.has(current) && !input.value.trim();
}

function notice(error) {
  const host = machine(current);
  const closed = isClosed(current);
  const status = $("#compose .notice");
  let message = closed ? "Reply to reopen this chat." : "";
  if (!host.online) message = `${host.name} is offline. Your draft stays here.`;
  status.textContent = (closed ? "Closed · " : "") + (error ?? failures.get(current) ?? message);
  if (!host.online) {
    status.insertAdjacentHTML("beforeend", ' <button data-action="machines">Connection</button>');
  }
}

function composer() {
  const running = waiting.has(current);
  const agentLabel = [modelFor(current), current.agent?.model, current.agent?.effort,
    current.agent?.account].filter(Boolean).join(" · ");
  $("#compose").innerHTML = `
    <div class="notice" role="status"></div>
    <div class="composer">
      <textarea rows="1" placeholder="Message Syl…" aria-label="Message Syl"></textarea>
      <div class="controls">
        <button data-action="models" title="${escape(agentLabel)}" ${running ? "disabled" : ""}>${icon("model", 17)}<span class="clip">${escape(agentLabel)}</span>${icon("down", 14)}</button>
        ${local ? `<button data-action="mode" ${running ? "disabled" : ""}>${icon("shield", 16)}${accessFor(current)}${icon("down", 14)}</button>` : `<button data-action="mode">${icon("shield", 16)}${escape(current.mode ?? "Ask first")}${icon("down", 14)}</button>`}
        <button data-action="send" class="send" title="${running ? "Stop" : local ? "Send" : "Send demo message"}" aria-label="${running ? "Stop" : "Send"}">${running ? '<span class="stop"></span>' : icon("arrow", 21)}</button>
      </div>
    </div>`;
  notice();
  $("#compose textarea").disabled = running;
  $("#compose textarea").value = running ? "" : session.draft(current);
  if (running) $("#compose textarea").placeholder = "Waiting for a reply…";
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
  $("#search").value = "";
  showClosed = false;
}

function focusChatRow(index = 0) {
  ($('.row [data-action="open"][data-index="' + index + '"]') ?? $("#shelf button")).focus();
}

function continueHere(copy) {
  if (loaded.error) throw new Error("Restore workspace saving before copying a chat.");
  const result = session.continueHere(copy, (chat) => {
    if (!saveWorkspace(chat)) throw new Error("Couldn’t save this copy.");
  });
  if (!result.ok) throw new Error(result.error);
  openChat(result.chat, false);
  return true;
}

function openChat(chat, persist = true, keepTerminal = false) {
  current = chat;
  updateExportAvailability(chat);
  if (machine(chat).kind !== "pi") computer = chat.machineId;
  if (!keepTerminal) terminalOpen = false;
  if ($("#app").classList.contains("drawer")) toggleNav(false);
  folded.delete(projectOf(chat));
  resetSearch();
  sidebar();
  header();
  feed();
  terminal();
  composer();
  $("#feed").scrollTop = $("#feed").scrollHeight;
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
    const prior = current;
    try {
      await local.verify(project.root, project.path);
    } catch (error) {
      if (current !== prior) return;
      if (compact.matches) toggleNav(false);
      return notice(error.message);
    }
    if (current !== prior || $("dialog[open]")) return;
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
  const fresh = !locked && !current.unsent;
  if (!fresh && waiting.has(current)) return notice("Stop the reply before changing projects.");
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

async function send() {
  const chat = current;
  if (waiting.has(chat)) {
    await agents.stop(chat.id);
    return;
  }
  const text = session.draft(chat);
  if (!text.trim()) return;
  const project = projectOf(chat);
  const model = modelFor(chat);
  let answer;
  let nextSession;
  let review;
  if (agents) {
    if (chat.project && !project) return notice("Choose this project again.");
    saveWorkspace();
    if ($("#saving").textContent) return notice("Restore saving before sending. Your draft is here.");
    waiting.add(chat);
    progress.set(chat, { action: "Starting", text: "" });
    failures.delete(chat);
    sidebar();
    header();
    feed();
    composer();
    $("#feed").scrollTop = $("#feed").scrollHeight;
    try {
      const response = await agents.run({
        id: chat.id,
        machineId: chat.machineId,
        provider: model,
        editable: accessFor(chat) === "Ask to edit",
        options: chat.agent,
        project: project && { path: project.path, root: project.root },
        history: chat.history,
        text,
      });
      if (response.interrupted && chat.agentSession) {
        delete chat.agentSession;
        saveWorkspace();
      }
      if (response.error) throw new Error(response.error);
      nextSession = response.session;
      review = response.review;
      answer = response.answer;
    } catch (error) {
      failures.set(chat, error.message);
    } finally {
      waiting.delete(chat);
      progress.delete(chat);
    }
    if (!answer) {
      if (current === chat) {
        header();
        feed();
        composer();
        if (!terminalOpen) $("#compose textarea").focus();
      }
      sidebar();
      return;
    }
  }
  const result = session.send({
    ref: chat.unsent ? null : chat,
    selection: { machineId: chat.machineId, source: "user" },
    project,
    text,
    model,
  });
  if (!result.ok) return notice(result.error);
  if (agents) {
    result.chat.history.push({ role: "assistant", text: answer, provider: model });
    if (review) rememberReview(result.chat, review);
    result.chat.agent = chat.agent;
    result.chat.agentSession = nextSession;
  }
  drafts.delete(chat);
  session.setDraft(chat, "");
  result.chat.mode = chat.mode;
  if (log.has(chat)) {
    log.set(result.chat, log.get(chat));
    log.delete(chat);
  }
  if (current === chat) {
    openChat(result.chat, true, Boolean(local && terminalOpen));
    if (!terminalOpen) $("#compose textarea").focus();
  } else {
    folded.delete(projectOf(result.chat));
    sidebar();
    saveWorkspace();
  }
}

async function toggleTerminal() {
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
        if (chat !== current || projectOf(current) !== project || terminalOpen || $("dialog[open]")) return;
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
      if (action === "close") session.settle(chat);
      else session.reopen(chat);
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
      if (waiting.has(chat)) return;
      openReview(chat, Number(index), projectOf(chat), target, (text) => {
        if (chat !== current || waiting.has(chat)) return;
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
    case "computers":
      showComputers(() => current, continueHere);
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
    if (failures.delete(current)) notice();
    const prior = session.draft(current);
    session.setDraft(current, input.value);
    if (workspace) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveWorkspace, 350);
    }
    if (current.unsent) {
      if (input.value) drafts.add(current);
      else drafts.delete(current);
    }
    if (
      Boolean(prior) !== Boolean(input.value) ||
      query ||
      (current.unsent && prior.slice(0, 72) !== input.value.slice(0, 72))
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
  if (event.isComposing || $("dialog[open]") || event.target.closest?.(".project-terminal")) return;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && key === "k") {
    event.preventDefault();
    toggleNav(true);
    $("#search").select();
  } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && key === "o") {
    event.preventDefault();
    start();
  } else if (key === "escape") {
    if ((query || showClosed) && !$("aside").inert) {
      const leavingList = event.target.closest("nav, #shelf");
      resetSearch();
      sidebar();
      if (leavingList) focusChatRow();
    } else if ($("#app").classList.contains("drawer")) toggleNav(false);
    else if (terminalOpen) toggleTerminal();
  } else if (key === "enter" && event.target.matches("#terminal input")) {
    runCommand(event.target.value);
  } else if (key === "enter" && !event.shiftKey && event.target.matches("#compose textarea")) {
    event.preventDefault();
    if (!$(".send").disabled) send();
  }
});

if (saved) openChat(restored.find(({ chat }) => chat.id === saved.selected).chat);
else if (local) start();
else openChat(chats[0]);
