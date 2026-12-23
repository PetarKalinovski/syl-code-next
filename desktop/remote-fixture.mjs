import assert from "node:assert/strict";

const hostname = "gateway.test-tail.ts.net";
const gateway = "https://" + hostname + ":8894";
const selection = { instanceId: "codex", model: "gpt-5" };

function computer(id, label, port) {
  const origin = gateway.slice(0, -4) + port;
  const environment = {
    environmentId: id + "-host",
    platform: { os: port === "8898" ? "darwin" : "linux" },
    orchestrationProtocolVersion: 2,
  };
  const machine = { id, label, origin, connected: true, live: id === "pi", hostOpen: true, chats: [] };
  const projects = [
    { id: "work", title: "Field notes", workspaceRoot: "/work/notes" },
    { id: "side", title: "Garden", workspaceRoot: "/work/garden" },
    { id: "scratch", title: "Scratch", workspaceRoot: "/scratch" },
  ].map((p) => ({ ...p, archivedAt: null, deletedAt: null }));
  const config = {
    environment, shellThreadFamilies: true, scratchWorkspaceRoot: "/scratch", cwd: "private-path",
    providers: [{
      instanceId: "codex", driver: "codex", displayName: "Codex",
      enabled: true, installed: true, status: "ready",
      auth: { status: "authenticated", email: "private-account" },
      models: [{ slug: "gpt-5", name: "GPT-5", isDefault: true }, { slug: "mini", name: "Mini" }],
    }],
    settings: { providerInstances: {}, projectSettingsOverrides: {
      scratch: { defaultModelSelection: { instanceId: "syl", model: "pi-model" } },
    } },
  };
  const shell = { schemaVersion: 1, snapshotSequence: 10, projects, threads: [], archivedThreads: [] };
  const histories = new Map();
  const sockets = new Set();
  function add(threadId, title, projectId, modelSelection = selection) {
    const thread = {
      id: threadId, title, projectId, providerInstanceId: modelSelection.instanceId, modelSelection,
      runtimeMode: "approval-required", interactionMode: "default", worktreePath: null, settledOverride: null,
      settledAt: null, deletedAt: null, archivedAt: null, updatedAt: new Date().toISOString(),
      lineage: { relationshipToParent: null },
    };
    shell.threads.push(thread);
    histories.set(threadId, { thread, runs: [], messages: [] });
    return thread;
  }
  function emit(thread, remove = false) {
    const sequence = ++shell.snapshotSequence;
    for (const socket of sockets) {
      if (socket.stream === "shell") socket.chunk(remove
        ? { kind: "thread.removed", location: "active", sequence, threadId: thread.id }
        : { kind: "thread.updated", location: "active", sequence, thread });
    }
  }
  function append(threadId, role, text, id = crypto.randomUUID(), attachments) {
    const history = histories.get(threadId);
    if (history.messages.some((m) => m.id === id)) return;
    const payload = { threadId, role, id, text, createdBy: role, ...(attachments?.length && { attachments }) };
    history.messages.push(payload);
    const sequence = ++shell.snapshotSequence;
    for (const socket of sockets) {
      if (socket.stream === "thread" && socket.threadId === threadId)
        socket.chunk({ kind: "event", sequence, event: { threadId, type: "message.updated", payload } });
    }
  }
  add("chat-1", "Map the shoreline", "work");
  append("chat-1", "user", "Where did we leave off?");
  append("chat-1", "assistant", label + " has the latest route. The coastal path is ready to review.");
  add("other", "Plan the next walk", "scratch");
  append("other", "assistant", "A second conversation on " + label);
  return { id, label, machine, environment, config, shell, histories, sockets, add, emit, append };
}

export function remoteFixture() {
  const fedora = computer("fedora-1", "Fedora", "8897");
  const mac = computer("petars-macbook-pro", "MacBook", "8898");
  const pi = computer("pi", "Pi", "8894");
  const computers = [fedora, mac, pi];
  const machines = computers.map((host) => host.machine);
  // Everything asked over a socket is in frames, and what changes a chat in commands.
  const calls = [], frames = [], commands = [], errors = [];
  const find = (url) => computers.find((host) => host.machine.origin === url.origin.replace("wss:", "https:"));

  async function request(input, options) {
    const url = new URL(input);
    const host = find(url);
    const path = url.pathname;
    calls.push({ path, origin: url.origin, method: options.method });
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.ok(host);
    if (path === "/syl-phone/api/machines") return Response.json({ machines });
    if (path === "/syl-phone/api/pair-machine") {
      const { machine, label } = JSON.parse(options.body);
      assert.equal(label, "Syl Code Next");
      const entry = machines.find((m) => m.id === machine);
      return Response.json({ pairingUrl: entry.origin + "/pair#token=secret-bootstrap" });
    }
    if (path === "/syl-phone/api/pair") return Response.json({ url: "/pair#token=secret-bootstrap" });
    if (path === "/.well-known/t3/environment") return Response.json(host.environment);
    if (path === "/oauth/token") return Response.json({
      token_type: "DPoP", issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      access_token: "secret-token-" + host.id, expires_in: 3600,
      scope: "orchestration:read orchestration:operate",
    });
    assert.equal(options.headers.Authorization, "DPoP secret-token-" + host.id);
    assert.ok(options.headers.DPoP);
    if (path === "/api/auth/websocket-ticket/rpc") return Response.json({
      ticket: "secret-ticket-" + host.id, expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    assert.equal(options.headers["x-t3-orchestration-protocol"], "2");
    if (path === "/api/projects") {
      await host.delayProjects?.();
      if (host.denyProjects) return new Response("", { status: 401 });
      return Response.json({ projects: host.shell.projects });
    }
    if (path === "/api/orchestration/shell") {
      if (host.blockShell) return new Response("", { status: host.blockShell });
      const response = Response.json(host.shell);
      await host.delayShell?.();
      return response;
    }
    if (host.denyRead) {
      const status = host.denyRead;
      delete host.denyRead;
      return new Response("", { status });
    }
    const threadId = decodeURIComponent(path.split("/").at(-2));
    assert.ok(path.endsWith("/bounded"));
    await host.delayRead?.(threadId);
    return Response.json({
      snapshotSequence: host.shell.snapshotSequence, projection: host.histories.get(threadId),
      hasMoreHistory: host.partial ?? false,
    });
  }

  class Socket {
    constructor(address) {
      const url = new URL(address);
      this.host = find(url);
      assert.equal(url.searchParams.get("wsTicket"), "secret-ticket-" + this.host.id);
      this.host.sockets.add(this);
      queueMicrotask(() => this.onopen());
    }
    send(data) {
      const frame = JSON.parse(data);
      if (frame._tag === "Ping") return this.receive({ _tag: "Pong" });
      if (frame._tag !== "Request") return;
      frames.push({ machine: this.host.id, tag: frame.tag });
      queueMicrotask(() => {
        try {
          this.handle(frame);
        } catch (error) {
          errors.push(error);
          this.drop();
        }
      });
    }
    receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
    close() { this.host.sockets.delete(this); }
    drop() { this.onclose(); }
    chunk(...values) { this.receive({ _tag: "Chunk", requestId: "1", values }); }
    handle({ tag, id, payload }) {
      const host = this.host;
      const exit = (value) => this.receive({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } });
      if (tag === "server.getConfig") return exit(host.config);
      if (tag === "orchestration.subscribeShell" || tag === "orchestration.subscribeThread") {
        this.stream = payload.threadId ? "thread" : "shell";
        this.threadId = payload.threadId;
        assert.equal(payload.requestCompletionMarker, true);
        return this.chunk({ kind: "synchronized" });
      }
      if (tag === "orchestration.getThreadFamily") {
        assert.equal(host.config.shellThreadFamilies, true);
        return exit({
          snapshotSequence: host.shell.snapshotSequence,
          threads: host.shell.threads.filter((t) => t.id === payload.threadId),
        });
      }
      commands.push({ machine: host.id, tag, payload });
      const { threadId, projectId, modelSelection, initialMessage, type } = payload;
      if (host.intercept?.({ tag, payload, socket: this, exit, id })) return;
      const scratch = host.shell.projects.find((p) => p.workspaceRoot === host.config.scratchWorkspaceRoot);
      if (tag === "projects.ensureScratch") return exit({ projectId: scratch?.id });
      if (tag === "orchestration.launchThread") {
        const resumed = host.histories.has(threadId);
        if (!resumed) {
          const thread = host.add(threadId, payload.title, projectId, modelSelection);
          if (projectId === scratch?.id) thread.worktreePath = scratch.workspaceRoot + "/" + threadId;
          const projection = host.histories.get(threadId);
          const runId = crypto.randomUUID();
          projection.messages.push({
            id: initialMessage.messageId, threadId, runId, role: "user",
            text: initialMessage.text, createdBy: "user", attachments: initialMessage.attachments,
          });
          projection.runs.push({ id: runId, threadId, userMessageId: initialMessage.messageId,
            providerInstanceId: modelSelection.instanceId, modelSelection, status: "running" });
          if (host.delayListing) host.blockShell = host.delayListing;
          else host.emit(thread);
        }
        if (host.loseReceipt) return this.drop();
        return exit({ threadId, projection: host.histories.get(threadId), resumed });
      }
      assert.equal(tag, "orchestration.dispatchCommand");
      if (type === "message.dispatch") {
        assert.equal(this.threadId, threadId);
        host.append(threadId, "user", payload.text, payload.messageId, payload.attachments);
      } else {
        const { thread } = host.histories.get(threadId);
        assert.ok(type === "thread.settle" || type === "thread.unsettle");
        thread.settledOverride = type === "thread.settle" ? "settled" : "active";
        thread.settledAt = type === "thread.settle" ? new Date().toISOString() : null;
        host.emit(thread);
      }
      exit({ sequence: host.shell.snapshotSequence });
    }
  }
  return { fedora, mac, pi, machines, calls, frames, commands, errors, hostname, request, Socket };
}

// The computers that aren't connected open from the row at the bottom of the sidebar.
export async function openComputers(page) {
  const row = page.locator("#shelf [data-remote=computers]");
  if (await row.getAttribute("aria-expanded") !== "true") await row.click();
}
