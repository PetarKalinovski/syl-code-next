import { icon, escape } from "../prototype/icons.mjs";
import { phoneSource } from "../src/phone.mjs";
import { sampleRequest } from "./sample.mjs";

const source = phoneSource(__DEMO__ ? sampleRequest : undefined);
const find = (selector) => document.querySelector(selector);
const name = (chat) => chat.title.trim() || "Untitled chat";
const projectName = (chat) => chat.project || "No project";
const label = (m) => escape(m.label);
const kind = (m) => (m.id === "pi" ? "pi" : /mac|laptop/i.test(m.label) ? "laptop" : "desktop");
const badge = (m) =>
  `<span class="device ${kind(m)}">${icon(kind(m), 20)}<i class="${m.connected ? "online" : "offline"}" role="img" aria-label="${m.connected ? "Connected" : "Offline"}"></i></span>`;

find("main").innerHTML = `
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
  <div id="results" tabindex="-1"></div>
</section>
<section id="reader" aria-label="Saved conversation" hidden>
  <header><div class="top">
    <button id="back" aria-label="Back to chats">${icon("back", 22)}</button>
    <div id="identity"></div>
    <small>${__DEMO__ ? "Preview" : "Read only"}</small>
  </div></header>
  <article tabindex="0" aria-label="Messages"></article>
</section>`;

const inbox = find("#inbox");
const reader = find("#reader");
const list = find("#results");
const search = find("input");
const project = find("select");
const nav = find("nav");
const article = find("article");
let catalog = { machines: [], ambiguous: false };
let machineId = null;
let currentRead;
let request;
let projectFilter;

function state(text, action = "", retry) {
  const container = reader.hidden ? list : article;
  container.innerHTML = `<div class="empty"><p role="status">${escape(text)}</p>${action ? "<button>" + escape(action) + "</button>" : ""}</div>`;
  if (action) container.querySelector("button").onclick = retry;
}

function matches() {
  const machines = catalog.machines.filter((m) => machineId === null || m.id === machineId);
  const words = search.value.trim().toLowerCase().split(/\s+/);
  const rows = [];
  for (const m of machines) {
    for (const [index, chat] of m.chats.entries()) {
      if (projectFilter !== undefined && projectFilter !== chat.project) continue;
      const text = [name(chat), projectName(chat), m.label].join(" ").toLowerCase();
      if (words.every((word) => text.includes(word))) rows.push({ m, chat, index });
    }
  }
  // The gateway supplies ordering per machine, with no shared timestamps.
  return rows.sort((a, b) => a.index - b.index);
}

function results() {
  const rows = matches();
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
  for (const { m, chat } of rows) {
    const row = document.createElement("button");
    row.className = "chat";
    row.innerHTML = `${badge(m)}<span class="text"><strong dir="auto">${escape(name(chat))}</strong>
      <small><bdi>${label(m)}</bdi>${m.connected ? "" : "<span>·</span>Offline"}<span>·</span><bdi>${escape(projectName(chat))}</bdi></small></span>${icon("right", 16)}`;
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

async function refresh() {
  currentRead = null;
  find("#refresh").disabled = search.disabled = true;
  find("#project").hidden = find("#clear").hidden = true;
  nav.replaceChildren();
  find("#count").textContent = "";
  state("Loading saved chats…");
  try {
    catalog = await source.list(AbortSignal.timeout(20000));
    const names = new Set(["all"]);
    const repeated = new Set();
    for (const m of catalog.machines) {
      m.label = m.label.trim();
      const key = m.label.toLowerCase();
      if (names.has(key)) repeated.add(key);
      names.add(key);
    }
    for (const m of catalog.machines) {
      if (repeated.has(m.label.toLowerCase())) m.label = m.id + " · " + m.label;
    }
    for (const m of [null, ...catalog.machines]) {
      const button = document.createElement("button");
      if (m) button.dataset.machine = m.id;
      button.textContent = m?.label ?? "All";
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
    find("#refresh").disabled = false;
  }
}

async function read() {
  const { m, chat } = currentRead;
  inbox.hidden = true;
  reader.hidden = false;
  find("#identity").innerHTML =
    `${badge(m)}<div><strong>${label(m)}${m.connected ? "" : " · Offline"}</strong><small>${escape(projectName(chat))}</small></div>`;
  find("#back").focus({ preventScroll: true });
  state("Loading messages…");
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const messages = await source.read(m.id, chat.id, controller.signal);
    if (controller !== request) return;
    article.innerHTML =
      `<h1 dir="auto">${escape(name(chat))}</h1>` +
      messages
        .map(
          ({ role, text }) =>
            `<div class="${role}"><small>${role === "user" ? "You" : "Syl"}</small><p dir="auto">${escape(text)}</p></div>`,
        )
        .join("");
    if (!messages.length)
      article.insertAdjacentHTML("beforeend", '<p class="empty">No saved messages yet.</p>');
    article.scrollTop = article.scrollHeight;
  } catch (error) {
    if (controller === request)
      state(controller.signal.aborted ? "Loading took too long." : error.message, "Retry", read);
  } finally {
    clearTimeout(timeout);
  }
}

function showInbox() {
  // A reload or filter change can leave a Forward entry without a chat.
  if (history.state?.reading) history.replaceState(null, "");
  if (reader.hidden) return;
  request?.abort();
  request = null;
  reader.hidden = true;
  article.replaceChildren();
  inbox.hidden = false;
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
  if (e.state?.reading && currentRead) read();
  else showInbox();
});
find("#back").onclick = () => history.back();
find("#refresh").onclick = refresh;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !reader.hidden) history.back();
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
