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
}

export function markUnread(state) {
  state.unread = true;
  // A successful remote read can clear only marks made before it started.
  if (state.known) state.unreadVersion = (state.unreadVersion ?? 0) + 1;
}

// Both feeds use the same host sequence, but they can arrive in either order
// and a single transcript batch can skip several intermediate revisions.
function rememberMessage(state, id, revision, sequence, source) {
  if (!id) return "unchanged";
  const messages = state.messages ??= new Map();
  const previous = messages.get(id);
  if (previous) {
    if (!revision) return "unchanged";
    if (sequence < previous.sequence) return "older";
    if (previous.source !== source) {
      if (sequence === undefined && previous.before === revision) return "older";
      if (sequence !== undefined && sequence === previous.sequence && source === "catalog") return "older";
    }
    if (revision === previous.revision && !(previous.initial && source === "thread")) {
      // A refreshed catalog can repeat a pending reply at a later snapshot sequence.
      if (sequence > previous.sequence && (source === "thread" || !state.awaitingText?.has(id)))
        previous.sequence = sequence;
      if (previous.source !== source) delete previous.before;
      if (source === "thread") previous.source = source;
      return "unchanged";
    }
  }
  const before = sequence === undefined ? previous?.revision : undefined;
  messages.set(id, { revision, sequence, source, before, initial: !state.known });
  // The first text of an ID-only announcement is still the announced message.
  return !previous || previous.initial || previous.revision ? "new" : "unchanged";
}

export function observeTranscript(state, messages, { visible, opening, unreadVersion }) {
  const wasUnread = hasUnread(state);
  let added = false;
  for (const { id, text, revision = text, sequence } of messages) {
    if (!id || !text?.trim()) continue;
    const change = rememberMessage(state, id, revision, sequence, "thread");
    if (change === "older") continue;
    if (state.awaitingText?.delete(id) && !visible) markUnread(state);
    if (change === "new" && state.loaded && !opening) added = true;
  }
  // The first successful snapshot establishes history, even after a failed open.
  state.loaded = true;
  if (opening && state.unreadVersion === unreadVersion) delete state.unread;
  if (added && !visible) markUnread(state);
  const surface = added && state.closed && !state.surfaced;
  if (surface) state.surfaced = true;
  return surface || wasUnread !== hasUnread(state);
}

// Shell updates include routing changes and title edits. Only a new message
// or request for approval should bring a closed conversation back.
export function observeRemote(state, chat, visible) {
  if (!chat.closed) delete state.surfaced;
  const approvalId = chat.activity === "approval" ? chat.pending?.id : undefined;
  const message = rememberMessage(state, chat.messageId, chat.messageRevision, chat.messageSequence, "catalog") === "new";
  const approval = approvalId && approvalId !== state.approvalId;
  if (state.known && (message || approval)) {
    if (approval && !visible) markUnread(state);
    // An announcement is pending until the transcript tells us where its text arrived.
    if (message) (state.awaitingText ??= new Set()).add(chat.messageId);
    if (chat.closed && state.closed) state.surfaced = true;
  }
  state.known = true;
  state.closed = chat.closed;
  state.approvalId = approvalId;
}
