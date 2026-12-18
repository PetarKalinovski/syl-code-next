import { machineSource } from "../src/phone-labels.mjs";
import { rememberLiveText, savedCoverage } from "../src/saved-search.mjs";
import { clearFiles, fileTray, readFiles, uploadProgress } from "../prototype/attachments.mjs";
import { fileNames, markdown, messageActions, toolDetails } from "../prototype/messages.mjs";
import { picked, UploadFailed } from "../src/attachments.mjs";
import { reviewCopy } from "../prototype/handoff.mjs";
import { encodeHandoff } from "../src/handoff.mjs";
import { icon } from "../prototype/icons.mjs";
import { replyRoute, sameDestination } from "../src/remote-catalog.mjs";
import { reviewCommand } from "./approval.mjs";
import { confirms, MessageDeclined, openChat } from "../src/live-chat.mjs";
import { sampleConversation } from "./sample.mjs";

function chatFile(text) {
  return new File([text], "Conversation.sylchat", { type: "application/octet-stream" });
}

function supportsSharing() {
  try {
    return Boolean(navigator.share && navigator.canShare?.({ files: [chatFile("test")] }));
  } catch {
    return false;
  }
}

async function shareCopy(copy) {
  try {
    await navigator.share({ files: [chatFile(encodeHandoff(copy))] });
    return true;
  } catch (error) {
    if (error.name === "AbortError") return false;
    throw new Error("Sharing is unavailable. Download the file instead.");
  }
}

function downloadCopy(copy) {
  const data = chatFile(encodeHandoff(copy));
  const link = document.createElement("a");
  link.download = data.name;
  link.href = URL.createObjectURL(data);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return true;
}

const key = (machine, chat) => JSON.stringify([machine, chat]);
const states = {
  preparing: "Preparing…",
  starting: "Starting…",
  running: "Working…",
  waiting: "Check the computer for a request.",
  queued: "Queued",
  failed: "The last run failed. Check the computer for details.",
  interrupted: "Stopped",
  cancelled: "Canceled",
};

function nearEnd(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

// Keep the rows the reader is looking at in place while a reply streams.
function render(article, { title, label = title, messages, partial, tools }, { reset, saved = false, root }) {
  const follow = reset || nearEnd(article);
  if (reset) article.innerHTML = '<h1 dir="auto"></h1><small hidden>Recent messages</small>';
  if (article.firstChild.textContent !== label) article.firstChild.textContent = label;
  article.children[1].hidden = !partial && !saved;
  if (saved) article.children[1].textContent = savedCoverage(messages);
  const rows = article.children;
  let index = 2;
  for (const m of messages) {
    const row = rows[index++] ?? article.appendChild(document.createElement("div"));
    if (row.className !== m.role) {
      row.className = m.role;
      row.innerHTML = '<small></small><div class="message-body"></div>';
      row.source = row.markup = null;
    }
    const author = m.author ?? (m.role === "user" ? "You" : "Syl");
    if (row.firstChild.textContent !== author) row.firstChild.textContent = author;
    const text = m.text || "…";
    const source = JSON.stringify([text, root, m.files]);
    if (row.source !== source) {
      row.lastChild.innerHTML = markdown(text, root) + fileNames(m.files);
      row.source = source;
    }
  }
  if (!messages.length) {
    const empty = rows[index++] ?? article.appendChild(document.createElement("div"));
    empty.className = "empty";
    empty.textContent = saved ? "No saved messages yet." : "No messages yet.";
  }
  if (tools?.length) {
    const group = rows[index++] ?? article.appendChild(document.createElement("div"));
    group.className = "tool-group";
    const markup = toolDetails(tools);
    if (group.markup !== markup) group.innerHTML = group.markup = markup;
  }
  while (rows.length > index) article.lastChild.remove();
  if (follow) article.scrollTop = article.scrollHeight;
}

export function phoneReader(reader, source, trackDialog, drafts, workspace) {
  const positions = new Map();
  const find = (selector) => reader.querySelector(selector);
  const article = find("article"),
    field = find("textarea"),
    connect = find("#connect"),
    send = find("#send"),
    mode = find("#mode"),
    disconnect = find("#disconnect"),
    download = find("#download"),
    note = find("#delivery");

  const review = find("#review-command"), settle = find("#settle-chat"),
    useUpdated = find("#update-chat"), edit = find("#edit-attempt");
  const routeInfo = document.querySelector("#route-info");
  const modes = { "approval-required": "Ask first", "auto-accept-edits": "Auto edits", auto: "Auto", "full-access": "Full access" };
  const policy = find("#policy");
  let active, closePreview;
  messageActions(article, {
    output: (id) => active?.output(id),
    read: (file, signal) => active?.file(file, signal),
    onPreview(close, signal) {
      closePreview = close;
      // Release the history entry on dismissal, before the queued native close event.
      const closed = new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          if (closePreview === close) closePreview = null;
          resolve();
        }, { once: true });
      });
      trackDialog("preview", closed, close);
    },
  });

  function open(machine, chat, title, identity, workspaceLink) {
    const ref = { machineId: machine.id, chatId: chat.id };
    const id = key(machine.id, chat.id);
    const draft = drafts.get(machine.id, chat.id) ?? { text: "" };
    const save = () => drafts.save(machine.id, chat.id, draft);
    let link, route, changing = false;
    const current = () => link && replyRoute(link.host.catalog, chat.id);
    active = {
      output: (id) => live?.output(id),
      file: (ref, signal) => live && workspace.file(link, route, ref, AbortSignal.any([operation.signal, signal])),
    };
    function blocked() {
      if (!link) return "";
      const active = current();
      if (!active) return "Chat unavailable. Reconnect to check the list.";
      if (active.closed) return "Closed. Reopen this chat to reply.";
      if (active.readOnly) return "Read only. This agent or permission level isn’t supported here.";
      if (!sameDestination(active, route) || !sameDestination(active, draft.destination)) {
        return "Chat changed. " + details(active) +
          (draft.attempt ? " Check delivery before editing." : "");
      }
      return "";
    }
    function details(destination) {
      return [machine.label, destination.worktreePath ?? destination.workspaceRoot,
        destination.instanceId, destination.model, destination.interactionMode,
        destination.runtimeMode ?? "Read only"].join(" · ");
    }
    let operation;
    let live;
    let loading = false,
      connecting = false,
      sending = false,
      closed = false;
    let notice = "",
      status = "",
      refreshed = false;
    const onScreen = (task) => !closed && operation === task;
    let project = find("#identity small").textContent;
    let identified = false;
    function identify(active) {
      const next = link ? !active ? "Project unavailable" :
        link.host.catalog.projects.find((p) => p.id === active.projectId)?.title ?? "No project" : project;
      if (identified && next === project) return;
      identified = true;
      project = next;
      identity({ ...machine, connected: true }, project);
      pinTitle();
    }
    function pinTitle() {
      const heading = article.querySelector("h1");
      const caption = find("#identity small");
      const text =
        heading && article.scrollTop > heading.offsetHeight + 16 ? heading.textContent : project;
      if (caption.textContent !== text) caption.textContent = text;
    }
    article.onscroll = pinTitle;

    const position = positions.get(id) ?? {};
    let showing, displayed;
    const tray = !__DEMO__ && fileTray({
      box: find("#compose"), phone: true, changed() { save(); controls(); }, retry: submit,
      state() {
        const address = current() ?? draft.destination;
        return {
          draft, allow: Boolean(live && link && !blocked()), busy: sending,
          locked: Boolean(sending || changing || draft.attempt),
          target: JSON.stringify([machine.id, draft.environment, chat.id, address?.projectId,
            address?.workspaceRoot, address?.worktreePath, address?.instanceId, address?.model,
            address?.runtimeMode, address?.interactionMode]),
          label: [machine.label, title,
            address?.projectId === link?.host.catalog.scratchId ? "No project" :
              address?.worktreePath ?? address?.workspaceRoot, address?.instanceId, address?.model],
        };
      },
    });
    download.hidden = true;
    download.onclick = () => {
      if (!displayed || closed) return;
      const canShare = supportsSharing();
      const closedDialog = reviewCopy({
        title: displayed.title,
        history: displayed.messages,
        from: machineSource(machine),
        to: "Chat file",
        saved: showing === "saved",
        save: "Download",
        share: canShare ? shareCopy : undefined,
        commit: downloadCopy,
      });
      trackDialog("download", closedDialog);
    };
    function remember() {
      if (!showing) return;
      position[showing] = nearEnd(article) ? null : article.scrollTop;
      positions.set(id, position);
    }
    function display(view, type) {
      const reset = type !== showing;
      if (reset) remember();
      showing = type;
      displayed = view;
      download.hidden = !view.messages.length;
      const root = route && route.projectId !== link.host.catalog.scratchId &&
        (route.worktreePath ?? route.workspaceRoot);
      render(article, view, { reset, saved: type === "saved", root });
      if (reset && position[type] != null) article.scrollTop = position[type];
      pinTitle();
    }

    function delivery(retry) {
      if (connecting) return "Connecting to " + machine.label + "…";
      if (sending) return "Sending…";
      if (live && link && blocked() && !current()?.closed) return blocked();
      if (notice) return notice;
      if (live && link) {
        if (blocked()) return blocked();
        if (current().pending) return current().pending.kind === "command"
          ? "A command needs review." : "Check " + machine.label + " for this request.";
      }
      if (retry)
        return live
          ? "Delivery unconfirmed. Check the chat before retrying."
          : "Delivery unconfirmed. Reconnect to check.";
      if (live) return status || (__DEMO__ ? "Preview · Replies are simulated" : "");
      return !machine.connected ? "Offline · You can still draft a reply." : "";
    }
    function controls() {
      const retry = draft.attempt?.text === draft.text;
      mode.hidden = Boolean(live);
      mode.textContent = __DEMO__ ? "Preview" : refreshed ? "Paused" : "Saved";
      disconnect.hidden = !live;
      connect.hidden = Boolean(live);
      connect.disabled = loading;
      connect.textContent = connecting ? "Cancel" : refreshed ? "Reconnect" : "Connect";
      send.hidden = !live;
      const active = current();
      if (closePreview && (active?.closed || !sameDestination(route, active))) closePreview();
      if (live) identify(active);
      send.disabled = Boolean(tray && tray.render()) || sending || changing || !draft.text.trim() || Boolean(blocked());
      policy.hidden = !active || !live;
      policy.textContent = active ?
        (active.readOnly ? "Read only" : modes[active.runtimeMode]) + " · " + active.model : "";
      routeInfo.hidden = !active;
      routeInfo.textContent = active ? details(active) : "";
      settle.hidden = !active || !live;
      settle.textContent = active?.closed ? "Reopen" : "Close chat";
      settle.disabled = review.disabled = changing || sending;
      review.hidden = !live || active?.pending?.kind !== "command" || Boolean(blocked());
      useUpdated.hidden = !live || !active || active.readOnly || active.closed || draft.attempt || draft.files ||
        (sameDestination(route, active) && sameDestination(draft.destination, active));
      edit.hidden = !draft.attempt || sending;
      send.setAttribute("aria-label", (retry ? "Retry on " : "Send to ") + machine.label);
      const symbol = retry ? "refresh" : "arrow";
      if (send.dataset.icon !== symbol) {
        send.innerHTML = icon(symbol, 21);
        send.dataset.icon = symbol;
      }
      field.readOnly = sending || Boolean(draft.attempt);
      const info = delivery(retry);
      if (note.textContent !== info) note.textContent = info;
      note.hidden = !note.textContent;
    }

    function size() {
      const follow = nearEnd(article);
      field.rows = 1;
      if (field.value) field.rows = Math.min(4, Math.max(1, Math.ceil((field.scrollHeight - 20) / 22)));
      if (follow) article.scrollTop = article.scrollHeight;
    }

    field.value = draft.text;
    field.placeholder = machine.label.length <= 10 ? "Message " + machine.label : "Message…";
    field.setAttribute("aria-label", "Message " + machine.label);
    field.oninput = () => {
      draft.text = field.value;
      save();
      notice = "";
      controls();
      size();
    };
    function delivered() {
      notice = "";
      draft.attempt = null;
      clearFiles(draft);
      draft.text = field.value = "";
      save();
      size();
    }

    function detach() {
      closePreview?.();
      if (link) link.updateReader = link.lost = null;
      link = route = null;
      changing = false;
      operation?.abort();
    }

    function stop(message = "") {
      detach();
      operation = null;
      live = null;
      sending = connecting = loading = false;
      notice = message;
      controls();
    }

    async function saved() {
      stop();
      refreshed = false;
      const task = (operation = new AbortController());
      const timeout = setTimeout(() => task.abort(), 20000);
      loading = true;
      controls();
      article.innerHTML = '<div class="empty" role="status">Loading messages…</div>';
      try {
        const messages = await source.read(ref.machineId, ref.chatId, task.signal);
        if (onScreen(task)) {
          display({ title, label: chat.label, messages }, "saved");
        }
      } catch (error) {
        if (!onScreen(task)) return;
        article.innerHTML = '<div class="empty"><p role="status"></p><button>Retry</button></div>';
        find("article p").textContent = task.signal.aborted ? "Loading took too long." : error.message;
        find("article button").onclick = saved;
      } finally {
        clearTimeout(timeout);
        if (onScreen(task)) {
          loading = false;
          controls();
        }
      }
    }

    async function join() {
      if (connecting) {
        stop();
        return;
      }
      if (live || loading || closed) return;
      stop();
      const task = (operation = new AbortController());
      const timeout = setTimeout(() => task.abort(), 90000);
      connecting = true;
      controls();
      const { signal } = task;
      const events = {
        signal,
        onClose: (error) => {
          if (onScreen(task)) stop(draft.attempt ? "" : error.message);
        },
        onChange: (view) => {
          if (!onScreen(task)) return;
          // After a reload we have no file metadata to compare with the host receipt.
          if (draft.attempt && !draft.missingFiles && view.messages.some((m) => confirms(m, draft.attempt))) {
            if (draft.text === draft.attempt.text) delivered();
            else { draft.attempt = null; save(); }
          }
          refreshed = true;
          status = states[view.status] ?? "";
          if (link?.recentText) rememberLiveText(link.recentText, chat.id, view.messages);
          display(view, "live");
          controls();
        },
      };
      try {
        if (!__DEMO__) {
          const available = workspaceLink && !workspaceLink.signal.aborted ? workspaceLink :
            await workspace.connect(machine, workspaceLink ? undefined : chat.id, signal, events.onClose);
          if (!onScreen(task)) return;
          link = available;
          link.lost = (error) => events.onClose(error ?? new Error("Disconnected. Reconnect to check the chat."));
          link.updateReader = controls;
          if (link !== workspaceLink) link.changed = controls;
          route = link.host.route(chat.id);
          const environment = link.session.environmentId;
          if ((draft.environment && draft.environment !== environment) ||
              (workspaceLink && workspaceLink.session.environmentId !== environment))
            throw new Error("The computer changed. Check the original chat before retrying.");
          if (!draft.destination || (!draft.text && !draft.files)) {
            draft.environment = environment;
            draft.destination = route;
            if (draft.text) save();
          }
        }
        const channel = __DEMO__
          ? await sampleConversation(ref, events, title, machine.label)
          : await openChat(link.session, { ...ref, route }, events);
        if (!onScreen(task)) return;
        live = channel;
        connecting = false;
        controls();
        pinTitle();
        size();
      } catch (error) {
        if (onScreen(task)) stop(signal.aborted ? "Connection timed out. Try again." : error.message);
      } finally {
        clearTimeout(timeout);
      }
    }

    async function submit() {
      if (!live || sending || changing || !draft.text.trim() || closed || blocked() || (tray && tray.render())) return;
      if (new TextEncoder().encode(draft.text).length > 128 * 1024) {
        notice = "Shorten your message to 128 KiB or less.";
        controls();
        return;
      }
      const task = operation;
      const attempt =
        draft.attempt?.text === draft.text
          ? draft.attempt
          : { id: crypto.randomUUID(), text: draft.text, environment: live.environmentId };
      notice = "";
      delete draft.fileError;
      let storageFailed = false;
      sending = true;
      controls();
      article.scrollTop = article.scrollHeight;
      try {
        if (draft.files) attempt.files = draft.files.map(picked);
        const files = draft.files && await readFiles(draft, () => { if (onScreen(task)) controls(); });
        const current = () => onScreen(task) && !blocked() && draft.text === attempt.text;
        if (!current()) return;
        const dispatch = (attachments) => {
          if (!current()) return;
          const previous = draft.attempt;
          draft.attempt = attempt;
          if (!save()) {
            draft.attempt = previous;
            storageFailed = true;
            throw new Error("Couldn’t save retry details. Check Drafts before sending.");
          }
          return live.send(attempt, attachments);
        };
        if (link) {
          await link.host.replyFiles(files, route, {
            signal: task.signal, current,
            progress(done, total) {
              if (onScreen(task)) { uploadProgress(draft, done, total); controls(); }
            },
          }, dispatch);
        } else await dispatch();
        if (onScreen(task) && draft.attempt === attempt) delivered();
      } catch (error) {
        if (onScreen(task) && storageFailed) notice = error.message;
        else if (onScreen(task) && draft.attempt === attempt) {
          if (error instanceof MessageDeclined) { draft.attempt = null; save(); }
          notice = error.message;
        } else if (onScreen(task) && draft.files) {
          draft.fileError = error instanceof UploadFailed ? error.message : "Check the files and destination before retrying.";
        } else if (onScreen(task) && draft.text) {
          notice = "Couldn’t verify the chat. Reconnect before sending.";
        }
      } finally {
        if (onScreen(task)) {
          sending = false;
          controls();
        }
      }
    }
    disconnect.onclick = () => {
      stop("Disconnected. Showing the last live messages.");
      if (workspaceLink) workspace.disconnect();
    };
    edit.onclick = () => {
      if (sending) return;
      draft.attempt = null;
      save();
      notice = "Sending again will start a new message.";
      controls();
    };
    useUpdated.onclick = () => {
      if (draft.attempt || !current() || sending || changing || draft.files) return;
      draft.destination = current();
      save();
      stop();
      join();
    };
    settle.onclick = async () => {
      if (!live || !current() || sending || changing) return;
      const task = operation;
      changing = true;
      notice = "";
      controls();
      try {
        await link.host.setClosed(chat.id, !current().closed);
      } catch {
        if (onScreen(task)) notice = "Couldn’t confirm this change. Check for running work and reconnect.";
      } finally {
        if (onScreen(task)) {
          changing = false;
          controls();
        }
      }
    };
    review.onclick = () => {
      if (!live || sending || changing || blocked() || !current()?.pending) return;
      const task = operation;
      reviewCommand(link, current(), task.signal, trackDialog, (message) => {
        if (onScreen(task)) { notice = message; controls(); }
      });
    };
    connect.onclick = join;
    send.onclick = submit;
    field.onkeydown = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    };
    const pause = () => {
      if (live || connecting) stop();
    };
    window.addEventListener("pagehide", pause);
    if (workspaceLink) {
      article.innerHTML = '<div class="empty">Opening live chat…</div>';
      join();
    } else saved();
    size();
    return () => {
      window.removeEventListener("pagehide", pause);
      remember();
      closed = true;
      active = null;
      if (tray) tray.dispose();
      detach();
      document.querySelector("dialog.handoff[open]")?.close();
      download.onclick = null;
      field.value = "";
      article.onscroll = null;
      article.replaceChildren();
    };
  }
  return { open, hasDraft: (machine, chat) => Boolean(drafts.get(machine, chat)) };
}
