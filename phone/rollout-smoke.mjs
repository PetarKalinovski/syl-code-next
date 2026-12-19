import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";

const home = "<!doctype html><title>Original home</title>";
const manifest = "/syl-phone/manifest.webmanifest";
// Model the previous navigation cache and a separate manifest cache in a new, isolated origin.
const original = `
self.addEventListener("install", (e) => e.waitUntil(
  caches.open("shell").then((cache) => cache.add("${manifest}")).then(() => self.skipWaiting())
));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      const cache = await caches.open("shell");
      try {
        const result = await fetch(req);
        if (result.ok) await cache.put("/", result.clone());
        return result;
      } catch { return caches.match("/"); }
    })());
  } else if (new URL(req.url).pathname === "${manifest}") e.respondWith(caches.match(req));
});`;

async function check(browser, worker, pageHTML) {
  let offline = false;
  const files = new Map([
    ["/", ["text/html", home]],
    ["/sw.js", ["text/javascript", worker]],
    [manifest, ["application/manifest+json", '{"name":"Original"}']],
    ["/syl-phone/phone-workspace.html", ["text/html", pageHTML]],
  ]);
  const server = createServer((req, res) => {
    if (offline) return res.destroy();
    const entry = files.get(req.url);
    if (!entry) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": entry[0], "Cache-Control": "no-store" }).end(entry[1]);
  });
  const context = await browser.newContext();
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(origin);
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
      }
    });
    await page.reload();
    const cached = () => page.evaluate(async () => (await caches.match("/")).text());
    const offlineManifest = () => page.evaluate(async (path) => (await (await fetch(path)).json()).name, manifest);
    assert.equal(await cached(), home);
    offline = true;
    await page.reload();
    assert.equal(await page.title(), "Original home");
    assert.equal(await offlineManifest(), "Original");
    offline = false;
    const result = await page.goto(origin + "/syl-phone/phone-workspace.html");
    assert.equal((await result.body()).toString(), pageHTML);
    offline = true;
    await page.goto(origin);
    assert.equal(await offlineManifest(), "Original");
    return { text: await cached(), title: await page.title() };
  } finally {
    await context.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const dir = await mkdtemp(join(tmpdir(), "syl-worker-"));
try {
  const input = join(dir, "gateway-sw.js");
  const output = join(dir, "staged");
  const stage = () => spawnSync(process.execPath, ["phone/stage.mjs", input, output], { encoding: "utf8" });
  await writeFile(input, "unexpected");
  assert.match(stage().stderr, /Unexpected gateway worker/);
  await writeFile(input, original);
  const built = stage();
  assert.equal(built.status, 0, built.stderr);
  assert.match(stage().stderr, /EEXIST/);
  assert.equal(await readFile(input, "utf8"), original);
  assert.equal(await readFile(join(output, "original-sw.js"), "utf8"), original);
  const worker = await readFile(join(output, "sw.js"), "utf8");
  const page = await readFile(join(output, "phone-workspace.html"), "utf8");
  assert.equal(page, await readFile("dist/phone-workspace.html", "utf8"));
  const browser = await chromium.launch({ headless: true });
  try {
    const previous = await check(browser, original, page);
    assert.equal(previous.text, page);
    assert.notEqual(previous.title, "Original home");
    const guarded = await check(browser, worker, page);
    assert.equal(guarded.text, home);
    assert.equal(guarded.title, "Original home");
  } finally {
    await browser.close();
  }
  console.log("Old worker replaced the offline homepage. The staged guard preserved home and manifest before and after a workspace visit. Existing destinations and unknown workers refused.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
