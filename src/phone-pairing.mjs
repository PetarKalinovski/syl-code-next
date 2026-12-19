import { validChatId } from "./catalog.mjs";

const gateway = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net:8894$/;
const validToken = (value) => typeof value === "string" && /^[a-zA-Z0-9._-]+$/.test(value);
const chatScopes = "orchestration:read orchestration:operate";
const fileScopes = "orchestration:read filesystem:read";
const accessType = "urn:ietf:params:oauth:token-type:access_token";
export class LiveAccessDenied extends Error {}
const denied = "Live access was denied. Check Syl Connect and reconnect.";

function destination(gatewayOrigin, machine) {
  if (typeof gatewayOrigin !== "string" || !gateway.test(gatewayOrigin)) return;
  if (machine?.connected !== true) return;
  const { id, origin } = machine;
  if (id === "pi") {
    if (machine.live !== true || (origin != null && origin !== gatewayOrigin)) return;
    // Only the Pi proxy rewrites Host. Sign for the upstream port, never fetch it directly.
    return {
      id,
      origin: gatewayOrigin,
      os: "linux",
      proofOrigin: gatewayOrigin.replace(/8894$/, "8896"),
    };
  }
  if (machine.hostOpen !== true) return;
  const port = id === "fedora-1" ? "8897" : id === "petars-macbook-pro" ? "8898" : null;
  if (!port || origin !== gatewayOrigin.replace(/8894$/, port)) return;
  return { id, origin, os: id === "fedora-1" ? "linux" : "darwin", proofOrigin: origin };
}

const encoder = new TextEncoder();
const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const encodeJson = (value) => base64url(encoder.encode(JSON.stringify(value)));

async function createSigner(origin) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const header = encodeJson({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } });
  return async (htm, path, token) => {
    const htu = origin + path.split("?")[0];
    const claims = { htm, htu, iat: Math.floor(Date.now() / 1000), jti: crypto.randomUUID() };
    if (token) claims.ath = base64url(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
    const input = header + "." + encodeJson(claims);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      keys.privateKey,
      encoder.encode(input),
    );
    return input + "." + base64url(signature);
  };
}

function checkSignal(signal) {
  if (signal?.aborted) throw new DOMException("Request canceled.", "AbortError");
}

export function phonePairing(gatewayOrigin, request = fetch, label, checkAccess, { filesFor } = {}) {
  const scopes = filesFor ? fileScopes : chatScopes;
  const sessions = new Map();
  const connecting = new Map();

  function retire(origin, session) {
    if (!session || sessions.get(origin) !== session) return;
    sessions.delete(origin);
    session.controller.abort(new LiveAccessDenied(denied));
  }

  async function json(url, signal, options = {}, sessionOrigin) {
    checkSignal(signal);
    const current = sessions.get(sessionOrigin);
    let response;
    try {
      response = await request(url, {
        method: "GET",
        mode: url.startsWith(gatewayOrigin + "/") ? "same-origin" : "cors",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal,
        ...options,
      });
    } catch {
      checkSignal(signal);
      throw new Error("Couldn’t reach Syl Connect. Check Tailscale and try again.");
    }
    if (response?.status === 401 || response?.status === 403) {
      retire(sessionOrigin, current);
      checkSignal(signal);
      throw new LiveAccessDenied(denied);
    }
    checkSignal(signal);
    if (response?.status === 429) throw new Error("Too many attempts. Try again in ten minutes.");
    if (!response?.ok || response.redirected || (response.url && response.url !== url)) {
      throw new Error("Live access is unavailable. Check Syl Code on this machine and try again.");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      checkSignal(signal);
      throw new Error("Invalid reply from Syl Code. Try again.");
    }
    checkSignal(signal);
    return data;
  }

  async function pair({ id, origin, proofOrigin }, signal) {
    const sign = await createSigner(proofOrigin);
    const proof = await sign("POST", "/oauth/token");
    const pi = id === "pi";
    const response = await json(
      gatewayOrigin + "/syl-phone/api/" + (pi ? "pair" : "pair-machine"),
      signal,
      {
        method: "POST",
        headers: { "X-Syl-App": "1", "Content-Type": "application/json" },
        body: JSON.stringify(pi ? {} : { machine: id, label }),
      },
    );
    const url = pi ? response?.url : response?.pairingUrl;
    const prefix = (pi ? "" : origin) + "/pair#token=";
    if (
      typeof url !== "string" ||
      !url.startsWith(prefix) ||
      !/^[a-zA-Z0-9_-]{8,}$/.test(url.slice(prefix.length))
    ) {
      throw new Error("Syl Connect returned an invalid pairing link.");
    }
    const token = await json(origin + "/oauth/token", signal, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        DPoP: proof,
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        subject_token: url.slice(prefix.length),
        requested_token_type: accessType,
        scope: scopes,
      }),
    });
    if (
      token?.token_type !== "DPoP" ||
      token.issued_token_type !== accessType ||
      !validToken(token.access_token) ||
      !Number.isSafeInteger(token.expires_in) ||
      token.expires_in <= 0 ||
      (token.scope !== scopes && token.scope !== scopes.split(" ").reverse().join(" "))
    ) {
      throw new Error("Syl Code didn’t grant the requested live chat access.");
    }
    return { sign, access: token.access_token, expires: Date.now() + token.expires_in * 1000 };
  }

  function connection({ id, origin }, environmentId, { sign, access, expires }) {
    const controller = new AbortController();
    function check(signal) {
      checkAccess?.();
      checkSignal(signal);
      const current = sessions.get(origin);
      if (current?.client !== client) throw new LiveAccessDenied(denied);
      if (expires <= Date.now()) {
        retire(origin, current);
        throw new LiveAccessDenied(denied);
      }
    }
    async function authorized(method, path, signal, headers) {
      check(signal);
      const DPoP = await sign(method, path, access);
      check(signal);
      const data = await json(
        origin + path,
        signal,
        {
          method,
          headers: { ...headers, Authorization: "DPoP " + access, DPoP },
        },
        origin,
      );
      check(signal);
      return data;
    }
    async function upload(path, bytes, signal) {
      check(signal);
      if (filesFor || typeof path !== "string" || path.length > 4096 ||
          !/^\/api\/attachments\/upload\/[\w-]+\.[\w-]+$/.test(path))
        throw new Error("Invalid upload link.");
      const url = origin + path;
      const result = await request(url, {
        method: "POST", body: bytes, redirect: "error", cache: "no-store", credentials: "omit",
        mode: origin === gatewayOrigin ? "same-origin" : "cors", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
      check(signal);
      if (result.status !== 204 || result.redirected || (result.url && result.url !== url))
        throw new Error("The host didn’t confirm the upload.");
    }
    async function snapshot(threadId, signal) {
      if (!validChatId(threadId)) throw new Error("Choose a chat from the latest list.");
      const path =
        "/api/orchestration/threads/" + encodeURIComponent(threadId) + "/bounded?deferWork=1";
      return authorized("GET", path, signal, { "x-t3-orchestration-protocol": "2" });
    }
    async function projects(signal) {
      return authorized("GET", "/api/projects", signal, { "x-t3-orchestration-protocol": "2" });
    }
    async function shell(signal) {
      return authorized("GET", "/api/orchestration/shell", signal, {
        "x-t3-orchestration-protocol": "2",
      });
    }
    async function socketUrl(signal) {
      const reply = await authorized("POST", "/api/auth/websocket-ticket/rpc", signal);
      if (
        !validToken(reply?.ticket) ||
        reply.ticket === access ||
        !(Date.parse(reply.expiresAt) > Date.now())
      ) {
        throw new Error("Syl Code didn’t grant a live connection. Reconnect to try again.");
      }
      const dpop = await sign("GET", "/ws", reply.ticket);
      check(signal);
      const query = new URLSearchParams({
        orchestrationProtocol: "2",
        wsTicket: reply.ticket,
        dpop,
      });
      return origin.replace("https:", "wss:") + "/ws?" + query;
    }
    const client = Object.freeze({
      machineId: id, environmentId, snapshot, shell, projects, socketUrl, upload,
      checkAccess: check, revoked: controller.signal,
    });
    sessions.set(origin, { client, expires, controller });
    return client;
  }

  async function connect(machine, signal) {
    checkSignal(signal);
    const target = destination(gatewayOrigin, machine);
    if (!target) throw new Error("Connect this machine and open Syl Code there first.");
    const { origin, os } = target;
    if (connecting.has(origin) && !connecting.get(origin)?.aborted) {
      throw new Error("A connection to this machine is already in progress.");
    }
    connecting.set(origin, signal);
    try {
      const saved = sessions.get(origin);
      const info = await json(origin + "/.well-known/t3/environment", signal, {}, origin);
      checkSignal(signal);
      if (sessions.get(origin) !== saved) throw new LiveAccessDenied(denied);
      const environmentId = info?.environmentId;
      if (
        (filesFor && environmentId !== filesFor) ||
        info?.platform?.os !== os ||
        info.orchestrationProtocolVersion !== 2 ||
        typeof environmentId !== "string" ||
        !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,199}$/.test(environmentId)
      ) {
        retire(origin, saved);
        throw new Error("Couldn’t verify this Syl Code host. Check the machine and its version.");
      }
      if (saved?.client.environmentId === environmentId && saved.expires > Date.now())
        return saved.client;
      retire(origin, saved);
      const session = await pair(target, signal);
      checkSignal(signal);
      return connection(target, environmentId, session);
    } finally {
      if (connecting.get(origin) === signal) connecting.delete(origin);
    }
  }

  return { available: (machine) => Boolean(destination(gatewayOrigin, machine)), connect };
}
