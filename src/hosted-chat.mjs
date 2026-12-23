import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { localProviders, editAccess, sendOptions, validSessionId } from "./agent-options.mjs";
import { connectionName, durations, maxLinkedDevices } from "./connection-options.mjs";
import { folderLabel } from "./projects.mjs";
import { validTaskMessage } from "./task-data.mjs";

const secret = () => randomBytes(32).toString("base64url");
const ended = { error: "ended" };
const invalid = { error: "invalid" };
const outdated = { error: "outdated" };

export function chatToHost(snapshot, id) {
  const row = snapshot?.rows.find(({ chat }) => chat.id === id);
  if (!row || row.settled || row.chat.unsent || row.chat.machineId !== "local") return;
  const { chat } = row;
  const project = chat.project === null ? null : snapshot.grants.find((g) => g.path === chat.project);
  if (project === undefined) return;
  const provider = chat.model ?? "Codex";
  if (!localProviders.includes(provider)) return;
  // A reviewed copy can pick up its first verified profile on a linked turn.
  // The host checks the sign-in independently of the user-selected options.
  const { profile, ...options } = sendOptions(chat, provider);
  return {
    id, machineId: chat.machineId, taskKey: chat.taskKey,
    title: chat.title, history: chat.history, session: options.remember ? chat.agentSession : undefined, profile,
    busy: Boolean(row.inFlight || row.queue?.length),
    turnSource: row.inFlight && (row.inFlight.source ?? "local"),
    route: {
      project, provider, options,
      editable: editAccess(chat),
    },
  };
}

// Keep an explicit allowlist here. The desktop row also contains drafts, CLI
// sessions, account names, queue items and filesystem grants.
function recent(history) {
  const messages = [];
  let remaining = 192 * 1024;
  for (let i = history.length - 1; i >= 0 && messages.length < 60; i--) {
    const { role, ended } = history[i];
    const text = ended ? [history[i].text, `(${ended})`].filter(Boolean).join("\n\n") : history[i].text;
    if (text.length > remaining && messages.length) break;
    messages.push({ role, text: text.length > remaining ? "…" + text.slice(-remaining) : text });
    remaining -= text.length;
    if (remaining <= 0) break;
  }
  return { messages: messages.reverse(), earlier: messages.length < history.length || remaining < 0 };
}

function savedReply(chat, { length, text }) {
  // Tasks can finish mid-turn. The renderer then saves the linked question and answer together.
  let index = length;
  while (validTaskMessage(chat.history[index], chat)) index++;
  const message = chat.history[index];
  const answer = chat.history[index + 1];
  return message?.role === "user" && message.text === text &&
    answer?.role === "assistant" && answer.task === undefined;
}

export function hostedChat(initial, { dispatch, changed, stop, validate, now = Date.now }) {
  let chat = initial;
  let history = recent(chat.history);
  let revision = 1;
  let historyRevision = 1;
  let pending;
  let closed = false;
  let invitation;
  const devices = new Map();
  const readers = new Set();
  const expires = now() + 8 * 60 * 60 * 1000;
  let timer;
  let number = 0;

  function wakeReaders() {
    for (const wake of [...readers]) wake();
  }

  function notify() {
    revision++;
    wakeReaders();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(pending?.deadline);
    pending?.controller.abort();
    devices.clear();
    invitation = undefined;
    notify();
    stop();
  }

  function schedule() {
    clearTimeout(timer);
    let next = invitation?.until ?? expires;
    for (const device of devices.values()) next = Math.min(next, device.expiresAt);
    timer = setTimeout(() => {
      timer = undefined;
      if (!expire() && !timer) schedule();
    }, next - now());
    timer.unref();
  }

  function remove(key, device) {
    devices.delete(key);
    if (pending?.device === device) {
      pending.controller.abort();
      if (!pending.claimed) finish(pending.ticket, "stopped");
    }
    // End this device's long poll without invalidating another device's reply.
    wakeReaders();
  }

  function refresh() {
    if (!invitation && !devices.size) return close();
    schedule();
    changed();
  }

  function expire() {
    if (closed) return true;
    const time = now();
    if (time >= expires) close();
    else {
      const count = devices.size;
      for (const [key, device] of devices) {
        if (time >= device.expiresAt) remove(key, device);
      }
      const unused = invitation && time >= invitation.until;
      if (unused) invitation = undefined;
      if (unused || devices.size !== count) refresh();
    }
    return closed;
  }

  function taken(name, except) {
    return [...devices.values(), invitation].some((d) =>
      d && d !== except && d.name.toLowerCase() === name.toLowerCase());
  }

  function invite({ name = "", minutes = 480 } = {}) {
    if (expire()) throw new Error("Start sharing again.");
    if (devices.size >= maxLinkedDevices) throw new Error("Revoke a device before copying another link.");
    if (!durations.has(minutes)) throw new Error("Choose a connection duration.");
    name = connectionName(name);
    if (name === undefined || taken(name, invitation)) throw new Error("Choose a different device name.");
    if (!name) {
      do { name = "Device " + ++number; } while (taken(name, invitation));
    }
    // Copying again replaces the unused invitation. Existing devices stay connected.
    invitation = {
      id: randomUUID(), name, minutes, token: secret(), until: Math.min(expires, now() + 600_000),
    };
    schedule();
    return invitation.token;
  }

  function rename(id, value) {
    if (expire()) return false;
    const device = [...devices.values()].find((d) => d.id === id);
    const name = connectionName(value);
    if (!device || !name || taken(name, device)) return false;
    device.name = name;
    changed();
    return true;
  }

  function revoke(id) {
    if (expire() || !id) return false;
    if (invitation?.id === id) invitation = undefined;
    else {
      const entry = [...devices].find(([, d]) => d.id === id);
      if (!entry) return false;
      remove(...entry);
    }
    refresh();
    return true;
  }

  function view(device, known) {
    const retained = Number.isSafeInteger(known) && known >= historyRevision && known <= revision;
    const { project, provider, options, editable } = chat.route;
    return {
      revision, title: chat.title.slice(0, 256), ...(retained ? { sameMessages: true } : history),
      project: project ? folderLabel(project.path) ?? "/" : "No project",
      // Older clients accept only a boolean and promise host approval for true.
      // A writable mode is sent as text, so they refuse it instead.
      agent: [provider, options.model].filter(Boolean).join(" · "), editable,
      busy: Boolean(chat.busy || pending), receipt: device.receipt ?? null, expiresAt: device.expiresAt,
    };
  }

  function update(next) {
    if (closed) return;
    if (!next || next.id !== chat.id || (chat.taskKey && chat.taskKey !== next.taskKey) ||
        (chat.profile && next.profile !== chat.profile) ||
        !isDeepStrictEqual(chat.route, next.route) ||
        (chat.session && !isDeepStrictEqual(chat.session, next.session))) return close();
    const added = next.history.length !== chat.history.length;
    if (added) {
      history = recent(next.history);
      historyRevision = revision + 1;
    }
    const modified = added || chat.busy !== next.busy || chat.title !== next.title;
    chat = next;
    if (modified) notify();
  }

  function wait(signal) {
    return new Promise((resolve) => {
      function wake() {
        readers.delete(wake);
        signal.removeEventListener("abort", wake);
        clearTimeout(timeout);
        resolve();
      }
      const timeout = setTimeout(wake, 20000);
      readers.add(wake);
      signal.addEventListener("abort", wake, { once: true });
      if (signal.aborted) wake();
    });
  }

  function finish(ticket, status) {
    if (closed || !pending || pending.ticket !== ticket) return;
    clearTimeout(pending.deadline);
    const { device } = pending;
    const saved = status === "sent" && savedReply(chat, pending);
    device.receipt = { id: device.receipt.id, status: saved ? "sent" :
      ["declined", "stopped", "failed"].includes(status) ? status : "unknown" };
    pending = null;
    notify();
  }

  function recognized(action, key) {
    return action === "join" ? Boolean(invitation && invitation.token === key) : devices.has(key);
  }

  async function request(action, key, body, signal) {
    if (expire() || !recognized(action, key)) return ended;
    if (validate && action !== "leave") {
      await validate();
      // Another request may have redeemed, replaced or revoked this key while we checked.
      if (expire() || !recognized(action, key)) return ended;
    }
    if (action === "join") {
      // An older client shows a writable chat as host-approved. Turn it away
      // before it uses the invitation or a device slot.
      if (chat.route.editable && body.accessLevels !== true) return outdated;
      const { name, minutes } = invitation;
      invitation = undefined;
      const token = secret();
      const device = { id: randomUUID(), name, expiresAt: Math.min(expires, now() + minutes * 60_000), seen: new Set() };
      devices.set(token, device);
      refresh();
      return { token, view: view(device) };
    }
    const device = devices.get(key);
    const current = () => view(device, body.known);
    if (action === "leave") {
      remove(key, device);
      refresh();
      return {};
    }
    if (action === "view") {
      if (body.after === revision) {
        if (readers.size >= 16) return { error: "busy" };
        await wait(signal);
        if (validate && !closed && devices.has(key)) await validate();
      }
      // A previously authorized long poll can end normally when the owner stops.
      if (expire() || !devices.has(key)) return { closed: true };
      return body.after === revision ? { unchanged: true } : { view: current() };
    }
    if (action !== "reply") return invalid;
    const { id, text, version } = body;
    if (!validSessionId(id) || typeof text !== "string" || !text.trim() ||
        !text.isWellFormed() || Buffer.byteLength(text) > 128 * 1024) return invalid;
    if (device.seen.has(id)) {
      if (device.receipt.id !== id || text !== device.text || version !== device.version) return invalid;
      return { view: current() };
    }
    if (version !== revision || chat.busy || pending) return { error: "stale", view: current() };
    if (device.seen.size >= 4096) return ended;
    device.seen.add(id);
    device.text = text;
    device.version = version;
    device.receipt = { id, status: "working" };
    const ticket = randomUUID();
    // A stalled renderer must not reserve the chat indefinitely.
    const deadline = setTimeout(() => finish(ticket, "failed"), 15000);
    deadline.unref();
    pending = { ticket, device, text, length: chat.history.length, deadline, controller: new AbortController() };
    notify();
    try {
      dispatch({ ticket, text, id: chat.id, length: pending.length });
    } catch {
      finish(ticket, "failed");
    }
    return { view: current() };
  }

  return {
    invite, close, request, update, finish, expire, rename, revoke,
    get count() { return devices.size; },
    get sender() {
      const device = pending?.device;
      return device && { id: device.id, name: device.name };
    },
    access() {
      // Management IDs are never accepted as credentials, including after redemption.
      return {
        expiresAt: expires,
        paired: [...devices.values()].map(({ id, name, expiresAt }) => ({ id, name, expiresAt })),
        invitation: invitation && {
          id: invitation.id, name: invitation.name, minutes: invitation.minutes, until: invitation.until,
        },
      };
    },
    approval(waiting) {
      if (closed || !pending?.claimed) return;
      const { device } = pending;
      const status = waiting ? "approval" : "working";
      if (device.receipt.status === status) return;
      device.receipt = { id: device.receipt.id, status };
      notify();
    },
    claim(ticket, id, text) {
      if (expire() || !pending || pending.claimed || pending.controller.signal.aborted ||
          id !== chat.id || pending.ticket !== ticket || pending.text !== text ||
          chat.history.length !== pending.length) return;
      pending.claimed = true;
      clearTimeout(pending.deadline);
      return pending.controller.signal;
    },
  };
}
