import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { attachHosting } from "../desktop/hosting.mjs";
import { attachAgents, sessionScope } from "../desktop/agent-ipc.mjs";
import { installEditFixture } from "../desktop/edit-fixture.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { agentDefaults } from "../src/agent-options.mjs";
import { parseNextLink } from "../src/next-link.mjs";

function fixture(t, { provider = "Codex", named = true, path, project } = {}) {
  if (!path) {
    path = mkdtempSync(pathJoin(tmpdir(), "syl-named-fixture-"));
    t.after(() => rmSync(path, { recursive: true, force: true }));
  }
  const contents = new EventEmitter();
  const handlers = {};
  const states = [];
  const pending = [];
  const events = [];
  const approvals = [];
  const clipboard = [];
  const grant = project ?? { path: "/workspace/notes", root: "/workspace", device: "1", inode: "23" };
  const chat = {
    id: "chat-1", machineId: "local", title: "Notes", project: grant.path, model: provider,
    agent: { ...agentDefaults, account: named ? "Work" : "" }, mode: "Ask to edit",
    history: [{ role: "user", text: "Check" }, { role: "assistant", text: "Okay" }],
  };
  const snapshot = { selected: chat.id, rows: [{ chat }], grants: [grant] };
  const profile = named ? { path, device: "2", inode: "45" } : undefined;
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
  async function join() {
    assert.deepEqual(await invite(), {});
    const { host, signal } = events.at(-1);
    const link = parseNextLink(clipboard.at(-1));
    const { token, view } = await host.request("join", link.token, {}, signal);
    return { token, view, host, signal };
  }
  async function remote(client) {
    const { token, view, host, signal } = client ?? await join();
    const response = await host.request("reply", token, {
      id: randomUUID(), text: "Check the folder", version: view.revision,
    }, signal);
    assert.equal(response.view.receipt.status, "working");
    const { id, ticket, text } = pending.at(-1);
    return { id, linkTicket: ticket, text, turnId: randomUUID(), machineId: "local", provider,
      project: grant, options: chat.agent, editable: true, history: chat.history };
  }
  const run = (request) => handlers["syl:agent"](contents, request);
  return { contents, states, profile, hosting, invite, join, remote, clipboard, events, run, approvals,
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

test("leaving before claim cancels only that device's ticket", async (t) => {
  const { join, remote, states, hosting } = fixture(t);
  const a = await join();
  const b = await join();
  const { linkTicket, id, text } = await remote(a);
  await a.host.request("leave", a.token, {}, a.signal);
  assert.equal(a.signal.aborted, false);
  assert.equal(states.at(-1).devices, 1);
  assert.equal(hosting.claim(linkTicket, id, text), undefined);
  const { view } = await b.host.request("view", b.token, {}, b.signal);
  assert.equal(view.busy, false);
  const next = await remote({ ...b, view });
  assert.ok(hosting.claim(next.linkTicket, next.id, next.text));
});

test("leaving during approval blocks that launch while a second device stays connected", async (t) => {
  const { join, remote, run, approval } = fixture(t);
  const a = await join();
  const b = await join();
  const pending = run(await remote(a));
  const { signal, decide } = await approval;
  await a.host.request("leave", a.token, {}, a.signal);
  decide(false);
  const result = await pending;
  assert.equal(signal.aborted, true);
  assert.equal(result.stopped, true);
  assert.equal(result.interrupted, false);
  assert.equal(b.signal.aborted, false);
  assert.ok((await b.host.request("view", b.token, {}, b.signal)).view);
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

function isolatedLogin(t, provider) {
  const dir = realpathSync(mkdtempSync(pathJoin(tmpdir(), "syl-linked-login-")));
  const env = process.env;
  process.env = { HOME: dir, PATH: dir, TMPDIR: dir };
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const codex = provider === "Codex";
  const path = pathJoin(dir, codex ? ".codex" : ".claude");
  const key = codex ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
  const file = pathJoin(path, codex ? "auth.json" : ".credentials.json");
  const config = pathJoin(path, codex ? "config.toml" : "settings.json");
  mkdirSync(path);
  return { path, key, file, config };
}

for (const provider of ["Codex", "Claude Code"]) {
  for (const change of ["default directory", "default override", "default sign-in", "named sign-in", "named profile configuration"]) {
    test(provider + " revokes sharing after a changed " + change, async (t) => {
      const { path, key, file, config } = isolatedLogin(t, provider);
      writeFileSync(file, "fixture");
      const { remote, run, approvals, events, approval } = fixture(t, {
        provider, named: change.startsWith("named"), path,
      });
      const request = await remote();
      if (change === "default directory") {
        renameSync(path, path + "-previous");
        mkdirSync(path);
      } else if (change === "default override") {
        process.env[key] = path + "-new";
        mkdirSync(process.env[key]);
      } else if (change === "named profile configuration") writeFileSync(config, "new fixture");
      else writeFileSync(file, "different fixture");
      approval.then(({ decide }) => decide(false));
      const result = await run(request);
      assert.deepEqual(approvals, [], "changed login reached approval");
      assert.equal(result.stopped, true);
      assert.equal(events[0].signal.aborted, true);
    });
  }
}

for (const [provider, override] of [["Codex"], ["Codex", "OPENAI_API_KEY"], ["Claude Code", "ANTHROPIC_API_KEY"]]) {
  const source = override ? "a " + provider + " environment override" : "an unverifiable default profile";
  test(source + " requires renewed host permission even for reading", async (t) => {
    const { path, file } = isolatedLogin(t, provider);
    if (override) {
      writeFileSync(file, "fixture");
      process.env[override] = "fixture";
    }
    const { remote, run, approval, snapshot } = fixture(t, { provider, named: false, path });
    snapshot.rows[0].chat.mode = "Read only";
    const request = await remote();
    const result = run({ ...request, editable: false });
    const prompt = await Promise.race([approval, result.then(() => null)]);
    assert.ok(prompt, "unverifiable profile bypassed host permission");
    assert.equal(prompt.info.editable, false);
    assert.equal(prompt.info.confirmLogin, true);
    prompt.decide(false);
    assert.equal((await result).declined, true);
  });
}

for (const [provider, queued] of [["Codex", false], ["Claude Code", true]]) {
  test((queued ? "queued" : "local") + " approval after a login change keeps the answer on the host", async (t) => {
    const { file } = isolatedLogin(t, provider);
    const root = process.env.HOME;
    const project = pathJoin(root, "notes");
    mkdirSync(project);
    const access = projectAccess();
    await access.choose(root);
    await access.perform("open", root, project);
    const grant = await access.verifyGrant(root, project);
    const bin = await installEditFixture(root);
    process.env.PATH = bin;
    writeFileSync(pathJoin(project, ".fixture"), bin);
    writeFileSync(file, "original");
    const { run, join, approval, hosting, snapshot } = fixture(t, { provider, named: false, project: grant });
    const { host, signal, token } = await join();
    const { chat } = snapshot.rows[0];
    const text = "Local edits in a shared chat";
    const result = run({
      id: chat.id, turnId: randomUUID(), machineId: "local", provider, text,
      project: grant, history: chat.history, options: chat.agent, editable: true,
      expectedScope: queued ? sessionScope(grant, provider, undefined, chat.agent, true) : undefined,
    });
    const choice = await approval;
    assert.equal(choice.info.shared, undefined);
    writeFileSync(file, "changed during local approval");
    choice.decide(true);
    const { answer } = await result;
    assert.equal(answer, "Updated sample.txt");
    assert.ok(signal.aborted, "local launch kept a link to a different sign-in");
    chat.history.push({ role: "user", text }, { role: "assistant", text: answer });
    hosting.saved(snapshot);
    assert.deepEqual(await host.request("view", token, {}, signal), { error: "ended" });
  });
}

test("a profile change before saving a completed reply keeps it off the link", async (t) => {
  const { file } = isolatedLogin(t, "Codex");
  writeFileSync(file, "original");
  const { join, snapshot, hosting } = fixture(t, { named: false });
  const { host, token, signal } = await join();
  writeFileSync(file, "changed after launch");
  snapshot.rows[0].chat.history.push({ role: "user", text: "Local" }, { role: "assistant", text: "Private" });
  hosting.saved(snapshot);
  const result = await host.request("view", token, {}, signal);
  assert.equal(result.error, "ended", "post-launch profile change exposed a new answer");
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
