import { reviewCopy } from "../prototype/handoff.mjs";
import { encodeHandoff } from "../src/handoff.mjs";
import { icon } from "../prototype/icons.mjs";
import { phonePairing } from "../src/phone-pairing.mjs";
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
function render(article, { title, messages, partial }, { reset, saved = false }) {
  const follow = reset || nearEnd(article);
  if (reset) article.innerHTML = '<h1 dir="auto"></h1><small hidden>Recent messages</small>';
  if (article.firstChild.textContent !== title) article.firstChild.textContent = title;
  article.children[1].hidden = !partial;
  const rows = article.children;
  let index = 2;
  for (const m of messages) {
    const row = rows[index++] ?? article.appendChild(document.createElement("div"));
    if (row.className !== m.role) {
      row.className = m.role;
      row.innerHTML = '<small></small><p dir="auto"></p>';
    }
    const author = m.author ?? (m.role === "user" ? "You" : "Syl");
    if (row.firstChild.textContent !== author) row.firstChild.textContent = author;
    const text = m.text || "…";
    if (row.lastChild.textContent !== text) row.lastChild.textContent = text;
  }
  if (!messages.length) {
    const empty = rows[index++] ?? article.appendChild(document.createElement("div"));
    empty.className = "empty";
    empty.textContent = saved ? "No saved messages yet." : "No messages yet.";
  }
  while (rows.length > index) article.lastChild.remove();
  if (follow) article.scrollTop = article.scrollHeight;
}

export function phoneReader(reader, source, trackDialog) {
  const pairing = __DEMO__ ? null : phonePairing(location.origin);
  const drafts = new Map();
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

  function open(machine, chat, title, identity) {
    const ref = { machineId: machine.id, chatId: chat.id };
    const id = key(machine.id, chat.id);
    const draft = drafts.get(id) ?? { text: "" };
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
    const project = find("#identity small").textContent;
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
    download.hidden = true;
    download.onclick = () => {
      if (!displayed || closed) return;
      const canShare = supportsSharing();
      const closedDialog = reviewCopy({
        title: displayed.title,
        history: displayed.messages,
        from: machine.label,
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
      render(article, view, { reset, saved: type === "saved" });
      if (reset && position[type] != null) article.scrollTop = position[type];
      pinTitle();
    }

    function delivery(retry) {
      if (connecting) return "Connecting to " + machine.label + "…";
      if (sending) return "Sending…";
      if (notice) return notice;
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
      send.disabled = sending || !draft.text.trim();
      send.setAttribute("aria-label", (retry ? "Retry on " : "Send to ") + machine.label);
      const symbol = retry ? "refresh" : "arrow";
      if (send.dataset.icon !== symbol) {
        send.innerHTML = icon(symbol, 21);
        send.dataset.icon = symbol;
      }
      field.readOnly = sending;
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
      if (draft.text) drafts.set(id, draft);
      else drafts.delete(id);
      notice = "";
      controls();
      size();
    };
    function delivered() {
      notice = "";
      draft.attempt = null;
      draft.text = field.value = "";
      drafts.delete(id);
      size();
    }

    function stop(message = "") {
      operation?.abort();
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
          display({ title, messages }, "saved");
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
          if (draft.attempt && view.messages.some((m) => confirms(m, draft.attempt))) {
            if (draft.text === draft.attempt.text) delivered();
            else draft.attempt = null;
          }
          refreshed = true;
          status = states[view.status] ?? "";
          display(view, "live");
          controls();
        },
      };
      try {
        const target = await source.target(ref.machineId, ref.chatId, signal);
        if (!target.connected) throw new Error(machine.label + " is offline. Reconnect it to reply.");
        const session = __DEMO__ ? null : await pairing.connect(target, signal);
        if (draft.attempt && session && draft.attempt.environment !== session.environmentId)
          throw new Error("The computer changed. Check the original chat before retrying.");
        const channel = __DEMO__
          ? await sampleConversation(ref, events, title, machine.label)
          : await openChat(session, ref, events);
        if (!onScreen(task)) return;
        live = channel;
        connecting = false;
        identity({ ...machine, connected: true });
        pinTitle();
        controls();
        size();
      } catch (error) {
        if (onScreen(task)) stop(signal.aborted ? "Connection timed out. Try again." : error.message);
      } finally {
        clearTimeout(timeout);
      }
    }

    async function submit() {
      if (!live || sending || !draft.text.trim() || closed) return;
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
      draft.attempt = attempt;
      notice = "";
      sending = true;
      controls();
      article.scrollTop = article.scrollHeight;
      try {
        await live.send(attempt);
        if (onScreen(task) && draft.attempt === attempt) delivered();
      } catch (error) {
        if (onScreen(task) && draft.attempt === attempt) {
          if (error instanceof MessageDeclined) draft.attempt = null;
          notice = error.message;
        }
      } finally {
        if (onScreen(task)) {
          sending = false;
          controls();
        }
      }
    }
    disconnect.onclick = () => stop("Disconnected. Showing the last live messages.");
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
    saved();
    size();
    return () => {
      window.removeEventListener("pagehide", pause);
      remember();
      closed = true;
      operation?.abort();
      document.querySelector("dialog.handoff[open]")?.close();
      download.onclick = null;
      field.value = "";
      article.onscroll = null;
      article.replaceChildren();
    };
  }
  return { open, hasDraft: (machine, chat) => drafts.has(key(machine, chat)) };
}
