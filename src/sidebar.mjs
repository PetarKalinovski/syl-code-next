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

// The thread and catalog can report the same message in either order.
function rememberMessage(state, id, revision, source) {
  if (!id) return false;
  const seen = state.messages ??= new Map();
  const entry = seen.get(id);
  if (!entry) {
    seen.set(id, { [source]: revision, initial: !state.known });
    return true;
  }
  const previous = entry[source];
  if (!revision || previous === revision) return false;
  const other = source === "thread" ? "catalog" : "thread";
  const initial = entry.initial;
  entry.initial = false;
  entry[source] = revision;
  // Keep intermediate revisions only until the slower feed catches up.
  if (entry[other] === revision) {
    delete entry.earlier;
    return initial;
  }
  if (entry.earlier?.get(revision) === other) return false;
  if (previous) (entry.earlier ??= new Map()).set(previous, source);
  return initial || Boolean(previous || entry[other]);
}

export function observeTranscript(state, messages, { visible, opening, unreadVersion }) {
  const wasUnread = hasUnread(state);
  let added = false;
  for (const { id, text, revision = text } of messages) {
    if (!id || !text?.trim()) continue;
    const fresh = rememberMessage(state, id, revision, "thread") && state.loaded && !opening;
    if (state.awaitingText?.has(id)) {
      const pending = state.awaitingText.get(id);
      if (!pending || pending === revision || fresh) {
        state.awaitingText.delete(id);
        if (!visible) markUnread(state);
      }
    }
    if (fresh) added = true;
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
  const message = rememberMessage(state, chat.messageId, chat.messageRevision, "catalog");
  const approval = approvalId && approvalId !== state.approvalId;
  if (state.known && (message || approval)) {
    if (approval && !visible) markUnread(state);
    // An announcement is pending until the transcript tells us where its text arrived.
    if (message) (state.awaitingText ??= new Map()).set(chat.messageId, chat.messageRevision);
    if (chat.closed && state.closed) state.surfaced = true;
  }
  state.known = true;
  state.closed = chat.closed;
  state.approvalId = approvalId;
}
