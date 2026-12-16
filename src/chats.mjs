// Settlement belongs to the sidebar. Keep each chat in its original position
// so reopening restores the same object and order, including projectless chats.
export function createSidebar(chats) {
  return chats.map((chat) => ({ chat, settled: false }));
}

export function listChats(sidebar) {
  const active = [];
  const settled = [];
  for (const row of sidebar) {
    (row.settled ? settled : active).push(row.chat);
  }
  return { active, settled };
}

function validId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Only an unambiguous (machineId, id) pair can change the list.
// Invalid, missing and repeated requests leave the original sidebar untouched.
function setSettled(sidebar, ref, settled) {
  if (!validId(ref?.machineId) || !validId(ref?.id)) return sidebar;

  let index = -1;
  for (const [i, { chat }] of sidebar.entries()) {
    if (chat.machineId !== ref.machineId || chat.id !== ref.id) continue;
    if (index !== -1) return sidebar;
    index = i;
  }
  if (index === -1 || sidebar[index].settled === settled) return sidebar;
  return sidebar.with(index, { chat: sidebar[index].chat, settled });
}

export function settleChat(sidebar, ref) {
  return setSettled(sidebar, ref, true);
}

// A manual reopen and a new message use the same chat reference.
export function reopenChat(sidebar, ref) {
  return setSettled(sidebar, ref, false);
}
