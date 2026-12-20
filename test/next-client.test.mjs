import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { attachLinkedChats } from "../desktop/linked-ipc.mjs";
import { joinChat } from "../src/next-client.mjs";

const origin = "https://fedora.test-net.ts.net:8899";
const token = "T".repeat(43);
const invite = "I".repeat(43);
const link = origin + "/#join=" + invite;
const view = {
  revision: 1, title: "Check the log", project: "Notes", agent: "Codex", editable: false,
  messages: [{ role: "user", text: "What failed?" }], busy: false, receipt: null, earlier: false,
};
const message = { id: randomUUID(), version: 1, text: "Tell me more" };

test("exchange the fragment once and use only the replacement capability for this origin", async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, ...options });
    if (url.endsWith("/join")) return Response.json({ token, view });
    if (url.endsWith("/view")) return Response.json({ unchanged: true });
    if (url.endsWith("/reply")) return Response.json({ view }, { status: 409 });
    return Response.json({});
  };
  const client = await joinChat(link, request);
  assert.equal(client.label, "fedora");
  assert.deepEqual(await client.read(1), { unchanged: true });
  assert.deepEqual(await client.reply({ ...message, project: "/", machineId: "pi" }), { view, error: "stale" });
  await client.leave();
  assert.deepEqual(calls.map(({ url }) => url), ["join", "view", "reply", "leave"].map((s) => origin + "/api/" + s));
  assert.deepEqual(JSON.parse(calls[0].body), { accessLevels: true });
  assert.deepEqual(JSON.parse(calls[2].body), { ...message, known: 1 });
  for (const [i, call] of calls.entries()) {
    assert.equal(call.headers.Authorization, "Bearer " + (i ? token : invite));
    assert.equal(call.credentials, "omit");
    assert.equal(call.redirect, "error");
    assert.equal(call.cache, "no-store");
    assert.equal(call.referrerPolicy, "no-referrer");
    assert.equal(Boolean(call.keepalive), call.url.endsWith("/leave"));
  }
});

test("invalid, expired and redirected links never yield a client", async () => {
  assert.deepEqual(await joinChat("https://example.org", assert.fail), { error: "invalid" });
  assert.deepEqual(await joinChat(link, async () => new Response("", { status: 401 })), { error: "ended" });
  for (const result of [
    { token, view: { ...view, messages: [{ role: "system", text: "hello" }] } },
    { token: invite, view }, { view }, {}, { token, view: { ...view, revision: -1 } },
    { token, view, extra: "x".repeat(1400000) },
  ]) {
    assert.deepEqual(await joinChat(link, async () => Response.json(result)), { error: "offline" });
  }
  const response = Response.json({ token, view });
  Object.defineProperty(response, "redirected", { value: true });
  assert.deepEqual(await joinChat(link, async () => response), { error: "offline" });
});

test("the desktop assigns independent local handles and never returns the bearer key to the renderer", async () => {
  const contents = new EventEmitter();
  let invoke;
  const urls = [];
  let pending;
  attachLinkedChats({
    contents, trusted: (event) => event === contents,
    ipcMain: { handle(name, handler) { assert.equal(name, "syl:linked"); invoke = handler; } },
    async request(url, options) {
      urls.push(url);
      if (pending && url.endsWith("/join")) {
        await pending.promise;
        assert.equal(options.signal.aborted, true);
      }
      return Response.json({ token, view });
    },
  });
  assert.equal((await invoke({}, "join", link)).error, "ended");
  assert.deepEqual(urls, []);
  const a = await invoke(contents, "join", link);
  const b = await invoke(contents, "join", origin + "/#join=" + "B".repeat(43));
  assert.notEqual(a.id, b.id);
  assert.deepEqual(a, { id: a.id, view, label: "fedora" });
  assert.equal((await invoke(contents, "reply", "chat-1", message)).error, "ended");
  await invoke(contents, "leave", a.id);
  assert.equal((await invoke(contents, "read", a.id)).error, "ended");
  assert.deepEqual(await invoke(contents, "read", b.id), { view });
  pending = Promise.withResolvers();
  const attempt = invoke(contents, "join", link);
  contents.emit("did-start-navigation", { isMainFrame: true });
  pending.resolve();
  assert.equal((await attempt).error, "ended");
  assert.equal((await invoke(contents, "read", b.id)).error, "ended");
  assert.equal(urls.some((url) => url.endsWith("/reply")), false);
});

test("a linked view names its access, and an unknown access level is refused", async () => {
  const join = (editable) => joinChat(link, async () => Response.json({ token, view: { ...view, editable } }));
  for (const editable of [false, true, "auto", "full"]) assert.equal((await join(editable)).view.editable, editable);
  for (const editable of ["Full access", "true", null, undefined]) assert.ok((await join(editable)).error, String(editable));
});
