import { machineSource } from "../src/phone-labels.mjs";
import { quietMode } from "./sidebar.mjs";
import { icon, escape } from "./icons.mjs";
import { reviewCopy } from "./handoff.mjs";
import { transferDialog } from "./transfer.mjs";
import { displayTitles, listSync, matchesChat, savedCoverage, terms } from "../src/saved-search.mjs";
import { searchSaved } from "./saved-search.mjs";

export function updateExportAvailability(chat) {
  const button = document.querySelector("#computers[open] [data-export]");
  if (button) button.disabled = !chat.history.length;
}

export function showComputers(currentChat, continueHere, openHere, manage, connections, projects) {
  const local = window.sylFolders.machine;
  const dialog = document.createElement("dialog");
  dialog.id = "computers";
  dialog.setAttribute("aria-label", "Computers");
  dialog.innerHTML = `
    <div class="heading">Computers<button class="square" data-cancel aria-label="Close computers">${icon("close", 18)}</button></div>
    <button class="option this-host" data-cancel>${icon("laptop", 19)}${local}<small>Current</small>${icon("check", 17)}</button>
    ${connections ? `<button data-connections>${icon("desktop", 18)}Manage connections${icon("right", 15)}</button>` : ""}
    ${manage ? `<button data-manage>${icon("link", 18)}Link a chat<span>Share or join</span>${icon("right", 15)}</button>` : ""}
    ${window.sylRemote?.savedList ? `<button class="search-saved" data-search-saved>${icon("search", 17)}Search saved chats on Pi${icon("right", 15)}</button>` : ""}
    <button data-transfer>${icon("copy", 18)}Transfer a copy${icon("right", 15)}</button>
    <div class="chat-files">
      <button data-import>${icon("folderOpen", 17)}Open chat file</button>
      <button data-export>${icon("save", 17)}Save this chat</button>
    </div>
    <div class="file-status" role="status"></div>
    <div class="remote-host">${icon("desktop", 20)}<strong>Fedora</strong><span id="remote-status" role="status"></span>
      <button class="square" data-refresh aria-label="Refresh Fedora" title="Refresh Fedora">${icon("refresh", 16)}</button>
    </div>
    <div id="remote-body"></div>
    <div class="remote-footer">
      <button data-home aria-label="All Fedora chats">${icon("back", 17)}Chats</button>
      <button data-copy hidden>${icon("copy", 16)}Continue here</button>
      <button data-live aria-label="Open Fedora in a separate window" title="Open Fedora in a separate window">
        ${openHere ? "" : "Open live on Fedora"} ${icon("expand", 15)}</button>
      ${openHere ? '<button data-here hidden></button>' : ""}
    </div>
    <div id="remote-error" role="alert"></div>`;
  document.body.append(dialog);
  const find = (s) => dialog.querySelector(s);
  const status = find("#remote-status");
  const body = find("#remote-body");
  const error = find("#remote-error");
  const open = find("[data-live]");
  const here = find("[data-here]");
  const back = find("[data-home]");
  const copy = find("[data-copy]");
  const files = find(".chat-files");
  const fileStatus = find(".file-status");
  let selected = null;
  let query = "";
  let listOffset = 0;
  let machine;
  let loading = false;
  function buttons() {
    back.hidden = !selected;
    files.hidden = Boolean(selected);
    find("[data-transfer]").hidden = Boolean(selected);
    if (find("[data-search-saved]")) find("[data-search-saved]").hidden = Boolean(selected);
    if (manage) find("[data-manage]").hidden = Boolean(selected);
    if (connections) find("[data-connections]").hidden = Boolean(selected);
    copy.hidden = !selected;
    copy.disabled = loading || !selected?.history.length;
    open.disabled = loading || !machine?.live;
    if (here) {
      here.hidden = !machine?.live;
      here.disabled = loading;
      here.textContent = selected ? "Open live here" : "Show live chats";
    }
    find("[data-refresh]").disabled = loading;
    back.disabled = loading;
  }
  async function run(action, id = null) {
    if (loading) return;
    loading = true;
    buttons();
    error.textContent = "";
    try {
      const result = await window.sylFedora[action](id);
      if (!dialog.open) return;
      if (result.denied) {
        selected = machine = null;
        body.replaceChildren();
        status.classList.remove("connected");
        status.textContent = "Refresh to retry";
      }
      if (result.error) throw new Error(result.error);
      return result.value;
    } catch (e) {
      error.textContent = e.message;
    } finally {
      loading = false;
      buttons();
    }
  }
  function renderList() {
    const previous = selected;
    selected = null;
    buttons();
    const hint = machine.live
      ? "Select a chat to read, copy or open on Fedora."
      : "You can still read or copy saved chats. Open Syl Code on Fedora for live access.";
    body.innerHTML = `<label class="find">${icon("search", 17)}<input type="search" placeholder="Search Fedora chats" aria-label="Search Fedora chats" value="${escape(query)}"></label>
      <div class="remote-list"></div>
      <small class="source" role="status">${listSync(machine)}<br>${machine.ambiguous ? "Chats with duplicate IDs are hidden. Refresh Fedora to check again." : hint}</small>`;
    const search = find("input");
    const list = find(".remote-list");
    function results() {
      query = search.value;
      const q = terms(query);
      list.innerHTML =
        machine.chats
          .filter((c) => matchesChat(q, [c.label, c.project || "No project", "Fedora", "fedora-1", machine.fullLabel]))
          .map(
            (c, i) =>
              `<button data-chat="${escape(c.id)}"><span><span class="clip">${quietMode() ? "Chat " + (i + 1) : escape(c.label)}</span>
        <small class="clip">${escape(c.project || "No project")}</small></span>${icon("right", 15)}</button>`,
          )
          .join("") ||
        (machine.chats.length ? "<p>No matching chats</p>" : "<p>No saved chats available</p>");
      list.scrollTop = 0;
    }
    search.addEventListener("input", results);
    results();
    if (previous) {
      const row = [...list.children].find((item) => item.dataset.chat === previous.id);
      list.scrollTop = listOffset;
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    } else if (!matchMedia("(max-width: 680px)").matches) search.focus();
  }
  async function refresh() {
    selected = null;
    machine = null;
    body.replaceChildren();
    status.classList.remove("connected");
    status.textContent = "Checking Syl Connect…";
    const value = await run("list");
    if (!value) {
      status.textContent = "Unavailable";
      return;
    }
    machine = { ...value, chats: displayTitles(value.chats) };
    status.textContent = machine.live ? "Available" : machine.closed ? "Syl Code closed" :
      machine.connected === false ? "Offline or asleep" : "Status unknown";
    status.classList.toggle("connected", machine.live);
    renderList();
  }
  function returnToList() {
    error.textContent = "";
    if (!machine) return refresh();
    renderList();
  }
  async function createCopy({ title, history, from }, saved) {
    const confirmed = await reviewCopy({
      title,
      history,
      from: saved ? from : "Chat file",
      to: local,
      saved,
      projects,
      commit: continueHere,
    });
    if (confirmed) {
      dialog.close();
      document.querySelector("#compose textarea").focus();
    }
  }
  async function openFile() {
    const result = await window.sylChatFiles.open();
    if (!dialog.open) return;
    if (result.error) {
      fileStatus.textContent = result.error;
      return;
    }
    if (result.value)
      await createCopy({ title: result.value.title, history: result.value.messages }, false);
  }
  async function saveFile() {
    const current = currentChat();
    const saved = await reviewCopy({
      title: current.title,
      history: current.history,
      from: local,
      to: "Chat file",
      save: "Save copy…",
      commit: async (copy) => {
        const result = await window.sylChatFiles.save(copy);
        if (result.error) throw new Error(result.error);
        return result.value;
      },
    });
    if (saved) fileStatus.textContent = "Saved. Open the file in Syl Code Next on another computer.";
  }
  dialog.addEventListener("click", async (e) => {
    const button = e.target.closest("button");
    if (e.target === dialog || button?.hasAttribute("data-cancel")) return dialog.close();
    if (!button) return;
    fileStatus.textContent = "";
    if (button.hasAttribute("data-search-saved")) {
      dialog.close();
      return searchSaved({ query, projects, commit: continueHere });
    }
    if (button.hasAttribute("data-transfer")) {
      dialog.close();
      return transferDialog({ current: currentChat(), projects, local, continueHere });
    }
    if (button.hasAttribute("data-connections")) {
      dialog.close();
      return connections();
    }
    if (button.hasAttribute("data-manage")) {
      dialog.close();
      return manage();
    }
    if (button.hasAttribute("data-import")) return openFile();
    if (button.hasAttribute("data-export")) return saveFile();
    if (loading) return;
    if (button === copy) return createCopy(selected, true);
    if (button.hasAttribute("data-refresh")) return refresh();
    if (button === back) return returnToList();
    if (button === here) {
      loading = true;
      error.textContent = "";
      buttons();
      try {
        await openHere(selected?.id, dialog);
      } catch (e) {
        error.textContent = e.message;
      } finally {
        loading = false;
        buttons();
      }
      return;
    }
    if (button === open) {
      status.textContent = "Opening…";
      if (await run("open", selected?.id)) return dialog.close();
      if (!machine) return;
      status.classList.remove("connected");
      status.textContent = "Refresh to retry";
      if (!dialog.open) return;
      // Live access rechecks the gateway. The previous rows can now be stale.
      machine = null;
      buttons();
      if (!selected) {
        const message = error.textContent;
        await refresh();
        if (machine) error.textContent = message;
      }
      return;
    }
    if (button.dataset.chat) {
      const chat = machine.chats.find((c) => c.id === button.dataset.chat);
      const messages = await run("read", chat.id);
      if (!messages || !button.isConnected) return;
      listOffset = find(".remote-list").scrollTop;
      const from = machineSource({ id: "fedora-1", label: "Fedora", fullLabel: machine.fullLabel });
      selected = { ...chat, from, history: messages };
      body.innerHTML = `<h2 class="clip">${escape(chat.label)}</h2><small class="source">Saved copy · Read only<br>${listSync(machine)}<br>${savedCoverage(messages)}</small>
        <div class="remote-history" tabindex="0">${messages.map((m) => `<p class="${m.role === "user" ? "sent" : "answer"}">${m.author ? "Agent · " : ""}${escape(m.text)}</p>`).join("") || "<p>No saved messages yet.</p>"}</div>`;
      const feed = find(".remote-history");
      feed.scrollTop = feed.scrollHeight;
      buttons();
      back.focus({ preventScroll: true });
    }
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.addEventListener("cancel", (e) => {
    if (selected && !loading) {
      e.preventDefault();
      returnToList();
    }
  });
  dialog.showModal();
  updateExportAvailability(currentChat());
  refresh();
}
