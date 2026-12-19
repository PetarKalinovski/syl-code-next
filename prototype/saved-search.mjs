import { describeMachines, machineSource } from "../src/phone-labels.mjs";
import { quietMode } from "./sidebar.mjs";
import { displayTitles, listSync, savedCoverage, savedFinder } from "../src/saved-search.mjs";
import { icon, escape } from "./icons.mjs";
import { reviewCopy } from "./handoff.mjs";

export function searchSaved({ query = "", projects, commit }) {
  const api = window.sylRemote;
  const dialog = document.createElement("dialog");
  dialog.id = "saved-search";
  dialog.setAttribute("aria-label", "Saved chats on the Pi");
  dialog.innerHTML = `
    <div class="heading">Saved chats on the Pi
      <button class="square" data-refresh aria-label="Refresh saved chats">${icon("refresh", 16)}</button>
      <button class="square" data-done aria-label="Close saved chats">${icon("close", 18)}</button>
    </div>
    <section>
      <label class="find">${icon("search", 17)}<input type="search" autocomplete="off" aria-label="Search saved chats" placeholder="Title, project or computer"></label>
      <div class="saved-tools"><select aria-label="Filter by computer"></select>
        <button data-text hidden></button><button data-retry hidden></button></div>
      <small data-count role="status" hidden></small>
      <div class="remote-list"></div>
      <small data-summary></small>
    </section>
    <section hidden>
      <h2 dir="auto"></h2><small data-place></small>
      <div class="remote-history" tabindex="0"></div>
      <div class="remote-footer">
        <button data-back>${icon("back", 17)}Results</button>
        <button data-copy>${icon("copy", 16)}Continue here</button>
      </div>
    </section>
    <small role="alert"></small>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const [index, reader] = dialog.querySelectorAll("section");
  const input = get("input");
  input.value = query;
  const machine = get("select");
  const list = get(".remote-list");
  const warning = get("[role=alert]");
  const back = get("[data-back]");
  const copy = get("[data-copy]");
  let catalog, searchId, task, previous;

  async function read(machineId, chatId, signal) {
    signal.throwIfAborted();
    const ref = { searchId, machineId, chatId, requestId: crypto.randomUUID() };
    const stop = () => api.stopSaved(ref.searchId, ref.requestId);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const response = await api.savedRead(ref);
      if (response.denied && ref.searchId === searchId && dialog.open) {
        reset();
        warning.textContent = response.error;
      }
      signal.throwIfAborted();
      if (response.error) throw new Error(response.error);
      return response.messages;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  function render(rows) {
    list.replaceChildren();
    list.scrollTop = 0;
    if (!rows.length) list.innerHTML = "<p>No matching saved chats</p>";
    for (const { m, chat, listed } of rows) {
      const item = document.createElement("button");
      item.innerHTML = `${icon(m.icon, 18)}
        <span><span class="clip" dir="auto">${quietMode() ? "Chat " + (list.childElementCount + 1) : escape(chat.label)}</span>
        <small class="clip">${escape(m.label)} · ${escape(chat.project || "No project")}${listed ? "" : " · Text match"}</small></span>${icon("right", 15)}`;
      item.onclick = () => open(m, chat, item);
      list.append(item);
    }
  }

  function results() {
    const group = catalog.machines.filter((m) => !machine.value || m.id === machine.value);
    finder.filter(group, input.value);
    const summary = group.length === 1 ? listSync(group[0]) : "Only chat titles and projects load with the list.";
    get("[data-summary]").textContent = summary + " Search saved text on request. Earlier messages may be missing. Attachments unavailable here.";
  }
  const finder = savedFinder(get("[data-text]"), get("[data-retry]"), get("[data-count]"), read, render);
  function home() {
    task?.abort();
    reader.hidden = true;
    index.hidden = false;
    get("h2").textContent = get("[data-place]").textContent = "";
    get(".remote-history").replaceChildren();
    copy.onclick = null;
    previous?.focus({ preventScroll: true });
    previous = null;
  }

  async function open(m, chat, item) {
    finder.cancel();
    previous = item;
    index.hidden = true;
    reader.hidden = false;
    const feed = get(".remote-history");
    get("h2").textContent = chat.label;
    const from = machineSource(m);
    const place = [from, chat.project || "No project", listSync(m)].join(" · ");
    get("[data-place]").textContent = place;
    copy.disabled = true;
    feed.textContent = "Loading saved messages…";
    back.focus();
    task = new AbortController();
    const { signal } = task;
    try {
      const history = await read(m.id, chat.id, signal);
      if (!dialog.open || signal.aborted) return;
      get("[data-place]").textContent = place + "\n" + savedCoverage(history);
      feed.innerHTML = history.map((msg) => `<p class="${msg.role === "user" ? "sent" : "answer"}">${msg.author ? "Agent · " : ""}${escape(msg.text)}</p>`).join("");
      feed.scrollTop = feed.scrollHeight;
      copy.disabled = !history.length;
      copy.onclick = async () => {
        const created = await reviewCopy({
          title: chat.title.trim() || "Untitled chat", history, from, to: window.sylFolders.machine,
          saved: true, projects, commit,
        });
        if (created) dialog.close();
      };
    } catch (error) {
      if (!signal.aborted) {
        feed.textContent = error.message;
        const retry = document.createElement("button");
        retry.textContent = "Try again";
        retry.onclick = () => open(m, chat, item);
        feed.append(retry);
      }
    }
  }

  function reset() {
    home();
    catalog = null;
    finder.filter([], "");
    input.disabled = machine.disabled = true;
    machine.replaceChildren(new Option("All computers", ""));
    list.replaceChildren();
    warning.textContent = get("[data-summary]").textContent = "";
  }

  async function refresh() {
    const selected = machine.value;
    reset();
    searchId = crypto.randomUUID();
    const id = searchId;
    list.innerHTML = "<p>Loading chat lists…</p>";
    try {
      const response = await api.savedList(id);
      if (searchId !== id || !dialog.open) return;
      if (response.error) throw new Error(response.error);
      catalog = response;
      catalog.machines = describeMachines(catalog.machines);
      for (const m of catalog.machines) {
        m.chats = displayTitles(m.chats);
        machine.add(new Option(m.label, m.id));
      }
      if (catalog.machines.some((m) => m.id === selected)) machine.value = selected;
      if (catalog.ambiguous) warning.textContent = "Conflicting entries are hidden. Refresh to check again.";
      input.disabled = machine.disabled = false;
      results();
      if (!matchMedia("(max-width: 680px)").matches) input.focus();
    } catch (error) {
      if (searchId === id && dialog.open) {
        list.replaceChildren();
        warning.textContent = error.message;
      }
    }
  }

  machine.onchange = input.oninput = results;
  get("[data-refresh]").onclick = refresh;
  get("[data-done]").onclick = () => dialog.close();
  back.onclick = home;
  dialog.oncancel = (event) => {
    if (!reader.hidden) {
      event.preventDefault();
      home();
    }
  };
  dialog.onclose = () => {
    finder.cancel();
    task?.abort();
    api.stopSaved(searchId);
    dialog.remove();
  };
  dialog.showModal();
  refresh();
}
