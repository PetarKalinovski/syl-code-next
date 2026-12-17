import { readFileSync } from "node:fs";
import { join } from "node:path";
import { savedCatalog, savedMessages } from "./catalog.mjs";
import { snapshotTime } from "./connection-options.mjs";

const validId = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,199}$/.test(value);
const machine = "fedora-1";

export class FedoraGatewayError extends Error {}
export class FedoraAccessDenied extends FedoraGatewayError {}

export function gatewayHost(profile) {
  try {
    return readFileSync(join(profile, "syl-connect-host"), "utf8").trim();
  } catch {
    return "";
  }
}

export function gatewayOrigin(hostname) {
  const gateway = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/;
  if (typeof hostname !== "string" || !gateway.test(hostname)) {
    throw new Error("Configure the Syl Connect gateway for this profile first.");
  }
  return "https://" + hostname + ":8894";
}

export function fedoraConnection(hostname, request = fetch) {
  const api = gatewayOrigin(hostname) + "/syl-phone/api/";
  const origin = "https://" + hostname + ":8897";
  let known = new Set();

  async function get(url, options) {
    const ids = known;
    let response;
    try {
      response = await request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        ...options,
      });
      if (response.ok) return await response.json();
    } catch {
      throw new Error("Couldn’t reach Syl Connect. Check Tailscale and try again.");
    }
    if (response.status === 401 || response.status === 403) {
      if (ids === known) known = new Set();
      throw new FedoraAccessDenied("This device isn’t authorized for Syl Connect. Refresh to check access.");
    }
    if (response.status === 429)
      throw new FedoraGatewayError("Too many connection attempts. Try again in ten minutes.");
    throw new Error("Syl Connect couldn’t open Fedora. Check the connection and try again.");
  }

  async function list() {
    // Only the newest refresh can grant access, even when replies arrive out of order.
    const ids = new Set();
    known = ids;
    const data = await get(api + "machines");
    checkCatalog(ids);
    const matches = Array.isArray(data?.machines) ? data.machines.filter((m) => m?.id === machine) : [];
    const [entry] = matches;
    if (matches.length !== 1 || entry.origin !== origin || !Array.isArray(entry.chats)) {
      throw new Error("The configured Fedora machine isn’t available through Syl Connect.");
    }
    const { chats, ambiguous } = savedCatalog(entry.chats);
    const snapshotAt = snapshotTime(entry.snapshotAt);
    for (const chat of chats) ids.add(chat.id);
    return {
      chats,
      ...(typeof entry.label === "string" && entry.label.trim() && { fullLabel: entry.label.trim() }),
      ...(ambiguous && { ambiguous }),
      ...(snapshotAt && { snapshotAt }),
      ...(entry.connected === true && entry.hostOpen === false && { closed: true }),
      live: entry.connected === true && entry.hostOpen === true,
      connected: typeof entry.connected === "boolean" ? entry.connected : null,
    };
  }

  function checkCatalog(ids) {
    if (ids !== known) throw new Error("Fedora refreshed. Try again with the latest list.");
  }

  function checkChat(id) {
    if (!known.has(id)) throw new Error("Refresh Fedora and choose a chat from the list.");
  }

  async function read(id) {
    const ids = known;
    checkChat(id);
    const data = await get(api + "chat?" + new URLSearchParams({ machine, chat: id }));
    checkCatalog(ids);
    if (!Array.isArray(data?.messages)) throw new Error("No saved messages are available.");
    return savedMessages(data.messages);
  }

  async function prepareDestination(id) {
    if (id !== null) checkChat(id);
    if (!(await list()).live)
      throw new Error("Connect with Syl Connect and open Syl Code on Fedora first.");
    if (id !== null) checkChat(id);
    const ids = known;
    const info = await get(origin + "/.well-known/t3/environment");
    checkCatalog(ids);
    if (info?.platform?.os !== "linux" || !validId(info.environmentId))
      throw new Error("Couldn’t verify the Fedora host.");
    return () => {
      checkCatalog(ids);
      return origin + (id === null ? "/" : "/" + info.environmentId + "/" + encodeURIComponent(id));
    };
  }

  async function pair() {
    const response = await get(api + "pair-machine", {
      method: "POST",
      headers: { "X-Syl-App": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ machine, label: "Syl Code Next" }),
    });
    const prefix = origin + "/pair#token=";
    const url = response?.pairingUrl;
    if (
      typeof url !== "string" ||
      !url.startsWith(prefix) ||
      !/^[a-zA-Z0-9_-]{8,}$/.test(url.slice(prefix.length))
    ) {
      throw new Error("Syl Connect returned an invalid Fedora connection.");
    }
    return url.slice(prefix.length);
  }

  async function signIn(fetchSession) {
    const call = (path, options = {}) =>
      fetchSession(origin + "/api/auth/" + path, {
        credentials: "include",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        ...options,
      });
    const signedIn = async () => {
      const status = await call("session");
      const state = status.ok ? await status.json().catch(() => null) : null;
      if (typeof state?.authenticated !== "boolean")
        throw new Error("Could not verify the session on Fedora.");
      return state.authenticated;
    };
    if (await signedIn()) return;
    const credential = await pair();
    const exchange = await call("browser-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    });
    if (!exchange.ok || !(await signedIn())) throw new Error("Couldn’t sign in to Fedora.");
  }
  return { origin, list, read, prepareDestination, signIn };
}
