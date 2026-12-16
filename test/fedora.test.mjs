import assert from "node:assert/strict";
import test from "node:test";
import { fedoraConnection } from "../src/fedora.mjs";

const host = "gateway.test-tail.ts.net";
const origin = `https://${host}:8897`;
const api = `https://${host}:8894/syl-phone/api/`;
const environment = origin + "/.well-known/t3/environment";
const session = origin + "/api/auth/session";
const chat = { id: "chat-1", title: "Test chat", project: "Demo" };
const fedora = { id: "fedora-1", origin, connected: true, hostOpen: true, chats: [chat] };
const pi = { id: "pi", origin: `https://${host}:8896`, connected: true, chats: [chat] };
const live = { machines: [pi, fedora] };
const linux = { environmentId: "test-env", platform: { os: "linux" } };
const pairing = { pairingUrl: origin + "/pair#token=synthetic_token-1" };

function scripted(...replies) {
  const calls = [];
  const request = async (url, { signal, ...options }) => {
    calls.push({ url, ...options });
    const reply = replies.shift();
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
    { role: "assistant", text: "Hi" },
  ]);
  assert.deepEqual(gateway.calls, [
    { url: api + "machines", redirect: "error" },
    { url: api + "chat?machine=fedora-1&chat=chat-1", redirect: "error" },
  ]);
});

test("a missing, ambiguous, or redirected Fedora never resolves to the Pi", async () => {
  for (const machines of [
    [pi],
    [{ ...fedora, origin: pi.origin }],
    [fedora, { ...fedora, origin: pi.origin }],
  ]) {
    const gateway = scripted({ machines }, linux);
    const client = fedoraConnection(host, gateway.request);
    await assert.rejects(client.destination(null), /Fedora machine isn’t available/);
    assert.equal(gateway.calls.length, 1);
  }
});

test("only listed chats can be read or opened, and a live handoff rechecks membership", async () => {
  const gateway = scripted(live, { machines: [pi, { ...fedora, chats: [] }] });
  const client = fedoraConnection(host, gateway.request);
  await assert.rejects(client.read(chat.id), /refresh/i);
  await client.list();
  await assert.rejects(client.destination("unknown"), /refresh/i);
  await assert.rejects(client.read("unknown"), /refresh/i);
  await assert.rejects(client.destination(chat.id), /refresh/i);
  await assert.rejects(client.read(chat.id), /refresh/i);
  assert.deepEqual(
    gateway.calls.map((c) => c.url),
    [api + "machines", api + "machines"],
  );
});

test("a previously available machine must still be connected with the host open", async () => {
  for (const change of [{ connected: false }, { hostOpen: false }, { hostOpen: null }]) {
    const gateway = scripted(live, { machines: [pi, { ...fedora, ...change }] });
    const client = fedoraConnection(host, gateway.request);
    assert.equal((await client.list()).live, true);
    await assert.rejects(client.destination(chat.id), /open Syl Code on Fedora/);
    assert.equal(gateway.calls.length, 2);
  }
});

test("each live handoff verifies Linux and uses the live environment for an existing chat", async () => {
  const gateway = scripted(live, linux, live, linux);
  const client = fedoraConnection(host, gateway.request);
  assert.equal(await client.destination(null), origin + "/");
  assert.equal(await client.destination(chat.id), origin + "/test-env/chat-1");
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
    await assert.rejects(fedoraConnection(host, gateway.request).destination(null), /verify/);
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
  const target = new URL(await client.destination(id));
  assert.equal(target.origin, origin);
  assert.equal(target.pathname.split("/").length, 3);
  assert.equal(decodeURIComponent(target.pathname.split("/").at(-1)), id);
});
