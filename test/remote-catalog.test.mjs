import assert from "node:assert/strict";
import test from "node:test";
import { confirmsLaunch, launchPayload, remoteCatalog } from "../src/remote-catalog.mjs";

const session = { machineId: "fedora-1", environmentId: "host-a" };
const environment = { environmentId: "host-a", orchestrationProtocolVersion: 2, platform: { os: "linux" } };
const project = { id: "work", title: "No project", workspaceRoot: "/work" };
const scratch = { id: "scratch", title: "Renamed", workspaceRoot: "/scratch/" };
const selection = { instanceId: "codex", model: "gpt-5" };
const thread = {
  id: "thread:1", title: "Earlier", projectId: project.id,
  providerInstanceId: selection.instanceId, modelSelection: selection,
  runtimeMode: "approval-required", interactionMode: "default", worktreePath: null,
  updatedAt: "2026-01-01T10:00:00Z", archivedAt: null, deletedAt: null, settledOverride: null,
};
const shell = {
  schemaVersion: 1, snapshotSequence: 0, projects: [project, scratch], archivedThreads: [], threads: [thread],
};
const provider = {
  instanceId: "codex", driver: "codex", enabled: true, installed: true, status: "ready",
  auth: { status: "authenticated", email: "private@example.invalid" },
  models: [{ slug: selection.model, name: "GPT-5" }],
};
const config = {
  environment, scratchWorkspaceRoot: "/scratch", providers: [provider],
  settings: { providerInstances: {}, projectSettingsOverrides: {} },
};
const input = {
  ...selection, threadId: "thread:2", commandId: "command:2", messageId: "message:2",
  projectId: project.id, workspaceRoot: project.workspaceRoot, scratchRoot: "/scratch", text: "  Check\nthis code.  ",
};

test("only a verified session, host and protocol can supply a catalog", () => {
  for (const patch of [
    { environmentId: "other" }, { orchestrationProtocolVersion: 1 }, { platform: { os: "darwin" } },
  ]) {
    assert.throws(() => remoteCatalog(session, shell, { ...config, environment: { ...environment, ...patch } }));
  }
  for (const patch of [{ threads: null }, { projects: {} }, { snapshotSequence: -1 }, { archivedThreads: 1 }])
    assert.throws(() => remoteCatalog(session, { ...shell, ...patch }, config));
  for (const patch of [{ providers: {} }, { settings: null }])
    assert.throws(() => remoteCatalog(session, shell, { ...config, ...patch }));
});

test("only sidebar fields survive, with scratch identified by root and settled chats in recency order", () => {
  const later = {
    ...thread, id: "last", projectId: scratch.id, title: "Later", settledOverride: "settled",
    runtimeMode: "full-access", updatedAt: "2026-01-02T10:00:00Z",
    latestVisibleMessage: { text: "private" }, modelSelection: { ...selection, options: { secret: true } },
  };
  const catalog = remoteCatalog(session, {
    ...shell, projects: [{ ...project, scripts: ["private"] }, scratch], threads: [thread, later],
  }, { ...config, auth: { secret: "private" } });
  assert.deepEqual(catalog, {
    projects: [project], scratchId: scratch.id, scratchRoot: "/scratch",
    chats: [
      { id: "last", title: "Later", projectId: null, worktreePath: null, ...selection,
        runtimeMode: "full-access", interactionMode: "default", closed: true, readOnly: false },
      { id: thread.id, title: thread.title, projectId: project.id, worktreePath: null, ...selection,
        runtimeMode: "approval-required", interactionMode: "default", closed: false, readOnly: false },
    ],
    models: [{ ...selection, label: "Codex · GPT-5", disabledProjects: [] }],
  });
});

test("ambiguous, removed and nested rows cannot grant access to a project or chat", () => {
  const projects = [
    project, scratch, { ...scratch, id: "second" }, { ...project, id: "gone", archivedAt: "today" },
    { ...project, id: "twice" }, { id: "twice" }, { ...project, id: "bad", workspaceRoot: {} },
  ];
  const threads = [
    thread, { id: thread.id }, { ...thread, id: "archived" },
    ...[
      { projectId: "twice" }, { projectId: scratch.id }, { projectId: "gone" }, { projectId: "missing" },
      { deletedAt: "today" }, { archivedAt: "today" }, { title: {} }, { providerInstanceId: "other" },
      { worktreePath: "relative" }, { worktreePath: undefined }, { worktreePath: {} },
      { lineage: { relationshipToParent: "subagent" } }, { lineage: { sideChat: true } },
      { lineage: { workflowStep: true } }, { updatedAt: "invalid" }, { id: "../bad" },
    ].map((patch, index) => ({ ...thread, id: String(index), ...patch })),
  ];
  const catalog = remoteCatalog(session, { ...shell, projects, threads, archivedThreads: [{ id: "archived" }] }, config);
  assert.deepEqual(catalog.projects, [project]);
  assert.deepEqual(catalog.chats, []);
  assert.equal(catalog.scratchId, null);
  assert.throws(() => launchPayload(catalog, { ...input, projectId: null }, scratch.id));
});

test("unavailable instances, ambiguous models and unknown permissions keep history read-only", () => {
  for (const patch of [
    { driver: "acp" }, { enabled: false }, { installed: false }, { status: "warning" },
    { status: "error" }, { availability: "unavailable" }, { auth: { status: "unauthenticated" } },
    { supportedRuntimeModes: ["full-access"] }, { models: [{ slug: " " }, { slug: {} }] },
    { models: [{ slug: "custom", isCustom: true }] },
    { models: [...provider.models, ...provider.models] },
  ]) {
    const catalog = remoteCatalog(session, shell, { ...config, providers: [{ ...provider, ...patch }] });
    assert.deepEqual(catalog.models, []);
    assert.equal(catalog.chats[0].readOnly, true);
    assert.throws(() => launchPayload(catalog, input));
  }
  const duplicates = remoteCatalog(session, shell, { ...config, providers: [provider, { instanceId: "codex" }] });
  assert.deepEqual(duplicates.models, []);
  const unknown = remoteCatalog(session, { ...shell, threads: [{ ...thread, runtimeMode: "unknown" }] }, config);
  assert.equal(unknown.chats[0].runtimeMode, null);
  assert.equal(unknown.chats[0].readOnly, true);
});

test("the legacy Pi bridge stays read-only even if advertised as a local provider", () => {
  const instanceId = "syl";
  const threads = [{ ...thread, providerInstanceId: instanceId, modelSelection: { ...selection, instanceId } }];
  const settings = { ...config.settings, providerInstances: { syl: { driver: "codex" } } };
  for (const machineId of ["petars-macbook-pro", "fedora-1", "pi"]) {
    const platform = { os: machineId === "petars-macbook-pro" ? "darwin" : "linux" };
    const catalog = remoteCatalog({ ...session, machineId }, { ...shell, threads }, {
      ...config, environment: { ...environment, platform }, providers: [{ ...provider, instanceId }], settings,
    });
    assert.deepEqual(catalog.models, []);
    assert.equal(catalog.chats[0].readOnly, true);
    assert.throws(() => launchPayload(catalog, { ...input, instanceId }));
  }
});

test("project overrides restrict accounts, including scratch, without substituting another model", () => {
  const claude = { ...provider, instanceId: "workClaude", driver: "claudeAgent",
    supportedRuntimeModes: ["approval-required"], models: [{ slug: "opus[1m]", name: "Opus" }] };
  const settings = {
    providerInstances: { workClaude: { driver: "claudeAgent", config: { enabled: false, key: "private" } } },
    projectSettingsOverrides: { work: { providerInstances: { codex: { enabled: false }, workClaude: { enabled: true } } } },
  };
  const catalog = remoteCatalog(session, shell, { ...config, providers: [provider, claude], settings });
  assert.deepEqual(catalog.models.map((m) => m.disabledProjects), [["work"], ["scratch"]]);
  assert.equal(catalog.chats[0].readOnly, true);
  assert.throws(() => launchPayload(catalog, input));
  const enabled = { ...input, instanceId: "workClaude", model: "opus[1m]" };
  assert.equal(launchPayload(catalog, enabled).modelSelection.instanceId, "workClaude");
  assert.throws(() => launchPayload(catalog, { ...enabled, projectId: null }, scratch.id));
  assert.equal(launchPayload(catalog, { ...input, projectId: null }, scratch.id).projectId, scratch.id);
});

test("a launch uses the selected project, model and message with fixed permissions and no options", () => {
  const catalog = remoteCatalog(session, shell, config);
  assert.deepEqual(launchPayload(catalog, { ...input, runtimeMode: "full-access", options: { private: 1 } }), {
    commandId: input.commandId, threadId: input.threadId, projectId: project.id, creationSource: "web",
    title: "Check this code.", runtimeMode: "approval-required", interactionMode: "default",
    modelSelection: selection, workspaceStrategy: { type: "root" },
    initialMessage: { messageId: input.messageId, text: input.text, attachments: [] },
  });
  for (const patch of [
    { projectId: undefined }, { projectId: "gone" }, { projectId: "scratch" }, { model: "missing" },
    { workspaceRoot: "/moved" }, { projectId: null, scratchRoot: "/moved" },
    { text: " " }, { commandId: null }, { threadId: thread.id }, { messageId: [] },
  ]) assert.throws(() => launchPayload(catalog, { ...input, ...patch }, scratch.id));
  for (const id of [undefined, project.id, "changed"])
    assert.throws(() => launchPayload(catalog, { ...input, projectId: null }, id));
});

test("receipts and idempotent replays must link the exact launch, user message and run", () => {
  const payload = launchPayload(remoteCatalog(session, shell, config), input);
  const { threadId, messageId, text } = input;
  const runId = "run:thread:thread%3A2:ordinal:1";
  const launched = { ...thread, id: threadId };
  const message = { id: messageId, threadId, text, role: "user", createdBy: "user", runId };
  const run = { id: runId, threadId, userMessageId: messageId, providerInstanceId: "codex", modelSelection: selection };
  const projection = { thread: launched, messages: [message], runs: [run] };
  const receipt = { threadId, projection, sequence: 5, resumed: false };
  assert.equal(confirmsLaunch(payload, receipt), true);
  assert.equal(confirmsLaunch(payload, { ...receipt, resumed: true }), true);
  for (const patch of [
    { threadId: "other" }, { sequence: -1 }, { projection: null }, { resumed: "no" },
  ]) assert.equal(confirmsLaunch(payload, { ...receipt, ...patch }), false);
  for (const patch of [
    { thread }, { thread: { ...launched, projectId: "other" } }, { thread: { ...launched, runtimeMode: "full-access" } },
    { thread: { ...launched, modelSelection: { ...selection, model: "other" } } },
    { messages: [message, message] }, { messages: [{ ...message, id: "other" }] },
    { messages: [{ ...message, role: "assistant" }] }, { messages: [{ ...message, createdBy: "agent" }] },
    { messages: [{ ...message, text: "different" }] }, { messages: [{ ...message, runId: "other" }] },
    { runs: [] }, { runs: [run, run] }, { runs: [{ ...run, threadId: "other" }] },
    { runs: [{ ...run, userMessageId: "other" }] }, { runs: [{ ...run, providerInstanceId: "syl" }] },
  ]) assert.equal(confirmsLaunch(payload, { ...receipt, projection: { ...projection, ...patch } }), false);
});
