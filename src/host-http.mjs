import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { isNextOrigin } from "./next-link.mjs";
import { maxHandoffBytes } from "./handoff.mjs";

const reader = "/node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs";
const assets = new Map([
  ["/prototype/messages.mjs", "/prototype/messages.mjs"], ["/prototype/messages.css", "/prototype/messages.css"],
  ["/src/file-links.mjs", "/src/file-links.mjs"], ["/src/web-links.mjs", "/src/web-links.mjs"],
  ["/prototype/highlight.mjs", "/prototype/highlight.mjs"],
  ["/prototype/icons.mjs", "/prototype/icons.mjs"],
  [reader, reader],
  ["/", "/phone/join.html"], ["/phone/join.css", "/phone/join.css"],
  ["/phone/join.mjs", "/phone/join.mjs"], ["/src/shared-chat.mjs", "/src/shared-chat.mjs"],
  ["/src/next-client.mjs", "/src/next-client.mjs"], ["/src/next-link.mjs", "/src/next-link.mjs"],
]);
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
};

async function serve(req, res, origin, service, receiving) {
  const reply = (status, value = {}, type = "application/json") => {
    res.writeHead(status, { ...headers, "Content-Type": type + "; charset=utf-8" });
    res.end(type === "application/json" ? JSON.stringify(value) : value);
  };
  const h = req.headers;
  if (!origin || "https://" + h.host !== origin || h["x-forwarded-proto"] !== "https" ||
      (h.origin && h.origin !== origin)) return reply(403);
  const path = assets.get(req.url);
  if (!receiving && req.method === "GET" && path) {
    const type = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" : "text/javascript";
    return reply(200, await readFile(new URL(".." + path, import.meta.url)), type);
  }
  const routes = receiving ? /^\/api\/(destination|transfer)$/ : /^\/api\/(join|view|reply|leave)$/;
  const method = routes.exec(req.url)?.[1];
  if (req.method !== "POST" || !method) return reply(404);
  const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(h.authorization)?.[1];
  if (!key) return reply(401, { error: "ended" });
  if (h["content-type"] !== "application/json") return reply(415);
  let size = 0;
  const chunks = [];
  // Allow the transfer envelope and a 63-character sender name outside the chat limit.
  const limit = receiving ? maxHandoffBytes + 96 : 800 * 1024;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return reply(413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return reply(400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400);
  const cancel = new AbortController();
  res.once("close", () => cancel.abort());
  if (res.destroyed) return;
  const result = await service.request(method, key, body, cancel.signal);
  if (!res.destroyed) reply(({ ended: 401, invalid: 400, stale: 409, busy: 429, outdated: 426 })[result.error] ?? 200, result);
}

// Only a verified, foreground tailnet proxy can activate this per-share port.
export async function hostHttp(service, { signal, tunnel, onExit, receiving = false }) {
  signal.throwIfAborted();
  let origin;
  const server = createServer({
    headersTimeout: 8000, requestTimeout: 12000, keepAliveTimeout: 3000,
    connectionsCheckingInterval: 2000,
  }, (req, res) => {
    serve(req, res, origin, service, receiving).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(500, headers).end();
    });
  });
  server.maxConnections = 40;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.on("error", onExit);
  const shutdown = () => {
    origin = null;
    server.close();
    setTimeout(() => server.closeAllConnections(), 500).unref();
  };
  if (signal.aborted) {
    shutdown();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", shutdown, { once: true });
  try {
    const address = await tunnel(server.address().port, { signal, onExit });
    signal.throwIfAborted();
    if (!isNextOrigin(address)) throw new Error("Check the private Tailscale address.");
    origin = address;
    return origin;
  } catch (error) {
    if (!signal.aborted) shutdown();
    throw error;
  }
}
