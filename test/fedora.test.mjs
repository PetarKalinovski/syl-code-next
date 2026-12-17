import assert from "node:assert/strict";
import test from "node:test";
import { fedoraConnection } from "../src/fedora.mjs";
import { savedList, snapshotTime } from "../src/connection-options.mjs";

const host = "gateway.test-tail.ts.net";
const origin = `https://${host}:8897`;
const api = `https://${host}:8894/syl-phone/api/`;
const environment = origin + "/.well-known/t3/environment";
const session = origin + "/api/auth/session";
const chat = { id: "chat-1", title: "Test chat", project: "Demo" };
const fedora = { id: "fedora-1", origin, connected: true, hostOpen: true, chats: [chat] };
const pi = { id: "pi", origin: `https://${host}:8896`, connected: true, chats: [chat] };
const live = { machines: [pi, fedora] };
const duplicates = { machines: [pi, { ...fedora, chats: [chat, chat] }] };
const linux = { environmentId: "test-env", platform: { os: "linux" } };
const pairing = { pairingUrl: origin + "/pair#token=synthetic_token-1" };

function scripted(...replies) {
  const calls = [];
  const request = async (url, { signal, ...options }) => {
    calls.push({ url, ...options });
    const reply = await replies.shift();
    if (reply instanceof Response) return reply;
    return Response.json(reply);
  };
  return { request, calls };
}

test("only a bare gateway hostname can select the fixed HTTPS origins", () => {
  for (const value of [
    "",
    "localhost",
    "example.com",
    host + ".example",
    "http://" + host,
    host + ":8896",
    host + "/pi",
    "pi@" + host,
    "node.-bad.ts.net",
    "node.bad-.ts.net",
    "x".repeat(64) + ".tail.ts.net",
    [host],
  ]) {
    assert.throws(() => fedoraConnection(value), /configure/i, String(value));
  }
  assert.equal(fedoraConnection(host).origin, origin);
});

test("the saved list and messages stay on Fedora even while offline", async () => {
  const chats = [
    { ...chat, status: "idle" },
    { id: "two", title: "Second" },
    null,
    { id: "bad-title", title: 0 },
    { ...chat, id: "../other" },
    { ...chat, id: "a&machine=pi" },
  ];
  const messages = [
    { role: "user", text: "Hello", at: 123 },
    { role: "user", createdBy: "agent", text: "Automated task" },
    { role: "assistant", text: "Hidden notice", notification: true },
    { role: "system", text: "Internal" },
    { role: "assistant", text: 1 },
    null,
    { role: "assistant", text: "Hi" },
  ];
  const gateway = scripted(
    { machines: [pi, { ...fedora, connected: false, hostOpen: null, chats }] },
    { messages },
  );
  const client = fedoraConnection(host, gateway.request);
  assert.deepEqual(await client.list(), {
    live: false,
    connected: false,
    chats: [chat, { id: "two", title: "Second", project: "" }],
  });
  assert.deepEqual(await client.read(chat.id), [
    { role: "user", text: "Hello" },
    { role: "user", text: "Automated task", author: "Agent" },
    { role: "assistant", text: "Hi" },
  ]);
  assert.deepEqual(gateway.calls, [
    { url: api + "machines", redirect: "error" },
    { url: api + "chat?machine=fedora-1&chat=chat-1", redirect: "error" },
  ]);
});

test("a closed app still has a dated saved list, with a visible age and an hour-old warning", async (t) => {
  const now = 1797000000000;
  t.mock.method(Date, "now", () => now);
  const at = now - 3600_000;
  const gateway = scripted({ machines: [{ ...fedora, hostOpen: false, snapshotAt: at / 1000 }] });
  const list = await fedoraConnection(host, gateway.request).list();
  assert.equal(list.closed, true);
  assert.equal(list.live, false);
  assert.equal(list.snapshotAt, at);
  assert.equal(snapshotTime(new Date(at).toISOString()), at);
  assert.equal(snapshotTime(at), at);
  assert.equal(savedList(at), "Saved list · 1h ago · Stale");
  assert.equal(savedList(at + 1), "Saved list · 59m ago");
  const incomplete = scripted({ machines: [{ ...fedora, connected: undefined }] });
  const uncertain = await fedoraConnection(host, incomplete.request).list();
  assert.equal(uncertain.live, false);
  assert.equal(uncertain.connected, null);
  for (const value of [0, -1, false, null, {}, "", "private", now + 1]) {
    assert.equal(snapshotTime(value), null);
    assert.match(savedList(snapshotTime(value)), /unknown/);
  }
});

test("the saved list rejects impossible calendar dates and honors leap days across time zones", (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2026, 0, 1));
  for (const value of ["2025-02-31T10:00:00Z", "2025-02-29T23:30:00-04:00", "2024-04-31T08:00:00Z"]) {
    assert.equal(savedList(snapshotTime(value)), "Saved list · Sync time unknown");
  }
  assert.equal(snapshotTime("2024-02-29T00:30:00+02:00"), Date.UTC(2024, 1, 28, 22, 30));
  assert.equal(snapshotTime("2024-02-29T23:30:00-04:00"), Date.UTC(2024, 2, 1, 3, 30));
});

test("a missing, ambiguous, or redirected Fedora never resolves to the Pi", async () => {
  for (const machines of [
    [pi],
    [{ ...fedora, origin: pi.origin }],
    [fedora, { ...fedora, origin: pi.origin }],
  ]) {
    const gateway = scripted({ machines }, linux);
    const client = fedoraConnection(host, gateway.request);
    await assert.rejects(client.prepareDestination(null), /Fedora machine isn’t available/);
    assert.equal(gateway.calls.length, 1);
  }
});

test("only listed chats can be read or opened, and a live handoff rechecks membership", async () => {
  const gateway = scripted(live, { machines: [pi, { ...fedora, chats: [] }] });
  const client = fedoraConnection(host, gateway.request);
  await assert.rejects(client.read(chat.id), /refresh/i);
  await client.list();
  await assert.rejects(client.prepareDestination("unknown"), /refresh/i);
  await assert.rejects(client.read("unknown"), /refresh/i);
  await assert.rejects(client.prepareDestination(chat.id), /refresh/i);
  await assert.rejects(client.read(chat.id), /refresh/i);
  assert.deepEqual(
    gateway.calls.map((c) => c.url),
    [api + "machines", api + "machines"],
  );
});

test("ambiguous chat IDs are excluded until refresh restores uniqueness", async (t) => {
  const first = { ...chat, id: "worker:a%2Fb:1" };
  const last = { ...chat, id: "__proto__" };
  const malformed = { ...chat, id: "constructor" };
  const conflict = {
    machines: [
      pi,
      {
        ...fedora,
        chats: [
          chat,
          first,
          { ...malformed, title: null },
          { ...chat, title: "Another chat" },
          malformed,
          last,
          chat,
        ],
      },
    ],
  };
  const messages = [{ role: "user", text: "Saved" }];
  const gateway = scripted(conflict, { messages }, live, conflict, live, { messages }, live, linux);
  const client = fedoraConnection(host, gateway.request);
  const listed = await client.list();
  if (listed.chats.some((c) => c.id === chat.id)) assert.fail("ambiguous chat reached the picker");
  assert.deepEqual(listed, { chats: [first, last], live: true, connected: true, ambiguous: true });
  for (const id of [chat.id, malformed.id]) {
    await assert.rejects(client.read(id), /refresh/i);
    await assert.rejects(client.prepareDestination(id), /refresh/i);
  }
  assert.equal(gateway.calls.length, 1);
  assert.deepEqual(await client.read(first.id), messages);

  // A conflict can appear between choosing a chat and opening it live.
  assert.deepEqual(await client.list(), { chats: [chat], live: true, connected: true });
  await assert.rejects(client.prepareDestination(chat.id), /refresh/i);
  await assert.rejects(client.read(chat.id), /refresh/i);
  assert.equal(gateway.calls.length, 4);
  assert.equal(gateway.calls[3].url, api + "machines");

  assert.deepEqual((await client.list()).chats, [chat]);
  assert.deepEqual(await client.read(chat.id), messages);
  assert.equal((await client.prepareDestination(chat.id))(), origin + "/test-env/chat-1");
  console.log("✔ " + t.name);
});

test("the fixed Fedora picker keeps the supplied name and revokes reads on device denial", async () => {
  const label = "Big Sur Production Host";
  const gateway = scripted({ machines: [{ ...fedora, label }] }, new Response("", { status: 403 }), live);
  const client = fedoraConnection(host, gateway.request);
  assert.equal((await client.list()).fullLabel, label);
  await assert.rejects(client.read(chat.id), /authorized/i);
  await assert.rejects(client.read(chat.id), /refresh/i);
  assert.equal(gateway.calls.length, 2);
  assert.equal((await client.list()).chats[0].id, chat.id);
});

test("a late catalog cannot restore an ID excluded by a newer refresh", async () => {
  const older = Promise.withResolvers();
  const gateway = scripted(older.promise, duplicates);
  const client = fedoraConnection(host, gateway.request);
  const pending = client.list();
  assert.deepEqual((await client.list()).chats, []);
  older.resolve(live);
  await assert.rejects(pending, /refresh/i);
  await assert.rejects(client.read(chat.id), /refresh/i);
  await assert.rejects(client.prepareDestination(chat.id), /refresh/i);
  assert.equal(gateway.calls.length, 2);
});

test("a new conflict blocks pending saved messages and live destinations", async () => {
  const history = Promise.withResolvers();
  const hostRequested = Promise.withResolvers();
  const hostReply = Promise.withResolvers();
  const gateway = scripted(live, live, duplicates);
  const client = fedoraConnection(host, (url, options) => {
    if (url === environment) {
      hostRequested.resolve();
      return hostReply.promise;
    }
    if (url.startsWith(api + "chat?")) return history.promise;
    return gateway.request(url, options);
  });
  await client.list();
  const reading = client.read(chat.id);
  const opening = client.prepareDestination(chat.id);
  await hostRequested.promise;
  assert.equal((await client.list()).ambiguous, true);
  history.resolve(Response.json({ messages: [] }));
  hostReply.resolve(Response.json(linux));
  await assert.rejects(reading, /refresh/i);
  await assert.rejects(opening, /refresh/i);
});

test("a previously available machine must still be connected with the host open", async () => {
  for (const change of [{ connected: false }, { hostOpen: false }, { hostOpen: null }]) {
    const gateway = scripted(live, { machines: [pi, { ...fedora, ...change }] });
    const client = fedoraConnection(host, gateway.request);
    assert.equal((await client.list()).live, true);
    await assert.rejects(client.prepareDestination(chat.id), /open Syl Code on Fedora/);
    assert.equal(gateway.calls.length, 2);
  }
});

test("each live handoff verifies Linux and uses the live environment for an existing chat", async () => {
  const gateway = scripted(live, linux, live, linux);
  const client = fedoraConnection(host, gateway.request);
  assert.equal((await client.prepareDestination(null))(), origin + "/");
  assert.equal((await client.prepareDestination(chat.id))(), origin + "/test-env/chat-1");
  assert.deepEqual(
    gateway.calls,
    [api + "machines", environment, api + "machines", environment].map((url) => ({
      url,
      redirect: "error",
    })),
  );
});

test("a non-Linux host or malformed environment cannot supply a live destination", async () => {
  for (const info of [{}, { ...linux, platform: { os: "darwin" } }, { ...linux, environmentId: ".." }]) {
    const gateway = scripted(live, info);
    await assert.rejects(fedoraConnection(host, gateway.request).prepareDestination(null), /verify/);
  }
});

test("invalid pairing URLs never reach the browser session exchange", async () => {
  for (const pairingUrl of [
    null,
    pi.origin + "/pair#token=synthetic_token-1",
    pairing.pairingUrl.replace("https:", "http:"),
    origin + "/pair?token=synthetic_token-1",
    origin + "/pair#token=short",
    pairing.pairingUrl + "&more",
  ]) {
    const gateway = scripted({ pairingUrl });
    const browser = scripted({ authenticated: false });
    await assert.rejects(
      fedoraConnection(host, gateway.request).signIn(browser.request),
      /invalid Fedora/,
    );
    assert.equal(browser.calls.length, 1);
  }
});

test("pair only Fedora and exchange the credential only at its browser session endpoint", async () => {
  const gateway = scripted(pairing);
  const browser = scripted({ authenticated: false }, {}, { authenticated: true });
  await fedoraConnection(host, gateway.request).signIn(browser.request);
  assert.deepEqual(gateway.calls, [
    {
      url: api + "pair-machine",
      redirect: "error",
      method: "POST",
      headers: { "X-Syl-App": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ machine: "fedora-1", label: "Syl Code Next" }),
    },
  ]);
  const check = { url: session, credentials: "include", redirect: "error" };
  assert.deepEqual(browser.calls, [
    check,
    {
      ...check,
      url: origin + "/api/auth/browser-session",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "synthetic_token-1" }),
    },
    check,
  ]);
});

test("a successful exchange still requires an authenticated session", async () => {
  const gateway = scripted(pairing);
  const browser = scripted({ authenticated: false }, {}, { authenticated: false });
  await assert.rejects(fedoraConnection(host, gateway.request).signIn(browser.request), /sign in/);
});

test("reuse a signed-in session without minting another pairing link", async () => {
  const gateway = scripted();
  const browser = scripted({ authenticated: true });
  await fedoraConnection(host, gateway.request).signIn(browser.request);
  assert.deepEqual(gateway.calls, []);
  assert.deepEqual(browser.calls, [{ url: session, credentials: "include", redirect: "error" }]);
});

test("a refused or rate-limited pairing request leaves the browser session alone", async () => {
  for (const [status, reason] of [
    [403, /authorized/],
    [429, /ten minutes/],
  ]) {
    const gateway = scripted(new Response(null, { status }));
    const browser = scripted({ authenticated: false });
    await assert.rejects(fedoraConnection(host, gateway.request).signIn(browser.request), reason);
    assert.equal(browser.calls.length, 1);
  }
});

test("a failed or malformed session check cannot trigger a fresh pairing", async () => {
  for (const status of [
    Response.redirect(pi.origin),
    {},
    null,
    { authenticated: "false" },
    { error: "session unavailable" },
    new Response("unreadable"),
  ]) {
    const gateway = scripted(pairing);
    const browser = scripted(status, {}, { authenticated: true });
    await assert.rejects(fedoraConnection(host, gateway.request).signIn(browser.request), /verify/);
    assert.deepEqual(gateway.calls, []);
    assert.equal(browser.calls.length, 1);
  }
});

test("Fedora keeps composite chat IDs intact through search, saved reads and live routing", async () => {
  const id = "worker:home%2Ffolder:session42";
  const record = { ...chat, id };
  const data = { machines: [{ ...fedora, chats: [record] }] };
  const gateway = scripted(data, { messages: [] }, data, linux);
  const client = fedoraConnection(host, gateway.request);
  assert.deepEqual((await client.list()).chats, [record]);
  await client.read(id);
  assert.equal(new URL(gateway.calls[1].url).searchParams.get("chat"), id);
  const target = new URL((await client.prepareDestination(id))());
  assert.equal(target.origin, origin);
  assert.equal(target.pathname.split("/").length, 3);
  assert.equal(decodeURIComponent(target.pathname.split("/").at(-1)), id);
});
