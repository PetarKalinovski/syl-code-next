import { confirmsFiles, messageFiles } from "./attachments.mjs";
import { validChatId } from "./catalog.mjs";

const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sequence = (v) => Number.isSafeInteger(v) && v >= 0;
const instance = (v) => typeof v === "string" && /^[A-Za-z][\w-]{0,63}$/.test(v);
const slug = (v) => typeof v === "string" && /^[\w][\w./:+@-]{0,255}(?:\[1m\])?$/.test(v);
const label = (v) => typeof v === "string" && v.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);
const root = (v) => label(v) && v.startsWith("/") && (v.replace(/\/+$/, "") || "/");

// Check identity before filtering. A second, malformed entry cannot grant access to the first.
function unique(rows, key) {
  const byId = new Map();
  for (const row of rows) {
    const id = row?.[key];
    if (typeof id === "string") byId.set(id, byId.has(id) ? null : row);
  }
  return [...byId.values()].filter(Boolean);
}

function availableModels({ providers, settings }, projectIds) {
  const models = [];
  for (const p of unique(providers, "instanceId")) {
    const { instanceId, driver, supportedRuntimeModes } = p;
    // "syl" is the Pi bridge even on another computer. The two local drivers
    // omit supportedRuntimeModes when they support every mode.
    if (
      !instance(instanceId) || instanceId === "syl" ||
      !["codex", "claudeAgent"].includes(driver) ||
      p.enabled !== true || p.installed !== true || p.status !== "ready" ||
      !["authenticated", "unknown"].includes(p.auth?.status) ||
      (p.availability !== undefined && p.availability !== "available") ||
      (supportedRuntimeModes !== undefined &&
        !(Array.isArray(supportedRuntimeModes) && supportedRuntimeModes.includes("approval-required"))) ||
      !Array.isArray(p.models)
    ) continue;

    // A ready snapshot can belong to an account enabled for only one project.
    const configured = Object.hasOwn(settings.providerInstances, instanceId)
      ? settings.providerInstances[instanceId] : undefined;
    if (configured !== undefined && configured?.driver !== driver) continue;
    const enabled = configured === undefined
      ? instanceId === driver
      : [configured.enabled, configured.config?.enabled].every((flag) => flag === undefined || flag === true);
    const disabledProjects = projectIds.filter((id) => {
      const override = settings.projectSettingsOverrides[id]?.providerInstances?.[instanceId]?.enabled;
      return (override === undefined ? enabled : override) !== true;
    });
    if (!enabled && disabledProjects.length === projectIds.length) continue;

    const account = instanceId !== driver ? instanceId : driver === "codex" ? "Codex" : "Claude Code";
    for (const { slug: model, name, isCustom } of unique(p.models, "slug")) {
      if (!slug(model) || (isCustom !== undefined && isCustom !== false)) continue;
      const title = account + " · " + (label(name) ? name : model);
      models.push({ instanceId, model, label: title, disabledProjects });
    }
  }
  return models;
}

function allows(models, projectId, instanceId, model) {
  return models.some((m) =>
    m.instanceId === instanceId && m.model === model && !m.disabledProjects.includes(projectId)
  );
}

export function catalogMessage(session, message) {
  if (!validChatId(message?.id) || !["user", "assistant"].includes(message.role)) return;
  const messageRevision = session.messageRevision?.(message);
  return { messageId: message.id, ...(messageRevision && { messageRevision }) };
}

export function remoteCatalog(session, shell, config) {
  const environment = config?.environment;
  const os = session?.machineId === "petars-macbook-pro" ? "darwin" : "linux";
  if (
    !["petars-macbook-pro", "fedora-1", "pi"].includes(session?.machineId) ||
    !validChatId(session.environmentId) || environment?.environmentId !== session.environmentId ||
    environment.orchestrationProtocolVersion !== 2 || environment.platform?.os !== os ||
    !sequence(shell?.schemaVersion) || shell.schemaVersion === 0 || !sequence(shell.snapshotSequence) ||
    !Array.isArray(shell.projects) || !Array.isArray(shell.threads) || !Array.isArray(shell.archivedThreads) ||
    !Array.isArray(config.providers) || !record(config.settings?.providerInstances) ||
    !record(config.settings.projectSettingsOverrides)
  ) throw new Error("Couldn’t verify this computer’s chat list. Check the host and reconnect.");

  const scratch = root(config.scratchWorkspaceRoot);
  const rows = unique(shell.projects, "id").filter((p) =>
    validChatId(p.id) && label(p.title) && root(p.workspaceRoot) && p.archivedAt == null && p.deletedAt == null
  );
  const scratchRows = rows.filter((p) => root(p.workspaceRoot) === scratch);
  const scratchId = scratchRows.length === 1 ? scratchRows[0].id : null;
  const projects = rows.filter((p) => root(p.workspaceRoot) !== scratch)
    .map(({ id, title, workspaceRoot }) => ({ id, title, workspaceRoot }));
  const projectIds = new Set(projects.map((p) => p.id));
  if (scratchId) projectIds.add(scratchId);
  const models = availableModels(config, [...projectIds]);
  const archived = new Set(shell.archivedThreads.map((t) => t?.id));
  const visible = [];
  for (const t of unique(shell.threads, "id")) {
    const updated = typeof t.updatedAt === "string" ? Date.parse(t.updatedAt) : NaN;
    if (
      !validChatId(t.id) || archived.has(t.id) || t.archivedAt !== null || t.deletedAt !== null ||
      !projectIds.has(t.projectId) || !label(t.title) || !Number.isFinite(updated) ||
      (t.worktreePath !== null && !root(t.worktreePath)) ||
      ![null, "active", "settled"].includes(t.settledOverride) ||
      t.lineage?.relationshipToParent === "subagent" || t.lineage?.sideChat || t.lineage?.workflowStep ||
      !instance(t.providerInstanceId) || t.modelSelection?.instanceId !== t.providerInstanceId ||
      !label(t.modelSelection.model)
    ) continue;
    visible.push({ updated, thread: t });
  }
  visible.sort((a, b) => b.updated - a.updated);
  const chats = visible.map(({ thread: t }) => {
    const approval = validChatId(t.pendingRuntimeRequest?.id) &&
      ["command", "permission", "file-read", "file-change", "mcp-elicitation"].includes(t.pendingRuntimeRequest.kind);
    const running = ["queued", "preparing", "starting", "running"];
    const status = t.activityRunStatus ?? t.status;
    const activity = approval ? "approval" : status === "waiting" ? "waiting" : running.includes(status) ? "running" : null;
    const { id, title, projectId, modelSelection: { instanceId, model } } = t;
    const runtimeMode = modes.includes(t.runtimeMode) ? t.runtimeMode : null;
    const interactionMode = ["default", "plan"].includes(t.interactionMode) ? t.interactionMode : null;
    const request = t.pendingRuntimeRequest;
    const pending = validChatId(request?.id)
      ? { id: request.id, kind: request.kind === "command" && !request.userOnly ? "command" : "other" }
      : undefined;
    return {
      ...(pending && { pending }),
      id, title, projectId: projectId === scratchId ? null : projectId,
      ...catalogMessage(session, t.latestVisibleMessage),
      ...(activity && { activity }),
      worktreePath: t.worktreePath, closed: t.settledOverride === "settled",
      instanceId, model, runtimeMode, interactionMode,
      readOnly: !runtimeMode || !interactionMode || !allows(models, projectId, instanceId, model),
    };
  });
  return { chats, projects, scratchId, scratchRoot: scratch || null, models };
}

// A thread can move to another worktree without changing its ID or its project.
export function replyRoute(catalog, id) {
  const chat = catalog.chats.find((c) => c.id === id);
  if (!chat) return;
  const projectId = chat.projectId ?? catalog.scratchId;
  const workspaceRoot = chat.projectId === null ? catalog.scratchRoot :
    catalog.projects.find((p) => p.id === projectId)?.workspaceRoot;
  if (projectId && workspaceRoot) return { ...chat, projectId, workspaceRoot };
}

export function sameDestination(a, b) {
  return Boolean(a && b && [
    "id", "projectId", "workspaceRoot", "worktreePath", "instanceId", "model", "runtimeMode", "interactionMode",
  ].every((key) => a[key] === b[key]));
}

export function launchPayload(catalog, input, ensuredId, attachments = []) {
  const { projectId, instanceId, model, text, threadId, commandId, messageId } = input;
  const target = projectId === null ? ensuredId : projectId;
  if (!validChatId(target) || (projectId === null
    ? target !== catalog.scratchId || input.scratchRoot !== catalog.scratchRoot
    : !catalog.projects.some((p) => p.id === target && p.workspaceRoot === input.workspaceRoot))) {
    throw new Error("Refresh this computer and choose a project or No project again.");
  }
  if (!allows(catalog.models, target, instanceId, model))
    throw new Error("Choose an available model for this project on this computer.");
  if (![threadId, commandId, messageId].every(validChatId) || catalog.chats.some((t) => t.id === threadId))
    throw new Error("Refresh the chat list and start a new chat.");
  if (typeof text !== "string" || !text.trim()) throw new Error("Write a message before sending.");
  return {
    commandId, threadId, projectId: target, creationSource: "web",
    title: text.trim().replace(/\s+/g, " ").slice(0, 80).trimEnd().toWellFormed(),
    modelSelection: { instanceId, model },
    runtimeMode: "approval-required", interactionMode: "default", workspaceStrategy: { type: "root" },
    initialMessage: { messageId, text, attachments },
  };
}

export function confirmsLaunch(payload, receipt) {
  if (
    receipt?.threadId !== payload.threadId || typeof receipt.resumed !== "boolean" ||
    (receipt.sequence !== undefined && !sequence(receipt.sequence))
  ) return false;
  return confirmsFirstTurn(payload, receipt.projection);
}

export function confirmsFirstTurn(payload, projection) {
  const { thread, messages, runs } = projection ?? {};
  const { threadId, projectId, modelSelection, initialMessage } = payload;
  const matches = (row) => row.providerInstanceId === modelSelection.instanceId &&
    row.modelSelection?.instanceId === modelSelection.instanceId && row.modelSelection.model === modelSelection.model;
  if (
    thread?.id !== threadId || thread.projectId !== projectId || !matches(thread) ||
    thread.runtimeMode !== payload.runtimeMode || thread.interactionMode !== payload.interactionMode ||
    thread.archivedAt !== null || thread.deletedAt !== null ||
    !Array.isArray(messages) || !Array.isArray(runs)
  ) return false;
  const found = messages.filter((m) => m?.id === initialMessage.messageId);
  const [message] = found;
  if (found.length !== 1 || message.threadId !== threadId || message.role !== "user" ||
      message.createdBy !== "user" || !confirmsFiles(messageFiles(message), initialMessage.attachments) ||
      message.text !== initialMessage.text || !validChatId(message.runId))
    return false;
  const linked = runs.filter((r) => r?.id === message.runId);
  return linked.length === 1 && linked[0].threadId === threadId &&
    linked[0].userMessageId === message.id && matches(linked[0]);
}
