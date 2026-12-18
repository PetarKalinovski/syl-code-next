import assert from "node:assert/strict";
import { mount } from "./workspace-fixture.mjs";
import { browser, errors, noOverflow, phone, snap } from "./touch.mjs";

const approval = (host, id, threadId = "chat-1") => {
  const projection = host.histories.get(threadId);
  const providerThreadId = "provider-" + threadId, providerTurnId = "turn-" + id;
  projection.thread.pendingRuntimeRequest = { id, kind: "command" };
  projection.runtimeRequests = [{
    id, kind: "command", status: "pending", nodeId: "node", providerTurnId, resolvedAt: null,
    responseCapability: { type: "live", providerSessionId: "session" },
  }];
  projection.providerSessions = [{
    id: "session", status: "waiting", driver: "codex", providerInstanceId: "codex", cwd: "/work/notes",
    capabilities: { approvals: { supportsCommandApproval: true } },
  }];
  projection.providerThreads = [{
    id: providerThreadId, appThreadId: threadId, driver: "codex", providerInstanceId: "codex",
    providerSessionId: "session", status: "active",
  }];
  projection.providerTurns = [{
    id: providerTurnId, providerThreadId, nodeId: "root-" + id, status: "running", completedAt: null,
  }];
  projection.turnItems = [{
    providerThreadId,
    id: "card", type: "approval_request", requestKind: "command", requestId: id, status: "waiting",
    nodeId: "node", providerTurnId, threadId, prompt: "node --test <notes>",
    reason: "Check the latest route before saving.",
  }];
  host.emit(projection.thread);
  return projection;
};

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

async function draftSearch(width, height) {
  const page = await phone(width, height);
  try {
    const { fedora, commands } = await mount(page);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const search = page.locator("#inbox input"), project = page.locator("#project select");
    const row = page.locator("#results .chat"), progress = page.locator("#text-search small");
    await page.locator("#dock").waitFor();
    for (let i = 0; i < 15; i++)
      fedora.machine.chats.push({ id: "other-" + i, title: "Other " + i, project: "Field notes" });
    fedora.machine.chats.push({ id: "outside", title: "Other project", project: "Garden" });
    await button("Refresh chats").tap();
    await button("Fedora").tap();
    await project.selectOption({ label: "Field notes" });
    const reads = [];
    await page.route("**/syl-phone/api/chat?*", (route) => {
      const id = new URL(route.request().url()).searchParams.get("chat");
      reads.push(id);
      return id === "chat-1" ? route.fallback() : route.fulfill({ json: { messages: [] } });
    });
    const check = async (draft) => {
      await page.locator("#inbox").waitFor();
      assert.equal(await search.inputValue(), "record");
      assert.equal(await project.inputValue(), "Field notes");
      assert.equal(await button("Fedora").getAttribute("aria-pressed"), "true");
      assert.equal(await progress.innerText(), "12 checked · 4 unchecked");
      assert.equal(await row.count(), 1);
      assert.match(await row.innerText(), /Map the shoreline[\s\S]*Text match/i);
      assert.equal(await row.evaluate((el) => el.classList.contains("draft")), draft);
      assert.equal(reads.length, 13, "Back should not re-read saved chats");
    };
    await search.fill("record");
    await button("Search message text (12)").tap();
    await row.tap();
    await page.getByText("A saved record").waitFor();
    await page.locator("#compose textarea").fill("Unsent note");
    await button("Back to chats").tap();
    await check(true);
    await button("Drafts").tap();
    await page.locator("#recovered summary").tap();
    await button("Delete draft").tap();
    await button("Confirm deletion").tap();
    await button("Go back").tap();
    await check(false);

    await button("Live chats").tap();
    await button("Connect to Fedora").tap();
    await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
    await page.locator("#send").waitFor();
    await page.locator("#compose").evaluate((box) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(["sample"], "notes.txt", { type: "text/plain" }));
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));
    });
    await button("Remove notes.txt").waitFor();
    await button("Back to chats").tap();
    await page.locator("#live-rows").waitFor();
    await page.goBack();
    await check(true);
    await button("Search message text (4)").tap();
    await progress.filter({ hasText: "16 checked" }).waitFor();
    assert.equal(reads.length, 17);
    assert.equal(new Set(reads).size, 16);
    assert.deepEqual(commands, []);
    console.log(width, "Draft deletion and an attachment-only draft updated badges without losing saved matches.");
  } finally {
    await page.close();
  }
}

async function gatewayDenial(saved, endpoint, status) {
  const page = await phone(390, 812);
  try {
    const { commands } = await mount(page);
    const open = page.locator("#results .chat").filter({ hasText: "Fedora" });
    const field = page.locator("#compose textarea");
    await open.tap();
    await page.getByText("A saved record").waitFor();
    await field.fill("Keep this private draft");
    if (!saved) {
      await page.locator("#back").tap();
      await page.getByRole("button", { name: "Live chats" }).tap();
    }
    let reads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/syl-phone/api/chat") reads++;
    });
    await page.route("**/syl-phone/api/" + endpoint, (route) => route.fulfill({ status }), { times: 1 });
    if (saved) await page.locator("#connect").tap();
    else await page.getByRole("button", { name: "Connect to Fedora" }).tap();
    await page.getByText(/isn’t authorized|denied/).first().waitFor();
    if (await page.locator("#reader").isVisible()) await page.locator("#back").tap();
    if (await page.locator("#workspace").isVisible()) await page.locator("#workspace .return").tap();
    await page.locator("#inbox").waitFor();
    const input = page.locator("#inbox input");
    if (await input.isEnabled()) {
      await input.fill("record");
      await page.getByRole("button", { name: /Search message text/ }).tap();
      await page.locator("#text-search small").filter({ hasText: /\d+ checked/ }).waitFor();
    }
    assert.equal(reads, 0, "denied gateway must prevent further text reads until refresh");
    assert.ok(await input.isDisabled());
    assert.equal(await open.count(), 0);
    assert.equal(await page.locator("#text-search button:visible").count(), 0);
    await page.locator("#results").getByText(/isn’t authorized/).waitFor();
    await page.locator("#refresh").tap();
    await open.tap();
    await page.getByText("A saved record").waitFor();
    assert.equal(await field.inputValue(), "Keep this private draft");
    assert.equal(reads, 1);
    assert.deepEqual(commands, []);
    console.log(status, endpoint, saved ? "saved reader" : "live picker", "cleared saved search until refresh and kept the draft.");
  } finally {
    await page.close();
  }
}

async function denial() {
  const page = await phone(390, 812);
  try {
    const { fedora, calls, commands } = await mount(page);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Live chats").tap();
    await button("Connect to Fedora").tap();
    const row = page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" });
    await row.waitFor();
    fedora.denyRead = 401;
    await row.tap();
    await page.locator("#delivery").filter({ hasText: /denied/ }).waitFor();
    await page.locator("#compose textarea").fill("Check my connection");
    await page.locator("#connect").tap();
    await page.waitForFunction(() => document.querySelector("#connect").textContent !== "Cancel");
    assert.equal(calls.filter((c) => c.path.endsWith("/pair-machine")).length, 2,
      "an explicit retry after 401 must pair again");
    await page.locator("#send").waitFor();
    assert.equal(await page.locator("#compose textarea").inputValue(), "Check my connection");
    await page.locator("#back").tap();
    await page.locator("#workspace").waitFor();
    assert.equal(await page.locator("#workspace .toggle").count(), 0, "the revoked shell remained usable");
    await button("Connect to Fedora").tap();
    await row.waitFor();
    fedora.denyRead = 403;
    await row.tap();
    await page.locator("#delivery").filter({ hasText: /denied/ }).waitFor();
    await page.locator("#back").tap();
    await button("Connect to Fedora").waitFor();
    assert.equal(await page.locator("#workspace .toggle").count(), 0);
    assert.deepEqual(commands, []);
    console.log("401 and 403 retired the shell. Explicit reconnect paired again and kept the draft unsent.");
  } finally {
    await page.close();
  }
}

async function unavailableStorage() {
  const page = await phone(390, 812);
  try {
    const { commands } = await mount(page);
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
    await tap("Drafts");
    await page.locator("#enable-drafts").tap();
    await page.goBack();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (value.includes('"attempt"')) throw new Error("Test quota exceeded");
        original.call(this, key, value);
      };
    });
    await tap("New chat");
    await tap("New chat on Fedora");
    await page.locator("#new-project").selectOption({ index: 1 });
    await page.locator("#new-model").selectOption({ label: "Codex · Mini" });
    await page.locator("#workspace textarea").fill("Hold the new chat");
    await page.locator("#launch").tap();
    await page.locator(".work-status").filter({ hasText: /save retry details/ }).waitFor();
    await page.goBack();
    await tap("Live chats");
    await tap("Connect to Fedora");
    await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
    await page.locator("#send").waitFor();
    await page.locator("#compose textarea").fill("Hold the reply");
    await page.locator("#send").tap();
    await page.waitForFunction(() => !document.querySelector("#compose textarea").readOnly);
    assert.deepEqual(commands, [], "do not send with recovery enabled when retry details cannot be stored");
    assert.match(await page.locator("#delivery").innerText(), /save retry details/);
    await page.reload();
    await tap("Drafts");
    const text = await page.locator("#recovered").textContent();
    assert.match(text, /Hold the new chat/);
    assert.match(text, /Hold the reply/);
    console.log("Both drafts remained unsent and recoverable when saving retry details failed.");
  } finally {
    await page.close();
  }
}

async function lostLaunch() {
  const page = await phone(390, 812);
  try {
    const { mac, commands } = await mount(page);
    const scratch = mac.shell.projects.pop();
    const button = (name) => page.getByRole("button", { name, exact: true });
    const launch = async () => {
      await button("New chat").tap();
      await button("New chat on MacBook").tap();
      await page.locator("#workspace textarea").waitFor();
    };
    await button("Drafts").tap();
    await page.locator("#enable-drafts").tap();
    await page.goBack();
    await launch();
    mac.intercept = ({ tag, socket }) => {
      if (tag === "projects.ensureScratch") {
        mac.shell.projects.push(scratch);
        mac.shell.snapshotSequence++;
      }
      if (tag !== "orchestration.launchThread") return;
      socket.drop();
      return true;
    };
    const field = page.locator("#workspace textarea"), send = page.locator("#launch");
    await page.locator("#new-model").selectOption({ label: "Codex · Mini" });
    await field.fill("Check the Mac workspace");
    await send.tap();
    await page.getByText(/Lost connection to MacBook/).waitFor();
    const original = commands.at(-1).payload;
    assert.equal(original.projectId, scratch.id);
    const [[machine, id, draft]] = await page.evaluate(() => JSON.parse(localStorage["syl-code-next.phone-drafts.v1"]));
    assert.equal(machine, mac.id);
    assert.equal(id, null);
    assert.equal(draft.attempt.commandId, original.commandId);
    assert.equal(draft.destination.scratchId, scratch.id, "the verified scratch ID must be saved before dispatch");
    mac.intercept = null;
    scratch.id = "replacement";
    mac.shell.snapshotSequence++;
    await page.reload();
    await launch();
    assert.equal(await field.inputValue(), "Check the Mac workspace");
    assert.ok(await button("Retry on MacBook").isDisabled());
    assert.match(await page.locator(".work-status").innerText(), /project changed/);
    assert.equal(commands.length, 2);
    await page.locator("#edit-new").tap();
    await page.locator("#new-project").selectOption({ index: 0 });
    await send.tap();
    await page.locator("article .user").filter({ hasText: "Check the Mac workspace" }).waitFor();
    assert.equal(commands.at(-1).payload.projectId, "replacement");
    assert.notEqual(commands.at(-1).payload.commandId, original.commandId);
    console.log("A dropped first launch retained its workspace. Changing it required a new attempt.");
  } finally {
    await page.close();
  }
}

async function forwardDuringLaunch() {
  const page = await phone(390, 812);
  try {
    const { mac, pi, calls, commands } = await mount(page);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const tap = (s) => page.locator(s).tap();
    await button("Live chats").tap();
    await button("Connect to Pi").tap();
    await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
    await page.locator("#send").waitFor();
    await tap("#back");
    await button("Disconnect from computer").tap();
    await button("Connect to MacBook").tap();
    await tap("#new-live");
    await page.locator("#new-model").selectOption({ label: "Codex · Mini" });
    await page.locator("#workspace textarea").fill("Mac project notes");
    const held = Promise.withResolvers();
    mac.intercept = ({ tag, socket, id }) => {
      if (tag !== "orchestration.launchThread") return;
      const receive = socket.receive.bind(socket);
      socket.receive = (frame) => {
        if (frame._tag !== "Exit" || frame.requestId !== id) return receive(frame);
        socket.receive = receive;
        held.resolve(() => receive(frame));
      };
    };
    await tap("#launch");
    const release = await held.promise;
    const before = calls.length;
    await page.goForward();
    await page.waitForFunction(() => (history.state?.workspace && !document.querySelector("#workspace").hidden) ||
      document.querySelector("#reader:not([hidden]) #send:not([hidden])"));
    const returned = calls.slice(before);
    release();
    const macId = commands.at(-1).payload.threadId;
    await page.locator("#reader .user").filter({ hasText: "Mac project notes" }).waitFor();
    await page.locator("#send").waitFor();
    pi.append("chat-1", "assistant", "Late Pi message");
    mac.append(macId, "assistant", "Mac answer");
    await page.locator("#reader .assistant").filter({ hasText: "Mac answer" }).waitFor();
    assert.deepEqual(returned.map((call) => call.path), [], "Forward implicitly reconnected a previous computer");
    assert.doesNotMatch(await page.locator("#reader article").innerText(), /Late Pi message/);
    assert.match(await page.locator("#identity").innerText(), /MacBook/);
    await page.locator("#compose textarea").fill("Only on the Mac");
    await tap("#send");
    await page.locator("#reader .user").filter({ hasText: "Only on the Mac" }).waitFor();
    assert.equal(commands.at(-1).machine, mac.id);
    assert.equal(commands.at(-1).payload.threadId, macId);
    assert.ok(commands.every((c) => c.machine === mac.id));
    console.log("Forward during a delayed launch did not revive a disconnected Pi reader or redirect the next reply.");
  } finally {
    await page.close();
  }
}

async function movedProject(saved) {
  const page = await phone(390, 812);
  try {
    const { fedora, commands } = await mount(page);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const field = page.locator("#compose textarea");
    const move = () => {
      const { thread } = fedora.histories.get("chat-1");
      thread.projectId = "side";
      fedora.emit(thread);
    };
    if (saved) {
      await page.locator("#results .chat").filter({ hasText: "Fedora" }).tap();
      await page.locator("#reader .assistant").waitFor();
      assert.match(await page.locator("#identity").innerText(), /Field notes/);
      await field.fill("Review the new project");
      move();
      await page.locator("#connect").tap();
    } else {
      await button("Live chats").tap();
      await button("Connect to Fedora").tap();
      await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
      await page.locator("#send").waitFor();
      await field.fill("Review the new project");
      move();
      await button("Use updated chat").waitFor();
      assert.ok(await page.locator("#send").isDisabled());
      await button("Use updated chat").tap();
    }
    await page.locator("#send:enabled").waitFor();
    assert.equal(await page.locator("#identity small").innerText(), "Garden", saved ? "saved to live" : "accepted move");
    assert.match(await page.locator("#identity").getAttribute("aria-description"), /Garden/);
    await page.locator("#identity").tap();
    assert.equal(await page.locator("#info-project").innerText(), "Garden");
    assert.match(await page.locator("#route-info").innerText(), /work\/garden/);
    await button("Close chat details").tap();
    await page.waitForFunction(() => !history.state.action);
    assert.deepEqual(commands, []);
    assert.equal(await field.inputValue(), "Review the new project");
    await page.locator("#send").tap();
    await page.locator("article .user").filter({ hasText: "Review the new project" }).waitFor();
    assert.equal(commands[0].machine, fedora.id);
    assert.equal(commands[0].payload.threadId, "chat-1");
    console.log((saved ? "Saved reader" : "Live reader") + " showed Garden before sending in the moved chat.");
  } finally {
    await page.close();
  }
}

async function searchLive() {
  const page = await phone(390, 812);
  try {
    const label = "Big Sur Production Host";
    const { fedora, commands, calls } = await mount(page, { fedoraLabel: label });
    await page.locator("#inbox input").fill("production");
    assert.equal(await page.locator("#results .chat").count(), 1);
    fedora.add("garden", "Plan the garden", "side");
    fedora.append("garden", "assistant", "Compost in autumn.");
    approval(fedora, "notes");
    approval(fedora, "plant", "garden").turnItems[0].prompt = "pwd\ncwd /work/garden";
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
    await tap("Live chats");
    await tap("Connect to Fedora");
    const search = page.getByRole("searchbox", { name: "Search live chats" });
    const rows = page.locator("#live-rows .chat");
    await search.fill("production");
    assert.equal(await rows.count(), 3);
    await search.fill("Fedora production garden");
    assert.equal(await rows.count(), 1);
    await search.fill("compost");
    assert.equal(await rows.count(), 0);
    assert.ok(!calls.some(({ path }) => path.endsWith("/bounded")));
    await page.locator('[data-tab="needs"]').tap();
    for (const [query, folder, choice] of [
      ["Fedora garden", "/work/garden", "Decline"],
      ["Field shoreline", "/work/notes", "Allow once"],
    ]) {
      await search.fill(query);
      assert.equal(await rows.count(), 1);
      await rows.tap();
      await tap("Review command");
      await page.locator("#question small").first().waitFor();
      assert.ok((await page.locator("#question small").first().innerText()).endsWith(folder));
      await tap(choice + " on Fedora");
      await page.getByText("Response confirmed by Fedora.").waitFor();
      await page.waitForFunction(() => !history.state.action);
      await page.locator("#back").tap();
      await search.waitFor();
      assert.equal(await search.inputValue(), query);
    }
    assert.deepEqual(commands.map(({ payload }) => [payload.threadId, payload.requestId, payload.decision]),
      [["garden", "plant", "decline"], ["chat-1", "notes", "accept"]]);
    await tap("Recent chats");
    await search.fill("autumn Fedora");
    assert.equal(await rows.count(), 1);
    assert.match(await rows.innerText(), /Plan the garden/);
    await noOverflow(page);
    await snap(page, "live-search");
    await rows.tap();
    await page.locator("#download").tap();
    const from = await page.locator(".copy-route span").innerText();
    assert.ok(from.includes("Fedora") && from.includes(label), from);
    await page.goBack();
    await page.locator("dialog.handoff").waitFor({ state: "detached" });
    await page.locator("#back").tap();
    await tap("Clear live search");
    assert.equal(await rows.count(), 3);
    await tap("Disconnect from computer");
    await tap("Connect to Fedora");
    await search.fill("compost");
    assert.equal(await rows.count(), 0);
    console.log("Live search, two project approvals on one Codex session and clearing text on disconnect passed.");
  } finally {
    await page.close();
  }
}

async function dismissReview(how) {
  const page = await phone(390, 812);
  try {
    const { fedora, commands } = await mount(page);
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
    await tap("Live chats");
    await tap("Connect to Fedora");
    await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
    await page.locator("#send").waitFor();
    approval(fedora, "dismiss");
    await tap("Review command");
    await page.getByRole("button", { name: "Allow once on Fedora" }).waitFor();
    // Release a completed response during dismissal, before the queued close event.
    await page.evaluate((how) => {
      const read = Response.prototype.json;
      const dialog = document.querySelector("#approval");
      const held = Promise.withResolvers();
      Response.prototype.json = async function () {
        const body = await read.call(this);
        if (this.url.includes("/bounded?") && !window.waiting) {
          window.waiting = true;
          await held.promise;
        }
        return body;
      };
      const target = how === "popstate" ? window : how === "click" ? dialog.querySelector("button") : dialog;
      target.addEventListener(how, () => held.resolve(), { once: true });
      dialog.addEventListener("close", () => { window.dismissed = true; }, { once: true });
    }, how);
    await tap("Allow once on Fedora");
    await page.waitForFunction(() => window.waiting);
    if (how === "popstate") await page.goBack();
    else if (how === "click") await tap("Cancel review");
    else await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.dismissed && !history.state.action);
    assert.equal(commands.length, 0, how + " must revoke the pending decision");
    await tap("Review command");
    await page.getByRole("button", { name: "Allow once on Fedora" }).waitFor();
    assert.equal(commands.length, 0);
    console.log(how, "dismissed a pending decision without sending it. The original request remained available.");
  } finally {
    await page.close();
  }
}

async function detailsAfterReview() {
  const page = await phone(390, 812);
  try {
    const { fedora, commands } = await mount(page);
    const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
    const open = async (name) => {
      await tap("Connect to " + name);
      await page.locator("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
      await page.locator("#send").waitFor();
      await page.locator("#identity").tap();
      assert.equal((await page.locator("#chat-info .info-header strong").innerText()).trim(), name);
      await tap("Close chat details");
      await page.waitForFunction(() => !history.state.action);
    };
    await tap("Live chats");
    await open("Fedora");
    approval(fedora, "checking");
    await tap("Review command");
    await page.locator("#question button").first().waitFor();
    await tap("Cancel review");
    await page.waitForFunction(() => !history.state.action);
    await page.locator("#back").tap();
    await tap("Disconnect from computer");
    await open("MacBook");
    assert.deepEqual(commands, []);
    console.log("Chat details named the current computer after a command review on another host.");
  } finally {
    await page.close();
  }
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
  for (const field of ["chat", "turn"]) {
    const changed = approval(fedora, "replaced-" + field);
    await choose();
    await tap("#review-command");
    await button("Allow once on Fedora").waitFor();
    if (field === "chat") {
      changed.providerThreads[0].appThreadId = "chat-2";
      changed.turnItems[0].providerThreadId = changed.providerThreads[0].id =
        changed.providerTurns[0].providerThreadId = "garden-thread";
    } else {
      changed.turnItems[0].providerTurnId = changed.runtimeRequests[0].providerTurnId =
        changed.providerTurns[0].id = "next-turn";
    }
    await button("Allow once on Fedora").tap();
    await page.waitForFunction(() => !document.querySelector("#approval").open ||
      document.querySelector("#approval [role=status]").textContent.startsWith("Response unconfirmed"));
    assert.equal(only("runtime-request.respond").length, 0, field + " changed after review");
    await button("Cancel review").tap();
    await page.waitForFunction(() => !history.state.action);
    await tap("#back");
  }
  const projection = approval(fedora, "first");
  projection.providerSessions[0].cwd = "/work/garden";
  projection.turnItems[0].prompt = "node --test <notes>\ncwd /work/notes/test";
  await tap('[data-tab="needs"]');
  await liveRow.waitFor();
  assert.ok(await page.locator("#new-live").evaluate((button) => button.getBoundingClientRect().bottom <= innerHeight));
  await snap(page, "workspace-needs-" + width);
  await choose();
  await tap("#review-command");
  await button("Allow once on Fedora").waitFor();
  assert.match(await page.locator("#question small").first().innerText(), /Chat folder · \/work\/notes$/);
  assert.doesNotMatch(await page.locator("#question").innerText(), /garden/);
  assert.equal(await page.locator("#question pre").innerText(), "node --test <notes>\ncwd /work/notes/test");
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
  for (const [id, driver, prompt] of [
    ["claude-tool", "claudeAgent", "WebFetch: Check the page"],
    ["metadata", "codex", "cwd /work/notes"],
    ["permissions", "codex", "deny /work/notes/private\nnetwork"],
  ]) {
    const ambiguous = approval(fedora, id);
    ambiguous.providerSessions[0].driver = driver;
    ambiguous.turnItems[0].prompt = prompt;
    await tap("#review-command");
    await page.getByText(/needs review on Fedora/).waitFor();
    assert.equal(await page.locator("#question button").count(), 0);
    await button("Cancel review").tap();
    await page.waitForFunction(() => !history.state.action);
  }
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
  console.log(width + " × " + height + " · Recovered a device draft, retried the same message, closed and reopened the original, verified shared-session commands, blocked chat and turn changes and ambiguous tool requests, and sent to the selected host only.");
}

try {
  const checks = await Promise.allSettled([
    draftSearch(320, 640), draftSearch(640, 320),
    denial(), lostLaunch(), unavailableStorage(), forwardDuringLaunch(),
    gatewayDenial(true, "machines", 403), gatewayDenial(false, "machines", 401),
    gatewayDenial(true, "pair-machine", 403),
    movedProject(false), movedProject(true), detailsAfterReview(), searchLive(),
    dismissReview("popstate"), dismissReview("click"), dismissReview("cancel"),
  ]);
  const failures = checks.filter((r) => r.status === "rejected").map((r) => r.reason);
  if (failures.length) throw new AggregateError(failures, "Phone connection or retry failed");
  await exercise(390, 812);
  await exercise(640, 320);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
