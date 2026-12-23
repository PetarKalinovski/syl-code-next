import { fileNames, markdown, messageActions, toolDetails } from "../prototype/messages.mjs";
import { fileTray } from "../prototype/attachments.mjs";
import { frameTime } from "../src/attachments.mjs";
import { mediaButtons, mediaViewer, readOnlyFeedback } from "./media-viewer.mjs";
import { displayName } from "../prototype/sidebar.mjs";
import { escape, icon } from "../prototype/icons.mjs";
import { replyRoute, sameDestination } from "../src/remote-catalog.mjs";

const mode = {
  "approval-required": "Ask first", "auto-accept-edits": "Auto edits",
  auto: "Auto", "full-access": "Full access",
};
const accessLabel = (access, interaction) =>
  (interaction === "plan" ? "Plan · " : "") + (mode[access] ?? "Read only");
const action = (name, label) => `<button data-remote="${name}">${label}</button>`;

export function projectName(catalog, projectId) {
  if (projectId === null) return "No project";
  return catalog.projects.find((p) => p.id === projectId)?.title ?? "Unavailable project";
}

export function choices(catalog, draft) {
  const id = draft.projectId ?? catalog.scratchId;
  return catalog.models.filter((m) => !m.disabledProjects.includes(id));
}

function changedWorkspace(draft, list) {
  return draft.scratchRoot !== list.scratchRoot || (draft.scratchId && draft.scratchId !== list.scratchId);
}

export function route(target) {
  const { host, ref, draft, original } = target;
  const current = host.live && ref.connectionId === host.connectionId && ref.environmentId === host.environmentId;
  const list = current ? host.catalog : target.catalog;
  const chat = list.chats.find((row) => row.id === ref.chatId);
  const fresh = ref.chatId === null;
  const projectId = fresh ? draft.projectId : (chat ?? original).projectId;
  const destination = fresh ? null : replyRoute(list, ref.chatId);
  const models = fresh ? choices(list, draft) : [];
  const selected = models.findIndex((m) => m.model === draft.model && m.instanceId === draft.instanceId);
  const project = list.projects.find((p) => p.id === projectId);
  let block = "";
  if (!current) {
    block = host.connecting ? "Connecting…" : host.live
      ? "The computer changed. Select a chat from the new list."
      : escape(host.error || "You disconnected.") + " Your draft stays here. " + action("connect", "Reconnect");
  } else if (fresh) {
    if (projectId !== null && (!project || project.workspaceRoot !== draft.workspaceRoot))
      block = "This project changed. Choose a project again.";
    else if (projectId === null && !list.scratchRoot)
      block = "Choose a project. This computer can’t start a chat without one.";
    else if (projectId === null && changedWorkspace(draft, list))
      block = "The workspace changed. Choose No project again.";
    else if (selected < 0)
      block = models.length ? "Choose an available model." : "No available Codex or Claude models for this project.";
  } else if (!destination) {
    block = "This chat is no longer available.";
  } else if (chat.closed) {
    block = "Closed. " + action("reopen", "Reopen chat");
  } else if (chat.readOnly) {
    block = "Read only. This chat’s agent or permissions aren’t supported here.";
  } else if (!sameDestination(draft.destination, destination)) {
    const details = [host.label, destination.worktreePath ?? destination.workspaceRoot,
      chat.instanceId, chat.model, accessLabel(chat.runtimeMode, chat.interactionMode)].join(" · ");
    block = "This chat changed. " + escape(details) + " " + (draft.attempt
      ? "Check delivery before editing." : draft.files ? "Remove attachments to use the updated chat." : action("accept", "Use updated chat"));
  } else if (target.error) {
    block = escape(target.error) + " " + action("reload", "Try again");
  } else if (!target.reader) block = "Connecting…";
  else if (!sameDestination(target.reader, destination))
    block = "This chat changed. " + action("reload", "Reload chat");
  return { list, chat, fresh, projectId, models, selected, current, block, destination };
}

function picker(name, label, symbol, title, options, disabled) {
  return `<label class="remote-picker">${icon(symbol, 17)}<span class="clip">${escape(title)}</span>
    ${icon("down", 14)}<select name="${name}" aria-label="${label}" ${disabled ? "disabled" : ""}>${options}</select>
  </label>`;
}

function newChat({ list, projectId }, draft, locked, label) {
  const changed = projectId === null
    ? changedWorkspace(draft, list)
    : !list.projects.some((p) => p.id === projectId && p.workspaceRoot === draft.workspaceRoot);
  const project = changed ? "Choose project" : projectName(list, projectId);
  const options = (changed ? '<option disabled selected>Choose project</option>' : "") +
    '<option value="">No project</option>' +
    list.projects.map((p) => `<option value="${escape(p.id)}" ${!changed && p.id === projectId ? "selected" : ""}>
      ${escape(p.title)} · ${escape(p.workspaceRoot)}</option>`).join("");
  return `<div class="backdrop" aria-hidden="true"></div><div class="empty"><i>What’s on your mind?</i>
    <div class="choose">${picker("project", "Remote project", "folder", project, options, locked)}</div>
    <small>${escape(draft.workspaceRoot || "A new workspace")} on ${label} · Created on send</small>
    <div class="home-chats"></div></div>`;
}

function transcript(view, label, unavailable, root) {
  if (!view) return `<div class="empty"><small>${unavailable ? "Chat unavailable" : "Opening on " + label + "…"}</small></div>`;
  const rows = view.messages.map((message) => {
    const { role, text, author, files, media } = message;
    const other = files?.filter((f) => !media?.some((item) => item.id && item.name === f.name && item.sizeBytes === f.sizeBytes));
    const previews = fileNames(other) + mediaButtons(message);
    if (role === "user" && author !== "Agent") return `<div class="sent">${markdown(text, root)}${previews}</div>`;
    return `<div class="response"><div class="byline"><i>${author === "Agent" ? "Agent" : "Syl"}</i>
      <small>${label}</small></div>${markdown(text, root)}${previews}</div>`;
  });
  const status = unavailable ? "Showing the last messages received from " + label : {
    preparing: "Preparing…", starting: "Starting…", queued: "Queued",
    running: "Working…", waiting: "Waiting for input on " + label, failed: "Reply failed" }[view.status];
  return `<article class="column">
    ${view.partial ? '<small class="recent">Most recent messages</small>' : ""}
    ${rows.join("") || "<small>No messages yet</small>"}${toolDetails(view.tools)}
    ${status ? `<small role="status">${escape(status)}</small>` : ""}</article>`;
}

function previewRoot(target, state) {
  if (state.current && !target.error && state.projectId && !state.chat?.closed &&
      sameDestination(target.reader, state.destination))
    return state.destination.worktreePath ?? state.destination.workspaceRoot;
  return null;
}

// Chat IDs can repeat across machines and a reconnect replaces the watch.
export function feedbackAttachment(event, current, stage) {
  const origin = current();
  return ({ file, notes, seconds, omit, addBounds }) => {
    const sameChat = !event.signal?.aborted && origin && current() === origin &&
      ["machineId", "environmentId", "connectionId", "chatId", "watchId"].every((k) =>
        origin.ref[k] === event.ref[k]) && origin.view?.messages.some((m) => m.id === event.messageId);
    const state = sameChat && route(origin);
    if (state?.current && state.chat?.closed)
      return { ok: false, error: "Reopen this chat to add feedback. Canceling discards these notes but keeps your draft." };
    if (state?.current && state.chat?.readOnly)
      return { ok: false, error: readOnlyFeedback };
    if (!state || state.block)
      return { ok: false, error: "The chat changed. Open this preview again in its original chat." };
    if (!(file instanceof File) || !["image/png", "image/jpeg"].includes(file.type) ||
        typeof notes !== "string" || (seconds != null && (!Number.isFinite(seconds) || seconds < 0)))
      return { ok: false, error: "Check the image, timestamp and notes." };
    const feedback = "Feedback on " + event.media.name + (seconds == null ? "" : " at " + frameTime(seconds)) +
      (notes.trim() ? "\n" + notes : "");
    const { text } = origin.draft;
    return stage(file, text + (text ? "\n\n" : "") + feedback, omit, addBounds);
  };
}

export function remotePanel(app, { change, edit, send, api, reconnect, annotate, changed, viewportChanged, home }) {
  let shown, dismissPreview;
  function closePreview() {
    dismissPreview?.();
  }

  function stage(file, next, omit, addBounds) {
    if (next.length > input.maxLength) return { ok: false, error: "Shorten the notes or existing draft first." };
    const result = tray.stage([file], { omit });
    if (result.ok) {
      edit(next);
      changed();
      const files = find(".file-tray");
      files.scrollTop = files.scrollHeight;
      input.scrollTop = input.scrollHeight;
      lastAdd = addBounds && { bounds: addBounds, until: performance.now() + 500 };
    }
    return result;
  }

  const viewer = mediaViewer({ api, reconnect, annotate: annotate && ((event) =>
    annotate({ ...event, attach: feedbackAttachment(event, () => main.isConnected && shown, stage) })) });
  const main = document.createElement("main");
  main.id = "remote-chat";
  main.innerHTML = `<header></header>
    <section id="remote-feed" aria-label="Live messages" tabindex="0"></section>
    <div id="remote-bottom"><div class="column">
      <div class="notice" role="status"></div>
      <div class="composer">
        <textarea rows="1" maxlength="100000" aria-label="Remote message"></textarea>
        <div class="controls"><div class="routing"></div>
          <button class="send" data-remote="send" aria-label="Send">${icon("arrow", 21)}</button>
        </div>
      </div>
    </div></div>`;
  const find = (selector) => main.querySelector(selector);
  const input = find("textarea");
  const submit = find(".send");
  let lastAdd, repeatPress;
  // Send can appear under Add to draft. Check the press while the old
  // position is still relevant, even if the user releases much later.
  submit.addEventListener("pointerdown", (event) => {
    const bounds = lastAdd?.bounds;
    repeatPress = bounds && event.timeStamp <= lastAdd.until &&
      event.clientX >= bounds.left && event.clientX <= bounds.right &&
      event.clientY >= bounds.top && event.clientY <= bounds.bottom;
  });
  submit.addEventListener("click", (event) => {
    if (event.detail > 1 || (event.detail === 1 && repeatPress)) event.stopPropagation();
    repeatPress = false;
  });
  const feed = find("#remote-feed");
  feed.addEventListener("click", (event) => {
    const button = event.target.closest("[data-media-message]");
    if (button) viewer.open(button.dataset.mediaMessage, Number(button.dataset.mediaIndex));
  });
  const tray = fileTray({
    box: find(".composer"), changed, retry: () => send(),
    state() {
      const { host, ref, draft } = shown;
      const { fresh, chat, destination, projectId, block } = route(shown);
      const address = fresh ? draft : destination ?? draft.destination;
      const root = projectId === null ? "No project" : address?.worktreePath ?? address?.workspaceRoot;
      return {
        draft, locked: Boolean(draft.pending || draft.attempt), busy: draft.pending, allow: !block,
        target: JSON.stringify([ref.machineId, ref.environmentId, ref.chatId,
          address?.projectId, address?.workspaceRoot, address?.scratchRoot, address?.worktreePath,
          address?.instanceId, address?.model, address?.runtimeMode, address?.interactionMode]),
        label: [host.label, chat?.title ?? "New chat", root, address?.instanceId, address?.model],
      };
    },
  });
  messageActions(feed, {
    output: (id) => api.tool(shown.ref, id),
    onPreview(close, signal) {
      closePreview();
      dismissPreview = close;
      signal.addEventListener("abort", () => {
        if (dismissPreview === close) dismissPreview = null;
      }, { once: true });
    },
    read: async (file) => {
      const target = shown;
      if (!target || !previewRoot(target, route(target))) return { error: "Open this file in its original project." };
      const result = await api.file(target.ref, file);
      if (target !== shown || !previewRoot(target, route(target)))
        return { error: "The chat changed. Open this file again." };
      return result;
    },
  });
  const replies = feed.getElementsByClassName("markdown");
  let previous, lastView, wasUnavailable, lastRoot;
  let renderedTop, feedWidth, feedHeight;
  let enabled = false;

  const update = (el, html) => {
    if (el.markup === html) return;
    el.markup = html;
    el.innerHTML = html;
  };

  function resize() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    submit.disabled = !enabled || !input.value.trim();
  }

  main.addEventListener("change", ({ target }) => {
    if (target.matches("select")) change(target.name, target.value);
  });
  input.addEventListener("input", () => { edit(input.value); resize(); });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat && !submit.disabled) send();
  });

  function followsLatest(target) {
    return previous !== target || feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 64;
  }

  // Each transcript message has one Markdown block, even when blank. A tall
  // streaming reply can extend above the feed while its newest line is still in view.
  function inView(index) {
    const reply = replies[index];
    const row = reply?.getBoundingClientRect();
    const clip = feed.getBoundingClientRect();
    if (!row?.height || !clip.height || row.bottom > clip.bottom + 1) return false;
    if (row.height <= clip.height) return row.top >= clip.top - 1;
    return row.bottom - clip.top >= parseFloat(getComputedStyle(reply).lineHeight);
  }

  feed.addEventListener("scroll", () => {
    if (renderedTop === feed.scrollTop) return;
    renderedTop = feed.scrollTop;
    viewportChanged();
  });

  function measureFeed() {
    const { clientWidth, clientHeight } = feed;
    const changed = feedWidth !== clientWidth || feedHeight !== clientHeight;
    feedWidth = clientWidth;
    feedHeight = clientHeight;
    return changed;
  }

  new ResizeObserver(() => {
    if (previous && measureFeed()) viewportChanged();
  }).observe(feed);

  function render(target) {
    shown = target;
    if (!main.isConnected) {
      main.inert = false;
      app.append(main);
    }
    const { draft, host, view, original } = target;
    const { label } = host;
    const state = route(target);
    const { list, chat, fresh, projectId, models, selected, current, block } = state;
    const locked = Boolean(draft.pending || draft.attempt);
    const fixed = locked || Boolean(draft.files?.length);
    const jump = followsLatest(target);
    const title = displayName(target.state, fresh ? "New chat" : chat?.title ?? original.title, fresh);
    const folder = fresh ? draft.workspaceRoot : state.destination?.worktreePath ?? state.destination?.workspaceRoot;
    update(find("header"), `
      <button class="square" data-action="show" aria-label="Show chats">${icon("panel", 20)}</button>
      <div class="identity">
        <span class="project-link clip" title="${escape(folder ?? "")}">${escape(projectName(list, projectId))}</span>
        <h1 class="clip"></h1>
        <div class="location"><button class="host" data-remote="machines" title="Show computers">
          <b class="dot ${current ? "" : "off"}"></b>${label}${icon("down", 14)}</button></div>
      </div>
      ${current && chat && !target.error && view?.messages.length ? `<button class="square" data-remote="copy"
        title="Continue here in a separate chat" aria-label="Continue here in a separate chat">${icon("copy", 17)}</button>` : ""}
      <button class="square" data-action="computer" aria-haspopup="dialog" aria-label="Open Pi screen" title="Open Pi screen">${icon("desktop", 19)}</button>
      <button class="square" data-action="new" aria-label="New chat on ${label}" ${!current ? "disabled" : ""}>
        ${icon("write", 19)}</button>`);
    const heading = find("h1");
    if (heading.textContent !== title) heading.textContent = title;
    const unavailable = !current || Boolean(target.error);
    viewer.update(target, !unavailable && !fresh && sameDestination(target.reader, state.destination));
    const root = previewRoot(target, state);
    if (previous !== target || !root || lastRoot !== root) closePreview();
    if (fresh || previous !== target || lastView !== view || wasUnavailable !== unavailable || lastRoot !== root)
      update(feed, fresh ? newChat(state, draft, fixed || !current, label) : transcript(view, label, unavailable, root));
    if (fresh) home();
    const agent = chat ?? original;
    const access = fresh ? "approval-required" : agent.runtimeMode;
    const labelForModel = !fresh && list.models.find((m) =>
      m.instanceId === agent.instanceId && m.model === agent.model)?.label;
    const model = fresh ? picker("model", "Remote model", "model", models[selected]?.label ?? "Choose model",
      (selected < 0 ? '<option value="" disabled selected>Choose model</option>' : "") +
      models.map((m, i) => `<option value="${i}" ${i === selected ? "selected" : ""}>${escape(m.label)}</option>`).join(""),
      !models.length || fixed || !current)
      : `<span class="clip" title="${escape(agent.instanceId)}">${escape(labelForModel || agent.model)}</span>`;
    update(find(".routing"), `${model}<small class="access" data-mode="${access}">
      ${icon("shield", 15)}${accessLabel(access, agent?.interactionMode)}</small>`);
    let notice = block || escape(draft.error || "");
    if (draft.pending) notice = "Sending to " + label + "…";
    else if (draft.attempt) {
      if (!block) notice += " " + action("retry", "Retry same message");
      notice += " " + action("edit", "Edit draft");
    }
    update(find(".notice"), notice);
    input.readOnly = locked;
    input.placeholder = "Message on " + label + "…";
    submit.title = "Send to " + label;
    if (input.value !== draft.text) input.value = draft.text;
    enabled = !tray.render() && !locked && !block;
    resize();
    if (jump) {
      feed.scrollTop = feed.scrollHeight;
      renderedTop = feed.scrollTop;
    }
    // The first resize notification can arrive after a covering dialog closes.
    // The delivery itself already checks visibility at this size.
    if (previous !== target || lastView !== view) measureFeed();
    if (previous !== target) {
      if (matchMedia("(max-width: 680px)").matches) find('[data-action="show"]').focus({ preventScroll: true });
      else input.focus();
    }
    lastView = view;
    lastRoot = root;
    wasUnavailable = unavailable;
    previous = target;
  }

  return {
    render, inView, blocked: tray.render, closePreview, revokeMedia: viewer.revoke,
    remove() { closePreview(); viewer.remove(); main.remove(); previous = shown = null; },
  };
}
