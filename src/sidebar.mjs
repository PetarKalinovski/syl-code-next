import { validChatId } from "./catalog.mjs";

export function validAlias(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 100 &&
    value === value.trim() && value.isWellFormed() && !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value);
}

export function pinnedFirst(rows, state) {
  const first = [], rest = [];
  for (const row of rows) (state(row)?.pinned ? first : rest).push(row);
  return first.concat(rest);
}

export function includesChat(filter, state, activity) {
  switch (filter) {
    case "pinned": return Boolean(state?.pinned);
    case "unread": return hasUnread(state);
    case "running": return activity === "running";
    case "waiting": return activity === "waiting" || activity === "approval";
    case "approval": return activity === "approval";
    default: return true;
  }
}

// The top of the sidebar holds work in progress and what the user hasn't seen
// yet. The open chat keeps its place there, so reading an answer doesn't move it.
const top = new WeakSet();
export function topState(state, { activities = [], open = false }) {
  const current = activities.filter(Boolean);
  const waits = hasUnread(state) || current.some((activity) => activity !== "running");
  if (waits || current.length) top.add(state);
  else if (!open) top.delete(state);
  if (!top.has(state)) return null;
  return waits ? "attention" : current.length ? "working" : "open";
}

export function hasUnread(state) {
  return Boolean(state?.unread || state?.unseenMessages?.size);
}

export function markRead(state) {
  // Whatever comes before one of these is no news either, after a restart too.
  for (const entry of state.messages?.values() ?? []) entry.baseline = true;
  delete state.unread;
  delete state.unseenMessages;
  delete state.pendingRows;
  if (state.run) state.run.read = true;
  if (state.latestSequence !== undefined) state.readThrough = state.latestSequence;
}

export function hideHere(state) {
  delete state.surfaced;
  state.hiddenThrough = state.latestSequence;
}

// An "automatic" mark was set because nobody was looking. Seeing the chat clears it. Opening
// the chat also clears a mark the user made before, but never one made since.
export function cameBack(state, { opening, unreadVersion } = {}) {
  const seen = state.unread === "automatic" || (opening && state.unreadVersion === unreadVersion);
  if (!seen || !state.unread) return false;
  delete state.unread;
  return true;
}

export function markUnread(state, unseen = false) {
  if (unseen) {
    state.unread ??= "automatic";
    return;
  }
  state.unread = true;
  // A successful remote read can clear only marks the user made before it started.
  if (state.known) state.unreadVersion = (state.unreadVersion ?? 0) + 1;
}

// Both feeds use the same host sequence, but they can arrive in either order
// and a single transcript batch can skip several intermediate revisions.
function rememberMessage(state, id, revision, source, eventSequence, snapshotSequence) {
  if (!id) return "unchanged";
  const messages = state.messages ??= new Map();
  const previous = messages.get(id);
  // An explicit choice covers earlier IDs even if their transcript arrives later.
  const at = eventSequence ?? snapshotSequence;
  if (at > (state.latestSequence ?? -1)) state.latestSequence = at;
  const sequence = revision ? at : undefined;
  if (previous) {
    if (!revision) return "unchanged";
    // An exact event or a newer list naming this row as the latest reply
    // can resolve an edit we provisionally attributed to earlier history.
    const confirmedAt = source === "catalog" ? at : eventSequence;
    if (revision === previous.revision && confirmedAt > previous.coveredThrough) {
      previous.since = eventSequence ?? previous.coveredThrough + 1;
      previous.sequence = Math.max(confirmedAt, previous.sequence);
      delete previous.coveredThrough;
      return "new";
    }
    if (sequence < previous.sequence) {
      // A snapshot may include status changes after the reply. Only the matching
      // text within its revision's range can satisfy that announcement.
      if (source !== "thread" || sequence < previous.since || revision !== previous.revision) return "older";
    }
    if (previous.source !== source) {
      if (sequence === undefined && previous.before === revision) return "older";
      if (sequence !== undefined && sequence === previous.sequence && source === "catalog") return "older";
    }
    if (revision === previous.revision) {
      if (sequence > previous.sequence) previous.sequence = sequence;
      if (previous.source !== source) delete previous.before;
      if (source === "thread") previous.source = source;
      return "unchanged";
    }
  }
  const before = sequence === undefined ? previous?.revision : undefined;
  const since = eventSequence ?? (previous?.sequence ?? -1) + 1;
  const beforeSnapshot = source === "catalog" && state.list?.end === snapshotSequence - 1
    ? state.list.start : snapshotSequence;
  messages.set(id, {
    revision, sequence, since, snapshotSequence, beforeSnapshot, source, before, idOnlyAt: previous?.idOnlyAt,
    initialPlaceholder: !state.known && !revision, baseline: !state.known || previous?.baseline,
  });
  // An empty transcript row has a known revision. An ID-only announcement doesn't.
  return !previous || previous.revision !== undefined || (previous.initialPlaceholder && (state.loaded || source === "catalog"))
    ? "new" : "unchanged";
}

const afterChoice = (sequence, through) => through === undefined || sequence === undefined || sequence > through;

function newMessage(state, id, sequence, closed) {
  const entry = state.messages.get(id);
  // A late confirmation cannot move text past the snapshot that contained it.
  const at = sequence > entry.snapshotSequence ? entry.snapshotSequence : sequence;
  if (afterChoice(at, state.readThrough) && !entry.seen) {
    (state.unseenMessages ??= new Set()).add(id);
    if (state.run) delete state.run.read;
  }
  if (closed && state.closed && afterChoice(at, state.hiddenThrough)) state.surfaced = true;
}

export function readVisible(state, inView) {
  if (!state.pendingRows?.size) return false;
  const wasUnread = hasUnread(state);
  for (const [id, index] of state.pendingRows) {
    const entry = state.messages.get(id);
    // A newer announcement can supersede the row between render and scroll.
    if (entry.source !== "thread" || (inView && !inView(index))) continue;
    entry.seen = true;
    state.unseenMessages?.delete(id);
    state.pendingRows.delete(id);
  }
  return wasUnread !== hasUnread(state);
}

export function observeTranscript(state, messages, { visible, inView, through, opening, unreadVersion }) {
  const wasUnread = hasUnread(state);
  const wasSurfaced = state.surfaced;
  state.pendingRows?.clear();
  // The list can announce just the last reply in a batch. Only the previous
  // transcript (or initial list on first open) separates backfill from appends.
  const lastKnown = messages.findLastIndex(({ id }) => state.messages?.has(id));
  const hasBaseline = state.loaded || lastKnown >= 0;
  const lastBaseline = messages.findLastIndex(({ id }) => state.messages?.get(id)?.baseline);
  const boundary = state.loaded || lastBaseline >= 0 ? lastBaseline : lastKnown;
  const baseline = state.messages?.get(messages[boundary]?.id);
  const priorThrough = baseline?.sequence ?? baseline?.snapshotSequence;
  through ??= messages.reduce((max, row) => Math.max(max, row.sequence ?? row.snapshotSequence ?? -1), -1);
  if (through > (state.latestSequence ?? -1)) state.latestSequence = through;
  // A full catalog dates only its last message. It can cover a change to old
  // history, but cannot override a separate announcement for an earlier row.
  const last = messages[lastKnown];
  const anchor = state.messages?.get(last?.id);
  const announced = anchor?.source === "catalog" && (!anchor.revision || anchor.revision === (last.revision ?? last.text));
  for (let index = 0; index < messages.length; index++) {
    const { id, text, revision = text, sequence, snapshotSequence } = messages[index];
    if (!id) continue;
    const prior = state.messages?.get(id);
    if (!text?.trim()) {
      // A blank can establish the row's position without reading or replacing
      // a newer announcement that already names its text.
      if (!prior?.revision && through >= (prior?.sequence ?? -1)) {
        (state.messages ??= new Map()).set(id, {
          revision: "", source: "thread", sequence: through, baseline: true, idOnlyAt: prior?.idOnlyAt,
        });
      }
      continue;
    }
    const unknown = !prior || (prior.initialPlaceholder && sequence === undefined);
    const history = !hasBaseline || (index < boundary && unknown);
    const change = rememberMessage(state, id, revision, "thread", sequence, snapshotSequence);
    if (change === "older") continue;
    const entry = state.messages.get(id);
    entry.baseline = true;
    // Even a run update confirms the text that was still in the transcript.
    if (through > entry.sequence) entry.sequence = through;
    if (history && snapshotSequence > priorThrough) {
      // A wider page supplies missing history, but a separate event can still
      // identify a later edit to one of those rows.
      entry.coveredThrough = priorThrough;
    } else if (!history && change === "new") {
      let at = sequence ?? snapshotSequence;
      if (index < lastKnown && announced) {
        // The first snapshot can already include a later edit to an append.
        // Keep the cutoff until that row's own announcement dates the text.
        if (!prior && (sequence === undefined || sequence <= last.sequence)) {
          const end = anchor.snapshotSequence ?? anchor.sequence ?? anchor.since;
          if (snapshotSequence > end) entry.coveredThrough = end;
          if (at > end) at = end;
        } else if (prior?.source === "thread" && snapshotSequence > anchor.snapshotSequence &&
                   (entry.since < anchor.beforeSnapshot ||
                    (entry.since <= prior.idOnlyAt && prior.idOnlyAt < anchor.snapshotSequence))) {
          entry.coveredThrough = anchor.snapshotSequence;
          at = entry.coveredThrough;
        }
      }
      newMessage(state, id, at, state.closed);
    }
    if (!entry.seen && (state.unseenMessages?.has(id) || entry.coveredThrough !== undefined))
      (state.pendingRows ??= new Map()).set(id, index);
  }
  state.loaded = true;
  // Keep them in the order of the transcript, so a restart remembers the last ones.
  for (const { id } of messages) {
    const entry = state.messages?.get(id);
    if (entry && state.messages.delete(id)) state.messages.set(id, entry);
  }
  if (visible) {
    readVisible(state, inView);
    // A later message says nothing about a request that also came unseen.
    if (opening) cameBack(state, { opening, unreadVersion });
  }
  return wasSurfaced !== state.surfaced || wasUnread !== hasUnread(state);
}

// Shell updates include routing changes and title edits. Only a new message
// or request for approval should bring a closed conversation back.
export function observeRemote(state, chat, visible, inFront = visible) {
  if (!chat.closed) delete state.surfaced;
  const approvalId = chat.activity === "approval" ? chat.pending?.id : undefined;
  const approval = approvalId && approvalId !== state.approvalId;
  function announce({ messageId, messageRevision, messageSequence, firstMessageSequence, snapshotSequence }) {
    // Only a contiguous run of exact announcements rules out an earlier edit.
    // A higher snapshot number alone says nothing about the missing positions.
    const start = firstMessageSequence ?? messageSequence;
    const end = messageSequence ?? snapshotSequence - 1;
    const list = state.list ??= {};
    if (start !== undefined && end > (list.end ?? -1)) {
      list.start = start <= list.end + 1 ? Math.min(list.start, start) : start;
      list.end = end;
    }
    const change = rememberMessage(state, messageId, messageRevision, "catalog", messageSequence, snapshotSequence);
    // An ID without text reserves this position for that reply. Its own
    // edit may belong here unless a transcript confirms the older text.
    if (messageId && !messageRevision && messageSequence !== undefined) {
      const entry = state.messages.get(messageId);
      if (messageSequence > (entry.idOnlyAt ?? -1)) entry.idOnlyAt = messageSequence;
    }
    if (state.known && change === "new") newMessage(state, messageId, messageSequence ?? snapshotSequence, chat.closed);
  }
  chat.earlierMessages?.forEach(announce);
  announce(chat);
  if (state.known && approval) {
    if (!visible) markUnread(state, true);
    if (state.run) delete state.run.read;
    if (chat.closed && state.closed) state.surfaced = true;
  }
  // A new message has its own mark. Without one, only the end of the work shows that it stopped.
  if (chat.activity) state.run ??= {};
  else if (state.run) {
    const { read } = state.run;
    delete state.run;
    if (!inFront && !read && isListed(state, chat) && !hasUnread(state)) markUnread(state, true);
  }
  state.known = true;
  state.closed = chat.closed;
  state.approvalId = approvalId;
}

const isListed = (state, chat) => !chat.closed || Boolean(state.surfaced);
const knownLimit = 500;

// What a restart must not lose about a chat elsewhere that works or needs a look. With the replies
// and the request known before it, the next list shows what is new, as after a lost connection.
export function rememberRemote(state, chat) {
  if (!isListed(state, chat) || !(chat.activity || hasUnread(state))) return;
  const list = (name, ids) => ids.length && { [name]: ids };
  // An ID the workspace can't hold must not keep the rest from being saved.
  const unseen = [...state.unseenMessages ?? []].filter(validChatId);
  // What the transcript held or the user was told about is no news, and neither is anything before it.
  // More than the last one is kept, because its computer can remove messages in the meantime.
  const known = [...state.messages ?? []]
    .filter(([id, { baseline }]) => validChatId(id) && (baseline || !state.unseenMessages?.has(id))).slice(-knownLimit);
  // Text that is still to come is news.
  const blank = known.filter(([, { revision, initialPlaceholder }]) => revision === "" || (initialPlaceholder && !revision));
  return {
    ...list("known", known.map(([id]) => id)), ...list("unseen", unseen), ...list("blank", blank.map(([id]) => id)),
    // With its transcript known, everything after the known messages is new, not just the last one.
    ...(state.loaded && { loaded: true }), ...(state.unread && { unread: state.unread }),
    ...(state.approvalId && { approval: state.approvalId }), ...(chat.closed && { surfaced: true }),
    ...(state.run && { run: state.run.read ? "read" : "unread" }),
  };
}

// Call this before the first list from its computer is observed. No text was kept, so an edit
// made in the meantime to a reply that is known here can't be told apart.
export function restoreRemote(state, { known = [], unseen = [], blank = [], loaded, unread, approval, surfaced, run }) {
  state.known = true;
  state.closed = Boolean(surfaced);
  state.approvalId = approval;
  state.messages = new Map(known.map((id) => [id, { source: "catalog", baseline: true }]));
  for (const id of unseen) if (!state.messages.has(id)) state.messages.set(id, { source: "catalog" });
  for (const id of blank) state.messages.set(id, { source: "thread", baseline: true, revision: "" });
  if (loaded) state.loaded = true;
  if (unseen.length) state.unseenMessages = new Set(unseen);
  if (unread) state.unread = unread;
  if (surfaced) state.surfaced = true;
  if (run) state.run = run === "read" ? { read: true } : {};
}
