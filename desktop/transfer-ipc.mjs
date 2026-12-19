import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { basename } from "node:path";
import { encodeHandoff } from "../src/handoff.mjs";
import { hostHttp } from "../src/host-http.mjs";
import { isNextOrigin } from "../src/next-link.mjs";
import { readResponse } from "../src/next-client.mjs";
import { serveTailnet } from "./tailnet-serve.mjs";

const receipt = (body) => createHash("sha256").update(body).digest("hex");
const ended = "This receiving link ended. Check the other computer before starting another transfer.";
const offline = "Check Tailscale and the receiving computer, then try again.";
const unconfirmed = "Delivery unconfirmed. Check the other computer or retry with this same link.";

const validSender = (name) => typeof name === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(name);

function envelope(sender, copy) {
  if (!validSender(sender)) throw new Error("Check the sending computer’s name.");
  return `{"sender":"${sender}","copy":${encodeHandoff(copy)}}`;
}

async function send(link, copy, sender, signal, request) {
  const match = typeof link === "string" && /\/#receive=([A-Za-z0-9_-]{43})$/.exec(link);
  const origin = match && link.slice(0, match.index);
  if (!isNextOrigin(origin)) return { error: "Paste the private receiving link from the other computer." };
  const checking = copy === undefined;
  const body = checking ? "{}" : envelope(sender, copy);
  const url = origin + (checking ? "/api/destination" : "/api/transfer");
  try {
    const response = await request(url, {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { Authorization: "Bearer " + match[1], "Content-Type": "application/json" },
      body, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (response.redirected || (response.url && response.url !== url)) throw new Error();
    if (response.status === 401) return { error: ended };
    if (response.status === 409) return { error: "This link already received a different copy. Check it there." };
    if (!response.ok) throw new Error();
    const result = await readResponse(response, 2048);
    if (checking) {
      if (result.project !== null && (typeof result.project !== "string" || !result.project || result.project.length > 255 ||
          /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(result.project))) throw new Error();
      return { host: new URL(origin).hostname, project: result.project, sender };
    }
    if (result.receipt !== receipt(body)) throw new Error();
    return { received: true };
  } catch {
    return { error: checking ? offline : unconfirmed };
  }
}

export function attachTransfers({ contents, ipcMain, trusted, copyLink, verifyGrant,
  tunnel = serveTailnet, request = fetch, sender = hostname().split(".")[0] }) {
  if (!validSender(sender)) sender = process.platform === "darwin" ? "Mac" : "Computer";
  let receiver;
  let outbound;

  function stop() {
    if (!receiver) return;
    const { controller, timer } = receiver;
    receiver = null;
    clearTimeout(timer);
    controller.abort();
  }

  function dispose() {
    stop();
    outbound?.abort();
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) dispose();
  });
  contents.on("render-process-gone", dispose);
  contents.once("destroyed", dispose);

  async function receive(id, folder) {
    if (receiver) return { error: "Finish the current transfer first." };
    const controller = new AbortController();
    const active = { id, controller };
    receiver = active;
    const { signal } = controller;
    const token = randomBytes(32).toString("base64url");
    function finish() {
      if (receiver !== active) return;
      stop();
      if (!contents.isDestroyed()) contents.send("syl:transfer-event", { id, ended: true });
    }
    try {
      const grant = folder && await verifyGrant(folder.root, folder.path);
      const project = grant ? basename(grant.path) || "/" : null;
      signal.throwIfAborted();
      const service = {
        request(method, key, body) {
          if (key !== token || signal.aborted || Date.now() >= active.until) return { error: "ended" };
          if (method === "destination") return { project };
          let hash;
          try {
            if (Object.keys(body).length !== 2) return { error: "invalid" };
            hash = receipt(envelope(body.sender, body.copy));
          } catch {
            return { error: "invalid" };
          }
          // A lost HTTP receipt can be retried. Only the first copy reaches the owner.
          if (active.hash && active.hash !== hash) return { error: "stale" };
          if (!active.hash) {
            if (contents.isDestroyed()) return { error: "ended" };
            contents.send("syl:transfer-event", { id, sender: body.sender, copy: body.copy });
            active.hash = hash;
          }
          return { receipt: hash };
        },
      };
      const origin = await hostHttp(service, { signal, tunnel, onExit: finish, receiving: true });
      signal.throwIfAborted();
      active.until = Date.now() + 600_000;
      active.timer = setTimeout(finish, 600_000);
      active.timer.unref();
      copyLink(origin + "/#receive=" + token);
      return { host: new URL(origin).hostname, until: active.until };
    } catch {
      if (receiver === active) stop();
      return { error: "Couldn’t receive a copy. Check the folder, clipboard and Tailscale. Stop any existing share on this computer first." };
    }
  }

  ipcMain.handle("syl:transfer", async (event, action, ref, value) => {
    if (!trusted(event)) return { error: "Transfers are unavailable here." };
    if (action === "receive" && typeof ref === "string" && ref) return receive(ref, value);
    if (action === "stop") {
      if (receiver?.id === ref) stop();
      return {};
    }
    if (action !== "check" && action !== "send") return { error: "Choose a transfer action." };
    if (outbound) return { error: "Wait for the current transfer to finish." };
    outbound = new AbortController();
    try {
      if (action === "send" && !value) return { error: "Choose messages first." };
      return await send(ref, action === "check" ? undefined : value, sender, outbound.signal, request);
    } catch {
      return { error: "Check the selected messages and try again." };
    } finally {
      outbound = null;
    }
  });
  return dispose;
}
