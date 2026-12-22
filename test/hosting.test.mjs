import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { attachHosting } from "../desktop/hosting.mjs";
import { taskFixture } from "../desktop/task-fixture.mjs";
import { profileKey } from "../desktop/agent-accounts.mjs";
import { attachTasks } from "../desktop/task-ipc.mjs";
import { deliverTask } from "../src/task-data.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";
import { attachAgents, sessionScope } from "../desktop/agent-ipc.mjs";
import { installEditFixture } from "../desktop/edit-fixture.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { agentDefaults } from "../src/agent-options.mjs";
import { TurnQueue } from "../src/turn-queue.mjs";
import { joinChat } from "../src/next-client.mjs";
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
  // Who the CLI says is signed in.
  const signedIn = { name: "me", ask: async () => signedIn.name };
  const chat = {
    id: "chat-1", machineId: "local", title: "Notes", project: grant.path, model: provider,
    agent: { ...agentDefaults, account: named ? "Work" : "" }, mode: "Auto",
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
    if (name === "syl:task-state") contents.emit("tasks", structuredClone(message.tasks));
  };
  const hosting = attachHosting({
    ...bridge, signedIn: signedIn.ask, load: () => structuredClone(snapshot), copy: (link) => clipboard.push(link),
    async listen(host, options) {
      events.push({ host, ...options });
      return "https://work.test-net.ts.net:8899";
    },
  });
  const approval = Promise.withResolvers();
  attachAgents({
    ...bridge, hosting, owner: signedIn.ask, previous: async () => snapshot.rows[0].chat.agentSession,
    approve(info, signal, text) {
      approvals.push(info);
      const wait = Promise.withResolvers();
      approval.resolve({ info, signal, text, decide: wait.resolve });
      return wait.promise;
    },
  });
  t.after(hosting.stop);
  const manage = (action, value, options, sender = contents) => handlers["syl:hosting"](sender, action, value, options);
  const invite = (sender, options) => manage("invite", chat.id, options, sender);
  async function join(options) {
    assert.deepEqual(await invite(contents, options), {});
    const { host, signal } = events.at(-1);
    const link = parseNextLink(clipboard.at(-1));
    const { token, view } = await host.request("join", link.token, { accessLevels: true }, signal);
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
      project: grant, options: chat.agent, editable: "auto", history: chat.history };
  }
  const run = (request) => handlers["syl:agent"](contents, request);
  return { bridge, handlers, contents, states, profile, hosting, invite, join, remote, clipboard, events, run, approvals, manage,
    approval: approval.promise, snapshot, signedIn };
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
    id: "chat-1", title: "Notes", project: "/workspace/notes", editable: "auto", devices: 0, starting: true,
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

test("only the owner can name and remove a device or cancel its unredeemed link", async (t) => {
  const { manage, clipboard, invite, join, states, run, approval, remote } = await readOnly(t, "Codex");
  const client = await join({ name: "Tablet", minutes: 15 });
  const second = await join();
  const { id, name } = states.at(-1).paired[0];
  assert.equal(name, "Tablet");
  assert.ok((await manage("rename", id, "Wrong", {})).error);
  assert.ok((await manage("revoke", id, undefined, {})).error);
  assert.deepEqual(await manage("rename", id, "Office"), {});
  assert.equal(states.at(-1).paired[0].name, "Office");
  assert.deepEqual(await invite(), {});
  const unused = states.at(-1).invitation;
  assert.ok((await invite(undefined, { name: "Office" })).error);
  assert.equal(states.at(-1).invitation.id, unused.id);
  assert.deepEqual(await manage("revoke", unused.id), {});
  assert.ok(!JSON.stringify(states).includes(client.token));
  assert.ok(clipboard.every((link) => !JSON.stringify(states).includes(parseNextLink(link).token)));
  const pending = run({ ...await remote(client), editable: false, project: null });
  const { signal, decide } = await approval;
  assert.deepEqual(await manage("revoke", id), {});
  decide(true);
  assert.equal(signal.aborted, true);
  assert.equal((await pending).stopped, true);
  assert.equal(states.at(-1).devices, 1);
  assert.ok((await second.host.request("view", second.token, {}, second.signal)).view);
});

test("stopping sharing while a linked request awaits approval prevents startup", async (t) => {
  const { approval, hosting, remote, run, states } = await readOnly(t, "Codex");
  const request = { ...await remote(), editable: false, project: null };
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
  const { join, remote, run, approval } = await readOnly(t, "Codex");
  const a = await join();
  const b = await join();
  const pending = run({ ...await remote(a), editable: false, project: null });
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

for (const [mode, editable, flag] of [
  ["Auto", "auto", "--approve-for-me"], ["Full access", "full", "--dangerously-bypass-approvals-and-sandbox"],
]) {
  test("a verified linked message in " + mode + " runs with the chat's mode without host approval", async (t) => {
    const { file } = isolatedLogin(t, "Codex");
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
    const { run, join, remote, approvals, snapshot } = fixture(t, { named: false, project: grant });
    snapshot.rows[0].chat.mode = mode;
    const response = await run({ ...await remote(await join()), editable });
    assert.deepEqual(approvals, []);
    assert.equal(response.answer, "Updated sample.txt");
    assert.equal(readFileSync(pathJoin(project, "sample.txt"), "utf8"), "Codex edit");
    const [call] = readFileSync(pathJoin(bin, "calls"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(call.args.includes(flag), call.args.join(" "));
  });
}

test("a different account folder or permissions revokes access before the agent starts", async (t) => {
  for (const change of ["profile", false, "full"]) {
    const { remote, run, approvals, profile, events } = fixture(t);
    const request = await remote();
    if (change === "profile") profile.inode = "46";
    else request.editable = change;
    assert.equal((await run(request)).stopped, true);
    assert.deepEqual(approvals, []);
    assert.equal(events[0].signal.aborted, true);
  }
});

test("a chat whose session predates Auto is shared only after a message replaces that session", async (t) => {
  const grant = { path: "/workspace/notes", root: "/workspace", device: "1", inode: "23" };
  for (const saved of [true, false, "stale", "auto"]) {
    const { snapshot, invite, profile, events } = fixture(t);
    writeFileSync(pathJoin(profile.path, "auth.json"), "fixture");
    const { chat } = snapshot.rows[0];
    chat.agent.remember = true;
    const options = { ...chat.agent, profile: undefined };
    const scope = saved === "stale" ? "0".repeat(64) : sessionScope(grant, "Codex", profile, options, saved);
    chat.agentSession = { id: randomUUID(), scope };
    const result = await invite();
    if (saved === "auto") assert.deepEqual(result, {});
    else {
      assert.match(result.error, saved === "stale" ? /agent account/ : /Send one message/, String(saved));
      assert.equal(events.length, 0);
    }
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
  test("a " + provider + " chat with a keychain sign-in can be shared with its session, and only for the same account", async (t) => {
    isolatedLogin(t, provider);
    const project = pathJoin(process.env.HOME, "Notes");
    mkdirSync(project);
    const { dev, ino } = statSync(project);
    const grant = { path: project, root: project, device: String(dev), inode: String(ino) };
    const bin = await installEditFixture(process.env.HOME);
    writeFileSync(pathJoin(project, ".fixture"), bin);
    process.env.PATH = bin;
    const { snapshot, invite, run, hosting, signedIn } = fixture(t, { provider, named: false, project: grant });
    const { chat } = snapshot.rows[0];
    chat.agent.remember = true;
    const reply = await run({ id: chat.id, machineId: "local", turnId: randomUUID(), provider, project: grant,
      options: chat.agent, editable: "auto", history: [], text: "Check the folder" });
    assert.equal(reply.error, undefined);
    assert.notEqual(reply.session.scope, reply.scope);
    chat.agentSession = reply.session;
    assert.deepEqual(await invite(), {});
    hosting.stop();
    signedIn.name = "someone else";
    assert.match((await invite()).error, /agent account/);
    // The next message replaces these sessions, which would end the link.
    signedIn.name = "";
    assert.match((await invite()).error, /Send one message/);
    signedIn.name = "me";
    chat.agentSession = { ...reply.session, scope: reply.scope };
    assert.match((await invite()).error, /Send one message/);
  });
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
  test((queued ? "queued" : "local") + " turn after a login change ends sharing and prevents launch", async (t) => {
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
    const { run, join, approvals, hosting, snapshot } = fixture(t, { provider, named: false, project: grant });
    const { host, signal, token } = await join();
    const { chat } = snapshot.rows[0];
    const text = "Local edits in a shared chat";
    // The turn has computed its identity. Change the login before it launches.
    const checkScope = hosting.checkScope;
    hosting.checkScope = (...args) => {
      hosting.checkScope = checkScope;
      writeFileSync(file, "changed before launch");
      return checkScope(...args);
    };
    const result = await run({
      id: chat.id, turnId: randomUUID(), machineId: "local", provider, text,
      project: grant, history: chat.history, options: chat.agent, editable: "auto",
      expectedScope: queued ? sessionScope(grant, provider, undefined, chat.agent, "auto") : undefined,
    });
    assert.deepEqual(approvals, []);
    assert.match(result.error, /sign-in changed/);
    assert.ok(!existsSync(pathJoin(bin, "calls")));
    assert.ok(signal.aborted, "a link survived the change of sign-in");
    assert.equal(chat.history.length, 2);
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

for (const operation of ["join", "reconnect", "reply", "named account change"]) {
  test(operation + " rechecks identity on an idle share without a save", async (t) => {
    const { path, file } = isolatedLogin(t, "Codex");
    writeFileSync(file, "original");
    const { invite, events, profile, clipboard } = fixture(t, { named: operation === "named account change", path });
    assert.deepEqual(await invite(), {});
    const { host, signal } = events[0];
    const open = () => joinChat(clipboard.at(-1), async (url, { headers, signal, body }) => {
      const action = new URL(url).pathname.split("/").at(-1);
      const response = await host.request(action, headers.Authorization.slice(7), JSON.parse(body), signal);
      return Response.json(response, { status: response.error === "ended" ? 401 : 200 });
    });
    const connected = await open();
    assert.equal((await connected.read()).view.messages.length, 2);
    assert.deepEqual(await invite(), {});
    if (profile) profile.path = path + "-changed";
    else writeFileSync(file, "a different sign-in");
    const result = operation === "join" ? await open() : operation === "reply"
      ? await connected.reply({ id: randomUUID(), text: "Check", version: connected.view.revision })
      : await connected.read();
    assert.equal(result.error, "ended", "idle access survived the account change");
    assert.ok(signal.aborted);
    assert.equal((await connected.read()).error, "ended");
    assert.equal((await open()).error, "ended");
  });
}

test("a key is checked again if it was used, replaced or withdrawn during validation", async (t) => {
  const { invite, events, clipboard } = fixture(t);
  assert.deepEqual(await invite(), {});
  const { host, signal } = events[0];
  const open = (key) => host.request("join", key, { accessLevels: true }, signal);
  const pending = open(parseNextLink(clipboard[0]).token);
  const key = host.invite();
  assert.deepEqual(await pending, { error: "ended" });
  const results = await Promise.all([open(key), open(key)]);
  assert.equal(results.filter((r) => r.error === "ended").length, 1);
  const { token, view } = results.find((r) => r.token);
  const other = await open(host.invite());
  const reply = host.request("reply", token, { id: randomUUID(), text: "Check", version: view.revision }, signal);
  await host.request("leave", token, {}, signal);
  assert.deepEqual(await reply, { error: "ended" });
  assert.equal((await host.request("view", other.token, {}, signal)).view.busy, false);
});

test("a pending read rechecks the sign-in before returning to a device", async (t) => {
  const { file } = isolatedLogin(t, "Codex");
  writeFileSync(file, "original");
  const { join } = fixture(t, { named: false });
  const a = await join();
  const b = await join();
  const waiting = Promise.withResolvers();
  const { signal } = new AbortController();
  const listen = signal.addEventListener.bind(signal);
  t.mock.method(signal, "addEventListener", (...args) => {
    listen(...args);
    waiting.resolve();
  });
  const read = a.host.request("view", a.token, { after: a.view.revision }, signal);
  await waiting.promise;
  writeFileSync(file, "replacement sign-in");
  await b.host.request("leave", b.token, {}, b.signal);
  assert.deepEqual(await read, { closed: true }, "waiting reader received a view after an account change");
  assert.ok(a.signal.aborted);
});

async function readOnly(t, provider) {
  isolatedLogin(t, provider);
  process.env.PATH = await installEditFixture(process.env.HOME);
  const f = fixture(t, { named: false, provider });
  const { chat } = f.snapshot.rows[0];
  chat.mode = "Read only";
  chat.project = null;
  return f;
}

test("a new share cannot adopt work started under a previous sign-in", async (t) => {
  const { file } = isolatedLogin(t, "Codex");
  writeFileSync(file, "original");
  const { snapshot, join, invite, hosting, events } = fixture(t, { named: false });
  const row = snapshot.rows[0];
  await join();
  row.inFlight = { source: "link" };
  hosting.saved(snapshot);
  writeFileSync(file, "a different sign-in");
  hosting.saved(snapshot);
  assert.ok(events[0].signal.aborted);
  assert.match((await invite()).error ?? "", /finish/, "shared an earlier linked turn under the new login");
  row.inFlight = "Local work";
  assert.match((await invite()).error ?? "", /finish/, "shared an earlier local turn under the new login");
  assert.equal(events.length, 1);
  delete row.inFlight;
  assert.ok((await join()).token);
});

test("a local turn ends an unverifiable share before the next save can publish it", async (t) => {
  const { snapshot, join, hosting } = await readOnly(t, "Codex");
  const { signal } = await join();
  snapshot.rows[0].queue = ["Later"];
  hosting.saved(snapshot);
  assert.equal(signal.aborted, false);
  snapshot.rows[0].inFlight = "Local";
  hosting.saved(snapshot);
  assert.ok(signal.aborted);
});

test("an automatic follow-up with an unverifiable sign-in stays local", async (t) => {
  const { run, join, remote, approval, approvals, hosting, snapshot } = await readOnly(t, "Claude Code");
  const client = await join();
  const request = { ...await remote(client), editable: false, project: null };
  const queue = new TurnQueue();
  const first = queue.begin(request.text, true);
  const started = run(request);
  const consent = await approval;
  assert.ok(consent.info.confirmLogin);
  assert.ok(queue.enqueue("Private follow-up"));
  consent.decide(true);
  const response = await started;
  assert.equal(response.answer, "Read only");
  const next = queue.finish(first, response, "");
  assert.equal(next.advance, true);
  const { history } = snapshot.rows[0].chat;
  history.push({ role: "user", text: request.text }, { role: "assistant", text: response.answer });
  hosting.saved(snapshot);
  client.host.finish(request.linkTicket, "sent");
  assert.equal((await client.host.request("view", client.token, {}, client.signal)).view.receipt.status, "sent");
  const local = queue.begin(queue.items.shift().text);
  const result = await run({
    ...request, linkTicket: undefined, turnId: local.turnId, text: local.text, history, expectedScope: next.scope,
  });
  assert.equal(result.answer, "Read only");
  assert.equal(approvals.length, 1);
  assert.ok(client.signal.aborted, "guest retained access to the unverifiable follow-up");
  history.push({ role: "user", text: local.text }, { role: "assistant", text: result.answer });
  hosting.saved(snapshot);
  assert.deepEqual(await client.host.request("view", client.token, {}, client.signal), { error: "ended" });
});

test("expiry during approval cancels startup without waiting for a timer", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { run, join, remote, approval } = await readOnly(t, "Codex");
  const client = await join();
  now = 8 * 3600_000 - 200;
  const result = run({ ...await remote(client), editable: false, project: null });
  const { decide } = await approval;
  now += 400;
  decide(true);
  const response = await result;
  assert.ok(!existsSync(pathJoin(process.env.PATH, "calls")), "late approval launched the provider");
  assert.equal(response.stopped, true);
  assert.equal(response.interrupted, false);
  assert.ok(client.signal.aborted);
});

test("one device timing out during approval blocks that launch and leaves the other device linked", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const { run, join, remote, approval, states } = await readOnly(t, "Codex");
  const a = await join({ minutes: 15 });
  const b = await join({ minutes: 60 });
  const result = run({ ...await remote(a), editable: false, project: null });
  const { decide } = await approval;
  now += 15 * 60_000;
  decide(true);
  assert.equal((await result).stopped, true);
  assert.ok(!existsSync(pathJoin(process.env.PATH, "calls")));
  assert.equal(states.at(-1).devices, 1);
  assert.ok((await b.host.request("view", b.token, {}, b.signal)).view);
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

async function delegated(t, verified) {
  const { project, profile, cleanup } = await taskFixture();
  t.after(cleanup);
  const login = pathJoin(profile, "auth.json");
  if (verified) writeFileSync(login, "fixture");
  const access = projectAccess();
  const root = await access.choose(project);
  await access.perform("open", root, project);
  const grant = await access.verifyGrant(root, project);
  const { bridge, handlers, contents, snapshot, hosting, invite, join, profile: account } =
    fixture(t, { project: grant, path: profile });
  const [row] = snapshot.rows;
  row.chat.mode = "Read only";
  row.chat.taskKey = randomUUID();
  row.chat.agent.profile = profileKey("Codex", "Work", account);
  Object.assign(row, { draft: "", settled: false });
  Object.assign(snapshot, { version: 1, projects: [{ root, path: project }] });
  const workspace = createWorkspaceStore(profile);
  workspace.save(snapshot);
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const completed = Promise.withResolvers();
  contents.on("tasks", ([task]) => {
    if (task?.stage === "failed") started.reject(new Error(task.answer));
    if (task?.answer) completed.resolve(task);
  });
  const options = {
    ...bridge, profile, hosting, load: workspace.load,
    run(input) {
      assert.equal(input.beforeStart(), true);
      started.resolve();
      return response.promise;
    },
  };
  const controller = attachTasks(options);
  const call = (...args) => handlers["syl:tasks"](contents, ...args);
  async function launch() {
    const result = await call("start", { parent: row.chat.id, parentKey: row.chat.taskKey, text: "Review these notes" });
    assert.ok(result.id, result.error);
    await started.promise;
  }
  function deliver(task, tasks = controller) {
    assert.ok(deliverTask(row.chat, task));
    workspace.save(snapshot);
    tasks.saved(snapshot);
    hosting.saved(snapshot);
    assert.equal(workspace.load().rows[0].chat.history.at(-1).text, "Delegated answer");
  }
  async function finish() {
    response.resolve({ answer: "Delegated answer" });
    return completed.promise;
  }
  return { login, account, invite, join, launch, finish, deliver, call, options };
}

for (const when of ["before launch", "while running", "before delivery"]) {
  test("a delegated answer stays local for an unverifiable link opened " + when, async (t) => {
    const { join, launch, finish, deliver } = await delegated(t, false);
    let client;
    if (when === "before launch") client = await join();
    await launch();
    const closedAtLaunch = client?.signal.aborted;
    if (when === "while running") client = await join();
    const result = await finish();
    if (when === "before delivery") client = await join();
    deliver(result);
    const { host, token, signal } = client;
    assert.deepEqual(await host.request("view", token, {}, signal), { error: "ended" });
    if (when === "before launch") assert.ok(closedAtLaunch);
    assert.equal((await join()).view.messages.at(-1).text, "Delegated answer");
  });
}

for (const when of ["before launch", "while running"]) {
  test("a verified link opened " + when + " receives a matching delegated answer", async (t) => {
    const { join, launch, finish, deliver } = await delegated(t, true);
    const client = when === "before launch" && await join();
    await launch();
    const { host, token, signal } = client || await join();
    deliver(await finish());
    assert.deepEqual((await host.request("view", token, {}, signal)).view.messages.at(-1),
      { role: "assistant", text: "Delegated answer" });
  });
}

for (const change of ["sign-in", "account scope"]) {
  test("a different verified " + change + " cannot adopt a running delegated task", async (t) => {
    const { invite, join, launch, finish, deliver, login, account } = await delegated(t, true);
    await launch();
    if (change === "sign-in") {
      writeFileSync(login, "new fixture");
      assert.match((await invite()).error, /account/);
      deliver(await finish());
      assert.match((await invite()).error, /account/);
      return;
    }
    account.inode = "46";
    const { host, token, signal } = await join();
    deliver(await finish());
    assert.deepEqual(await host.request("view", token, {}, signal), { error: "ended" });
  });
}

test("a restored delegated answer has no live launch identity and stays local", async (t) => {
  const { join, launch, finish, deliver, options, call } = await delegated(t, true);
  await launch();
  await finish();
  const restored = attachTasks(options);
  const { host, token, signal } = await join();
  const { tasks } = await call("list");
  deliver(tasks[0], restored);
  assert.deepEqual(await host.request("view", token, {}, signal), { error: "ended" });
});
