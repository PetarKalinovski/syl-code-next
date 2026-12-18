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
function rememberMessage(state, id) {
  if (!id) return false;
  const seen = state.messageIds ??= new Set();
  if (seen.has(id)) return false;
  seen.add(id);
  return true;
}

export function observeTranscript(state, messages, { visible, opening, unreadVersion }) {
  const wasUnread = hasUnread(state);
  const texts = state.texts ??= new Map();
  let added = false;
  for (const { id, text } of messages) {
    if (!id || texts.get(id) === text || !text?.trim()) continue;
    if (state.awaitingText?.delete(id) && !visible) markUnread(state);
    const changed = texts.has(id);
    texts.set(id, text);
    if ((rememberMessage(state, id) || changed) && state.loaded && !opening) added = true;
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
  // The initial catalog can name a reply whose first snapshot is still empty.
  if (!state.known) state.initialMessageId = chat.messageId;
  const message = chat.messageId !== state.initialMessageId && rememberMessage(state, chat.messageId);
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
