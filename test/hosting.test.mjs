import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { attachHosting } from "../desktop/hosting.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { agentDefaults } from "../src/agent-options.mjs";
import { parseNextLink } from "../src/next-link.mjs";

function fixture(t) {
  const contents = new EventEmitter();
  const handlers = {};
  const states = [];
  const pending = [];
  const events = [];
  const approvals = [];
  const clipboard = [];
  const grant = { path: "/workspace/notes", root: "/workspace", device: "1", inode: "23" };
  const chat = {
    id: "chat-1", machineId: "local", title: "Notes", project: grant.path, model: "Codex",
    agent: { ...agentDefaults, account: "Work" }, mode: "Ask to edit",
    history: [{ role: "user", text: "Check" }, { role: "assistant", text: "Okay" }],
  };
  const snapshot = { selected: chat.id, rows: [{ chat }], grants: [grant] };
  const profile = { path: "/other", device: "2", inode: "45" };
  const bridge = {
    contents, trusted: (e) => e === contents,
    verifyGrant: async () => grant,
    accounts: { resolve: async () => profile },
    ipcMain: { handle(name, fn) { handlers[name] = fn; } },
  };
  contents.isDestroyed = () => false;
  contents.send = (name, message) => {
    if (name === "syl:sharing") states.push(message);
    if (name === "syl:incoming") pending.push(message);
  };
  const hosting = attachHosting({
    ...bridge, load: () => structuredClone(snapshot), copy: (link) => clipboard.push(link),
    async listen(host, options) {
      events.push({ host, ...options });
      return "https://work.test-net.ts.net:8899";
    },
  });
  const approval = Promise.withResolvers();
  attachAgents({
    ...bridge, hosting,
    approve(info, signal, text) {
      approvals.push(info);
      const wait = Promise.withResolvers();
      approval.resolve({ info, signal, text, decide: wait.resolve });
      return wait.promise;
    },
  });
  t.after(hosting.stop);
  const invite = (sender = contents) => handlers["syl:hosting"](sender, "invite", chat.id);
  async function remote() {
    assert.deepEqual(await invite(), {});
    const { host, signal } = events.at(-1);
    const link = parseNextLink(clipboard.at(-1));
    const { token, view } = await host.request("join", link.token, {}, signal);
    const response = await host.request("reply", token, {
      id: randomUUID(), text: "Check the folder", version: view.revision,
    }, signal);
    assert.equal(response.view.receipt.status, "working");
    const { id, ticket, text } = pending[0];
    return { id, linkTicket: ticket, text, turnId: randomUUID(), machineId: "local", provider: "Codex",
      project: grant, options: chat.agent, editable: true, history: chat.history };
  }
  const run = (request) => handlers["syl:agent"](contents, request);
  return { contents, states, profile, hosting, invite, remote, clipboard, events, run, approvals,
    approval: approval.promise, snapshot };
}

test("hosting requires a trusted invitation and stops even during asynchronous startup", async (t) => {
  const { contents, states, events, invite, clipboard, hosting, snapshot } = fixture(t);
  assert.ok((await invite({})).error);
  snapshot.selected = "another";
  assert.ok((await invite()).error);
  snapshot.selected = "chat-1";
  assert.deepEqual(events, []);
  const starting = invite();
  assert.deepEqual(states[0], {
    id: "chat-1", title: "Notes", project: "/workspace/notes", editable: true, devices: 0, starting: true,
  });
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.ok((await starting).error);
  assert.deepEqual(clipboard, []);
  assert.equal(states.at(-1), null);
  assert.deepEqual(await invite(), {});
  assert.equal(events.length, 1);
  assert.equal(clipboard.length, 1);
  events[0].onExit();
  assert.equal(events[0].signal.aborted, true);
  assert.equal(states.at(-1), null);
  hosting.stop();
});

test("stopping sharing while a linked edit awaits approval prevents startup", async (t) => {
  const { approval, hosting, remote, run, states } = fixture(t);
  const request = await remote();
  assert.equal(states.at(-1).devices, 1);
  assert.match((await run({ ...request, text: "Changed" })).error, /expired/);
  const pending = run(request);
  const { signal, text, info, decide } = await approval;
  assert.equal(info.shared, true);
  assert.equal(text, request.text);
  hosting.stop();
  decide(true);
  assert.equal(signal.aborted, true);
  const result = await pending;
  assert.equal(result.stopped, true);
  assert.equal(result.interrupted, false);
  assert.match((await run(request)).error, /expired/);
});

test("a different account folder or permissions revokes access before the agent starts", async (t) => {
  for (const change of ["profile", "permission"]) {
    const { remote, run, approvals, profile, events } = fixture(t);
    const request = await remote();
    if (change === "profile") profile.inode = "46";
    else request.editable = false;
    assert.equal((await run(request)).stopped, true);
    assert.deepEqual(approvals, []);
    assert.equal(events[0].signal.aborted, true);
  }
});

test("host teardown and closing a chat invalidate an outstanding ticket", async (t) => {
  for (const event of ["destroyed", "render-process-gone", "close"]) {
    const { remote, run, contents, snapshot, hosting, approvals } = fixture(t);
    const request = await remote();
    if (event === "close") {
      snapshot.rows[0].settled = true;
      hosting.saved(snapshot);
    } else contents.emit(event);
    assert.match((await run(request)).error, /expired/);
    assert.deepEqual(approvals, []);
  }
});
