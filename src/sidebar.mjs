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
    case "unread": return Boolean(state?.unread);
    case "running": return activity === "running";
    case "approval": return activity === "approval";
    default: return true;
  }
}

// Shell updates include routing changes and title edits. Only a new message
// or request for approval should bring a closed conversation back.
export function observeRemote(state, chat, visible) {
  if (!chat.closed) delete state.surfaced;
  const approvalId = chat.activity === "approval" ? chat.pending?.id : undefined;
  const incoming = state.known && (
    (chat.messageId && chat.messageId !== state.messageId) ||
    (approvalId && approvalId !== state.approvalId)
  );
  if (incoming) {
    if (!visible) state.unread = true;
    if (chat.closed && state.closed) state.surfaced = true;
  }
  state.known = true;
  state.closed = chat.closed;
  if (chat.messageId) state.messageId = chat.messageId;
  state.approvalId = approvalId;
}
