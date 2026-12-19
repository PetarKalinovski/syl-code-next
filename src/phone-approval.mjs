import { validChatId } from "./catalog.mjs";

// The shell names a request. Only a matching, live provider session and approval
// card from that thread can supply the question and the available decisions.
const one = (rows, id) => {
  if (!Array.isArray(rows) || !validChatId(id)) return;
  const matches = rows.filter((row) => row?.id === id);
  if (matches.length === 1) return matches[0];
};
const readable = (text) => typeof text === "string" && text.trim() &&
  !/[\p{Bidi_Control}\u0000-\u0008\u000b-\u001f\u007f]/u.test(text);

export function commandReview(destination, projection) {
  const { pending, id, instanceId, projectId, worktreePath, workspaceRoot } = destination;
  const thread = projection?.thread;
  if (
    destination.readOnly || destination.closed || pending?.kind !== "command" ||
    thread?.id !== id || thread.archivedAt !== null || thread.deletedAt !== null ||
    thread.projectId !== projectId || thread.worktreePath !== worktreePath ||
    thread.providerInstanceId !== instanceId || thread.modelSelection?.instanceId !== instanceId ||
    thread.modelSelection.model !== destination.model || thread.runtimeMode !== destination.runtimeMode ||
    thread.interactionMode !== destination.interactionMode
  ) return;
  const request = one(projection.runtimeRequests, pending.id);
  if (
    request?.kind !== "command" || request.status !== "pending" ||
    request.responseCapability?.type !== "live" || request.resolvedAt !== null
  ) return;
  const provider = one(projection.providerSessions, request.responseCapability.providerSessionId);
  if (
    // Other adapters can label a summary of a non-shell tool as a command.
    provider?.driver !== "codex" || instanceId === "syl" ||
    provider.providerInstanceId !== instanceId || !["running", "waiting", "ready"].includes(provider.status) ||
    provider.capabilities?.approvals?.supportsCommandApproval !== true
  ) return;
  if (!Array.isArray(projection.turnItems)) return;
  const cards = projection.turnItems.filter((item) => item?.requestId === request.id);
  const [card] = cards;
  if (
    cards.length !== 1 || card.threadId !== id || card.type !== "approval_request" ||
    !["pending", "waiting", "running"].includes(card.status) ||
    card.requestKind !== "command" || !validChatId(card.id) || card.nodeId !== request.nodeId ||
    !validChatId(request.nodeId) || card.providerTurnId !== request.providerTurnId ||
    card.pushHooks || card.appName || card.fullAccessOverride || !readable(card.prompt) ||
    // Codex also uses "command" for permissions-only requests. Those grant access for a turn.
    /^(?:cwd|network|deny|read|write)(?:\s|$)/iu.test(card.prompt.trimStart()) ||
    (card.reason != null && !readable(card.reason))
  ) return;
  // Codex can share a session across projects. Its cwd describes the first chat.
  const binding = one(projection.providerThreads, card.providerThreadId);
  const turn = one(projection.providerTurns, card.providerTurnId);
  const folder = worktreePath ?? workspaceRoot;
  if (
    binding?.appThreadId !== id || binding.driver !== provider.driver ||
    binding.providerInstanceId !== instanceId || binding.providerSessionId !== provider.id ||
    binding.status !== "active" || !turn || turn.providerThreadId !== binding.id ||
    turn.status !== "running" || turn.completedAt !== null || !validChatId(turn.nodeId) ||
    !readable(folder)
  ) return;
  const options = card.options ?? [
    { decision: "decline", label: "Decline" }, { decision: "accept", label: "Allow once" },
  ];
  if (!Array.isArray(options)) return;
  const choices = [];
  for (const decision of ["decline", "accept"]) {
    const matches = options.filter((option) => option?.decision === decision);
    if (!matches.length) continue;
    const [{ label, warning }] = matches;
    if (matches.length !== 1 || !readable(label) || (warning != null && !readable(warning))) return;
    choices.push({ decision, label, warning });
  }
  if (!choices.length) return;
  return {
    threadId: id, requestId: request.id, sessionId: provider.id, itemId: card.id,
    nodeId: request.nodeId, providerThreadId: binding.id, turnId: turn.id, turnNodeId: turn.nodeId, folder,
    prompt: card.prompt, reason: card.reason, choices,
  };
}
