import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { attachTransfers } from "../desktop/transfer-ipc.mjs";
import { hostFixture } from "../desktop/host-fixture.mjs";
import { createSession } from "../src/session.mjs";

const sender = "studio-mac";
const copy = { version: 1, title: "Trail", messages: [{ role: "user", text: "Map" }] };

function fixture(t) {
  const net = hostFixture();
  const contents = new EventEmitter();
  const events = [], links = [], calls = [];
  const owner = {};
  let invoke;
  contents.isDestroyed = () => false;
  contents.send = (name, value) => {
    assert.equal(name, "syl:transfer-event");
    events.push(value);
  };
  const dispose = attachTransfers({
    contents, sender, trusted: (event) => event === owner, copyLink: (link) => links.push(link),
    ipcMain: { handle(name, callback) { assert.equal(name, "syl:transfer"); invoke = callback; } },
    verifyGrant(root, path) {
      if (root !== "/private" || !["/private/Trail", "/private/No project"].includes(path)) throw new Error("Moved");
      return { root, path };
    },
    tunnel: net.tunnel,
    async request(url, options) {
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.referrerPolicy, "no-referrer");
      assert.equal(options.cache, "no-store");
      assert.equal(new URL(url).hash, "");
      calls.push([url, options]);
      return net.forward(url, options);
    },
  });
  t.after(dispose);
  return { ...net, calls, events, links, contents, invoke, call: (...args) => invoke(owner, ...args) };
}

test("one private receiving link accepts one exact copy and repeated delivery is idempotent", async (t) => {
  const { call, invoke, calls, events, links, routes, forward, origin } = fixture(t);
  assert.ok((await invoke({}, "receive", "wrong")).error);
  assert.equal(routes.length, 0);
  assert.ok((await call("receive", "wrong", { path: "/moved" })).error);
  assert.equal(routes.length, 0);
  const result = await call("receive", "request", { root: "/private", path: "/private/Trail" });
  assert.ok(result.until > Date.now());
  assert.ok((await call("receive", "another")).error);
  const [link] = links;
  assert.match(link, /\/#receive=[a-zA-Z0-9_-]{43}$/);
  assert.equal(links.length, 1);
  assert.equal((await forward(origin + "/")).status, 404);
  for (const input of [null, link.replace("https:", "http:"), link.replace("#receive", "#join"),
    link.replace(".ts.net", ".invalid"), link.replace("8899", "8894"), link + "&copy=x"]) {
    assert.ok((await call("check", input)).error);
  }
  assert.equal(calls.length, 0);
  assert.match((await call("check", link.slice(0, -43) + "a".repeat(43))).error, /ended/);
  assert.deepEqual(await call("check", link), { host: "fedora.studio-tail.ts.net", project: "Trail", sender });
  const [, options] = calls.at(-1);
  assert.equal(options.body, "{}");
  assert.equal((await forward(origin + "/api/view", options)).status, 404);
  for (const invalid of [copy, { sender: "X\n", copy }, { sender: "a".repeat(64), copy },
    { sender, copy, draft: "private" }, { sender, copy: { ...copy, draft: "private" } }]) {
    assert.equal((await forward(origin + "/api/transfer", { ...options, body: JSON.stringify(invalid) })).status, 400);
  }
  assert.equal(events.length, 0);
  assert.ok((await invoke({}, "send", link, copy)).error);
  assert.ok((await call("send", link, { ...copy, path: "/hidden" })).error);
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    forward(origin + "/api/transfer", { ...options, body: JSON.stringify({ sender, copy }) })));
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(await call("send", link, copy), { received: true });
  assert.match((await call("send", link, { ...copy, title: "Another" })).error, /different/);
  assert.equal((await forward(origin + "/api/transfer", { ...options,
    body: JSON.stringify({ sender: "other", copy }) })).status, 409);
  assert.deepEqual(events, [{ id: "request", sender, copy }]);
  await call("stop", "wrong");
  assert.equal(routes[0].signal.aborted, false);
  await call("stop", "request");
  assert.equal(routes[0].signal.aborted, true);
  assert.ok((await call("send", link, copy)).error);
  assert.equal(events.length, 1);
});

test("incoming transfers show the self-reported source for review", async (t) => {
  const { call, events, links } = fixture(t);
  await call("receive", "incoming");
  assert.deepEqual(await call("send", links[0], copy), { received: true });
  assert.deepEqual(events, [{ id: "incoming", sender, copy }]);
});

test("No project differs from a folder called No project", async (t) => {
  const { call, links } = fixture(t);
  await call("receive", "folder", { root: "/private", path: "/private/No project" });
  const folder = await call("check", links[0]);
  await call("stop", "folder");
  await call("receive", "none");
  const none = await call("check", links[1]);
  assert.notEqual(none.project, folder.project);
  assert.equal(none.project, null);
  assert.equal(folder.project, "No project");
});

test("expiry, replacement and navigating away invalidate the receiving link", async (t) => {
  const { call, events, links, routes, contents } = fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { until } = await call("receive", "one");
  const [link] = links;
  assert.equal((await call("check", link)).project, null);
  now = until;
  assert.match((await call("send", link, copy)).error, /ended/);
  await call("stop", "one");
  await call("receive", "two");
  assert.notEqual(links.at(-1), link);
  assert.match((await call("check", link)).error, /ended/);
  assert.deepEqual(events, []);
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.ok(routes.every((route) => route.signal.aborted));
});

test("a transferred chat keeps the explicit local project and stays independent of the source", () => {
  const machines = ["local", "fedora"].map((id) => ({ id, online: true, kind: "computer" }));
  const session = createSession({ machines, localMachineId: "local", chats: [] });
  const project = { machineId: "local", path: "/work/Trail" };
  assert.equal(session.continueHere(copy, assert.fail, { ...project, machineId: "fedora" }).ok, false);
  assert.equal(session.continueHere(copy, assert.fail, { machineId: "local" }).ok, false);
  assert.equal(session.continueHere(copy, () => { throw new Error("Disk full"); }, project).ok, false);
  assert.equal(session.snapshot().length, 0);
  const { chat } = session.continueHere(copy, undefined, project);
  assert.equal(chat.project, project.path);
  assert.equal(chat.machineId, "local");
  assert.equal(chat.agentSession, undefined);
  assert.ok(session.send({ ref: chat, text: "Only here" }).ok);
  assert.equal(copy.messages.length, 1);
  assert.equal(session.snapshot()[0].chat.history.length, 2);
});
