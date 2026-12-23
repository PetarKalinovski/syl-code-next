import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { chatToHost, hostedChat } from "../src/hosted-chat.mjs";
import { hostHttp } from "../src/host-http.mjs";
import { linkedProfile } from "./agent-accounts.mjs";
import { checkSession, sessionScope, signedIn } from "./agent-ipc.mjs";
import { serveTailnet } from "./tailnet-serve.mjs";

export function attachHosting({
  contents, ipcMain, trusted, load, accounts, verifyGrant, copy, tunnel = serveTailnet, listen = hostHttp, owner: whoIs,
}) {
  let owner;
  let review;
  const unavailable = { error: "Open a saved, active chat on this computer first." };
  const state = () => owner ? {
    id: owner.id, title: owner.title, project: owner.project, editable: owner.editable,
    starting: !owner.origin, devices: owner.chat.count,
    ...(owner.origin && owner.chat.access()),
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
      async validate() {
        try {
          await checkIdentity(host, initial);
        } catch {
          host.chat.close();
        }
      },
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

  function checkScope(id, scope, link, env) {
    if (owner?.id !== id) return;
    if (!scope || owner.scope !== scope || (!link && owner.profile.confirmLogin)) return stop();
    checkLogin(owner, env);
    // Approval can outlast the share even when the cleanup timer hasn't fired.
    owner?.chat.expire();
  }

  async function checkIdentity(host, { route, profile: expected }) {
    const { project, provider, options, editable } = route;
    if (project && !isDeepStrictEqual(await verifyGrant(project.root, project.path), project))
      throw new Error();
    const account = await accounts.resolve(provider, options.account);
    const scope = sessionScope(project, provider, account, { ...options, profile: expected }, editable);
    const profile = linkedProfile(provider, account);
    if (host.scope && (host.scope !== scope || !isDeepStrictEqual(profile, host.profile))) throw new Error();
    return { scope, provider, account, profile };
  }

  async function invite(id, options) {
    if (owner && (owner.id !== id || !owner.origin))
      return { error: "Stop the current share before starting another one." };
    const snapshot = load();
    if (!owner && snapshot?.selected !== id) return unavailable;
    const initial = chatToHost(snapshot, id);
    if (!initial) return unavailable;
    // A new link cannot verify which sign-in launched an existing turn.
    if (!owner && initial.turnSource) return { error: "Wait for the reply to finish before sharing this chat." };
    const host = owner ?? begin(initial);
    const { signal } = host.controller;
    let replaced = false;
    try {
      const identity = await checkIdentity(host, initial);
      if (initial.session) {
        const { project, options, editable } = initial.route;
        const session = checkSession(initial.session, { project, provider: identity.provider, account: identity.account,
          options: { ...options, profile: initial.profile }, editable }, await signedIn(identity.provider, identity.account, whoIs).catch(() => ""));
        // The next message can replace a session. A link bound to it now would
        // end when that message saves the new one.
        replaced = session.replaced;
        if (!session.fits) throw new Error();
      }
      Object.assign(host, identity);
    } catch {
      host.chat.close();
      return { error: replaced ? "Send one message in this chat first so it starts its new session, then share it."
        : "Check this chat’s folder and agent account before sharing." };
    }
    try {
      signal.throwIfAborted();
      host.origin ??= await listen(host.chat, { signal, tunnel, onExit: () => host.chat.close() });
      checkLogin(host);
      signal.throwIfAborted();
    } catch (error) {
      const canceled = signal.aborted;
      host.chat.close();
      return { error: canceled ? "Sharing stopped." : error.message || "Check Tailscale and try again." };
    }
    let token;
    try {
      token = host.chat.invite(options);
    } catch (error) {
      if (!host.chat.count && !host.chat.access().invitation) host.chat.close();
      return { error: error.message };
    }
    try {
      copy(host.origin + "/#join=" + token);
    } catch {
      host.chat.revoke(host.chat.access().invitation.id);
      return { error: "Couldn’t copy the link. Check your clipboard and try again." };
    }
    notify();
    return {};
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
        contents.send("syl:linked-approval", { id, ...info, text, title: owner.title, device: chat.sender });
      } catch {
        decide(false);
      }
    });
  }

  ipcMain.handle("syl:hosting", async (event, action, value, options) => {
    if (!trusted(event)) return unavailable;
    if (action === "decide") {
      if (review && value?.id === review.id) review.decide(value.allowed === true);
      return {};
    }
    if (action === "stop") {
      stop();
      return {};
    }
    if (action === "revoke") return owner?.chat.revoke(value) ? {} : { error: "This link has already changed." };
    if (action === "rename") return owner?.chat.rename(value, options) ? {} :
      { error: "Check that the device is linked and choose a unique name." };
    if (action === "finish") {
      owner?.chat.finish(value?.ticket, value?.status);
      return {};
    }
    if (action !== "invite") return unavailable;
    try {
      return await invite(value, options);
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
    stop, approve, checkScope,
    saved(snapshot) {
      if (!owner) return;
      const next = chatToHost(snapshot, owner.id);
      if (next?.turnSource === "local" && (!owner.profile || owner.profile.confirmLogin)) return stop();
      checkLogin(owner);
      owner?.chat.update(next);
    },
    taskStarted(id, project, account, { provider, options, editable }, env) {
      const scope = sessionScope(project, provider, account, options, editable);
      let profile;
      try {
        profile = linkedProfile(provider, account, env);
      } catch {
        checkScope(id, null);
        return;
      }
      checkScope(id, scope, null, env);
      return { scope, profile };
    },
    taskSaved(id, identity) {
      if (owner?.id !== id) return;
      // A new link may have opened mid-task. Recovered results have no launch identity.
      if (!identity || !isDeepStrictEqual(identity.profile, owner.profile)) return stop();
      checkScope(id, identity.scope);
    },
    claim(ticket, id, text) {
      const host = owner;
      const signal = host?.chat.claim(ticket, id, text);
      if (signal) return {
        signal, confirmLogin: host.profile.confirmLogin,
        started: () => host.chat.approval(false),
      };
    },
  };
}
