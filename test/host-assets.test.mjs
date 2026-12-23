import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { hostHttp } from "../src/host-http.mjs";

const origin = "https://notes.garden.ts.net:8899";

test("a linked device can load the page and every module and style it uses", async (t) => {
  const stop = new AbortController();
  t.after(() => stop.abort());
  let port;
  await hostHttp({}, { signal: stop.signal, onExit() {}, tunnel: async (value) => { port = value; return origin; } });
  const get = (path) => new Promise((resolve, reject) => {
    request({ port, path, host: "127.0.0.1", headers: { host: new URL(origin).host, "x-forwarded-proto": "https" } }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => { body += chunk; }).on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject).end();
  });
  const seen = new Set(["/"]);
  for (const path of seen) {
    const { status, body } = await get(path);
    assert.equal(status, 200, path + " is not served to linked devices");
    const uses = path === "/" ? /(?:src|href)="(\/[^"]+)"/g : path.endsWith(".mjs") ? /^import\b[^;]*?["'](\.[^"']+)["']/gm : /$^/g;
    for (const [, next] of body.matchAll(uses)) seen.add(new URL(next, "http://x" + path).pathname);
  }
  for (const path of ["/prototype/messages.mjs", "/prototype/highlight.mjs", "/src/web-links.mjs", "/prototype/messages.css"])
    assert.ok(seen.has(path), path);
  assert.equal((await get("/src/workspace.mjs")).status, 404);
});
