import { icon, escape } from "./icons.mjs";

export function showComputers() {
  const dialog = document.createElement("dialog");
  dialog.id = "computers";
  dialog.setAttribute("aria-label", "Computers");
  dialog.innerHTML = `
    <div class="heading">Computers<button class="square" data-cancel aria-label="Close computers">${icon("close", 18)}</button></div>
    <button class="option this-host" data-cancel>${icon("laptop", 19)}${window.sylFolders.machine}<small>Current</small>${icon("check", 17)}</button>
    <div class="remote-host">${icon("desktop", 20)}<strong>Fedora</strong><span id="remote-status" role="status"></span>
      <button class="square" data-refresh aria-label="Refresh Fedora" title="Refresh Fedora">${icon("refresh", 16)}</button>
    </div>
    <div id="remote-body"></div>
    <div class="remote-footer">
      <button data-home>All Fedora chats</button>
      <button data-live>Open live on Fedora ${icon("expand", 15)}</button>
    </div>
    <div id="remote-error" role="alert"></div>`;
  document.body.append(dialog);
  const find = (s) => dialog.querySelector(s);
  const status = find("#remote-status");
  const body = find("#remote-body");
  const error = find("#remote-error");
  const open = find("[data-live]");
  const back = find("[data-home]");
  let selected = null;
  let query = "";
  let listOffset = 0;
  let machine;
  let loading = false;
  function buttons() {
    back.hidden = !selected;
    open.disabled = loading || !machine?.live;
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
      ? "Select a chat to read its saved copy."
      : machine.connected
        ? "Saved copies only. Open Syl Code on Fedora to continue."
        : "Saved copies only. Connect Fedora with Syl Connect to continue.";
    body.innerHTML = `<label class="find">${icon("search", 17)}<input type="search" placeholder="Search Fedora chats" aria-label="Search Fedora chats" value="${escape(query)}"></label>
      <div class="remote-list"></div>
      <small class="source" role="status">${machine.ambiguous ? "Chats with duplicate IDs are hidden. Refresh Fedora to check again." : hint}</small>`;
    const search = find("input");
    const list = find(".remote-list");
    function results() {
      query = search.value;
      const q = query.trim().toLowerCase();
      list.innerHTML =
        machine.chats
          .filter((c) => (c.title + " " + c.project).toLowerCase().includes(q))
          .map(
            (c) =>
              `<button data-chat="${escape(c.id)}"><span><span class="clip">${escape(c.title || "Chat")}</span>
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
    machine = value;
    status.textContent = machine.live ? "Connected" : "Offline";
    status.classList.toggle("connected", machine.live);
    renderList();
  }
  function returnToList() {
    error.textContent = "";
    if (!machine) return refresh();
    renderList();
  }
  dialog.addEventListener("click", async (e) => {
    const button = e.target.closest("button");
    if (e.target === dialog || button?.hasAttribute("data-cancel")) return dialog.close();
    if (!button || loading) return;
    if (button.hasAttribute("data-refresh")) return refresh();
    if (button === back) return returnToList();
    if (button === open) {
      status.textContent = "Opening…";
      if (await run("open", selected?.id)) return dialog.close();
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
      selected = chat;
      body.innerHTML = `<h2 class="clip">${escape(chat.title)}</h2><small class="source">Saved copy · Read only</small>
        <div class="remote-history" tabindex="0">${messages.map((m) => `<p class="${m.role === "user" ? "sent" : "answer"}">${escape(m.text)}</p>`).join("") || "<p>No saved messages yet.</p>"}</div>`;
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
  refresh();
}
