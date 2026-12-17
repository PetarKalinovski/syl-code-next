import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { chatToHost, hostedChat } from "../src/hosted-chat.mjs";
import { hostHttp } from "../src/host-http.mjs";
import { linkedProfile } from "./agent-accounts.mjs";
import { sessionScope } from "./agent-ipc.mjs";
import { serveTailnet } from "./tailnet-serve.mjs";

export function attachHosting({
  contents, ipcMain, trusted, load, accounts, verifyGrant, copy, tunnel = serveTailnet, listen = hostHttp,
}) {
  let owner;
  let review;
  const unavailable = { error: "Open a saved, active chat on this computer first." };
  const state = () => owner ? {
    id: owner.id, title: owner.title, project: owner.project, editable: owner.editable,
    starting: !owner.origin, devices: owner.chat.count,
  } : null;

  function notify() {
    if (!contents.isDestroyed()) contents.send("syl:sharing", state());
  }

  function stop() {
    owner?.chat.close();
  }

  function begin(initial) {
    const { id, title } = initial;
    const host = {
      id, title, project: initial.route.project?.path ?? null, editable: initial.route.editable,
      controller: new AbortController(),
    };
    host.chat = hostedChat(initial, {
      dispatch: (message) => contents.send("syl:incoming", message),
      changed: notify,
      stop() {
        host.controller.abort();
        if (owner === host) {
          owner = null;
          notify();
        }
      },
    });
    owner = host;
    notify();
    return host;
  }

  function checkLogin(host, env) {
    if (!host.profile) return;
    try {
      if (isDeepStrictEqual(host.profile, linkedProfile(host.provider, host.account, env))) return;
    } catch {
      // An unreadable or replaced profile cannot authorize the original link.
    }
    host.chat.close();
  }

  async function invite(id) {
    if (owner && (owner.id !== id || !owner.origin))
      return { error: "Stop the current share before starting another one." };
    const snapshot = load();
    if (!owner && snapshot?.selected !== id) return unavailable;
    const initial = chatToHost(snapshot, id);
    if (!initial) return unavailable;
    const host = owner ?? begin(initial);
    const { signal } = host.controller;
    try {
      const { project, provider, options, editable } = initial.route;
      if (project && !isDeepStrictEqual(await verifyGrant(project.root, project.path), project))
        throw new Error();
      const account = await accounts.resolve(provider, options.account);
      const scope = sessionScope(project, provider, account, options, editable);
      if ((host.scope && host.scope !== scope) || (initial.session && initial.session.scope !== scope))
        throw new Error();
      const profile = linkedProfile(provider, account);
      if (host.profile && !isDeepStrictEqual(profile, host.profile)) throw new Error();
      Object.assign(host, { scope, provider, account, profile });
    } catch {
      host.chat.close();
      return { error: "Check this chat’s folder and agent account before sharing." };
    }
    if (host.chat.count >= 8) return { error: "Disconnect a device before inviting another." };
    try {
      signal.throwIfAborted();
      host.origin ??= await listen(host.chat, { signal, tunnel, onExit: () => host.chat.close() });
      checkLogin(host);
      signal.throwIfAborted();
      copy(host.origin + "/#join=" + host.chat.invite());
      notify();
      return {};
    } catch (error) {
      const canceled = signal.aborted;
      host.chat.close();
      return { error: canceled ? "Sharing stopped." : error.message || "Check Tailscale and try again." };
    }
  }

  function approve(info, signal, text) {
    if (!owner || review || signal.aborted || contents.isDestroyed()) return false;
    const id = randomUUID();
    const { chat } = owner;
    return new Promise((resolve) => {
      function decide(allowed) {
        signal.removeEventListener("abort", cancel);
        review = null;
        resolve(allowed);
      }
      function cancel() {
        decide(false);
        if (!contents.isDestroyed()) contents.send("syl:linked-approval", { id, canceled: true });
      }
      chat.approval(true);
      review = { id, decide };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        contents.send("syl:linked-approval", { id, ...info, text, title: owner.title });
      } catch {
        decide(false);
      }
    });
  }

  ipcMain.handle("syl:hosting", async (event, action, value) => {
    if (!trusted(event)) return unavailable;
    if (action === "decide") {
      if (review && value?.id === review.id) review.decide(value.allowed === true);
      return {};
    }
    if (action === "stop") {
      stop();
      return {};
    }
    if (action === "finish") {
      owner?.chat.finish(value?.ticket, value?.status);
      return {};
    }
    if (action !== "invite") return unavailable;
    try {
      return await invite(value);
    } catch {
      stop();
      return { error: "Restore workspace saving before sharing." };
    }
  });

  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  contents.on("render-process-gone", stop);
  contents.once("destroyed", stop);
  return {
    stop, approve,
    saved(snapshot) {
      if (owner) owner.chat.update(chatToHost(snapshot, owner.id));
    },
    checkScope(id, scope) {
      if (owner?.id !== id) return;
      if (!scope || (owner.scope && owner.scope !== scope)) return stop();
      checkLogin(owner);
    },
    claim(ticket, id, text) {
      const host = owner;
      const signal = host?.chat.claim(ticket, id, text);
      if (signal) return {
        signal, confirmLogin: host.profile.confirmLogin,
        beforeStart: (env) => checkLogin(host, env),
        started: () => host.chat.approval(false),
      };
    },
  };
}
