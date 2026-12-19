import assert from "node:assert/strict";
import { request } from "node:http";

// Replace only HTTPS termination. The production server binds a real loopback port.
// Both guest clients are intercepted before DNS or any external connection.
export function hostFixture() {
  const origin = "https://fedora.studio-tail.ts.net:8899";
  const routes = [];
  function tunnel(port, { signal, onExit }) {
    routes.push({ port, signal, onExit });
    return origin;
  }
  async function forward(url, options = {}) {
    const target = new URL(url);
    assert.equal(target.origin, origin);
    const { port, signal } = routes.at(-1);
    if (signal.aborted) throw new Error("Disconnected");
    const headers = {
      host: target.host, "x-forwarded-proto": "https", ...options.headers,
    };
    const result = await new Promise((resolve, reject) => {
      const req = request({
        hostname: "127.0.0.1", port, agent: false, signal: options.signal,
        path: target.pathname + target.search, method: options.method, headers,
      }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => resolve(new Response(Buffer.concat(chunks), {
          status: res.statusCode, headers: res.headers,
        })));
      });
      req.once("error", reject);
      req.end(options.body);
    });
    return result;
  }
  async function phone(browser, link, exercise, prepare) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 }, serviceWorkers: "block", hasTouch: true, isMobile: true,
    });
    page.setDefaultTimeout(6000);
    const errors = [];
    const routeSignal = routes.at(-1).signal;
    const close = new AbortController();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      // A final poll can race the host closing its loopback listener.
      if (routeSignal.aborted && m.location().url === origin + "/api/view" &&
          m.text() === "Failed to load resource: net::ERR_FAILED") return;
      errors.push(m.text());
    });
    await page.route("**/*", async (route) => {
      const req = route.request();
      try {
        const url = new URL(req.url());
        assert.equal(url.origin, origin);
        assert.equal(url.hash, "");
        const response = await forward(url, {
          method: req.method(), headers: req.headers(), body: req.postDataBuffer(), signal: close.signal,
        });
        const headers = Object.fromEntries(response.headers);
        delete headers["transfer-encoding"];
        delete headers.connection;
        await route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()), headers });
      } catch (error) {
        if (!close.signal.aborted) {
          // After sharing ends, a view poll finds the listener closed, or is reset
          // when the host closes its remaining connections.
          if (!routeSignal.aborted || req.url() !== origin + "/api/view" ||
              (error.message !== "Disconnected" && !["ECONNREFUSED", "ECONNRESET"].includes(error.code)))
            errors.push(error.message);
          await route.abort();
        }
      }
    });
    try {
      await prepare?.(page);
      await page.goto(link);
      await page.locator(".linked-chat textarea").waitFor();
      assert.equal(page.url(), origin + "/");
      await exercise(page);
      assert.deepEqual(errors, []);
    } finally {
      close.abort();
      await page.close();
    }
  }
  return { routes, tunnel, origin, forward, phone };
}
