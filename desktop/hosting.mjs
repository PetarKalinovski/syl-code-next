import { isDeepStrictEqual } from "node:util";
import { chatToHost, hostedChat } from "../src/hosted-chat.mjs";
import { hostHttp } from "../src/host-http.mjs";
import { sessionScope } from "./agent-ipc.mjs";
import { serveTailnet } from "./tailnet-serve.mjs";

export function attachHosting({
  contents, ipcMain, trusted, load, accounts, verifyGrant, copy, tunnel = serveTailnet, listen = hostHttp,
}) {
  let owner;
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
      dispatch(message) {
        host.ticket = message.ticket;
        // Don't leave a reservation behind if the renderer is unresponsive.
        host.deadline = setTimeout(() => finish(host, message.ticket, "failed"), 15000);
        contents.send("syl:incoming", message);
      },
      changed: notify,
      stop() {
        clearTimeout(host.deadline);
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

  function finish(host, ticket, status) {
    if (!host || host.ticket !== ticket || !ticket) return;
    clearTimeout(host.deadline);
    host.ticket = null;
    host.chat.finish(ticket, status);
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
      host.scope = scope;
    } catch {
      host.chat.close();
      return { error: "Check this chat’s folder and agent account before sharing." };
    }
    if (host.chat.count >= 8) return { error: "Disconnect a device before inviting another." };
    try {
      signal.throwIfAborted();
      host.origin ??= await listen(host.chat, { signal, tunnel, onExit: () => host.chat.close() });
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

  ipcMain.handle("syl:hosting", async (event, action, value) => {
    if (!trusted(event)) return unavailable;
    if (action === "stop") {
      stop();
      return {};
    }
    if (action === "finish") {
      finish(owner, value?.ticket, value?.status);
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
    stop,
    saved(snapshot) {
      if (owner) owner.chat.update(chatToHost(snapshot, owner.id));
    },
    checkScope(id, scope) {
      if (owner?.id === id && (!scope || (owner.scope && owner.scope !== scope))) stop();
    },
    claim(ticket, id, text) {
      const host = owner;
      if (!host || !ticket || ticket !== host.ticket || ticket === host.claimed ||
          !host.chat.authorized(ticket, id, text)) return;
      host.claimed = ticket;
      clearTimeout(host.deadline);
      return { signal: host.controller.signal };
    },
  };
}
