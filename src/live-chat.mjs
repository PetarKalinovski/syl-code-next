import { validChatId } from "./catalog.mjs";

const lost = () => new Error("Connection lost. Reconnect to see the latest messages.");
const changed = () => new Error("This chat is no longer available. Refresh the chat list.");
const invalid = () => new Error("Couldn’t verify this conversation on its computer.");

function timeline(threadId) {
  let sequence;
  let title;
  let partial;
  const messages = new Map();
  const runs = new Map();

  function message(m) {
    if (m?.threadId !== threadId || !m.id) throw invalid();
    if (m.role !== "user" && m.role !== "assistant") return;
    if (typeof m.text !== "string" || typeof m.id !== "string") throw invalid();
    if (m.notification || m.idleCompaction || m.workflowScript) return;
    const author = m.role === "user" && m.createdBy === "agent" ? "Agent" : undefined;
    messages.set(m.id, { id: m.id, role: m.role, text: m.text, author });
  }

  function run(r) {
    if (r?.threadId !== threadId || !r.id) throw invalid();
    runs.set(r.id, r.status);
  }

  function thread(t) {
    if (t?.id !== threadId || typeof t.title !== "string") throw invalid();
    if (t.archivedAt || t.deletedAt) throw changed();
    title = t.title;
  }

  function reset(snapshot) {
    const p = snapshot?.projection;
    if (
      !Number.isSafeInteger(snapshot?.snapshotSequence) ||
      snapshot.snapshotSequence < 0 ||
      !Array.isArray(p?.messages) ||
      !Array.isArray(p.runs)
    )
      throw invalid();
    thread(p.thread);
    sequence = snapshot.snapshotSequence;
    partial = snapshot.hasMoreHistory === true;
    messages.clear();
    runs.clear();
    p.messages.forEach(message);
    p.runs.forEach(run);
  }

  function apply(item) {
    if (item?.kind === "snapshot") {
      reset(item);
      return true;
    }
    if (item?.kind !== "event" || !Number.isSafeInteger(item.sequence)) throw invalid();
    const e = item.event;
    if (e?.threadId !== threadId) throw invalid();
    if (item.sequence <= sequence) return false;
    sequence = item.sequence;
    switch (e.type) {
      case "message.updated":
        message(e.payload);
        break;
      case "run.created":
      case "run.updated":
        run(e.payload);
        break;
      case "thread.metadata-updated":
        thread(e.payload);
        break;
      case "thread.archived":
      case "thread.deleted":
        throw changed();
      default:
        return false;
    }
    return true;
  }

  function view() {
    const states = Array.from(runs.values());
    const status =
      states.find((s) => ["waiting", "preparing", "starting", "running", "queued"].includes(s)) ??
      states.at(-1);
    return { title, partial, messages: Array.from(messages.values()), status };
  }

  return { reset, apply, view };
}

// A bounded HTTP read followed by the host's protocol-2 thread stream avoids
// polling or downloading the entire workspace to watch one reply.
export async function openChat(
  session,
  { machineId, chatId },
  { signal, onChange, onClose },
  Socket = WebSocket,
) {
  if (session.machineId !== machineId || !validChatId(chatId)) throw invalid();
  signal.throwIfAborted();
  const model = timeline(chatId);
  const snapshot = await session.snapshot(chatId, signal);
  signal.throwIfAborted();
  model.reset(snapshot);
  const url = await session.socketUrl(signal);
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = new Socket(url);
    } catch {
      return reject(lost());
    }
    socket.binaryType = "arraybuffer";
    let ready = false,
      closed = false,
      pending,
      nextId = 2;
    let heartbeat;
    let lastFrame = Date.now();
    const timeout = setTimeout(() => finish(lost()), 20000);
    const cancel = () => finish(null);
    signal.addEventListener("abort", cancel, { once: true });
    const write = (frame) => socket.send(JSON.stringify(frame));
    const request = (id, method, payload) =>
      write({ _tag: "Request", id, tag: "orchestration." + method, payload, headers: [] });

    function finish(error) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      signal.removeEventListener("abort", cancel);
      socket.close();
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(lost());
      }
      if (!ready) reject(error ?? lost());
      else if (error) onClose(error);
    }

    function send({ id, text }) {
      if (closed || !ready || pending || !id || typeof text !== "string" || !text.trim())
        return Promise.reject(new Error("This message isn’t ready to send."));
      const requestId = String(nextId++);
      return new Promise((resolve, reject) => {
        pending = { requestId, resolve, reject, timer: setTimeout(() => finish(lost()), 20000) };
        // Keep the command ID on an explicit retry. The host replays its receipt.
        try {
          request(requestId, "dispatchCommand", {
            type: "message.dispatch",
            commandId: id,
            messageId: id,
            threadId: chatId,
            text,
            createdBy: "user",
            creationSource: "mobile",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
        } catch {
          finish(lost());
        }
      });
    }

    function receive(frame) {
      if (frame?._tag === "Pong") return;
      if (frame?._tag === "Defect" || frame?._tag === "ClientProtocolError") throw lost();
      if (frame?._tag === "Exit" && pending && String(frame.requestId) === pending.requestId) {
        const { exit } = frame;
        if (
          exit?._tag === "Success" &&
          Number.isSafeInteger(exit.value?.sequence) &&
          exit.value.sequence >= 0
        ) {
          pending.resolve();
        } else if (exit?._tag === "Failure") {
          pending.reject(new Error("The computer declined this message. Check the chat and try again."));
        } else throw lost();
        clearTimeout(pending.timer);
        pending = null;
        return;
      }
      if (String(frame?.requestId) !== "1") return;
      if (frame._tag !== "Chunk" || !Array.isArray(frame.values)) throw lost();
      let update = false;
      for (const item of frame.values) {
        if (item?.kind === "synchronized") {
          if (!ready) {
            clearTimeout(timeout);
            ready = true;
            resolve({ send, environmentId: session.environmentId });
          }
          update = true;
        } else if (model.apply(item)) update = true;
      }
      write({ _tag: "Ack", requestId: "1" });
      if (ready && update) onChange(model.view());
    }

    socket.onopen = () => {
      if (closed) return;
      try {
        request("1", "subscribeThread", {
          threadId: chatId,
          afterSequence: snapshot.snapshotSequence,
          acceptBoundedSnapshot: true,
          acceptDeferredWork: true,
          requestCompletionMarker: true,
        });
        heartbeat = setInterval(() => {
          if (Date.now() - lastFrame > 50000) return finish(lost());
          try {
            write({ _tag: "Ping" });
          } catch {
            finish(lost());
          }
        }, 20000);
      } catch {
        finish(lost());
      }
    };
    socket.onclose = socket.onerror = () => finish(lost());
    socket.onmessage = ({ data }) => {
      if (closed) return;
      lastFrame = Date.now();
      try {
        const batch = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        for (const frame of Array.isArray(batch) ? batch : [batch]) {
          if (closed) return;
          receive(frame);
        }
      } catch {
        finish(invalid());
      }
    };
  });
}
