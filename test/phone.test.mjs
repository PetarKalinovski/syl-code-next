import assert from "node:assert/strict";
import test from "node:test";
import { phoneSource } from "../src/phone.mjs";

const chat = { id: "worker:a%2Fb:1", title: "Sample", project: "Demo" };
const mac = { id: "mac", label: "MacBook", connected: true, chats: [chat] };
const fedora = { ...mac, id: "fedora-1", label: "Fedora", connected: false };
const pi = { ...mac, id: "pi", label: "Pi", chats: [] };
const list = { machines: [mac, fedora, pi] };
const history = { messages: [{ role: "assistant", text: "Hello" }] };

function scripted(...replies) {
  const calls = [];
  const source = phoneSource(async (url, options) => {
    calls.push({ url, ...options });
    const reply = await replies.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { ...source, calls };
}

test("reads saved chats on their own machines with only uncached same-origin GETs", async () => {
  const message = { role: "user", text: "Test" };
  const gateway = scripted(
    { machines: [{ ...mac, origin: "ignored" }, fedora, pi] },
    { messages: [null, { role: "system", text: "Internal" }, { ...message, time: 123 }] },
    history,
  );
  const { signal } = new AbortController();
  await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
  assert.deepEqual(await gateway.list(signal), { ...list, ambiguous: false });
  await assert.rejects(gateway.read(pi.id, chat.id), /refresh/i);
  assert.deepEqual(await gateway.read(mac.id, chat.id, signal), [message]);
  assert.deepEqual(await gateway.read(fedora.id, chat.id, signal), history.messages);
  const paths = [
    "machines",
    "chat?machine=mac&chat=worker%3Aa%252Fb%3A1",
    "chat?machine=fedora-1&chat=worker%3Aa%252Fb%3A1",
  ];
  assert.deepEqual(
    gateway.calls,
    paths.map((path) => ({
      url: "/syl-phone/api/" + path,
      method: "GET",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal,
    })),
  );
});

test("conflicts are excluded before filtering malformed rows and can clear on refresh", async () => {
  const remaining = { id: "__proto__", title: "Other", project: "" };
  const conflicts = {
    machines: [
      null,
      { ...mac, id: "../mac" },
      { ...mac, id: "mac&chat=other" },
      mac,
      { id: mac.id },
      { ...fedora, chats: [chat, { id: chat.id }, { ...chat, id: "../chat" }, remaining] },
      { ...pi, chats: [chat] },
    ],
  };
  const gateway = scripted(conflicts, history, list, history);
  const result = await gateway.list();
  assert.deepEqual(result, {
    machines: [
      { ...fedora, chats: [remaining] },
      { ...pi, chats: [chat] },
    ],
    ambiguous: true,
  });
  result.machines[0].chats.push(chat);
  await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
  await assert.rejects(gateway.read(fedora.id, chat.id), /refresh/i);
  assert.deepEqual(await gateway.read(pi.id, chat.id), history.messages);
  assert.deepEqual(await gateway.list(), { ...list, ambiguous: false });
  assert.deepEqual(await gateway.read(mac.id, chat.id), history.messages);
  assert.equal(gateway.calls.length, 4);
});

test("a newer refresh invalidates pending catalogs and saved messages", async () => {
  const older = Promise.withResolvers();
  const messages = Promise.withResolvers();
  const gateway = scripted(older.promise, list, messages.promise, { machines: [] });
  const stale = gateway.list();
  await gateway.list();
  const reading = gateway.read(mac.id, chat.id);
  await gateway.list();
  older.resolve(list);
  messages.resolve(history);
  await assert.rejects(stale, /refreshed/i);
  await assert.rejects(reading, /refreshed/i);
  await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
  assert.equal(gateway.calls.length, 4);
});

test("device denial invalidates only its own saved list, including outstanding reads", async () => {
  for (const status of [401, 403]) {
    const late = Promise.withResolvers();
    const old = Promise.withResolvers();
    const gateway = scripted(list, late.promise, new Response("", { status }),
      list, old.promise, list, history);
    await gateway.list();
    const pending = gateway.read(mac.id, chat.id);
    await assert.rejects(gateway.read(fedora.id, chat.id), /authorized/i);
    late.resolve(history);
    await assert.rejects(pending, /refresh/i);
    await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
    assert.equal(gateway.calls.length, 3);
    await gateway.list();
    const stale = gateway.read(mac.id, chat.id);
    await gateway.list();
    old.resolve(new Response("", { status }));
    await assert.rejects(stale);
    assert.deepEqual(await gateway.read(mac.id, chat.id), history.messages);
  }
});

test("a machine recheck can revoke its saved list but a superseded recheck cannot", async () => {
  for (const recheck of [(s) => s.target(mac.id, chat.id), (s) => s.machine(mac.id)]) {
    const late = Promise.withResolvers();
    const first = Promise.withResolvers();
    const gateway = scripted(list, first.promise, new Response("", { status: 403 }), list, late.promise, list, history);
    await gateway.list();
    const reading = gateway.read(mac.id, chat.id);
    await assert.rejects(recheck(gateway), /authorized/i);
    first.resolve(history);
    await assert.rejects(reading, /refresh/i);
    await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
    assert.equal(gateway.calls.length, 3);
    await gateway.list();
    const older = recheck(gateway);
    await gateway.list();
    late.resolve(new Response("", { status: 401 }));
    await assert.rejects(older);
    assert.deepEqual(await gateway.read(mac.id, chat.id), history.messages);
  }
});

test("even a transport that ignores abort cannot return stale messages or grant access", async () => {
  const gateway = scripted(list, history, list);
  await gateway.list();
  const read = new AbortController();
  const reading = gateway.read(mac.id, chat.id, read.signal);
  read.abort();
  await assert.rejects(reading, /canceled/i);
  const refresh = new AbortController();
  const pending = gateway.list(refresh.signal);
  refresh.abort();
  await assert.rejects(pending, /canceled/i);
  await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
  assert.equal(gateway.calls.length, 3);
});

test("failed refresh revokes membership and error messages omit gateway details", async () => {
  const gateway = scripted(
    list,
    { messages: null },
    new Response("private", { status: 403 }),
    new Response("private", { status: 503 }),
    new Response("private"),
    { machines: {} },
  );
  await gateway.list();
  await assert.rejects(gateway.read(mac.id, chat.id), /invalid reply/i);
  await assert.rejects(gateway.list(), /authorized/i);
  await assert.rejects(gateway.read(mac.id, chat.id), /refresh/i);
  await assert.rejects(gateway.list(), /unavailable/i);
  await assert.rejects(gateway.list(), /invalid reply/i);
  await assert.rejects(gateway.list(), /invalid reply/i);
  const offline = phoneSource(async () => {
    throw new Error("private");
  });
  await assert.rejects(offline.list(), {
    message: "Couldn’t reach Syl Connect. Check your connection and try again.",
  });
});

test("live selection rechecks the same pair and never grants access from another list", async () => {
  const entry = { ...fedora, connected: true, hostOpen: true, origin: "https://example.test:8897" };
  const pending = Promise.withResolvers();
  const gateway = scripted(
    list,
    { machines: [entry, pi] },
    { machines: [entry, { id: entry.id }] },
    { machines: [{ ...entry, chats: [chat, { id: chat.id }] }] },
    { machines: [mac] },
    pending.promise,
    { machines: [] },
  );
  await assert.rejects(gateway.target(mac.id, chat.id), /refresh/);
  await gateway.list();
  assert.deepEqual(await gateway.target(entry.id, chat.id), {
    id: entry.id,
    origin: entry.origin,
    hostOpen: true,
    connected: true,
    live: undefined,
  });
  for (let i = 0; i < 3; i++) await assert.rejects(gateway.target(entry.id, chat.id), /refresh/);
  const opening = gateway.target(entry.id, chat.id);
  await gateway.list();
  pending.resolve({ machines: [entry] });
  await assert.rejects(opening, /refreshed/);
  await assert.rejects(gateway.target(entry.id, chat.id), /refresh/);
  assert.equal(gateway.calls.length, 7);
});
