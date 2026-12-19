import { markdown, messageActions } from "../prototype/messages.mjs";
import { icon } from "../prototype/icons.mjs";

const feedback = {
  sent: "", declined: "Declined on the host. Your message is still here.",
  stopped: "Stopped. Check the project for edits before trying again.",
  failed: "Reply failed. Check the host before trying again.",
  unknown: "Couldn’t confirm delivery. Check the chat before sending again.",
};
const stale = "The chat changed. Check the latest messages before sending.";
const offline = () => ({ error: "offline" });

// The phone and the second desktop share delivery, recovery and rendering.
export function sharedChat(root, client, { desktop, disconnect, changed, copyHere, onView }) {
  let view = client.view;
  const expires = Number.isSafeInteger(view.expiresAt) ? view.expiresAt : null;
  const until = expires ? "Linked until " + new Date(expires).toLocaleTimeString([], {
    hour: "numeric", minute: "2-digit",
  }) : "";
  let connection = "online";
  let pending;
  let sending = false;
  let note = "";
  let confirming = false;
  let disposed = false;
  let lastBadge;
  let reader = 0;
  let expiryTimer;
  root.className = "linked-chat";
  root.innerHTML = `
    <header>
      ${desktop ? '<button class="square" data-action="show" aria-label="Show chats">' + icon("panel", 19) + '</button>' : ""}
      <div class="link-identity">
        <div>${icon("desktop", 15)}<strong></strong><span>/</span><span class="link-project"></span></div>
        <h1></h1>
      </div>
      ${copyHere ? `<button class="square" data-copy-here title="Continue here in a separate chat"
        aria-label="Continue here in a separate chat">${icon("copy", 17)}</button>` : ""}
      <button data-disconnect>Disconnect</button>
    </header>
    <div class="link-scroll" tabindex="0" aria-label="Messages"><div class="link-history"></div></div>
    <div class="link-bottom">
      <div class="link-info" role="status"><span></span>
        <button data-reconnect hidden>Reconnect</button><button data-retry hidden>Retry</button>
        <button data-cancel hidden>Cancel</button><button data-leave hidden>Disconnect</button>
      </div>
      <div class="link-box">
        <textarea aria-label="Reply to this chat" rows="2" placeholder="Write a reply…"></textarea>
        <div class="link-tools"><span></span><small>${icon("shield", 15)}<span></span></small>
          <button data-submit aria-label="Send reply">${icon("arrow", 20)}</button>
        </div>
      </div>
    </div>`;
  const get = (selector) => root.querySelector(selector);
  const input = get("textarea");
  const send = get("[data-submit]");
  const scroll = get(".link-scroll");
  const history = get(".link-history");
  messageActions(history);
  for (const type of ["paste", "drop", "dragover"]) root.addEventListener(type, (event) => {
    const transfer = event.clipboardData ?? event.dataTransfer;
    if (!transfer?.types.includes("Files")) return;
    event.preventDefault();
    if (type === "dragover") return;
    note = "This link accepts text only. Attach files on the host.";
    render();
  });
  const reconnect = get("[data-reconnect]");
  const retry = get("[data-retry]");
  get(".link-identity strong").textContent = client.label;
  get(".link-project").textContent = view.project;
  get(".link-tools > span").textContent = view.agent;
  // An older host sends true and approves each edit itself.
  get("small span").textContent = { auto: "Auto", full: "Full access" }[view.editable] ??
    (view.editable ? "Host approves edits" : "Read only");

  let follow = true;
  scroll.onscroll = () => { follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60; };
  const resize = new ResizeObserver(() => {
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  });
  resize.observe(scroll);

  function draw() {
    get("h1").textContent = view.title;
    const fragment = new DocumentFragment();
    function line(tag, text, name) {
      const element = document.createElement(tag);
      element.textContent = text;
      element.className = name;
      fragment.append(element);
    }
    if (view.earlier) line("small", "Earlier messages are on " + client.label, "link-earlier");
    for (const { role, text } of view.messages) {
      if (role === "assistant") line("i", "Syl", "link-author");
      const body = document.createElement("div");
      body.className = "link-" + role;
      body.innerHTML = markdown(text);
      fragment.append(body);
    }
    history.replaceChildren(fragment);
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }

  function render() {
    if (connection === "ended") clearTimeout(expiryTimer);
    const online = connection === "online";
    const accepted = pending && pending.id === view.receipt?.id;
    const uncertain = pending && !accepted && !sending;
    root.dataset.connection = connection;
    get("[data-disconnect]").textContent = connection === "ended" ? "Close" : "Disconnect";
    if (copyHere) get("[data-copy-here]").hidden = !online || !view.messages.length;
    input.readOnly = Boolean(pending) || connection === "ended";
    send.disabled = !online || sending || Boolean(pending) || view.busy || !input.value.trim() || confirming;
    reconnect.hidden = confirming || connection !== "offline";
    retry.hidden = confirming || !online || !uncertain || view.busy;
    get("[data-cancel]").hidden = get("[data-leave]").hidden = !confirming;
    get(".link-info span").textContent =
      confirming ? "Disconnect and discard this draft? Work already started may continue." :
      connection === "ended" ? (expires && Date.now() >= expires
        ? "Access expired. Ask for a new link." : "Sharing ended. Ask for a new link.") :
      connection === "offline" ? "Connection lost. Check Tailscale or ask for a new link." :
      connection === "reconnecting" ? "Checking the chat…" :
      accepted && view.receipt.status === "approval" ? "Waiting for approval on " + client.label + "…" :
      accepted ? "Waiting for a reply from " + client.label + "…" :
      sending ? "Sending…" :
      uncertain ? "Delivery unconfirmed. Retry checks the same message." :
      note || (view.busy ? client.label + " is busy. You can draft a reply." : until);
    const badge = !online ? connection === "ended" ? "Ended" : "Offline" :
      pending ? "Sending" : input.value ? "Draft" : view.busy ? "Busy" : "";
    if (lastBadge !== badge) {
      lastBadge = badge;
      changed?.(badge, online);
    }
  }

  function ended() {
    if (disposed || connection === "ended") return true;
    if (!expires || Date.now() < expires) return false;
    connection = "ended";
    render();
    return true;
  }

  function scheduleExpiry() {
    if (!expires || ended()) return;
    expiryTimer = setTimeout(scheduleExpiry, Math.min(expires - Date.now(), 8 * 3600_000));
  }

  function receive(result) {
    if (ended()) return;
    if (result.error === "offline" || result.error === "ended") {
      connection = result.error;
    } else if (result.view && result.view.revision >= view.revision) {
      const previous = view;
      view = result.view;
      const messagesChanged = view.messages.length !== previous.messages.length || view.messages.some((m, i) =>
        m.text !== previous.messages[i].text || m.role !== previous.messages[i].role);
      if (messagesChanged || view.title !== previous.title) draw();
      if (messagesChanged || view.title !== previous.title || view.busy !== previous.busy ||
          view.receipt?.status !== previous.receipt?.status)
        onView?.(view, messagesChanged, follow);
      if (pending && pending.id === view.receipt?.id) {
        const { status } = view.receipt;
        if (status !== "working" && status !== "approval") {
          pending = null;
          note = feedback[status];
          if (status === "sent") input.value = "";
        }
      } else if (pending && view.revision > pending.version) {
        pending = null;
        note = stale;
      }
    }
    render();
  }

  async function listen() {
    const current = ++reader;
    while (current === reader && connection === "online" && !ended()) {
      const after = view.revision;
      const result = await client.read(after).catch(offline);
      if (current !== reader || disposed || connection !== "online") return;
      if (result.error !== "offline" || after === view.revision) receive(result);
      // A proxy returning immediately must not turn a long poll into a tight loop.
      if (view.revision === after && connection === "online") await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  async function submit(repeat) {
    if (ended() || (repeat ? retry.hidden : send.disabled)) return;
    const attempt = pending ??= { id: crypto.randomUUID(), version: view.revision, text: input.value };
    note = "";
    sending = true;
    render();
    const result = await client.reply(attempt).catch(offline);
    if (disposed) return;
    sending = false;
    if (pending === attempt) {
      if (result.error === "invalid") {
        pending = null;
        note = "This message couldn’t be sent. Check its length and try again.";
      } else if (result.error === "stale") {
        pending = null;
        note = stale;
      }
      receive(result);
    } else render();
  }

  reconnect.onclick = async () => {
    if (connection !== "offline" || ended()) return;
    connection = "reconnecting";
    render();
    const result = await client.read().catch(offline);
    if (connection !== "reconnecting" || disposed) return;
    connection = "online";
    receive(result);
    listen();
  };
  function leave() {
    disposed = true;
    clearTimeout(expiryTimer);
    resize.disconnect();
    void client.leave().catch(offline);
    disconnect();
  }
  if (copyHere) get("[data-copy-here]").onclick = () => {
    if (!ended() && connection === "online") copyHere({ title: view.title, history: view.messages, from: client.label });
  };
  get("[data-disconnect]").onclick = () => {
    if (!input.value && !pending) return leave();
    confirming = true;
    render();
  };
  get("[data-cancel]").onclick = () => { confirming = false; render(); };
  get("[data-leave]").onclick = leave;
  input.oninput = () => { note = ""; render(); };
  input.onkeydown = (event) => {
    if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
    if (!desktop && !event.metaKey && !event.ctrlKey && matchMedia("(pointer: coarse)").matches) return;
    event.preventDefault();
    if (!event.repeat) submit(false);
  };
  send.onclick = () => submit(false);
  retry.onclick = () => submit(true);
  draw();
  render();
  scheduleExpiry();
  listen();
}
