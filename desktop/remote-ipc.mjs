import { createHmac, randomBytes } from "node:crypto";
import { UploadFailed } from "../src/attachments.mjs";
import { remoteFiles } from "./remote-files.mjs";
import { remoteMedia } from "./media-ipc.mjs";
import { gatewayOrigin } from "../src/fedora.mjs";
import { computers, connectionName, durations, snapshotTime } from "../src/connection-options.mjs";
import { createComputerNamesStore } from "../src/workspace.mjs";
import { phoneSource, SavedAccessDenied } from "../src/phone.mjs";
import { LiveAccessDenied, phonePairing } from "../src/phone-pairing.mjs";
import { openChat, MessageDeclined } from "../src/live-chat.mjs";
import { sameDestination } from "../src/remote-catalog.mjs";
import { remoteHost, LaunchUnconfirmed } from "../src/remote-host.mjs";

const uuid = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const stale = { error: "Select this chat again on its computer." };
const disconnected = "Connection lost.";
const timedOut = "Connection time expired.";
const uncertain = { error: "Delivery unconfirmed. Check the chat before retrying.", uncertain: true };

export function attachRemotes({ contents, trusted, ipcMain, profile, hostname, request = fetch, Socket, approveFile, approveMedia }) {
  const hosts = new Map();
  // Compare shell and transcript updates across reconnects without exposing previews.
  const key = randomBytes(32);
  const revisions = new WeakMap();
  function messageRevision(message) {
    if (!revisions.has(message)) {
      const { text } = message;
      revisions.set(message, typeof text === "string" && text.trim()
        ? createHmac("sha256", key).update(text).digest("base64url") : undefined);
    }
    return revisions.get(message);
  }

  const nicknames = profile && createComputerNamesStore(profile);
  let origin;
  try {
    origin = gatewayOrigin(hostname);
  } catch {
    // A local-only profile needs no gateway until the user asks for one.
  }
  // The main process has no page origin. Validate the destination before any
  // request and use the same signed requests and redirect rules as the phone.
  const fetchHost = (url, options) => request(url, {
    ...options, mode: "cors", credentials: "omit",
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(25000)]),
  });

  const files = remoteFiles({ origin, request: fetchHost, Socket, approveFile, notify });
  const media = remoteMedia({ protocol: contents.session?.protocol, origin, request: fetchHost, Socket, approveMedia, notify });

  function checkProject(watch, catalog) {
    if (files.current(watch, catalog)) return;
    watch.files?.revoke();
    media.revokeProject(watch, true);
  }

  function leave(host) {
    const watch = host.watch;
    if (!watch) return;
    host.watch = null;
    watch.files?.close();
    media.revokeProject(watch);
    media.release(watch);
    if (!watch.sending) watch.controller.abort();
  }

  function disconnect(host) {
    if (hosts.get(host.machineId) !== host) return;
    hosts.delete(host.machineId);
    clearTimeout(host.timer);
    host.controller.abort();
    leave(host);
  }

  let saved;
  function clearSaved() {
    saved?.controller.abort();
    saved = null;
  }

  async function savedChats(action, ref) {
    if (!uuid(ref?.searchId)) return stale;
    if (action === "savedList") {
      clearSaved();
      const source = phoneSource((path, options) => fetchHost(origin + path, options));
      const session = saved = { id: ref.searchId, source, controller: new AbortController(), reads: new Map() };
      try {
        const list = await source.list(session.controller.signal);
        return session === saved ? list : stale;
      } catch (error) {
        if (session === saved) clearSaved();
        return { error: error.message };
      }
    }
    if (saved?.id !== ref.searchId) return stale;
    const { source, controller, reads } = saved;
    if (action === "stopSaved") {
      if (!ref.requestId) clearSaved();
      else reads.get(ref.requestId)?.abort();
      return {};
    }
    if (!uuid(ref.requestId) || reads.has(ref.requestId) || reads.size >= 3) return stale;
    const request = new AbortController();
    reads.set(ref.requestId, request);
    try {
      const signal = AbortSignal.any([controller.signal, request.signal]);
      const messages = await source.read(ref.machineId, ref.chatId, signal);
      return signal.aborted ? stale : { messages };
    } catch (error) {
      if (error instanceof SavedAccessDenied && saved?.controller === controller) {
        clearSaved();
        return { error: error.message, denied: true };
      }
      return { error: error.message };
    } finally {
      reads.delete(ref.requestId);
    }
  }

  function dispose() {
    clearSaved();
    for (const host of hosts.values()) disconnect(host);
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) dispose();
  });
  contents.on("render-process-gone", dispose);
  contents.once("destroyed", dispose);

  function notify(host, update) {
    if (hosts.get(host.machineId) !== host || contents.isDestroyed()) return;
    const { machineId, connectionId, session } = host;
    contents.send("syl:remote-event", {
      machineId, connectionId, environmentId: session.environmentId, ...update,
    });
  }

  function expired(host, error = "Live access expired.") {
    notify(host, { error });
    disconnect(host);
    return { error };
  }

  function accessDenied(host, error) {
    // Revocation cancels in-flight reads before they can throw LiveAccessDenied.
    return error instanceof LiveAccessDenied ||
      (error?.name === "AbortError" && host.session.revoked.aborted);
  }

  // After sleep, network callbacks can run before the expiry timer.
  function checkDeadline(host) {
    if (host.expiresAt && Date.now() >= host.expiresAt) return expired(host, timedOut);
  }

  function gateway(checkAccess) {
    return {
      source: phoneSource((path, options) => fetchHost(origin + path, options)),
      pairing: phonePairing(origin, fetchHost, "Syl Code Next", checkAccess),
    };
  }

  async function status() {
    try {
      const { source, pairing } = gateway();
      const { byId } = await source.entriesById(AbortSignal.timeout(20_000));
      const machines = computers.map(([id]) => {
        const entry = byId.get(id);
        const state = entry?.connected === false ? "offline" :
          entry?.connected === true && id !== "pi" && entry.hostOpen === false ? "closed" :
          pairing.available(entry) ? "available" : "unknown";
        return { id, state, snapshotAt: snapshotTime(entry?.snapshotAt) };
      });
      return { machines };
    } catch (error) {
      return { error: error.message };
    }
  }

  async function connect({ machineId, connectionId, minutes }) {
    if (hosts.has(machineId) || !computers.some(([id]) => id === machineId) ||
        (minutes !== undefined && !durations.has(minutes)))
      return stale;
    const host = { machineId, connectionId, controller: new AbortController() };
    hosts.set(machineId, host);
    const { signal } = host.controller;
    function checkAccess() {
      checkDeadline(host);
      signal.throwIfAborted();
    }
    try {
      // Keep the pairing and its credentials inside this connection's lifetime.
      const { source, pairing } = gateway(checkAccess);
      const machine = await source.machine(machineId, signal);
      signal.throwIfAborted();
      if (!pairing.available(machine)) {
        disconnect(host);
        return { error: "Open Syl Code and connect Syl Connect on this computer, then try again." };
      }
      host.machine = machine;
      // The client already checks this connection's access. Keep that check.
      host.session = { ...await pairing.connect(machine, signal), messageRevision };
      signal.throwIfAborted();
      host.live = await remoteHost(host.session, {
        signal,
        onTransition(catalogFor) {
          const watch = host.watch;
          const catalog = watch && catalogFor(watch.route);
          if (catalog) checkProject(watch, catalog);
        },
        onCatalog(catalog) {
          if (!host.live || checkDeadline(host)) return;
          if (host.watch) checkProject(host.watch, catalog);
          notify(host, { catalog });
        },
        onClose(error) {
          if (checkDeadline(host)) return;
          if (error instanceof LiveAccessDenied) return expired(host);
          notify(host, { error: disconnected });
          disconnect(host);
        },
      }, Socket);
      signal.throwIfAborted();
      host.session.revoked.addEventListener("abort", () => expired(host), { signal, once: true });
      if (minutes) {
        host.expiresAt = Date.now() + minutes * 60_000;
        host.timer = setTimeout(() => expired(host, timedOut), minutes * 60_000);
        host.timer.unref();
      }
      return {
        environmentId: host.session.environmentId, catalog: host.live.catalog, fullLabel: machine.fullLabel,
        ...(minutes && { expiresAt: host.expiresAt }),
      };
    } catch {
      disconnect(host);
      return { error: "Can’t connect. Check Tailscale, Syl Connect and the Syl Code host, then try again." };
    }
  }

  async function open(host, { chatId, watchId }) {
    if (!uuid(watchId)) return stale;
    const route = host.live.route(chatId);
    leave(host);
    const watch = { route, watchId, controller: new AbortController() };
    host.watch = watch;
    const signal = AbortSignal.any([watch.controller.signal, host.controller.signal]);
    try {
      const mediaRoot = route.projectId === host.live.catalog.scratchId ? undefined :
        route.worktreePath ?? route.workspaceRoot;
      watch.chat = await openChat(host.session, { machineId: host.machineId, chatId, route, mediaRoot }, {
        signal,
        onChange(view) {
          if (checkDeadline(host)) return;
          watch.view = view;
          if (host.watch === watch && watch.chat) notify(host, { watchId, chatId, view });
        },
        onClose() {
          if (host.watch !== watch || checkDeadline(host)) return;
          notify(host, { watchId, chatId, error: disconnected });
          leave(host);
        },
      }, Socket);
      if (host.watch !== watch || checkDeadline(host)) return stale;
      return { view: watch.view, destination: route };
    } catch (error) {
      if (accessDenied(host, error)) return expired(host);
      if (host.watch === watch) leave(host);
      return { error: "Couldn’t open this live chat. Reconnect to its computer and try again." };
    }
  }

  function progress(host, id) {
    return (done, total) => notify(host, { upload: { id, done, total } });
  }

  async function reply(host, { chatId, watchId, destination }, input) {
    const watch = host.watch;
    if (!watch?.chat || watch.watchId !== watchId || watch.route.id !== chatId ||
        watch.sending || !uuid(input.id)) return stale;
    if (watch.route.readOnly || !sameDestination(watch.route, destination)) return stale;
    watch.sending = true;
    let dispatched = false;
    try {
      const current = () => {
        const route = host.live.route(chatId);
        return host.watch === watch && !route.closed && !route.readOnly && sameDestination(route, watch.route);
      };
      await host.live.replyFiles(input.files, watch.route, {
        signal: AbortSignal.any([watch.controller.signal, host.controller.signal]),
        current, progress: progress(host, input.id),
      }, (attachments) => {
        if (!current()) throw new Error();
        dispatched = true;
        return watch.chat.send(input, attachments);
      });
      return {};
    } catch (error) {
      if (accessDenied(host, error)) return expired(host);
      if (!dispatched && !host.controller.signal.aborted && host.watch !== watch)
        return input.files ? { error: "Upload stopped when you left this chat. Check the files and retry." } : stale;
      if (error instanceof UploadFailed) return { error: error.message };
      if (!dispatched) return { error: "Couldn’t check this chat’s project. Select the chat again." };
      return error instanceof MessageDeclined ? { error: error.message, declined: true } : uncertain;
    } finally {
      watch.sending = false;
      if (host.watch !== watch) watch.controller.abort();
    }
  }

  ipcMain.handle("syl:remote", async (event, action, ref, input) => {
    if (!trusted(event)) return stale;
    if (action === "names" || action === "rename") {
      if (!nicknames) return { error: "The desktop profile is unavailable." };
      try {
        const names = nicknames.load() ?? {};
        if (action === "rename") {
          const name = connectionName(input);
          if (!computers.some(([id]) => id === ref) || name === undefined)
            return { error: "Choose a short name on one line." };
          if (name) names[ref] = name;
          else delete names[ref];
          nicknames.save(names);
        }
        return { names };
      } catch (error) {
        return { error: error.message };
      }
    }
    if (!origin) return { error: "Configure syl-connect-host in this desktop profile first." };
    if (action === "status") return status();
    if (["savedList", "savedRead", "stopSaved"].includes(action)) return savedChats(action, ref);
    if (!uuid(ref?.connectionId)) return stale;
    if (action === "connect") return connect(ref);
    const host = hosts.get(ref.machineId);
    if (host?.connectionId !== ref.connectionId) return stale;
    if (action === "disconnect") {
      disconnect(host);
      return {};
    }
    if (!host.live || host.session.environmentId !== ref.environmentId) return stale;
    const ended = checkDeadline(host);
    if (ended) return ended;
    try {
      if (action === "open") return await open(host, ref);
      if (action === "file") return await files.read(host, ref, input);
      if (action === "tool") {
        const watch = host.watch;
        if (!watch?.chat || watch.watchId !== ref.watchId || watch.route.id !== ref.chatId) return stale;
        const tool = await watch.chat.output(input);
        return (host.watch === watch && !checkDeadline(host) && tool) || stale;
      }
      if (action === "media") return await media.open(host, ref, input);
      if (action === "releaseMedia" && typeof input === "string") {
        if (host.watch?.watchId === ref.watchId && host.watch?.route.id === ref.chatId)
          media.release(host.watch, input);
        return {};
      }
      if (action === "leave") {
        if (ref.chatId === null && host.launching && host.launching.watchId === ref.watchId)
          host.launching.left = true;
        if (host.watch?.watchId === ref.watchId && host.watch?.route.id === ref.chatId) leave(host);
        return {};
      }
      if (action === "setClosed") {
        await host.live.setClosed(ref.chatId, input);
        return {};
      }
      if (typeof input?.text !== "string" || !input.text.trim() || input.text.length > 100000) return stale;
      if (action === "reply") return await reply(host, ref, input);
      if (action !== "launch" || ref.chatId !== null || host.launching ||
          (input.files && !uuid(ref.watchId)) ||
          ![input.threadId, input.commandId, input.messageId].every(uuid)) return stale;
      const launch = host.launching = { watchId: ref.watchId };
      try {
        const chatId = await host.live.launch(input, {
          current: () => !host.controller.signal.aborted && !launch.left,
          progress: progress(host, input.messageId),
        });
        // A confirmed launch keeps its receipt, even if access ended during refresh.
        if (checkDeadline(host) || host.controller.signal.aborted) return { chatId };
        return { chatId, catalog: host.live.catalog };
      } finally {
        host.launching = null;
      }
    } catch (error) {
      if (accessDenied(host, error)) return expired(host);
      if (error instanceof UploadFailed) return { error: error.message };
      if (error instanceof LaunchUnconfirmed)
        return { error: error.message, uncertain: true, scratchId: error.scratchId };
      if (action === "setClosed")
        return { error: "Couldn’t change this chat. Check for running work and try again." };
      if (action === "launch")
        return { error: "Check this computer’s connection, project and model, then try again." };
      return stale;
    }
  });
}
