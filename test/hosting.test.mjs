import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { attachHosting } from "../desktop/hosting.mjs";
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
  const manage = (action, value, options, sender = contents) => handlers["syl:hosting"](sender, action, value, options);
  const invite = (sender, options) => manage("invite", chat.id, options, sender);
  async function join(options) {
    assert.deepEqual(await invite(contents, options), {});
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
  return { contents, states, profile, hosting, invite, join, remote, clipboard, events, run, approvals, manage,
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

test("only the owner can name and remove a device or cancel its unredeemed link", async (t) => {
  const { manage, clipboard, invite, join, states, run, approval, remote } = fixture(t);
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
  const pending = run(await remote(client));
  const { signal, decide } = await approval;
  assert.deepEqual(await manage("revoke", id), {});
  decide(true);
  assert.equal(signal.aborted, true);
  assert.equal((await pending).stopped, true);
  assert.equal(states.at(-1).devices, 1);
  assert.ok((await second.host.request("view", second.token, {}, second.signal)).view);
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
  const open = (key) => host.request("join", key, {}, signal);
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
