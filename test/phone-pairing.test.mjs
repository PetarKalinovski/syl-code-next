import assert from "node:assert/strict";
import { createHash, verify } from "node:crypto";
import test from "node:test";
import { phonePairing } from "../src/phone-pairing.mjs";

const gateway = "https://gateway.demo-tail.ts.net:8894";
const fedora = {
  id: "fedora-1",
  origin: gateway.replace("8894", "8897"),
  connected: true,
  hostOpen: true,
};
const mac = { ...fedora, id: "petars-macbook-pro", origin: gateway.replace("8894", "8898") };
const pi = { id: "pi", connected: true, live: true };
const descriptor = {
  environmentId: "env-1",
  platform: { os: "linux" },
  orchestrationProtocolVersion: 2,
};
const grant = {
  token_type: "DPoP",
  issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
  access_token: "demo.access-token",
  expires_in: 3600,
  scope: "orchestration:read orchestration:operate",
};
const ticket = () => ({
  ticket: "rpc.signed-ticket",
  expiresAt: new Date(Date.now() + 60000).toISOString(),
});
const credential = "/pair#token=bootstrap_123";
const link = { pairingUrl: fedora.origin + credential };

function scripted(...replies) {
  const calls = [];
  const pairing = phonePairing(gateway, async (url, options) => {
    calls.push({ url, ...options, headers: new Headers(options.headers) });
    const next = replies.shift();
    const reply = await (typeof next === "function" ? next() : next);
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { ...pairing, calls };
}

function verifyProof(jwt, htm, htu, token) {
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const [header, body, signature] = parts;
  const { alg, typ, jwk } = JSON.parse(Buffer.from(header, "base64url"));
  assert.equal(alg, "ES256");
  assert.equal(typ, "dpop+jwt");
  assert.deepEqual(Object.keys(jwk).sort(), ["crv", "kty", "x", "y"]);
  assert.equal(jwk.crv, "P-256");
  assert.equal(jwk.kty, "EC");
  assert.ok(
    verify(
      "sha256",
      Buffer.from(header + "." + body),
      { key: jwk, format: "jwk", dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  );
  const claims = JSON.parse(Buffer.from(body, "base64url"));
  assert.equal(claims.htm, htm);
  assert.equal(claims.htu, htu);
  assert.equal(claims.ath, token && createHash("sha256").update(token).digest("base64url"));
  assert.ok(Math.abs(Math.floor(Date.now() / 1000) - claims.iat) < 10);
  assert.ok(claims.jti);
  return { jwk, jti: claims.jti };
}

for (const machine of [fedora, mac, pi]) {
  test(
    "only " + machine.id + " receives its scoped exchange, snapshot and signed RPC ticket",
    async (t) => {
      const origin = machine.origin ?? gateway;
      const upstream = machine === pi ? gateway.replace("8894", "8896") : origin;
      const platform = { os: machine === mac ? "darwin" : "linux" };
      const info = { ...descriptor, platform };
      const paired = machine === pi ? { url: credential } : { pairingUrl: origin + credential };
      const snapshot = { thread: { id: "worker:a%2Fb:1" }, entries: [] };
      const { available, connect, calls } = scripted(info, paired, grant, snapshot, ticket(), info);
      const sign = t.mock.method(crypto.subtle, "sign");
      const { signal } = new AbortController();
      assert.equal(available(machine), true);
      const client = await connect(machine, signal);
      assert.deepEqual(
        { ...client },
        {
          machineId: machine.id,
          environmentId: info.environmentId,
          snapshot: client.snapshot,
          shell: client.shell,
          projects: client.projects,
          socketUrl: client.socketUrl,
          checkAccess: client.checkAccess,
          revoked: client.revoked,
          upload: client.upload,
        },
      );
      assert.deepEqual(await client.snapshot(snapshot.thread.id, signal), snapshot);
      const socket = new URL(await client.socketUrl(signal));
      assert.equal(await connect({ ...machine }, signal), client);

      const bounded = "/api/orchestration/threads/worker%3Aa%252Fb%3A1/bounded";
      const rpc = "/api/auth/websocket-ticket/rpc";
      const discovery = origin + "/.well-known/t3/environment";
      assert.deepEqual(
        calls.map(({ method, url }) => [method, url]),
        [
          ["GET", discovery],
          ["POST", gateway + "/syl-phone/api/" + (machine === pi ? "pair" : "pair-machine")],
          ["POST", origin + "/oauth/token"],
          ["GET", origin + bounded + "?deferWork=1"],
          ["POST", origin + rpc],
          ["GET", discovery],
        ],
      );
      for (const call of calls) {
        assert.equal(call.mode, call.url.startsWith(gateway) ? "same-origin" : "cors");
        assert.equal(call.credentials, "omit");
        assert.equal(call.redirect, "error");
        assert.equal(call.cache, "no-store");
        assert.equal(call.signal, signal);
      }
      const [, pair, exchange, read, mint] = calls;
      assert.equal(pair.headers.get("x-syl-app"), "1");
      assert.deepEqual(JSON.parse(pair.body), machine === pi ? {} : { machine: machine.id });
      assert.equal(exchange.headers.get("content-type"), "application/x-www-form-urlencoded");
      assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.body)), {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "bootstrap_123",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: grant.issued_token_type,
        scope: grant.scope,
      });
      assert.equal(read.headers.get("x-t3-orchestration-protocol"), "2");
      for (const call of calls) {
        const auth = call === read || call === mint;
        assert.equal(call.headers.get("authorization"), auth ? "DPoP " + grant.access_token : null);
        assert.equal(call.headers.has("dpop"), auth || call === exchange);
      }
      assert.equal(socket.origin, origin.replace("https", "wss"));
      assert.equal(socket.pathname, "/ws");
      assert.deepEqual(
        [...socket.searchParams.keys()],
        ["orchestrationProtocol", "wsTicket", "dpop"],
      );
      assert.equal(socket.searchParams.get("orchestrationProtocol"), "2");
      assert.equal(socket.searchParams.get("wsTicket"), ticket().ticket);
      const proofs = [
        verifyProof(exchange.headers.get("dpop"), "POST", upstream + "/oauth/token"),
        verifyProof(read.headers.get("dpop"), "GET", upstream + bounded, grant.access_token),
        verifyProof(mint.headers.get("dpop"), "POST", upstream + rpc, grant.access_token),
        verifyProof(socket.searchParams.get("dpop"), "GET", upstream + "/ws", ticket().ticket),
      ];
      assert.equal(new Set(proofs.map(({ jti }) => jti)).size, 4);
      for (const { jwk } of proofs) assert.deepEqual(jwk, proofs[0].jwk);
      assert.equal(sign.mock.calls.length, 4);
      for (const {
        arguments: [, key],
      } of sign.mock.calls)
        assert.equal(key.extractable, false);
    },
  );
}

test("an unavailable or unpinned destination never starts discovery or falls back to the Pi", async () => {
  const { available, connect, calls } = scripted();
  for (const machine of [
    undefined,
    {},
    { ...fedora, id: "__proto__" },
    { ...fedora, id: "other", live: true },
    { ...fedora, connected: 1 },
    { ...mac, hostOpen: null },
    { ...fedora, hostOpen: "true" },
    { ...fedora, origin: mac.origin },
    { ...mac, origin: mac.origin + "/" },
    { ...mac, origin: mac.origin.replace("gateway.", "another.") },
    { ...pi, live: false },
    { ...pi, connected: false },
    { ...pi, origin: fedora.origin },
  ]) {
    assert.equal(available(machine), false);
    await assert.rejects(connect(machine), /connect this machine/i);
  }
  assert.deepEqual(calls, []);
  for (const origin of [
    "http://gateway.demo-tail.ts.net:8894",
    "https://demo-tail.ts.net:8894",
    "https://another.gateway.demo-tail.ts.net:8894",
    "https://gateway.demo-tail.ts.net.evil.test:8894",
    gateway + "/",
    gateway + "#foo",
    gateway.replace("8894", "8896"),
    gateway.replace("gateway", "user@gateway"),
  ]) {
    const invalid = phonePairing(origin, () => calls.push("unexpected"));
    assert.equal(invalid.available(pi), false);
    await assert.rejects(invalid.connect(pi), /connect this machine/i);
  }
  assert.deepEqual(calls, []);
});

test("a wrong platform, invalid identity or incompatible protocol blocks pairing", async () => {
  for (const info of [
    null,
    { ...descriptor, platform: { os: "darwin" } },
    { ...descriptor, environmentId: "../bad" },
    { ...descriptor, orchestrationProtocolVersion: "2" },
    { ...descriptor, orchestrationProtocolVersion: 1 },
  ]) {
    const { connect, calls } = scripted(info);
    await assert.rejects(connect(fedora), /verify/);
    assert.equal(calls.length, 1);
  }
});

test("only a pairing link for the chosen host can reach the exchange", async () => {
  for (const [machine, reply] of [
    [fedora, { pairingUrl: mac.origin + credential }],
    [fedora, { url: credential }],
    [fedora, { pairingUrl: link.pairingUrl + "&private" }],
    [fedora, { pairingUrl: fedora.origin + "/pair#token=short" }],
    [pi, { url: gateway + credential }],
    [pi, { url: "//another.test" + credential }],
  ]) {
    const { connect, calls } = scripted(descriptor, reply);
    await assert.rejects(connect(machine), /invalid pairing link/);
    assert.equal(calls.length, 2);
  }
});

test("refuses bearer tokens, malformed credentials and a changed scope", async () => {
  for (const changes of [
    { token_type: "Bearer" },
    { issued_token_type: "unknown" },
    { access_token: "private\r\nheader" },
    { expires_in: 0 },
    { scope: "orchestration:read" },
    { scope: grant.scope + " access:write" },
  ]) {
    const { connect, calls } = scripted(descriptor, link, { ...grant, ...changes });
    await assert.rejects(connect(fedora), /didn’t grant/);
    assert.equal(calls.length, 3);
  }
});

test("invalid thread IDs and malformed or expired tickets cannot produce a request or URL", async () => {
  const { connect, calls } = scripted(
    descriptor,
    link,
    grant,
    { ...ticket(), ticket: "injected&other" },
    { ...ticket(), ticket: grant.access_token },
    { ...ticket(), expiresAt: "2001-01-01T00:00:00Z" },
  );
  const client = await connect(fedora);
  for (const id of [null, "", ".", "..", "../other", "a/b", "a?b", "a#b", "a".repeat(513)]) {
    await assert.rejects(client.snapshot(id), /choose a chat/i);
  }
  assert.equal(calls.length, 3);
  for (let i = 0; i < 3; i++) await assert.rejects(client.socketUrl(), /didn’t grant/);
  assert.equal(calls.length, 6);
});

test("401 and 403 invalidate the session without retrying until explicit reconnect", async () => {
  for (const status of [401, 403]) {
    const rejected = new Response("private", { status });
    const { connect, calls } = scripted(descriptor, link, grant, rejected, descriptor, link, grant);
    const old = await connect(fedora);
    await assert.rejects(status === 401 ? old.snapshot("chat") : old.socketUrl(), /denied/);
    assert.equal(rejected.bodyUsed, false);
    assert.ok(old.revoked.aborted);
    assert.throws(() => old.checkAccess(), /denied/);
    await assert.rejects(old.socketUrl(), /denied/);
    await assert.rejects(old.snapshot("chat"), /denied/);
    assert.equal(calls.length, 4);
    const fresh = await connect(fedora);
    assert.notEqual(fresh, old);
    assert.equal(fresh.revoked.aborted, false);
    fresh.checkAccess();
    assert.equal(calls.length, 7);
  }
});

test("expiry invalidates active sockets before the next write even after sleep", async (t) => {
  const { connect, calls } = scripted(descriptor, link, { ...grant, expires_in: 30 });
  const client = await connect(fedora);
  const later = Date.now() + 30_001;
  t.mock.method(Date, "now", () => later);
  assert.throws(() => client.checkAccess(), /denied/);
  assert.equal(client.revoked.aborted, true);
  assert.equal(calls.length, 3);
});

test("a new environment cannot reuse the old client even on the same host", async () => {
  const next = { ...descriptor, environmentId: "env-2" };
  const { connect, calls } = scripted(descriptor, link, grant, next, link, grant);
  const old = await connect(fedora);
  assert.equal((await connect(fedora)).environmentId, "env-2");
  await assert.rejects(old.snapshot("chat"), /denied/);
  assert.equal(calls.length, 6);
});

test("transport, redirect, JSON and service errors never reveal the response or underlying exception", async () => {
  for (const reply of [
    () => {
      throw new Error("private");
    },
    new Response("private"),
    new Response("private", { status: 403 }),
    new Response("private", { status: 429 }),
    new Response("private", { status: 503 }),
    Object.defineProperty(Response.json(link), "redirected", { value: true }),
  ]) {
    const { connect, calls } = scripted(descriptor, reply);
    await assert.rejects(
      connect(fedora),
      (error) => !error.message.includes("private") && !error.cause,
    );
    assert.equal(calls.length, 2);
  }
});

test("a canceled exchange cannot install a session even when the transport ignores abort", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { connect, calls } = scripted(
    descriptor,
    link,
    () => {
      started.resolve();
      return pending.promise;
    },
    descriptor,
    link,
    grant,
  );
  const controller = new AbortController();
  const first = connect(fedora, controller.signal);
  await started.promise;
  await assert.rejects(connect(fedora), /in progress/);
  controller.abort("private");
  const client = await connect(fedora);
  pending.resolve(grant);
  await assert.rejects(first, { name: "AbortError" });
  await assert.rejects(client.snapshot("chat", controller.signal), { name: "AbortError" });
  await assert.rejects(client.socketUrl(controller.signal), { name: "AbortError" });
  assert.equal(calls.length, 6);
});

test("a denial during discovery also invalidates access, with no spillover to other hosts", async () => {
  const { connect, calls } = scripted(
    descriptor,
    link,
    grant,
    descriptor,
    { url: credential },
    grant,
    new Response(null, { status: 403 }),
    descriptor,
  );
  const old = await connect(fedora);
  const other = await connect(pi);
  assert.notEqual(old, other);
  await assert.rejects(connect(fedora), /denied/);
  await assert.rejects(old.socketUrl(), /denied/);
  assert.equal(await connect(pi), other);
  assert.equal(calls.length, 8);
});

test("a late denial cannot revoke a replacement session on the same host", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const next = { ...descriptor, environmentId: "other" };
  const { connect } = scripted(
    descriptor,
    link,
    grant,
    () => {
      started.resolve();
      return pending.promise;
    },
    next,
    link,
    grant,
    next,
  );
  const old = await connect(fedora);
  const reading = old.snapshot("chat");
  await started.promise;
  const current = await connect(fedora);
  pending.resolve(new Response(null, { status: 401 }));
  await assert.rejects(reading, /denied/);
  assert.equal(await connect(fedora), current);
});
