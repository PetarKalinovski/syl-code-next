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

export function hasUnread(state) {
  return Boolean(state?.unread || state?.awaitingText?.size);
}

export function markRead(state) {
  delete state.unread;
  delete state.awaitingText;
  if (state.latestSequence !== undefined) state.readThrough = state.latestSequence;
}

export function hideHere(state) {
  delete state.surfaced;
  state.hiddenThrough = state.latestSequence;
}

export function markUnread(state) {
  state.unread = true;
  // A successful remote read can clear only marks made before it started.
  if (state.known) state.unreadVersion = (state.unreadVersion ?? 0) + 1;
}

// Both feeds use the same host sequence, but they can arrive in either order
// and a single transcript batch can skip several intermediate revisions.
function rememberMessage(state, id, revision, source, eventSequence, snapshotSequence) {
  if (!id) return "unchanged";
  const messages = state.messages ??= new Map();
  const previous = messages.get(id);
  // Only the latest ID in a catalog batch is announced. Explicit choices cover
  // the earlier IDs too, even if their transcript arrives much later.
  const at = eventSequence ?? snapshotSequence;
  if (at > (state.latestSequence ?? -1)) state.latestSequence = at;
  const sequence = revision ? at : undefined;
  if (previous) {
    if (!revision) return "unchanged";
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
      if (source !== "thread") return "unchanged";
      previous.source = source;
      const firstText = previous.initial && state.loaded;
      previous.initial = false;
      return firstText ? "new" : "unchanged";
    }
  }
  const before = sequence === undefined ? previous?.revision : undefined;
  const since = eventSequence ?? (previous?.sequence ?? -1) + 1;
  messages.set(id, { revision, sequence, since, source, before, initial: !state.known });
  // The first text of an ID-only announcement is still the announced message.
  return !previous || previous.revision || (previous.initial && (state.loaded || source === "catalog"))
    ? "new" : "unchanged";
}

const afterChoice = (sequence, through) => through === undefined || sequence === undefined || sequence > through;

export function observeTranscript(state, messages, { visible, opening, unreadVersion }) {
  const wasUnread = hasUnread(state);
  const wasSurfaced = state.surfaced;
  // The catalog can establish a baseline even before the first successful read.
  // Earlier unfamiliar IDs are history, but edits on known rows still count.
  const lastKnown = messages.findLastIndex(({ id }) => state.messages?.has(id));
  const hasBaseline = state.loaded || lastKnown >= 0;
  for (let index = 0; index < messages.length; index++) {
    const { id, text, revision = text, sequence } = messages[index];
    if (!id || !text?.trim()) continue;
    const history = !hasBaseline || (index < lastKnown && !state.messages.has(id));
    const change = rememberMessage(state, id, revision, "thread", sequence);
    if (change === "older") continue;
    if (state.awaitingText?.delete(id) && !visible) markUnread(state);
    if (history || change !== "new") continue;
    if (!visible && afterChoice(sequence, state.readThrough)) markUnread(state);
    if (state.closed && afterChoice(sequence, state.hiddenThrough)) state.surfaced = true;
  }
  state.loaded = true;
  if (opening && visible && state.unreadVersion === unreadVersion) delete state.unread;
  return wasSurfaced !== state.surfaced || wasUnread !== hasUnread(state);
}

// Shell updates include routing changes and title edits. Only a new message
// or request for approval should bring a closed conversation back.
export function observeRemote(state, chat, visible) {
  if (!chat.closed) delete state.surfaced;
  const approvalId = chat.activity === "approval" ? chat.pending?.id : undefined;
  const message = rememberMessage(state, chat.messageId, chat.messageRevision, "catalog",
    chat.messageSequence, chat.snapshotSequence) === "new";
  const approval = approvalId && approvalId !== state.approvalId;
  if (state.known && (message || approval)) {
    const sequence = chat.messageSequence ?? chat.snapshotSequence;
    if (approval && !visible) markUnread(state);
    // An announcement is pending until the transcript tells us where its text arrived.
    if (message && afterChoice(sequence, state.readThrough)) (state.awaitingText ??= new Set()).add(chat.messageId);
    if (chat.closed && state.closed && (approval || afterChoice(sequence, state.hiddenThrough))) state.surfaced = true;
  }
  state.known = true;
  state.closed = chat.closed;
  state.approvalId = approvalId;
}
