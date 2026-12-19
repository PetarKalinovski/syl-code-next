import { remoteTool } from "./tools.mjs";
import { confirmsFiles, messageFiles } from "./attachments.mjs";
import { messageMedia } from "./media.mjs";
import { validChatId } from "./catalog.mjs";
import { echoed, openStream } from "./live-stream.mjs";

const changed = () => new Error("This chat is no longer available. Refresh the chat list.");
const invalid = () => new Error("Couldn’t verify this conversation on its computer.");

// A dispatch can fail after commit. Only a typed pre-commit failure for this
// command proves that a new attempt is safe.
const rejections = new Set([
  "OrchestratorCommandRejectedError",
  "OrchestratorCommandPreviouslyRejectedError",
  "OrchestratorProjectionError",
  "OrchestratorProviderAdapterError",
  "OrchestratorSubagentThreadReadOnlyError",
  "OrchestratorThreadAboveModeLimitError",
  "OrchestratorProviderSelectionBusyError",
  "OrchestratorRuntimeModeAboveCeilingError",
  "ThreadManagementProviderInstanceDisabledError",
  "ThreadManagementWorktreeRestoreError",
]);
export class MessageDeclined extends Error {}

function dispatchFailure(exit, id) {
  const reason = Array.isArray(exit.cause) && exit.cause.length === 1 ? exit.cause[0] : null;
  const error = reason?._tag === "Fail" ? reason.error : null;
  if (
    error?._tag === "OrchestrationV2DispatchCommandError" &&
    error.commandId === id &&
    error.commandType === "message.dispatch" &&
    rejections.has(error.cause?.name)
  ) {
    return new MessageDeclined("The computer declined this message. Check the chat and try again.");
  }
  return new Error("Delivery unconfirmed. Check the chat before retrying.");
}

export function confirms(message, attempt) {
  return message?.role === "user" && message.id === attempt.id && message.text === attempt.text &&
    confirmsFiles(message.files, attempt.files);
}

function timeline(threadId, route, mediaRoot, messageRevision) {
  let selection;
  let sequence;
  let title;
  let partial;
  const messages = new Map();
  const runs = new Map();
  const tools = new Map();

  function tool(item) {
    const entry = remoteTool(item, threadId);
    if (!entry) return false;
    tools.set(entry.id, entry);
    if (tools.size > 16) tools.delete(tools.keys().next().value);
    return true;
  }

  function message(m, snapshot = false) {
    if (m?.threadId !== threadId || !m.id) throw invalid();
    if (m.role !== "user" && m.role !== "assistant") return;
    if (typeof m.text !== "string" || typeof m.id !== "string") throw invalid();
    if (m.notification || m.idleCompaction || m.workflowScript) return;
    const author = m.role === "user" && m.createdBy === "agent" ? "Agent" : undefined;
    const files = messageFiles(m);
    const media = route ? messageMedia(m, mediaRoot) : [];
    const revision = messageRevision?.(m);
    const position = revision && (snapshot ? { snapshotSequence: sequence } : { sequence });
    messages.set(m.id, { id: m.id, role: m.role, text: m.text, author,
      ...(files.length && { files }), ...(media.length && { media }), ...(revision && { revision, ...position }) });
  }

  function run(r) {
    if (r?.threadId !== threadId || !r.id) throw invalid();
    runs.set(r.id, r.status);
  }

  function thread(t) {
    if (t?.id !== threadId || typeof t.title !== "string") throw invalid();
    if (t.archivedAt || t.deletedAt) throw changed();
    if (route) {
      if (
        t.projectId !== route.projectId || t.modelSelection?.instanceId !== route.instanceId ||
        t.modelSelection?.model !== route.model || t.providerInstanceId !== route.instanceId ||
        t.worktreePath !== route.worktreePath || (t.runtimeMode ?? null) !== route.runtimeMode ||
        (t.interactionMode ?? null) !== route.interactionMode
      ) throw changed();
      selection = t.modelSelection;
    }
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
    tools.clear();
    if (Array.isArray(p.turnItems)) p.turnItems.forEach(tool);
    for (const m of p.messages) message(m, true);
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
      case "turn-item.updated":
        return tool(e.payload);
      case "message.updated":
        message(e.payload);
        break;
      case "run.created":
      case "run.updated":
        run(e.payload);
        break;
      case "thread.runtime-mode-updated":
      case "thread.interaction-mode-updated":
      case "thread.model-selection-updated":
      case "thread.provider-switched":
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
    return {
      title, partial, messages: Array.from(messages.values()), status,
      ...(tools.size && { tools: Array.from(tools.values()) }),
      ...(messageRevision && { through: sequence }),
    };
  }

  return { reset, apply, view, selection: () => selection, tool: (id) => tools.get(id) };
}

// A bounded HTTP read followed by the host's protocol-2 thread stream avoids
// polling or downloading the entire workspace to watch one reply.
export async function openChat(
  session,
  { machineId, chatId, route, mediaRoot },
  { signal, onChange, onClose },
  Socket = WebSocket,
) {
  if (session.machineId !== machineId || !validChatId(chatId)) throw invalid();
  signal.throwIfAborted();
  const model = timeline(chatId, route, mediaRoot, session.messageRevision);
  const snapshot = await session.snapshot(chatId, signal);
  signal.throwIfAborted();
  model.reset(snapshot);
  const call = await openStream(session, {
    signal, onClose,
    tag: "orchestration.subscribeThread",
    payload: {
      threadId: chatId,
      afterSequence: snapshot.snapshotSequence,
      acceptBoundedSnapshot: true,
      acceptDeferredWork: true,
      requestCompletionMarker: true,
    },
    apply: model.apply,
    publish() {
      const view = model.view();
      onChange(view);
      return view;
    },
  }, Socket);

  let sending = false;
  async function send({ id, text }, attachments = []) {
    if (sending || !id || typeof text !== "string" || !text.trim())
      throw new Error("This message isn’t ready to send.");
    sending = true;
    try {
      const result = await call("orchestration.dispatchCommand", {
        type: "message.dispatch",
        commandId: id,
        messageId: id,
        threadId: chatId,
        text,
        createdBy: "user",
        creationSource: route ? "web" : "mobile",
        ...(route && { modelSelection: model.selection() }),
        attachments,
        dispatchMode: { type: "queue_after_active" },
      }, {
        failure: (exit) => dispatchFailure(exit, id),
        confirmed: (view) => view.messages.some((m) => confirms(m, { id, text, files: attachments })),
      });
      if (result === echoed) return;
      // A sequence confirms dispatch but can't tell us which files reached the message.
      if (attachments.length || !Number.isSafeInteger(result?.sequence) || result.sequence < 0)
        throw new Error("Delivery unconfirmed. Check the chat before retrying.");
    } finally {
      sending = false;
    }
  }
  return {
    send, environmentId: session.environmentId,
    async output(id) {
      const requested = model.tool(id);
      if (!requested || requested.output || signal.aborted) return;
      const result = await call("orchestration.getTurnItem", { threadId: chatId, itemId: id });
      if (signal.aborted || model.tool(id) !== requested || result?.item?.id !== id) return;
      return remoteTool(result.item, chatId);
    },
    createAsset: (resource) => call("assets.createUrl", { resource }),
  };
}
