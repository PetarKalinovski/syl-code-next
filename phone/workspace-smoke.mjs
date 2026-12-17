import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { remoteFixture } from "../desktop/remote-fixture.mjs";
import { browser, errors, noOverflow, phone, snap } from "./touch.mjs";

const html = await readFile("dist/phone-workspace.html", "utf8");
const approval = (host, id) => {
  const projection = host.histories.get("chat-1");
  projection.thread.pendingRuntimeRequest = { id, kind: "command" };
  projection.runtimeRequests = [{
    id, kind: "command", status: "pending", nodeId: "node", providerTurnId: "turn", resolvedAt: null,
    responseCapability: { type: "live", providerSessionId: "session" },
  }];
  projection.providerSessions = [{
    id: "session", status: "waiting", driver: "codex", providerInstanceId: "codex", cwd: "/work/notes",
    capabilities: { approvals: { supportsCommandApproval: true } },
  }];
  projection.turnItems = [{
    id: "card", type: "approval_request", requestKind: "command", requestId: id, status: "waiting",
    nodeId: "node", providerTurnId: "turn", threadId: "chat-1", prompt: "node --test <notes>",
    reason: "Check the latest route before saving.",
  }];
  host.emit(projection.thread);
  return projection;
};

// Adapt the existing offline host to real browser fetch and WebSocket frames.
async function mount(page) {
  const fixture = remoteFixture();
  const { fedora, mac, pi, hostname, Socket } = fixture;
  const gateway = "https://" + hostname + ":8894";
  const address = gateway + "/syl-phone/phone-workspace.html";
  for (const host of [fedora, mac, pi]) {
    host.machine.chats = [{ id: "chat-1", title: "Map the shoreline", project: "Field notes" }];
    host.intercept = ({ payload, exit }) => {
      if (payload.type !== "runtime-request.respond") return false;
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
      method: req.method(), body: req.postData(), redirect: "error", credentials: "omit",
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

async function keyboard(page, height, header, button) {
  const bounds = await page.evaluate(([height, header, button]) => {
    Object.assign(visualViewport, { height, offsetTop: 18 });
    visualViewport.dispatchEvent(new Event("resize"));
    const top = document.querySelector(header).getBoundingClientRect().top;
    const bottom = document.querySelector(button).getBoundingClientRect().bottom;
    return [top, bottom];
  }, [height, header, button]);
  assert.ok(bounds[0] >= 18 && bounds[1] <= height + 18, "keyboard covers controls " + bounds);
  assert.match(await page.locator(header).innerText(), /Fedora/);
  await noOverflow(page);
}

async function exercise(width, height) {
  const page = await phone(width, height);
  const { fedora, mac, pi, calls, commands, errors: hostErrors } = await mount(page);
  const tap = (selector) => page.locator(selector).tap();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const back = async () => { await page.goBack(); await page.locator("#dock").waitFor(); };
  const saved = (name) => page.locator("#results .chat").filter({ hasText: name });
  const field = page.locator("#compose textarea");
  const send = page.locator("#send");
  const reader = () => page.locator("#reader .assistant").first().waitFor();
  const open = async (name) => {
    await button("Live chats").tap();
    await button("Connect to " + name).tap();
    await page.locator("#live-rows").waitFor();
  };
  const launch = async (name) => {
    await button("New chat").tap();
    await button("New chat on " + name).tap();
  };
  const liveRow = page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" });
  const choose = async () => { await liveRow.tap(); await reader(); await send.waitFor(); };
  const home = async () => { await tap("#back"); await page.locator("#workspace").waitFor(); await back(); };
  const only = (type) => commands.filter((c) => c.payload.type === type);

  await page.locator("#dock").waitFor();
  assert.equal(calls.length, 1);
  await saved("Fedora").tap();
  await field.fill("Not recovered by default");
  await page.reload();
  await saved("Fedora").tap();
  assert.equal(await field.inputValue(), "");
  await back();
  await button("Drafts").tap();
  await tap("#enable-drafts");
  await page.getByText("Recovery is on").waitFor();
  await back();
  await saved("Fedora").tap();
  await field.fill("Continue after reload");
  await page.reload();
  await saved("MacBook").tap();
  assert.equal(await field.inputValue(), "");
  await back();
  await saved("Fedora").tap();
  assert.equal(await field.inputValue(), "Continue after reload");
  await back();
  assert.deepEqual(commands, []);
  assert.ok(calls.every((call) => call.path === "/syl-phone/api/machines"));

  fedora.machine.connected = false;
  await launch("Fedora");
  await page.getByText(/Fedora is offline/).waitFor();
  assert.equal(commands.length, 0);
  assert.ok(!calls.some((call) => call.path.endsWith("/pair")));
  fedora.machine.connected = true;
  await button("New chat on Fedora").tap();
  const first = page.locator("#workspace textarea");
  await first.fill("Start a new survey");
  assert.ok(await page.locator("#launch").isDisabled());
  await page.locator("#new-model").selectOption({ label: "Codex · Mini" });
  await page.reload();
  await launch("Fedora");
  await first.waitFor();
  assert.equal(await first.inputValue(), "Start a new survey");
  assert.equal(commands.length, 0);
  await first.focus();
  const visible = width === 390 ? 370 : 225;
  await keyboard(page, visible, "#workspace header", "#launch");
  assert.ok(await page.locator("#new-path").evaluate((path) =>
    path.getBoundingClientRect().bottom <= path.closest(".work-body").getBoundingClientRect().bottom + 1),
    "Keep the destination description visible above the keyboard");
  await snap(page, "workspace-keyboard-" + width);
  await keyboard(page, height - 18, "#workspace header", "#launch");
  await tap("#launch");
  await page.locator("article .user p").filter({ hasText: "Start a new survey" }).waitFor();
  await send.waitFor();
  assert.equal(commands.length, 2);
  assert.ok(commands.every((c) => c.machine === fedora.id));
  assert.equal(commands[1].payload.projectId, "scratch");
  assert.equal(commands[1].payload.runtimeMode, "approval-required");
  assert.deepEqual(commands[1].payload.modelSelection, { instanceId: "codex", model: "mini" });
  await tap("#back");
  await page.locator("#live-rows").waitFor();
  assert.match(await page.locator("#live-rows .chat").first().innerText(), /Start a new survey/);
  await button("Close Map the shoreline on Fedora").tap();
  await page.getByText(/Moved to Closed/).waitFor();
  assert.equal(await liveRow.count(), 0);
  await tap('[data-tab="closed"]');
  await choose();
  assert.equal(await field.inputValue(), "Continue after reload");
  assert.ok(await send.isDisabled());
  await button("Reopen").tap();
  await button("Close chat").waitFor();
  assert.equal(await field.inputValue(), "Continue after reload");
  assert.match(await page.locator("#reader article").innerText(), /Fedora has the latest/);
  assert.deepEqual(only("thread.unsettle").map((c) => [c.machine, c.payload.threadId]), [[fedora.id, "chat-1"]]);
  assert.equal(mac.histories.get("chat-1").thread.settledOverride, null);
  await field.focus();
  await keyboard(page, visible, "#reader header", "#send");
  await snap(page, "workspace-reader-" + width);
  await keyboard(page, height - 18, "#reader header", "#send");

  const drop = fedora.intercept;
  fedora.intercept = ({ payload, socket }) => {
    if (payload.type !== "message.dispatch") return false;
    socket.drop();
    return true;
  };
  await send.tap();
  await page.getByText(/Delivery unconfirmed/).waitFor();
  const attempted = only("message.dispatch")[0].payload;
  fedora.intercept = drop;
  await page.reload();
  await open("Fedora");
  await choose();
  assert.equal(only("message.dispatch").length, 1);
  assert.equal(await field.inputValue(), attempted.text);
  assert.equal(await send.getAttribute("aria-label"), "Retry on Fedora");
  await send.tap();
  await page.getByText(attempted.text, { exact: true }).waitFor();
  assert.deepEqual(only("message.dispatch")[1].payload, attempted);
  assert.equal(await field.inputValue(), "");
  await field.fill("Check the moved project");
  fedora.shell.projects[0].workspaceRoot = "/moved";
  await send.tap();
  await page.getByText(/Chat changed.*moved/).waitFor();
  assert.equal(only("message.dispatch").length, 2);
  assert.ok(await send.isDisabled());
  await button("Use updated chat").tap();
  await page.locator("#send:enabled").waitFor();
  assert.equal(await field.inputValue(), "Check the moved project");
  assert.equal(only("message.dispatch").length, 2);
  await field.fill("");
  fedora.shell.projects[0].workspaceRoot = "/work/notes";
  fedora.emit(fedora.histories.get("chat-1").thread);
  await tap("#back");
  await back();
  await open("Fedora");
  const projection = approval(fedora, "first");
  await tap('[data-tab="needs"]');
  await liveRow.waitFor();
  assert.ok(await page.locator("#new-live").evaluate((button) => button.getBoundingClientRect().bottom <= innerHeight));
  await snap(page, "workspace-needs-" + width);
  await choose();
  await tap("#review-command");
  await page.getByText("node --test <notes>").waitFor();
  await snap(page, "workspace-review-" + width);
  projection.turnItems[0].prompt = "node --test changed.mjs";
  await button("Allow once on Fedora").tap();
  await page.getByText(/Response unconfirmed/).waitFor();
  assert.equal(only("runtime-request.respond").length, 0);
  await button("Cancel review").tap();
  await page.waitForFunction(() => !history.state.action);
  await tap("#review-command");
  await page.getByText("node --test changed.mjs").waitFor();
  await button("Decline on Fedora").tap();
  await page.getByText("Response confirmed by Fedora.").waitFor();
  await page.waitForFunction(() => !history.state.action);
  approval(fedora, "second");
  await tap("#review-command");
  await button("Allow once on Fedora").tap();
  await page.waitForFunction(() => !history.state.action);
  assert.deepEqual(only("runtime-request.respond").map(({ machine, payload: p }) =>
    [machine, p.threadId, p.requestId, p.decision]), [
    [fedora.id, "chat-1", "first", "decline"], [fedora.id, "chat-1", "second", "accept"],
  ]);
  const unsupported = approval(fedora, "unsupported");
  unsupported.providerSessions[0].capabilities.approvals.supportsCommandApproval = false;
  await tap("#review-command");
  await page.getByText(/needs review on Fedora/).waitFor();
  assert.equal(await button("Allow once on Fedora").count(), 0);
  await button("Cancel review").tap();
  await page.waitForFunction(() => !history.state.action);
  assert.equal(only("runtime-request.respond").length, 2);
  await home();

  await launch("MacBook");
  await page.locator("#new-project").selectOption({ index: 1 });
  await page.locator("#new-model").selectOption({ label: "Codex · GPT-5" });
  await first.fill("Only in Field notes");
  mac.loseReceipt = true;
  await tap("#launch");
  await page.getByText(/Lost connection to MacBook/).waitFor();
  const launchId = commands.at(-1).payload.threadId;
  assert.ok(mac.histories.has(launchId));
  mac.loseReceipt = false;
  await page.reload();
  const beforeRetry = commands.length;
  await launch("MacBook");
  await button("Retry on MacBook").waitFor();
  assert.equal(commands.length, beforeRetry);
  assert.equal(await first.inputValue(), "Only in Field notes");
  await tap("#launch");
  await page.locator("article .user p").filter({ hasText: "Only in Field notes" }).waitFor();
  assert.equal(commands.length, beforeRetry, "an unconfirmed launch created a duplicate");
  assert.equal(commands.at(-1).machine, mac.id);
  assert.equal(commands.at(-1).payload.projectId, "work");
  await home();
  assert.ok(!commands.some((c) => c.machine === pi.id));
  const disabled = mac.config.providers[0];
  disabled.enabled = false;
  await launch("MacBook");
  await page.getByText(/No available Codex or Claude/).waitFor();
  await first.fill("Stay here");
  assert.ok(await page.locator("#launch").isDisabled());
  assert.equal(commands.length, beforeRetry);
  await back();
  const legacy = mac.histories.get("chat-1").thread;
  legacy.providerInstanceId = "syl";
  legacy.modelSelection = { instanceId: "syl", model: "pi" };
  await open("MacBook");
  await choose();
  await field.fill("Local only");
  await page.getByText(/Read only. This agent/).waitFor();
  assert.ok(await send.isDisabled());
  await field.fill("");
  await home();
  assert.equal(commands.length, beforeRetry);
  await launch("Pi");
  await page.locator("#new-model").selectOption({ label: "Codex · GPT-5" });
  await first.fill("Only on the Pi");
  await tap("#launch");
  await page.locator("article .user p").filter({ hasText: "Only on the Pi" }).waitFor();
  assert.equal(commands.at(-1).machine, pi.id);
  await field.fill("Private local draft");
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  assert.match(stored, /Private local draft/);
  assert.doesNotMatch(stored, /secret-|private-account|Continue after reload|Only on the Pi|latest route/);
  assert.doesNotMatch(await page.locator("main").innerText(), /secret-|private-account/);
  await home();
  await page.evaluate(() => localStorage.setItem("offline-home", "unchanged"));
  await page.route("**/syl-phone/api/machines", (route) => route.abort());
  await page.reload();
  await page.getByText(/Couldn’t reach Syl Connect/).waitFor();
  await button("Drafts").tap();
  const local = page.locator("#recovered details").filter({ hasText: "Private local draft" });
  await local.locator("summary").tap();
  await local.getByRole("button", { name: "Delete draft" }).tap();
  await local.getByRole("button", { name: "Confirm deletion" }).tap();
  assert.equal(await local.count(), 0);
  assert.equal(await page.locator("#recovered details").count(), 1);
  await tap("#erase-drafts");
  await button("Confirm deletion of all phone drafts").tap();
  await button("Enable recovery").waitFor();
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { "offline-home": "unchanged" });
  assert.deepEqual(hostErrors, []);
  await page.close();
  console.log(width + " × " + height + " · Recovered a device draft, retried the same message, closed and reopened the original, checked three command reviews, and sent to the selected host only.");
}

try {
  await exercise(390, 812);
  await exercise(640, 320);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
