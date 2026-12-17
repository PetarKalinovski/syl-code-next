export const validChatId = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._:%-]{0,511}$/.test(value);

export function savedCatalog(chats) {
  const byId = new Map();
  let ambiguous = false;
  for (const chat of chats) {
    if (!validChatId(chat?.id)) continue;
    if (byId.has(chat.id)) {
      byId.set(chat.id, null);
      ambiguous = true;
    } else {
      byId.set(chat.id, chat);
    }
  }

  return {
    ambiguous,
    chats: [...byId.values()]
      .filter((c) => typeof c?.title === "string")
      .map((c) => {
        const parent = c.work === true && c.id !== c.parent && byId.get(c.parent);
        return {
          id: c.id,
          title: c.title,
          project: typeof c.project === "string" ? c.project : "",
          ...(parent && !parent.work && typeof parent.title === "string" && parent.title.trim() &&
            { parentTitle: parent.title.trim() }),
        };
      }),
  };
}

export function savedMessages(messages) {
  return messages
    .filter(
      (m) =>
        ["user", "assistant"].includes(m?.role) &&
        typeof m.text === "string" &&
        !m.notification &&
        !m.idleCompaction &&
        !m.workflowScript,
    )
    .map(({ role, text, author, createdBy }) =>
      role === "user" && (createdBy === "agent" || author === "Agent")
        ? { role, text, author: "Agent" }
        : { role, text },
    );
}
