import { parseNextLink } from "./next-link.mjs";

const offline = { error: "offline" };
const ended = { error: "ended" };

export async function readResponse(response, limit = 1280 * 1024) {
  // A pasted link can point at a different service. Bound decoded bytes even
  // when there is no Content-Length or the body arrived compressed.
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limit) throw new Error("Oversized response");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function valid(view) {
  return Number.isSafeInteger(view?.revision) && view.revision > 0 &&
    ["title", "project", "agent"].every((key) => typeof view[key] === "string") &&
    [true, false, "auto", "full"].includes(view.editable) && typeof view.busy === "boolean" &&
    Array.isArray(view.messages) && view.messages.length <= 60 &&
    view.messages.every((m) => ["user", "assistant"].includes(m?.role) && typeof m.text === "string") &&
    (view.receipt === null || (typeof view.receipt?.id === "string" &&
      ["working", "approval", "sent", "stopped", "declined", "failed", "unknown"].includes(view.receipt.status)));
}

// The invite is single use. Only this connection keeps the returned capability.
export async function joinChat(link, request = fetch, signal) {
  const parsed = parseNextLink(link);
  if (!parsed) return { error: "invalid" };
  const { origin } = parsed;
  const connection = new AbortController();
  let key = parsed.token;
  let latest;
  async function call(action, data) {
    const url = origin + "/api/" + action;
    const known = latest;
    const timeout = AbortSignal.timeout(action === "view" ? 30000 : 15000);
    try {
      const response = await request(url, {
        method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
        keepalive: action === "leave",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([connection.signal, timeout, ...(signal ? [signal] : [])]),
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, known: known?.revision }),
      });
      if (response.redirected || (response.url && response.url !== url)) return offline;
      if (response.status === 401) return ended;
      if (response.status === 400 || response.status === 413) return { error: "invalid" };
      if (!response.ok && response.status !== 409) return offline;
      const result = await readResponse(response);
      if (action === "leave") return {};
      if (action === "view" && result.closed === true) return ended;
      if (action === "view" && result.unchanged === true) return { unchanged: true };
      if (known && result.view?.sameMessages === true && result.view.revision >= known.revision) {
        result.view.messages = known.messages;
        result.view.earlier = known.earlier;
      }
      if (!valid(result.view)) return offline;
      if (!latest || latest.revision < result.view.revision) latest = result.view;
      if (action === "join") {
        if (!response.ok || typeof result.token !== "string" || !/^[\w-]{43}$/.test(result.token) ||
            result.token === key) return offline;
        key = result.token;
      }
      return response.ok ? { view: result.view } : { error: "stale", view: result.view };
    } catch {
      return offline;
    }
  }

  const joined = await call("join", { accessLevels: true });
  if (joined.error) return joined;
  return {
    label: new URL(origin).hostname.split(".")[0], view: joined.view,
    read: (after) => call("view", { after }),
    reply: ({ id, version, text }) => call("reply", { id, version, text }),
    async leave() {
      try {
        await call("leave", {});
      } finally {
        connection.abort();
      }
    },
  };
}
