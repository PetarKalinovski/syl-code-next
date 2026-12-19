import { commandReview } from "./phone-approval.mjs";
import { LiveAccessDenied } from "./phone-pairing.mjs";
import { openStream } from "./live-stream.mjs";
import {
  catalogMessage, remoteCatalog, replyRoute, sameDestination, launchPayload, confirmsLaunch, confirmsFirstTurn,
} from "./remote-catalog.mjs";

export class LaunchUnconfirmed extends Error {
  constructor(scratchId) {
    super("Check the original chat before retrying.");
    this.scratchId = scratchId;
  }
}

const changed = () => new Error("The chat or project changed. Choose it again.");
const sequence = (n) => Number.isSafeInteger(n) && n >= 0;

// The shell contains chat metadata. Only a selected thread gets a message subscription.
export async function remoteHost(session, { signal, onCatalog, onClose }, Socket) {
  let shell = await session.shell(signal);
  signal.throwIfAborted();
  let latest = shell?.snapshotSequence;
  if (!sequence(latest)) throw changed();
  let config, catalog, serialized;
  const revisions = new Map();
  const batch = new Map();
  let firstMessageSequence, lastMessageSequence, beforeSnapshot;

  function publish() {
    if (!config) return;
    const next = remoteCatalog(session, shell, config);
    // remoteCatalog produces JSON records in a fixed key order in both clients.
    const value = JSON.stringify(next);
    let changed = serialized !== value;
    if (session.messageRevision) {
      for (const chat of next.chats) {
        const updates = batch.get(chat.id);
        updates?.delete(chat.messageId);
        if (updates?.size) {
          chat.earlierMessages = [...updates.values()];
          changed = true;
        }
        if (!chat.messageId) continue;
        const timing = revisions.get("messages:" + chat.id);
        if (timing) Object.assign(chat, timing);
        else {
          chat.snapshotSequence = shell.snapshotSequence;
          if (beforeSnapshot !== undefined) chat.firstMessageSequence = beforeSnapshot;
        }
      }
      batch.clear();
    }
    if (changed) {
      serialized = value;
      catalog = next;
      onCatalog(next);
    }
  }

  function replace(snapshot) {
    if (!sequence(snapshot?.snapshotSequence)) throw changed();
    if (snapshot.snapshotSequence < latest) return false;
    shell = snapshot;
    latest = shell.snapshotSequence;
    // All chats on this host share one sequence. Preserve the run immediately
    // before a snapshot, even when another chat consumed those positions.
    beforeSnapshot = lastMessageSequence === latest - 1 ? firstMessageSequence : undefined;
    revisions.clear();
    return true;
  }

  function apply(item) {
    if (item?.kind === "snapshot") {
      // Repository enrichment also arrives as a snapshot, with an empty thread list.
      if (item.resolvedRepositoryIdentityRoots !== undefined) return false;
      return replace(item.snapshot);
    }
    const { kind, sequence: at, location } = item;
    if (!sequence(at)) throw changed();
    if (location === "archive") return false;
    const project = kind === "project.updated" || kind === "project.removed";
    if (!project && (location !== "active" || !["thread.updated", "thread.removed"].includes(kind)))
      throw changed();
    const collection = project ? "projects" : "threads";
    const record = project ? item.project : item.thread;
    const remove = kind.endsWith(".removed");
    const id = remove ? (project ? item.projectId : item.threadId) : record?.id;
    if (typeof id !== "string") throw changed();
    const key = collection + ":" + id;
    if (at <= shell.snapshotSequence || at < revisions.get(key)) return false;
    revisions.set(key, at);
    if (!project && session.messageRevision) {
      // A later title or status change in the same batch is not a new reply.
      const next = record?.latestVisibleMessage;
      const before = shell.threads.find((row) => row?.id === id)?.latestVisibleMessage;
      if (!next) revisions.delete("messages:" + id);
      else if (next.id !== before?.id || next.text !== before?.text) {
        // A shell chunk publishes once. Keep the final revision of each ID
        // and account for contiguous events even when they share an ID.
        const message = catalogMessage(session, next);
        if (message) {
          if (at !== lastMessageSequence && at !== lastMessageSequence + 1) firstMessageSequence = at;
          lastMessageSequence = at;
          const timing = firstMessageSequence < at ? { firstMessageSequence, messageSequence: at } : { messageSequence: at };
          revisions.set("messages:" + id, timing);
          if (!batch.has(id)) batch.set(id, new Map());
          batch.get(id).set(message.messageId, { ...message, ...timing });
        }
      }
      if (remove) batch.delete(id);
    }
    latest = Math.max(latest, at);
    const rows = shell[collection].filter((row) => row?.id !== id);
    if (!remove) rows.push(record);
    shell[collection] = rows;
    return true;
  }

  const call = await openStream(session, {
    signal, apply, publish, onClose,
    tag: "orchestration.subscribeShell",
    payload: { afterSequence: latest, requestCompletionMarker: true },
  }, Socket);
  config = await call("server.getConfig", {});
  signal.throwIfAborted();
  if (!config) throw changed();
  publish();

  async function refresh() {
    const next = await session.shell(signal);
    signal.throwIfAborted();
    if (replace(next)) publish();
    return next;
  }

  function chat(id) {
    signal.throwIfAborted();
    const entry = catalog.chats.find((row) => row.id === id);
    if (!entry) throw changed();
    return entry;
  }

  function route(id) {
    signal.throwIfAborted();
    const destination = replyRoute(catalog, id);
    if (!destination) throw changed();
    return destination;
  }

  async function checkReply(destination) {
    // Both streams can lag a move. Fetch current metadata without reloading
    // message history. Older hosts only offer the full sidebar snapshot.
    const families = config.shellThreadFamilies === true;
    let snapshot;
    if (families) {
      const [{ projects }, { snapshotSequence, threads }] = await Promise.all([
        session.projects(signal),
        call("orchestration.getThreadFamily", { threadId: destination.id }),
      ]);
      snapshot = { schemaVersion: shell.schemaVersion, snapshotSequence, threads, projects, archivedThreads: [] };
    } else {
      snapshot = await refresh();
    }
    signal.throwIfAborted();
    const current = replyRoute(remoteCatalog(session, snapshot, config), destination.id);
    if (sameDestination(destination, current) && !current.closed && !current.readOnly) return true;
    if (families) await refresh();
    return false;
  }

  async function reviewCommand(destination, reading) {
    const current = route(destination.id);
    if (!sameDestination(destination, current) || !current.pending ||
        current.pending.id !== destination.pending?.id || current.pending.kind !== "command" ||
        current.closed || current.readOnly) throw changed();
    const snapshot = await session.snapshot(current.id, AbortSignal.any([signal, reading]));
    reading.throwIfAborted();
    const latest = route(current.id);
    if (!sameDestination(current, latest) || latest.pending?.id !== current.pending.id) throw changed();
    const review = commandReview(latest, snapshot?.projection);
    if (!review) throw new Error("Review this request on its computer.");
    return { machineId: session.machineId, environmentId: session.environmentId, ...review };
  }

  async function respond(destination, reviewed, decision, reading) {
    reading.throwIfAborted();
    const updated = await call("server.getConfig", {});
    if (!updated) throw changed();
    config = updated;
    const fresh = remoteCatalog(session, await refresh(), config);
    const verified = replyRoute(fresh, destination.id);
    if (!sameDestination(destination, verified) || verified.closed || verified.readOnly ||
        verified.pending?.kind !== "command" || verified.pending.id !== destination.pending?.id) throw changed();
    const current = await reviewCommand(destination, reading);
    reading.throwIfAborted();
    if (JSON.stringify(reviewed) !== JSON.stringify(current) ||
        !current.choices.some((option) => option.decision === decision)) throw changed();
    const receipt = await call("orchestration.dispatchCommand", {
      type: "runtime-request.respond", commandId: crypto.randomUUID(),
      threadId: current.threadId, requestId: current.requestId, decision,
    });
    if (!sequence(receipt?.sequence)) throw changed();
    if (chat(current.threadId).pending?.id === current.requestId) await refresh();
    if (chat(current.threadId).pending?.id === current.requestId) throw changed();
  }

  async function setClosed(id, closed) {
    if (typeof closed !== "boolean" || chat(id).closed === closed) throw changed();
    const receipt = await call("orchestration.dispatchCommand", {
      commandId: crypto.randomUUID(),
      threadId: id,
      ...(closed ? { type: "thread.settle" } : { type: "thread.unsettle", reason: "user" }),
    });
    if (!sequence(receipt?.sequence)) throw changed();
    if (chat(id).closed !== closed) await refresh();
    if (chat(id).closed !== closed) throw changed();
  }

  async function launch(input, controls = {}) {
    const found = catalog.chats.find((row) => row.id === input.threadId);
    if (found) {
      const snapshot = await session.snapshot(found.id, signal);
      signal.throwIfAborted();
      if (!confirmsFirstTurn({
        threadId: input.threadId, projectId: input.projectId ?? input.scratchId ?? catalog.scratchId,
        modelSelection: { instanceId: input.instanceId, model: input.model },
        initialMessage: { messageId: input.messageId, text: input.text },
        runtimeMode: "approval-required", interactionMode: "default",
      }, snapshot?.projection)) throw new LaunchUnconfirmed(input.scratchId);
      return found.id;
    }
    const scratch = input.projectId === null;
    let ensured;
    if (scratch) {
      if (!input.scratchRoot || input.scratchRoot !== catalog.scratchRoot) throw changed();
      ensured = (await call("projects.ensureScratch", {}))?.projectId;
      if (!ensured || (input.scratchId && input.scratchId !== ensured)) throw changed();
    }
    const updated = await call("server.getConfig", {});
    if (!updated) throw changed();
    config = updated;
    // A folder can move without a new project ID, ahead of its sidebar event.
    const snapshot = await refresh();
    publish();
    const current = scratch ? ensured : input.projectId;
    const matches = snapshot.projects.filter((p) => p?.id === current);
    if (matches.length !== 1 || matches[0].archivedAt || matches[0].deletedAt) throw changed();
    if (scratch && catalog.scratchRoot !== input.scratchRoot) throw changed();
    if (!scratch && (matches[0].workspaceRoot !== input.workspaceRoot ||
        !catalog.projects.some((p) => p.id === current && p.workspaceRoot === input.workspaceRoot)))
      throw changed();
    const payload = launchPayload(catalog, input, ensured);
    signal.throwIfAborted();
    controls.beforeDispatch?.(payload.projectId);
    try {
      const receipt = await call("orchestration.launchThread", payload);
      if (!confirmsLaunch(payload, receipt)) throw changed();
    } catch {
      throw new LaunchUnconfirmed(ensured);
    }
    // A receipt can arrive ahead of the shell event. A failed read after this
    // point cannot turn the committed first message into a new attempt.
    if (!catalog.chats.some((row) => row.id === payload.threadId))
      await refresh().catch((error) => {
        if (error instanceof LiveAccessDenied) onClose(error);
      });
    return payload.threadId;
  }

  return { route, checkReply, launch, setClosed, reviewCommand, respond, get catalog() { return catalog; } };
}
