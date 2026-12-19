import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { remoteFixture } from "../desktop/remote-fixture.mjs";

const html = await readFile("dist/phone-workspace.html", "utf8");

// Adapt the existing offline host to real browser fetch and WebSocket frames.
export async function mount(page, { fixture = remoteFixture(), fedoraLabel } = {}) {
  const { fedora, mac, pi, hostname, Socket } = fixture;
  if (fedoraLabel) fedora.machine.label = fedoraLabel;
  const gateway = "https://" + hostname + ":8894";
  const address = gateway + "/syl-phone/phone-workspace.html";
  for (const host of [fedora, mac, pi]) {
    host.machine.chats = [{ id: "chat-1", title: "Map the shoreline", project: "Field notes" }];
    const intercept = host.intercept;
    host.intercept = (command) => {
      const { payload, exit } = command;
      if (payload.type !== "runtime-request.respond") return intercept?.(command);
      const projection = host.histories.get(payload.threadId);
      assert.equal(projection.thread.pendingRuntimeRequest.id, payload.requestId);
      projection.thread.pendingRuntimeRequest = null;
      projection.runtimeRequests[0].status = "resolved";
      host.emit(projection.thread);
      exit({ sequence: host.shell.snapshotSequence });
      return true;
    };
  }
  await page.route("**/*", async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (req.url() === address) return route.fulfill({ contentType: "text/html", body: html });
    assert.ok(fixture.machines.some((m) => m.origin === url.origin));
    assert.ok(!req.headers().referer && !req.url().includes("secret-"));
    assert.ok(!["/", "/sw.js"].includes(url.pathname));
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, dpop, x-t3-orchestration-protocol",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (url.pathname === "/syl-phone/api/chat")
      return route.fulfill({ json: { messages: [{ role: "assistant", text: "A saved record" }] } });
    const reply = await fixture.request(req.url(), {
      method: req.method(), body: url.pathname.startsWith("/api/attachments/") ? req.postDataBuffer() : req.postData(), redirect: "error", credentials: "omit",
      headers: { ...req.headers(), DPoP: req.headers().dpop, Authorization: req.headers().authorization },
    });
    return route.fulfill({ status: reply.status, headers, body: await reply.text() });
  });
  await page.routeWebSocket("**/*", (ws) => {
    const socket = new Socket(ws.url());
    socket.onopen = () => {};
    socket.onmessage = ({ data }) => ws.send(data);
    socket.onclose = () => { socket.close(); ws.close(); };
    ws.onMessage((message) => socket.send(message));
    ws.onClose(() => socket.close());
  });
  await page.addInitScript((height) => {
    Object.defineProperty(window, "visualViewport", {
      value: Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 }),
    });
  }, page.viewportSize().height);
  await page.goto(address);
  return fixture;
}
