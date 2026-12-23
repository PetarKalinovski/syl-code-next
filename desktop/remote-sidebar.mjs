import {
  cameBack, hideHere, includesChat, observeRemote, observeTranscript, pinnedFirst, readVisible, rememberRemote, restoreRemote, topState,
} from "../src/sidebar.mjs";
import { displayName, entryId, isInFront, isVisibleChat, markers, menuButton, topLine } from "../prototype/sidebar.mjs";
import { forgetRemoved, matchesChat, rememberLiveText, terms } from "../src/saved-search.mjs";
import { machineSource } from "../src/phone-labels.mjs";
import { clearFiles, readFiles, uploadProgress } from "../prototype/attachments.mjs";
import { picked } from "../src/attachments.mjs";
import { chatLinks } from "./links.mjs";
import { manageConnections } from "./connections.mjs";
import { escape, icon } from "../prototype/icons.mjs";
import { computers as hosts } from "../src/connection-options.mjs";
import { confirms } from "../src/live-chat.mjs";
import { replyRoute } from "../src/remote-catalog.mjs";
import { choices, projectName, remotePanel, route } from "./remote-chat.mjs";

const statuses = { approval: "Approval", waiting: "Waiting", running: "Working" };
const key = ({ machineId, environmentId, chatId }) => JSON.stringify([machineId, environmentId, chatId]);
const ref = ({ machineId, connectionId, environmentId }, chatId) =>
  ({ machineId, connectionId, environmentId, chatId });
const button = (host, name, label, image) => `<button class="square" data-machine="${host.machineId}"
  data-remote="${name}" aria-label="${label}" title="${label}">${icon(image, 16)}</button>`;

export function mountRemotes({
  app, api, sidebar, notice, enter, back, localName, newChatShortcut, showChats, shareable, names, copyHere, annotate,
  folded, toggleFold, home, unseen, keepUnseen,
}) {
  const computers = hosts.map(([machineId, label, image]) =>
    ({ machineId, label, image, nickname: names[machineId] ?? "" }));
  const drafts = new Map();
  const environments = new Map();
  function stateOf(host, chatId) {
    // All chats share the host sequence across reconnects. Only the chat
    // itself owns its unread marks, pending text and visibility.
    const id = JSON.stringify([host.machineId, host.environmentId]);
    if (!environments.has(id)) environments.set(id, { chats: new Map(), list: {} });
    const { chats, list } = environments.get(id);
    if (!chats.has(chatId)) chats.set(chatId, { list });
    return chats.get(chatId);
  }

  // Remember which chats work or still need a look, so a restart doesn't lose them. Only IDs are kept.
  const restored = new Map(Object.entries(unseen));
  function rememberUnseen(soon = false) {
    const live = computers.filter((host) => host.live);
    // A reinstalled computer has the same name, but its chats are others.
    const chats = Object.fromEntries(Object.entries(unseen).filter(([id]) => {
      const [machineId, environmentId] = JSON.parse(id);
      return !live.some((host) => host.machineId === machineId && host.environmentId === environmentId);
    }));
    for (const host of live) {
      for (const chat of host.catalog.chats) {
        const marks = rememberRemote(stateOf(host, chat.id), chat);
        if (marks) chats[key(ref(host, chat.id))] = marks;
      }
    }
    // The order follows the latest activity and isn't worth saving again.
    const ids = Object.keys(chats);
    if (ids.length === Object.keys(unseen).length && ids.every((id) => JSON.stringify(chats[id]) === JSON.stringify(unseen[id]))) return;
    unseen = chats;
    keepUnseen(chats, soon);
  }

  function receiveCatalog(host, catalog) {
    host.catalog = catalog;
    function observe(chat) {
      const loaded = selected?.host === host && selected.ref.connectionId === host.connectionId &&
        selected.ref.chatId === chat.id && !selected.error && Boolean(selected.view);
      const inFront = loaded && isInFront(), visible = loaded && isVisibleChat();
      const state = stateOf(host, chat.id), id = key(ref(host, chat.id));
      if (restored.has(id)) restoreRemote(state, restored.get(id));
      restored.delete(id);
      observeRemote(state, chat, visible, inFront);
    }
    // The list is sorted by recency. Apply the snapshot before any newer
    // events in the same delivery advance this computer's shared sequence.
    for (const chat of catalog.chats) if (chat.snapshotSequence !== undefined) observe(chat);
    for (const chat of catalog.chats) if (chat.snapshotSequence === undefined) observe(chat);
  }

  const panel = remotePanel(app, {
    change, edit, send, api, annotate, changed: redraw, viewportChanged, home,
    reconnect(target) {
      if (target !== selected) return;
      return target.host.live ? select(target.host, target.ref.chatId, { stay: true }) : connect(target.host, target.host.minutes);
    },
  });
  let selected;
  let choosing = false;
  let refreshConnections;
  const links = chatLinks({ app, sidebar: refreshSidebar, notice, enter, back, shareable, leave, copyHere });

  function viewportChanged() {
    if (!selected?.view || !selected.state.pendingRows?.size || !isVisibleChat()) return;
    const before = selected.state.pendingRows.size;
    if (readVisible(selected.state, panel.inView)) sidebar();
    // The dot stays for the rest, but these were seen.
    else if (selected.state.pendingRows.size < before) rememberUnseen(true);
  }

  function lookAgain() {
    if (links.active) return links.lookAgain();
    if (!selected?.view || selected.error || !isVisibleChat()) return;
    const back = cameBack(selected.state, selected);
    selected.opening = false;
    if (readVisible(selected.state, panel.inView) || back) sidebar();
    else rememberUnseen(true);
  }

  function connections() {
    refreshConnections = manageConnections({
      computers, api, connect, disconnect, redraw, links,
      closed: () => { refreshConnections = null; },
    });
  }

  function refreshSidebar() {
    sidebar();
    refreshConnections?.();
  }

  function redraw() {
    refreshSidebar();
    if (selected) panel.render(selected);
  }

  function leave(keepPanel = false) {
    links.hide();
    if (!selected) return;
    api.leave(selected.ref);
    selected = null;
    if (!keepPanel) panel.remove();
  }

  function receive(target, view) {
    const { draft } = target;
    const attempt = draft.attempt;
    const confirmed = attempt && view.messages.some((m) => confirms(m, attempt));
    if (confirmed) {
      clearFiles(draft);
      draft.text = draft.error = "";
      draft.attempt = null;
    }
    const first = !target.view;
    target.view = view;
    panel.render(target);
    const visible = isVisibleChat();
    const visibilityChanged = observeTranscript(target.state, view.messages, {
      visible, inView: panel.inView, through: view.through, opening: target.opening, unreadVersion: target.unreadVersion,
    });
    // It can load behind another app. Then it is opened once the user is back.
    if (visible) target.opening = false;
    const index = target.host.recentText;
    if (index && target.ref.connectionId === target.host.connectionId) {
      rememberLiveText(index, target.ref.chatId, view.messages);
    }
    if (first || confirmed || visibilityChanged || target.searchChanged?.()) sidebar();
    else rememberUnseen(true);
  }

  async function select(host, chatId, { restore = false, stay = restore } = {}) {
    if (!host.live) return;
    const { catalog } = host;
    const original = catalog.chats.find((row) => row.id === chatId);
    if (chatId !== null && !original) return;
    const address = { ...ref(host, chatId), watchId: crypto.randomUUID() };
    leave(selected && key(selected.ref) === key(address));
    const id = key(address);
    if (!drafts.has(id)) {
      const draft = { text: "", projectId: null, scratchId: catalog.scratchId, scratchRoot: catalog.scratchRoot };
      const first = choices(catalog, draft)[0];
      if (first) Object.assign(draft, { instanceId: first.instanceId, model: first.model });
      drafts.set(id, draft);
    }
    const draft = drafts.get(id);
    // Reconnecting or reopening can replace the reader, never the destination of an unsent reply.
    if (original && !draft.text && !draft.files && !draft.attempt && !draft.pending)
      draft.destination = replyRoute(catalog, chatId);
    const state = stateOf(host, chatId);
    // A reconnect shows the chat again, but the user didn't ask for that. Their own mark stays.
    const target = { host, ref: address, catalog, original, draft, state, opening: true, unreadVersion: restore ? null : state.unreadVersion };
    selected = target;
    if (catalog.chats.indexOf(original) >= 6) host.expanded = true;
    // Its page is already open. Leave a search or the sidebar over it alone.
    if (!stay) enter();
    redraw();
    if (!original) return;
    const result = await api.open(address);
    if (selected !== target || !route(target).current) return;
    if (result.error) {
      target.error = result.error;
      panel.render(target);
    } else {
      target.reader = result.destination;
      receive(target, target.view ?? result.view);
    }
  }

  function start() {
    if (links.active) return links.manage();
    if (!selected) return;
    const { current, projectId } = route(selected);
    if (!current) return showChats();
    select(selected.host, null);
    // It stays in the open project, unless something is already written for another one.
    if (!selected.draft.text) change("project", projectId);
  }

  function disconnected(host, error) {
    host.recentText = null;
    host.fullLabel = "";
    host.error = error;
    host.disconnected = !error;
    host.connecting = host.live = false;
    host.connectionId = host.catalog = host.closing = host.expiresAt = null;
    redraw();
  }

  function disconnect(host) {
    api.disconnect(ref(host));
    disconnected(host, "");
  }

  async function connect(host, minutes) {
    if (host.connecting || host.live) return;
    const connectionId = crypto.randomUUID();
    Object.assign(host, { connectionId, minutes, connecting: true, disconnected: false, error: "" });
    redraw();
    const result = await api.connect({ machineId: host.machineId, connectionId, minutes });
    if (host.connectionId !== connectionId) return;
    if (result.error) return disconnected(host, result.error);
    Object.assign(host, {
      live: true, connecting: false, recentText: new Map(), fullLabel: result.fullLabel,
      environmentId: result.environmentId, expiresAt: result.expiresAt,
    });
    receiveCatalog(host, result.catalog);
    if (selected?.host === host && selected.ref.environmentId === host.environmentId &&
        (!selected.original || result.catalog.chats.some((c) => c.id === selected.ref.chatId))) {
      return select(host, selected.ref.chatId, { restore: true });
    }
    redraw();
  }

  api.onChange((event) => {
    const host = computers.find((h) => h.machineId === event.machineId);
    if (!host || host.connectionId !== event.connectionId) return;
    if (event.error && !event.watchId) return disconnected(host, event.error);
    if (!host.live || host.environmentId !== event.environmentId) return;
    if (event.upload) {
      const { id, done, total } = event.upload;
      const draft = selected?.draft;
      if (selected?.host === host && draft.pending && id === (draft.attempt?.id ?? draft.attempt?.messageId)) {
        uploadProgress(draft, done, total);
        panel.render(selected);
      }
      return;
    }
    if (event.catalog) {
      receiveCatalog(host, event.catalog);
      forgetRemoved(host.recentText, host.catalog);
      redraw();
    } else if (selected?.host === host && selected.ref.watchId === event.watchId &&
        selected.ref.chatId === event.chatId && selected.ref.connectionId === event.connectionId) {
      if (event.previewRevoked) return panel.closePreview();
      if (event.mediaRevoked) return panel.revokeMedia(event.mediaRevoked);
      if (event.error) {
        selected.error = event.error;
        panel.render(selected);
      } else if (event.view) receive(selected, event.view);
    }
  });

  function edit(text) {
    const { draft } = selected;
    if (draft.pending || draft.attempt) return;
    const update = Boolean(draft.text) !== Boolean(text) || !selected.original;
    draft.text = text;
    if (draft.error) {
      draft.error = "";
      panel.render(selected);
    }
    if (update) sidebar();
  }

  function change(name, value) {
    const { draft } = selected;
    const { current, list, models, fresh } = route(selected);
    if (!fresh || !current || draft.pending || draft.attempt || draft.files) return;
    if (name === "project") {
      const project = list.projects.find((p) => p.id === value);
      if (value && !project) return;
      draft.projectId = project?.id ?? null;
      draft.workspaceRoot = project?.workspaceRoot;
      draft.scratchId = list.scratchId;
      draft.scratchRoot = list.scratchRoot;
    } else if (name === "model" && models[value]) {
      const { instanceId, model } = models[value];
      Object.assign(draft, { instanceId, model });
    }
    draft.error = "";
    redraw();
  }

  async function send(retry = false) {
    const target = selected;
    const { ref: address, draft, host } = target;
    if (draft.pending || Boolean(draft.attempt) !== retry || !draft.text.trim() || route(selected).block || panel.blocked())
      return;
    const fresh = address.chatId === null;
    const { projectId, workspaceRoot, scratchId, scratchRoot, model, instanceId, text } = draft;
    const attempt = draft.attempt ?? (fresh ? {
      text, projectId, workspaceRoot, scratchId, scratchRoot, model, instanceId, threadId: crypto.randomUUID(),
      commandId: crypto.randomUUID(), messageId: crypto.randomUUID(),
    } : { id: crypto.randomUUID(), text });
    if (draft.files) attempt.files = draft.files.map(picked);
    Object.assign(draft, { pending: true, attempt, error: "", fileError: "" });
    redraw();
    let result, input = attempt;
    if (draft.files) {
      try {
        const current = () => target === selected && !route(target).block && !panel.blocked() && draft.attempt === attempt;
        const files = await readFiles(draft, { current, update: redraw });
        if (!current())
          result = { error: "Destination changed. Check this chat before retrying." };
        else input = { ...attempt, files };
      } catch (error) {
        result = { error: error.message };
      }
    }
    result ??= await (fresh ? api.launch(address, input) :
      api.reply({ ...address, destination: draft.destination }, input))
      .catch(() => ({ error: "Delivery unconfirmed. Check the chat before retrying.", uncertain: true }));
    draft.pending = false;
    if (draft.attempt !== attempt) return redraw();
    if (result.error) {
      draft.error = result.error;
      // The host may have assigned its first scratch project immediately before losing the receipt.
      if (fresh && projectId === null && !scratchId && result.scratchId)
        draft.scratchId = attempt.scratchId = result.scratchId;
      if (result.declined || (!retry && !result.uncertain)) draft.attempt = null;
      if (draft.files && !draft.attempt) {
        draft.fileError = result.error;
        draft.error = "";
      }
    } else {
      clearFiles(draft);
      draft.attempt = null;
      draft.text = "";
      if (fresh) {
        if (selected?.draft !== draft) drafts.delete(key(address));
        else if (host.connectionId === address.connectionId &&
            host.catalog.chats.some((row) => row.id === result.chatId)) {
          drafts.delete(key(address));
          return select(host, result.chatId);
        } else draft.error = "Sent. Reconnect to see the new chat.";
      }
    }
    redraw();
  }

  async function setClosed(host, chatId, closed, keyboard) {
    if (!host.live || host.closing) return;
    const state = stateOf(host, chatId);
    if (closed && state.surfaced) {
      hideHere(state);
      return sidebar();
    }
    const address = ref(host, chatId);
    host.error = "";
    host.closing = chatId;
    sidebar();
    const result = await api.setClosed(address, closed);
    if (host.connectionId !== address.connectionId) return;
    host.closing = null;
    host.error = result.error;
    redraw();
    if (keyboard && document.activeElement === document.body && !document.querySelector("aside").inert) {
      const next = document.querySelector(`[data-machine="${host.machineId}"][data-remote="open"]`);
      (next ?? document.querySelector("#shelf button")).focus();
    }
  }

  // Connecting, or having failed to, keeps a computer in the list above.
  const listed = (host) => host.live || host.connecting || Boolean(host.error);

  function reveal(host) {
    if (!listed(host)) choosing = true;
    showChats();
    const row = document.querySelector(`aside [data-machine="${host.machineId}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }

  async function fromSaved(chatId, dialog) {
    const host = computers.find((h) => h.machineId === "fedora-1");
    if (host.connecting) throw new Error("Already connecting to Fedora. Try again in a moment.");
    if (!host.live) await connect(host, host.minutes);
    if (!dialog.open) return;
    if (!host.live) throw new Error(host.error || "Connect to Fedora and try again.");
    if (chatId && !host.catalog.chats.some((row) => row.id === chatId))
      throw new Error("This saved chat is missing from Fedora’s live list. You can still copy it here.");
    dialog.close();
    if (chatId) return select(host, chatId);
    if (folded.has("computer:" + host.machineId)) toggleFold("computer:" + host.machineId);
    sidebar();
    reveal(host);
  }

  function act(el) {
    const { remote, machine, chat } = el.dataset;
    const host = machine ? computers.find((h) => h.machineId === machine) : selected?.host;
    const chatId = chat === undefined ? selected?.ref.chatId : chat || null;
    switch (remote) {
      case "computers":
        choosing = !choosing;
        return sidebar();
      case "connections": return connections();
      case "links": return links.manage();
      case "linked": return links.select(el.dataset.entry);
      case "linked-close":
      case "linked-reopen": return links.setClosed(el.dataset.entry, remote === "linked-close");
      case "copy": {
        if (!selected?.view || !route(selected).current || selected.error) return;
        const chat = host.catalog.chats.find((row) => row.id === chatId);
        if (chat) return copyHere({
          from: machineSource({ id: host.machineId, label: host.label, fullLabel: host.fullLabel }),
          title: chat.title, history: selected.view.messages,
        });
        return;
      }
      case "home": return back();
      case "machines": return reveal(host);
      case "connect": {
        // It moves to the list above, so the one it came from can close. Search results have no such list.
        choosing = Boolean(document.querySelector("nav .results"));
        const connected = connect(host, host.minutes);
        document.querySelector(`nav [data-machine="${host.machineId}"]`)?.scrollIntoView({ block: "nearest" });
        return connected;
      }
      case "disconnect": return disconnect(host);
      case "new": return select(host, null);
      case "open": return select(host, chatId);
      case "reload": return select(host, chatId, { stay: true });
      case "fold": return toggleFold("computer:" + host.machineId);
      case "more": host.expanded = !host.expanded; return sidebar();
      case "close":
      case "reopen": return setClosed(host, chatId, remote === "close", el.matches(":focus-visible"));
      case "send": return send();
      case "retry": return send(true);
      case "accept": {
        const { destination, current } = route(selected);
        const { draft } = selected;
        if (!current || draft.pending || draft.attempt || draft.files || !destination || destination.closed || destination.readOnly)
          return;
        draft.destination = destination;
        return select(host, chatId);
      }
      case "edit":
        if (selected.draft.pending) return;
        selected.draft.attempt = null;
        selected.draft.error = "Sending again will start a new message.";
        return redraw();
    }
  }

  // keep: the open chat was opened from this list, so it stays there.
  function list(filter, closed, category, keep) {
    const results = filter || closed || category;
    const words = terms(filter);
    if (selected) selected.searchChanged = null;
    const newButton = app.querySelector("#new");
    newButton.innerHTML = links.active ? `${icon("link", 17)}Open a link` : `${icon("write", 17)}<span class="clip">New chat${selected ? " · " + selected.host.label : ""}</span>
      ${selected ? "" : `<kbd>${newChatShortcut}</kbd>`}`;
    const live = computers.filter((h) => h.live);
    const count = live.length + links.online;
    let coverage = "";
    if (filter && live.length) {
      const opened = live.reduce((total, host) => total + host.recentText.size, 0);
      coverage = opened
        ? `Live search includes recent text from ${opened} ${opened === 1 ? "chat" : "chats"} opened here.`
        : "Live search covers titles and projects. Open a chat to include recent text.";
    }
    const brand = app.querySelector(".brand small");
    const markup = links.sharing
      ? '<button data-remote="links" aria-label="Manage sharing">Sharing</button>'
      : count ? count + " live" : links.active ? "Offline" : "";
    if (brand.innerHTML !== markup) brand.innerHTML = markup;
    let active = links.count - links.closed, hidden = links.closed;
    const linked = links.list(filter, closed, category, keep);
    let html = linked.html, top = linked.top, idle = "";
    for (const host of computers) {
      const { label, machineId, catalog } = host;
      const collapsed = folded.has("computer:" + machineId);
      const name = escape(label + (host.nickname ? " · " + host.nickname : ""));
      const problem = host.error ? `<small class="connection-error" role="alert">${escape(host.error)}</small>` : "";
      if (!host.live) {
        const action = host.connecting ? "Cancel" : host.disconnected || host.error ? "Reconnect" : "Connect";
        const row = `<div><button data-remote="${host.connecting ? "disconnect" : "connect"}"
          class="connect" data-machine="${machineId}" aria-label="${action}${host.connecting ? "" : " to"} ${name}">
          ${icon(host.image, 17)}<span class="clip" title="${name}">${name}</span><small>${action}</small>
          </button>${problem}</div>`;
        if (results || !listed(host)) idle += row;
        else html += row;
        continue;
      }
      // Results have no list of computers, so the one just chosen stays where it was.
      if (results) idle += `<div><button data-remote="machines" class="connect" data-machine="${machineId}" title="Show its chats">
        ${icon(host.image, 17)}<span class="clip" title="${name}">${name}</span><small>Connected</small></button></div>`;
      const rows = [];
      const fresh = drafts.get(key(ref(host, null)));
      const entries = fresh?.text || fresh?.files ? [{ id: null, title: fresh.text.slice(0, 72) || "New chat", projectId: fresh.projectId },
        ...catalog.chats] : catalog.chats;
      let total = 0;
      for (const chat of pinnedFirst(entries, (chat) => stateOf(host, chat.id))) {
        const state = stateOf(host, chat.id);
        const settled = Boolean(chat.closed && !state.surfaced);
        if (settled) hidden++;
        else {
          active++;
          total++;
        }
        const draft = drafts.get(key(ref(host, chat.id)));
        const project = projectName(catalog, chat.projectId);
        const title = displayName(state, chat.title, chat.id === null);
        const current = selected?.host === host && selected.ref.connectionId === host.connectionId &&
          selected.ref.chatId === chat.id;
        const place = !settled && topState(state, { activities: [chat.activity], open: current });
        const listing = (place) => {
          const attrs = `data-machine="${machineId}" data-chat="${escape(chat.id ?? "")}"`;
          const toggle = settled ? "Reopen" : "Close";
          const destination = state.surfaced ? "here" : "on " + label;
          const status = statuses[chat.activity];
          const activity = chat.activity === "approval" ? "Approval on " + label :
            chat.activity === "waiting" ? "Waiting for input" : status;
          const subtitle = [results && label, project, filter && settled && "Closed"]
            .filter(Boolean).join(" · ");
          const statusLine = activity ? `<em class="turn-status" data-state="${status}">${escape(activity)}</em>` : "";
          return `<div class="row remote-row" data-key="${entryId(state)}" ${place ? `data-top="${place}"` : ""}>
            <button data-remote="open" ${attrs} aria-current="${current}" title="${escape(title)} · ${label}">
              <span><span class="row-name">${markers(state)}<span class="clip">${escape(title)}</span></span>
                ${place ? topLine(statusLine, [label, project].filter(Boolean).join(" · ")) : `<small class="clip">${escape(subtitle)}</small>`}
                ${state.surfaced ? '<small class="clip">Closed on host</small>' : ""}
                ${place ? "" : statusLine}</span>
              ${draft?.text || draft?.files ? `<em>${draft.pending ? "Sending" : "Draft"}</em>` : ""}
            </button>
            ${chat.id === null ? "" : `<button class="row-action" data-remote="${toggle.toLowerCase()}" ${attrs}
              ${host.closing ? "disabled" : ""} title="${state.surfaced ? "Hide here" : toggle + " chat"}" aria-label="${toggle} ${escape(title)} ${destination}">
              ${icon(settled ? "reopen" : "archive", 17)}</button>${menuButton(state, title)}`}
          </div>`;
        };
        if (place) {
          top += listing(place);
          if (!results) {
            total--;
            continue;
          }
        }
        if (!(keep && current) && !includesChat(category, state, chat.activity)) continue;
        if (filter) {
          const matches = () => matchesChat(words, [machineId, label, host.nickname, host.fullLabel, chat.title, title, state.alias, project, draft?.text],
            host.recentText.get(chat.id));
          const matched = matches();
          if (current) {
            const opened = host.recentText.has(chat.id);
            selected.searchChanged = () => !opened || matches() !== matched;
          }
          if (!matched) continue;
        } else if (settled !== closed) continue;
        if (!results && (collapsed || (!host.expanded && rows.length >= 6))) continue;
        rows.push(listing());
      }
      if (results) {
        html += rows.join("") + problem;
        continue;
      }
      html += `<section class="computer">
        <div class="group">
          <button data-remote="fold" data-machine="${machineId}" aria-expanded="${!collapsed}">
            ${icon(host.image, 17)}<span class="clip" title="${name}">${name}</span><b class="dot"></b>${icon(collapsed ? "right" : "down", 13)}
          </button>
          ${button(host, "disconnect", "Disconnect " + label, "power")}
          ${button(host, "new", "New chat on " + label, "plus")}
        </div>${problem}
        ${collapsed || !rows.length ? "" : `<div class="tree">${rows.join("")}
          ${total > 6 ? `<button class="more" data-remote="more" data-machine="${machineId}">
            ${host.expanded ? "Show fewer" : "Show all " + total}</button>` : ""}
        </div>`}
      </section>`;
    }
    // The way back sits with the other computers' chats while one of them is open.
    if (!results && (html || selected || links.active)) html = `<div class="projects-line computers-title">
      <span>Other computers</span>${selected || links.active
        ? `<button data-remote="home">${icon("back", 14)}<span class="clip">${escape(localName)}</span></button>` : ""}</div>` + html;
    const shelf = `${choosing ? `<div id="computer-list">${links.button()}${idle}
      <button class="connect" data-remote="connections" aria-haspopup="dialog">${icon("link", 17)}Manage connections</button></div>` : ""}
      <button data-remote="computers" aria-expanded="${choosing}" title="${live.length} of ${computers.length} connected">
        ${icon("desktop", 17)}Computers<span class="lights" role="img" aria-label="${live.length} of ${computers.length} connected">
        ${computers.map((host) => `<b class="${host.live ? "live" : host.error ? "failed" : ""}"></b>`).join("")}</span></button>`;
    rememberUnseen();
    return { html, top, active, closed: hidden, coverage, computers: shelf };
  }

  return {
    list, act, start, leave, fromSaved, manage: links.manage, connections,
    refreshTitles() {
      if (selected) panel.render(selected);
      links.refreshTitle();
    },
    lookAgain,
    get active() { return Boolean(selected) || links.active; },
  };
}
