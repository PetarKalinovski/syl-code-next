import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { browser, phone, snap, noOverflow, errors } from "./touch.mjs";

async function preview() {
  for (const [width, height] of [
    [390, 812],
    [320, 640],
    [640, 320],
    [360, 400],
  ]) {
    const page = await phone(width, height);
    await page.route("**/*", (route) => {
      if (route.request().url().startsWith("file:")) return route.continue();
      errors.push("Preview sent a request");
      return route.abort();
    });
    await page.routeWebSocket("**/*", (socket) => {
      errors.push("Preview opened a socket");
      return socket.close();
    });
    if (width === 390)
      await page.addInitScript(() => {
        const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
        Object.defineProperty(window, "visualViewport", { value: viewport });
      });
    await page.goto(pathToFileURL("dist/phone-demo.html").href);
    await page.locator(".chat").first().tap();
    const field = page.locator("textarea");
    await field.fill("Try the next video.\nKeep the same quality.");
    await page.locator("#connect").tap();
    await page.locator("#send").waitFor();
    if (width === 390) {
      await field.focus();
      const visible = await page.evaluate(() => {
        Object.assign(visualViewport, { height: 392, offsetTop: 30 });
        visualViewport.dispatchEvent(new Event("resize"));
        return [
          document.querySelector("#reader header").getBoundingClientRect().top,
          document.querySelector("#send").getBoundingClientRect().bottom,
        ];
      });
      assert.ok(
        visible[0] >= 30 && visible[1] <= 422,
        "keyboard covered controls at " + visible.join(", "),
      );
      await page.evaluate(() => {
        Object.assign(visualViewport, { height: 812, offsetTop: 0 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
    }
    await noOverflow(page);
    await page.getByRole("button", { name: "Chat details on Fedora" }).tap();
    await page.locator("#chat-info").waitFor();
    assert.equal(await page.locator("#info-id").innerText(), "fedora-1");
    await page.goBack();
    await page.locator("#chat-info").waitFor({ state: "hidden" });
    assert.ok(await page.locator("#send").isVisible());
    assert.equal(await field.inputValue(), "Try the next video.\nKeep the same quality.");
    await page.locator("#send").tap();
    await page.getByText(/This preview stays/).waitFor();
    assert.equal(await field.inputValue(), "");
    await noOverflow(page);
    await page.locator("#back").tap();
    await page.locator(".chat").first().tap();
    await page.getByText(/This preview stays/).waitFor();
    await page.close();
  }
  console.log("Offline replies worked at four phone sizes. No remote calls.");
}

const gateway = "https://gateway.example.ts.net:8894";
const threadId = "thread:project:1";
const chat = { id: threadId, title: "Smooth out video playback", project: "Gallery" };
const devices = [
  { id: "fedora-1", label: "Fedora", hostOpen: true, origin: gateway.replace("8894", "8897") },
  {
    id: "petars-macbook-pro",
    label: "MacBook",
    hostOpen: true,
    origin: gateway.replace("8894", "8898"),
  },
  { id: "pi", label: "Pi", live: true },
].map((m) => ({ ...m, connected: true, chats: [chat] }));
const thread = {
  id: threadId, title: chat.title, projectId: "gallery", modelSelection: { instanceId: "codex", model: "mini" },
  providerInstanceId: "codex", runtimeMode: "approval-required", interactionMode: "default",
  updatedAt: "2026-01-01T00:00:00Z", worktreePath: null, settledOverride: null, archivedAt: null, deletedAt: null,
};
const environment = (machine) => ({
  environmentId: "host-" + machine.id,
  platform: { os: machine.label === "MacBook" ? "darwin" : "linux" },
  orchestrationProtocolVersion: 2,
});
const byHost = (url) =>
  devices.find((m) => (m.origin ?? gateway) === url.origin.replace("wss:", "https:"));
const opening = [
  { role: "user", text: "Can you check the video player when you get a moment?" },
  {
    role: "assistant",
    text: "I found the delay. Seeking starts the download again, even if most of the video is already buffered.",
  },
].map((m, i) => ({ ...m, threadId, id: "initial-" + i }));
const deliveries = [],
  pairings = [];
let behavior = "accept",
  hold,
  sequence = 5;
let catalog = devices,
  archive = opening,
  releaseEcho,
  publishMessage;
const saved = new Map(devices.map((m) => [m.id, [...opening]]));

async function gatewayFixture(page) {
  const html = await readFile("dist/phone.html", "utf8");
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname,
      machine = byHost(url);
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, dpop, x-t3-orchestration-protocol",
    };
    const respond = (json, status = 200) => route.fulfill({ status, headers, json });
    if (!machine || req.headers().referer || req.url().includes("fixture-credential")) {
      errors.push("Request outside the expected hosts, or unexpected referrer or credential");
      return route.abort();
    }
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "/syl-phone/phone.html") return route.fulfill({ contentType: "text/html", body: html });
    if (path.startsWith("/syl-phone/api/")) {
      assert.equal(url.origin, gateway);
      if (path.endsWith("/machines")) return respond({ machines: catalog });
      if (path.endsWith("/chat")) return respond({ messages: archive });
      assert.equal(req.method(), "POST");
      assert.equal(req.headers()["x-syl-app"], "1");
      const id = path.endsWith("/pair") ? "pi" : req.postDataJSON().machine;
      pairings.push(id);
      const device = devices.find((m) => m.id === id);
      if (!device) return respond({}, 403);
      const link = (device.origin ?? "") + "/pair#token=fixture-credential";
      return respond(id === "pi" ? { url: link } : { pairingUrl: link });
    }
    if (path === "/.well-known/t3/environment") {
      if (hold) {
        hold.started.resolve();
        await hold.release.promise;
      }
      return respond(environment(machine));
    }
    assert.equal(req.headers().dpop?.split(".").length, 3);
    if (path === "/oauth/token") {
      assert.equal(req.method(), "POST");
      assert.equal(new URLSearchParams(req.postData()).get("subject_token"), "fixture-credential");
      return respond({
        token_type: "DPoP",
        access_token: "private-access-" + machine.id,
        expires_in: 300,
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        scope: "orchestration:read orchestration:operate",
      });
    }
    assert.equal(req.headers().authorization, "DPoP private-access-" + machine.id);
    if (path === "/api/auth/websocket-ticket/rpc")
      return respond({
        ticket: "ws-" + machine.id,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
    if (path === "/api/orchestration/shell") return respond({
      schemaVersion: 1, snapshotSequence: sequence, threads: [thread], archivedThreads: [],
      projects: [{ id: "gallery", title: "Gallery", workspaceRoot: "/gallery" }],
    });
    assert.equal(path, "/api/orchestration/threads/" + encodeURIComponent(threadId) + "/bounded");
    assert.equal(req.headers()["x-t3-orchestration-protocol"], "2");
    return respond({
      snapshotSequence: sequence,
      projection: {
        thread,
        runs: [],
        messages: saved.get(machine.id),
      },
    });
  });
  await page.routeWebSocket("**/*", (ws) => {
    const u = new URL(ws.url()),
      machine = byHost(u);
    assert.equal(u.protocol, "wss:");
    assert.equal(u.searchParams.get("wsTicket"), "ws-" + machine.id);
    assert.equal(u.searchParams.get("orchestrationProtocol"), "2");
    assert.equal(u.searchParams.get("dpop").split(".").length, 3);
    const write = (frame) => ws.send(JSON.stringify(frame));
    const chunk = (...values) => write({ _tag: "Chunk", requestId: "1", values });
    const update = (payload) => ({
      kind: "event",
      sequence: ++sequence,
      event: { threadId, type: "message.updated", payload },
    });
    ws.onMessage((data) => {
      const r = JSON.parse(String(data));
      if (r._tag === "Ping") return write({ _tag: "Pong" });
      if (r._tag === "Ack") return;
      const p = r.payload;
      if (r.tag === "orchestration.subscribeShell") return chunk({ kind: "synchronized" });
      if (r.tag === "server.getConfig") return write({
        _tag: "Exit", requestId: r.id, exit: { _tag: "Success", value: {
          environment: environment(machine),
          providers: [{ instanceId: "codex", driver: "codex", enabled: true, installed: true,
            status: "ready", auth: { status: "authenticated" }, models: [{ slug: "mini" }] }],
          settings: { providerInstances: {}, projectSettingsOverrides: {} },
        } },
      });
      assert.equal(p.threadId, threadId);
      if (r.tag === "orchestration.subscribeThread") {
        assert.equal(r.id, "1");
        assert.equal(p.afterSequence, sequence);
        publishMessage = (message) => chunk(update(message));
        return chunk({ kind: "synchronized" });
      }
      assert.equal(r.tag, "orchestration.dispatchCommand");
      assert.equal(p.dispatchMode.type, "queue_after_active");
      assert.equal(p.type, "message.dispatch");
      deliveries.push([machine.id, p]);
      if (behavior === "drop") return ws.close();
      const fail = (name) =>
        write({
          _tag: "Exit",
          requestId: r.id,
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: {
                  _tag: "OrchestrationV2DispatchCommandError",
                  commandId: p.commandId,
                  commandType: p.type,
                  cause: { name, message: "private body" },
                },
              },
            ],
          },
        });
      if (behavior === "reject") return fail("OrchestratorCommandPreviouslyRejectedError");
      if (behavior === "unclear") return fail("OrchestratorDispatchError");
      const user = { id: p.messageId, role: "user", threadId, text: p.text };
      const answer = {
        id: "response-" + p.messageId,
        threadId,
        role: "assistant",
        text:
          "I’ll test seeking from the middle on " + machine.label + " and check how much data it loads.",
      };
      saved.get(machine.id).push(user, answer);
      if (behavior === "lostReceipt") return ws.close();
      if (behavior === "earlyEcho") {
        chunk(update(user));
        return fail("OrchestratorDispatchError");
      }
      if (behavior === "lateEcho") {
        releaseEcho = () => chunk(update(user));
        return fail("OrchestratorDispatchError");
      }
      write({
        _tag: "Exit",
        requestId: r.id,
        exit: { _tag: "Success", value: { sequence: sequence + 1 } },
      });
      chunk(update(user), update({ ...answer, text: "I’ll test" }));
      chunk(update(answer));
    });
  });
}

async function exercise() {
  const page = await phone(390, 812);
  await gatewayFixture(page);
  await page.goto(gateway + "/syl-phone/phone.html");
  const connect = page.locator("#connect"),
    field = page.locator("textarea"),
    send = page.locator("#send");
  const back = async () => {
    await page.locator("#back").tap();
    await page.locator("#inbox").waitFor();
  };
  const choose = async (label) => {
    await page.locator(".chat").filter({ hasText: label }).tap();
    await page.locator("article .assistant").first().waitFor();
  };
  await choose("Fedora");
  const draft = "Try seeking from the middle. Keep the video at full quality.";
  await field.fill(draft);
  await back();
  assert.equal(await page.locator(".draft").count(), 1);
  await choose("MacBook");
  assert.equal(await field.inputValue(), "");
  await field.fill("Only on my Mac.");
  await back();
  await choose("Fedora");
  assert.equal(await field.inputValue(), draft);
  assert.deepEqual(pairings, []);

  catalog = [{ ...devices[0], chats: [chat, chat] }, ...devices.slice(1)];
  await connect.tap();
  await page.getByText(/refresh, and select/).waitFor();
  assert.equal(await field.inputValue(), draft);
  assert.deepEqual(pairings, []);
  catalog = devices;
  hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  await connect.tap();
  await hold.started.promise;
  await back();
  hold.release.resolve();
  hold = null;
  await choose("Fedora");
  await connect.tap();
  await send.waitFor();
  assert.deepEqual(pairings, ["fedora-1"]);
  assert.deepEqual(deliveries, []);
  await snap(page, "composer");
  const details = page.locator("#chat-info");
  await page.locator("#identity").tap();
  await details.waitFor();
  assert.equal(await page.locator("#info-id").textContent(), "fedora-1");
  await page.goBack();
  await details.waitFor({ state: "hidden" });
  assert.ok(await send.isVisible(), "viewing the current machine disconnected the chat");
  assert.equal(await field.inputValue(), draft);
  assert.equal(deliveries.length, 0);
  await send.tap();
  await page.getByText(/middle on Fedora/).waitFor();
  assert.equal(await page.locator(".assistant").count(), 2);
  assert.equal(await field.inputValue(), "");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0][0], "fedora-1");
  assert.equal(deliveries[0][1].text, draft);
  await noOverflow(page);
  await snap(page, "reply");
  await field.fill("Try another point");
  behavior = "drop";
  await send.tap();
  await connect.waitFor();
  await snap(page, "retry");
  assert.equal(await field.inputValue(), "Try another point");
  await connect.tap();
  await send.waitFor();
  assert.equal(deliveries.length, 2, "reconnected without automatic resend");
  assert.equal(await send.getAttribute("aria-label"), "Retry on Fedora");
  behavior = "accept";
  await send.tap();
  await page.getByText("Try another point", { exact: true }).waitFor();
  assert.deepEqual(deliveries[2], deliveries[1]);
  assert.equal(await field.inputValue(), "");
  behavior = "lostReceipt";
  await field.fill("Can you review the player?");
  await send.tap();
  await connect.waitFor();
  await connect.tap();
  await send.waitFor();
  assert.equal(await field.inputValue(), "", "server echo recovered an unconfirmed message");
  assert.equal(deliveries.length, 4);
  assert.equal(pairings.length, 1, "one session per host");
  await page.locator("article").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.locator("#identity small").filter({ hasText: chat.title }).waitFor();
  await page.locator("#disconnect").tap();
  assert.ok(await send.isHidden());
  await back();
  await choose("MacBook");
  assert.equal(await field.inputValue(), "Only on my Mac.");
  await connect.tap();
  await send.waitFor();
  behavior = "reject";
  await send.tap();
  await page.getByText(/declined/).waitFor();
  assert.equal(await field.inputValue(), "Only on my Mac.");
  assert.equal(deliveries[4][0], "petars-macbook-pro");
  assert.doesNotMatch(
    await page.locator("main").innerText(),
    /private body|private-access|fixture-credential/,
  );
  assert.deepEqual(pairings, ["fedora-1", "petars-macbook-pro"]);
  await back();
  await choose("Pi");
  catalog = devices.map((m) => (m.id === "pi" ? { ...m, connected: false } : m));
  await field.fill("Only on Pi.");
  await connect.tap();
  await page.getByText(/Pi is offline/).waitFor();
  assert.deepEqual(pairings, ["fedora-1", "petars-macbook-pro"]);
  assert.equal(await field.inputValue(), "Only on Pi.");
  catalog = devices;
  await connect.tap();
  await send.waitFor();
  behavior = "accept";
  await field.fill("Only on Pi.");
  await send.tap();
  await page.getByText(/middle on Pi/).waitFor();
  assert.equal(deliveries[5][0], "pi");
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.equal(page.url(), gateway + "/syl-phone/phone.html");
  await back();
  await choose("MacBook");
  await connect.tap();
  await send.waitFor();
  assert.equal(await send.getAttribute("aria-label"), "Send to MacBook");
  behavior = "unclear";
  await send.tap();
  await page.getByText(/unconfirmed/).waitFor();
  assert.notEqual(
    deliveries.at(-1)[1].commandId,
    deliveries[4][1].commandId,
    "new attempt after proven rejection",
  );
  assert.equal(await send.getAttribute("aria-label"), "Retry on MacBook");
  behavior = "earlyEcho";
  await send.tap();
  await page.getByText("Only on my Mac.", { exact: true }).waitFor();
  await page.locator("textarea:not([readonly])").waitFor();
  assert.equal(await field.inputValue(), "");
  assert.equal(await page.locator("#delivery").innerText(), "");
  assert.deepEqual(deliveries.at(-1), deliveries.at(-2));
  await field.fill("Check for late confirmation.");
  behavior = "lateEcho";
  await send.tap();
  await page.getByText(/unconfirmed/).waitFor();
  releaseEcho();
  await page.getByText("Check for late confirmation.", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "");
  assert.equal(await page.locator("#delivery").innerText(), "");
  await back();

  archive = Array.from({ length: 20 }, (_, i) => ({ ...opening[i % 2], id: "long-" + i }));
  saved.set(devices[0].id, [...archive]);
  const offset = () => page.locator("article").evaluate((el) => el.scrollTop);
  const scroll = (y) =>
    page.locator("article").evaluate((el, top) => {
      el.scrollTop = top;
    }, y);
  await choose("Fedora");
  await scroll(174);
  await back();
  await choose("MacBook");
  assert.ok((await offset()) > 500);
  await scroll(310);
  await back();
  await choose("Fedora");
  assert.equal(await offset(), 174, "saved position after switching chats");
  await connect.tap();
  await send.waitFor();
  await scroll(238);
  await page.locator("#disconnect").tap();
  await connect.tap();
  await send.waitFor();
  assert.equal(await offset(), 238, "live position after reconnect");
  await back();
  await choose("MacBook");
  assert.equal(await offset(), 310, "same chat ID on another machine");
  await back();
  await choose("Fedora");
  assert.equal(await offset(), 174, "keep saved and live offsets distinct");
  await connect.tap();
  await send.waitFor();
  assert.equal(await offset(), 238, "live position after switching chats");
  await page.locator("#identity").tap();
  await details.waitFor();
  await page.goBack();
  await details.waitFor({ state: "hidden" });
  assert.equal(await offset(), 238, "details lost the live reading position");
  assert.ok(await send.isVisible());
  await field.fill("Do not include this draft.");
  const sent = deliveries.length;
  await page.locator("#download").tap();
  assert.equal(await page.locator(".copy-history p").count(), 10);
  publishMessage({ ...opening[1], id: "new-reply", text: "Arrived after opening the preview." });
  await page.locator("article").getByText("Arrived after opening the preview.").waitFor();
  await page.locator(".copy-options button").last().tap();
  assert.equal(await page.locator(".copy-history p").count(), 20);
  const ready = page.waitForEvent("download");
  await page.locator(".handoff [data-confirm]").tap();
  const result = JSON.parse(await readFile(await (await ready).path(), "utf8"));
  assert.deepEqual(result, {
    version: 1,
    title: chat.title,
    messages: archive.map(({ role, text }) => ({ role, text })),
  });
  assert.equal(await field.inputValue(), "Do not include this draft.");
  assert.equal(deliveries.length, sent);
  assert.equal(await offset(), 238);
  console.log(
    "A live download included exactly the reviewed 20 messages. A late reply, draft and machine metadata stayed out of the file.",
  );
  await page.locator("#download").tap();
  const dialog = page.locator("dialog.handoff");
  await dialog.waitFor();
  await page.goBack();
  await dialog.waitFor({ state: "detached" });
  assert.ok(await send.isVisible(), "Back unexpectedly disconnected the live reader");
  assert.equal(await field.inputValue(), "Do not include this draft.");
  assert.equal(await offset(), 238);
  publishMessage({ ...opening[1], id: "still-live", text: "Connection survived." });
  await page.locator("article").getByText("Connection survived.").waitFor();
  await page.goBack();
  await page.locator("#inbox").waitFor();
  assert.equal(deliveries.length, sent);
  console.log(
    "Browser Back closed the preview, kept live updates, draft and position, then returned to the inbox.",
  );
  await choose("Fedora");
  await connect.tap();
  await send.waitFor();
  assert.equal(await field.inputValue(), "Do not include this draft.");
  await page.locator("#identity").tap();
  await details.getByRole("button", { name: "Show Fedora chats" }).tap();
  await page.locator("#inbox").waitFor();
  assert.equal(await page.locator(".chat").count(), 1);
  assert.equal(await page.locator(".draft").count(), 1);
  assert.equal(deliveries.length, sent, "browsing other chats sent a draft");
  await page.close();
  console.log(
    "Kept separate saved and live reading positions. Recovered early and late message echoes and used a fresh ID only after a proven rejection.",
  );
  console.log(
    "Verified saved-to-live transition, Back while connecting, isolated drafts, duplicate rejection, streaming updates, disconnect, same-ID retry, lost receipt, denial and explicit sends on Fedora, Mac and Pi.",
  );
}
try {
  await preview();
  await exercise();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
