import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openComputers } from "./remote-fixture.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { hostFixture } from "./host-fixture.mjs";
import { attachHosting } from "./hosting.mjs";
import { attachLinkedChats } from "./linked-ipc.mjs";
import { joinChat } from "../src/next-client.mjs";
import { parseNextLink } from "../src/next-link.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";

const first = "Start a packing list for the coastal walk";
const second = "Add a map and a spare battery";
const third = "Include a windbreaker too";
const draft = "Private draft on the host";
const composer = "#compose textarea";
const select = (page, selector) => page.locator(selector);
const click = (page, selector) => select(page, selector).click();
const status = (page, text) => select(page, ".link-info").filter({ hasText: text }).waitFor();
async function send(page, text) {
  await select(page, composer).fill(text);
  await select(page, composer).press("Enter");
  await select(page, ".response").waitFor();
}
async function capturePage(page, name) {
  if (process.env.SYL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.SYL_SCREENSHOTS, name + ".png") });
}
async function fit(page) {
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
    "#app, aside, header, #chat-links, .link-input, .invite-options, .linked-device, .change-access, main, .link-bottom, .link-tools, .link-history",
  )].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)
    .map((e) => e.className || e.id || e.localName)), []);
  const button = select(page, "[data-submit]");
  if (await button.isVisible()) assert.ok(await button.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
}
async function checkBoundary({ forward, origin }) {
  for (const [path, options, expected] of [
    ["/", { headers: { host: "localhost" } }, 403],
    ["/", { headers: { "x-forwarded-proto": "http" } }, 403],
    ["/api/join", { method: "POST", headers: { origin: "https://unrelated.invalid" } }, 403],
    ["/api/view", { method: "POST" }, 401],
    ["/api/reply", { method: "POST" }, 401],
    ["/api/terminal", { method: "POST" }, 404],
    ["/desktop/main.mjs", {}, 404], ["/workspace.json", {}, 404],
  ]) {
    const response = await forward(origin + path, options);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  }
}

const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-host-")));
const env = { ...process.env };
try {
  const profile = join(dir, "host");
  const guest = join(dir, "guest");
  const account = join(dir, "studio");
  const project = join(dir, "Field notes");
  for (const path of [profile, guest, account, project]) await mkdir(path);
  const bin = await installEditFixture(dir, `
    const line = text.includes("windbreaker") ? "Windbreaker" : text.includes("spare battery")
      ? "Map and spare battery" : "Water, lunch and a rain jacket";
    fs.appendFileSync("sample.txt", line + "\\n");
    reply = "Added to the packing list in sample.txt.\\n\\n" +
      fs.readFileSync("sample.txt", "utf8").trim().split("\\n").map((item) => "• " + item).join("\\n");
  `);
  const hold = join(bin, "hold");
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  await writeFile(join(project, ".fixture"), bin);
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ Codex: { Studio: account } }));
  const defaults = join(dir, ".codex");
  await mkdir(defaults);
  await writeFile(join(defaults, "auth.json"), "fixture");
  await writeFile(join(account, "auth.json"), "fixture");
  for (const key of Object.keys(process.env)) {
    if (/^(CODEX_|OPENAI_|AZURE_OPENAI_|CHATGPT_|ANTHROPIC_|CLAUDE_)/.test(key)) delete process.env[key];
  }
  Object.assign(process.env, { PATH: bin, HOME: dir, TMPDIR: dir, CODEX_HOME: defaults });
  const net = hostFixture();
  const clipboard = [];
  const permissions = [];
  let connected = true;
  let dropBeforeSend = false;
  const original = () => createWorkspaceStore(profile).load().rows.find(({ chat }) => chat.title === first);
  const saved = () => createWorkspaceStore(guest).load();

  function setup(bridge, owner) {
    const accounts = agentAccounts(owner ? profile : guest);
    const hosting = attachHosting({
      ...bridge, accounts, tunnel: net.tunnel, copy: (value) => clipboard.push(value),
    });
    bridge.saved = hosting.saved;
    attachAgents({
      ...bridge, accounts, hosting,
      approve(info, signal, text) {
        permissions.push({ info, signal, text });
        return info.shared ? hosting.approve(info, signal, text) : true;
      },
    });
    attachLinkedChats({
      ...bridge,
      async request(url, options) {
        if (!connected && (!url.endsWith("/api/reply") || dropBeforeSend)) throw new Error("Offline");
        const response = await net.forward(url, options);
        if (!connected) throw new Error("Lost response");
        return response;
      },
    });
    bridge.ipcMain.handle("syl:fedora", () => ({ error: "Offline" }));
    bridge.ipcMain.handle("syl:remote", () => ({ error: "Offline" }));
  }

  await headlessDesktop({
    profile, width: 1170, choose: () => project, setup: (bridge) => setup(bridge, true),
  }, async ({ page: owner, capture, restart }) => {
    const act = (selector) => click(owner, selector);
    const invite = async (initial = false, minutes) => {
      const previous = clipboard.length;
      if (initial) {
        await act("header .host");
        await act("#computers [data-manage]");
        await select(owner, "#chat-links [data-name]").fill("Travel phone");
        await select(owner, "#chat-links [data-duration]").selectOption("60");
      } else {
        await openComputers(owner);
        await act("#shelf [data-remote=links]");
      }
      if (minutes) await select(owner, "#chat-links [data-duration]").selectOption(String(minutes));
      await act("[data-invite]");
      await select(owner, ".link-result").filter({ hasText: "Copied" }).waitFor();
      assert.equal(clipboard.length, previous + 1);
      assert.ok(parseNextLink(clipboard.at(-1)));
      await fit(owner);
      if (initial) await capture("host-invite");
      await act("#chat-links [data-close]");
      return clipboard.at(-1);
    };

    await openComputers(owner);
    await act('#shelf [data-machine="pi"][data-remote=connect]');
    await select(owner, ".connection-error").filter({ hasText: "Offline" }).waitFor();
    await act("[data-action=projects]");
    await act("[data-view=open]");
    await act("#project-picker .confirm");
    await act("[data-action=models]");
    await act("[data-action=agent-settings]");
    await select(owner, "#agent-settings [name=account]").selectOption("Studio");
    await select(owner, "#agent-settings [name=remember]").check();
    await act("#agent-settings .apply");
    await act("[data-action=mode]");
    await act('[data-value="Auto"]');
    await send(owner, first);
    await select(owner, composer).fill(draft);
    assert.equal(net.routes.length, 0);
    const link = await invite(true);
    await checkBoundary(net);
    const session = original().chat.agentSession;
    assert.ok(session);
    assert.equal(original().chat.id, "chat-1");
    console.log("No automatic listener. Offline Pi, private loopback boundary and explicit desktop invite passed.");

    await net.phone(owner.context().browser(), link, async (phone) => {
      assert.equal((await joinChat(link, net.forward)).error, "ended");
      assert.equal(await select(phone, "h1").innerText(), first);
      assert.equal(await select(phone, ".link-identity strong").innerText(), "fedora");
      assert.equal(await select(phone, ".link-project").innerText(), "Field notes");
      await status(phone, "Linked until");
      assert.doesNotMatch(await select(phone, "body").innerText(), /Studio|Travel phone|Private draft|workspace.json/);
      const another = await invite();
      assert.equal(net.routes.length, 1);
      await headlessDesktop({
        profile: guest, width: 390, setup: (bridge) => setup(bridge, false),
      }, async ({ page, capture: narrow }) => {
        const guestAct = (selector) => click(page, selector);
        const input = select(page, ".linked-chat textarea");
        const phoneInput = select(phone, "textarea");
        await send(page, "A different local conversation");
        await select(page, composer).fill("Guest local draft");
        await guestAct("header [data-action=show]");
        await openComputers(page);
        await guestAct("#shelf [data-remote=links]");
        await page.setViewportSize({ width: 360, height: 390 });
        await fit(page);
        await select(page, "#chat-links [type=password]").fill("invalid");
        await guestAct("[data-join]");
        await select(page, "#chat-links [role=alert]").filter({ hasText: "full private link" }).waitFor();
        await page.setViewportSize({ width: 390, height: 820 });
        await select(page, "#chat-links [type=password]").fill(another);
        await guestAct("[data-join]");
        await input.waitFor();
        await select(owner, ".link-action small").filter({ hasText: "2 linked" }).waitFor();
        assert.equal(saved().rows[0].chat.id, "chat-1");
        assert.equal(await select(page, ".linked-chat h1").innerText(), first);
        await input.fill(third);
        await guestAct(".linked-chat [data-action=show]");
        await narrow("linked-sidebar");
        await guestAct("nav [data-action=open]");
        assert.equal(await select(page, composer).inputValue(), "Guest local draft");
        await guestAct("header [data-action=show]");
        await select(page, "#search").fill("fedora");
        await guestAct("[data-remote=linked]");
        assert.equal(await input.inputValue(), third);
        await fit(page);
        await narrow("linked-chat");
        await writeFile(hold, "");
        await phoneInput.fill("Unsent guest note");
        assert.equal(await phoneInput.evaluate((input) => {
          const data = new DataTransfer();
          data.items.add(new File(["guest note"], "note.txt", { type: "text/plain" }));
          return input.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
        }), false);
        await status(phone, "This link accepts text only");
        assert.equal(await phoneInput.inputValue(), "Unsent guest note");
        await phoneInput.fill(second);
        await click(phone, "[data-submit]");
        await status(page, "busy");
        assert.ok(await select(page, "[data-submit]").isDisabled());
        await select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor();
        await status(phone, "Waiting for a reply from fedora");
        assert.equal(await select(owner, "#linked-approval").count(), 0);
        await capture("linked-auto");
        assert.equal(await select(owner, composer).inputValue(), draft);
        assert.deepEqual(original().inFlight, { source: "link" });
        await act("#new");
        await select(owner, composer).fill("Unrelated chat on the host");
        await rm(hold);
        await select(phone, ".link-assistant").nth(1).waitFor();
        await select(page, ".link-assistant").nth(1).waitFor();
        await phone.waitForFunction(() => document.querySelector("textarea").value === "");
        assert.equal(await select(owner, composer).inputValue(), "Unrelated chat on the host");
        assert.equal(original().draft, draft);
        assert.deepEqual(original().chat.agentSession, session);
        assert.equal(original().chat.history[2].text, second);
        const resumed = (await calls()).at(-1);
        assert.equal(resumed.cwd, project);
        assert.equal(resumed.account, account);
        assert.ok(resumed.args.includes(session.id));
        assert.ok(resumed.args.includes("--approve-for-me"));
        assert.deepEqual(permissions, []);
        await fit(phone);
        await phoneInput.fill("What else would you pack?");
        await capturePage(phone, "390-phone-linked");
        await phoneInput.focus();
        await phone.setViewportSize({ width: 320, height: 390 });
        await phone.waitForFunction(() => {
          const area = document.querySelector(".link-scroll");
          return document.querySelector("main").clientHeight <= 390 &&
            area.scrollHeight - area.clientHeight - area.scrollTop < 2;
        });
        await fit(phone);
        await phone.setViewportSize({ width: 390, height: 844 });
        await phoneInput.fill("");
        console.log("Phone and second desktop shared the original session in Auto without host approval. Identical chat IDs, drafts and busy state stayed separate.");

        await page.setViewportSize({ width: 1170, height: 820 });
        await fit(page);
        await capturePage(page, "1170-linked-chat");
        await writeFile(hold, "");
        connected = false;
        await guestAct("[data-submit]");
        await status(page, "Connection lost");
        connected = true;
        await guestAct("[data-reconnect]");
        await status(page, "Waiting for a reply");
        await rm(hold);
        await select(phone, ".link-assistant").nth(2).waitFor();
        await page.waitForFunction(() => document.querySelector(".linked-chat textarea").value === "");
        assert.equal((await calls()).filter(({ input }) => input.includes(third)).length, 1);
        assert.equal(await select(phone, ".link-user").last().innerText(), third);
        assert.equal(original().chat.history.length, 6);
        assert.doesNotMatch(JSON.stringify(saved()), /coastal|packing list|Field notes|#join|fedora/);

        await guestAct(".linked-chat [data-copy-here]");
        await guestAct('.copy-options [value="2"]');
        assert.equal(await select(page, ".copy-history p").count(), 2);
        assert.equal(await select(page, ".copy-history p span").first().textContent(), third);
        await guestAct(".handoff [data-confirm]");
        await select(page, ".handoff").waitFor({ state: "detached" });
        const localCopy = saved().rows.find((r) => r.chat.title === first).chat;
        assert.equal(localCopy.machineId, "local");
        assert.equal(localCopy.project, null);
        assert.deepEqual(localCopy.history, original().chat.history.slice(-2).map(({ role, text }) => ({ role, text })));
        assert.equal(localCopy.agentSession, undefined);
        assert.equal(original().chat.history.length, 6);
        await select(page, "nav [data-action=open]").filter({ hasText: "A different local conversation" }).click();
        await guestAct("[data-remote=linked]");
        await status(page, "Linked until");
        console.log("A linked desktop copied just the last two messages locally and returned to its original conversation.");

        dropBeforeSend = true;
        connected = false;
        const long = "Review the packing list with these notes.\n" + "More detail from the route.\n".repeat(24) +
          "Last instruction beyond the original preview <b>keep this</b>";
        await input.fill(long);
        await guestAct("[data-submit]");
        await status(page, "Connection lost");
        connected = true;
        await guestAct("[data-reconnect]");
        await select(page, "[data-retry]").waitFor();
        assert.equal((await calls()).length, 4);
        // The host declines a linked request while a picker for that chat is open.
        await select(owner, ".row").filter({ hasText: first }).locator("[data-action=open]").click();
        await act("[data-action=mode]");
        await guestAct("[data-retry]");
        await status(page, "Declined");
        await owner.keyboard.press("Escape");
        assert.equal(await input.inputValue(), long);
        assert.deepEqual(permissions, []);
        assert.equal((await calls()).length, 4);
        await openComputers(page);
        await guestAct("#shelf [data-remote=connections]");
        await guestAct("#connections [data-links]");
        await guestAct("#chat-links .joined-chats button");
        await guestAct(".linked-chat [data-cancel]");
        assert.equal(await input.inputValue(), long);
        await guestAct("[data-disconnect]");
        await guestAct("[data-leave]");
        await select(page, composer).waitFor();
        assert.equal((await calls()).length, 4);
        await select(owner, ".link-action small").filter({ hasText: "1 linked" }).waitFor();
        assert.equal(await select(page, composer).inputValue(), "Guest local draft");
        console.log("A lost receipt reconciled without resending. A missed request needed an explicit retry. A request the host declined never ran.");
      });

      await act("[data-action=mode]");
      await select(phone, "textarea").fill("Never launch after revocation");
      await click(phone, "[data-submit]");
      await status(phone, "Declined");
      await owner.keyboard.press("Escape");
      await openComputers(owner);
      await act("#shelf [data-remote=links]");
      await act("#chat-links [data-stop]");
      await act("#chat-links [data-close]");
      await status(phone, /Sharing ended|Connection lost/);
      assert.equal((await calls()).length, 4);
      assert.equal(net.routes[0].signal.aborted, true);
      assert.equal(original().draft, draft);
    });

    const row = select(owner, ".row").filter({ hasText: first });
    await row.locator("[data-action=open]").click();
    const expired = await invite();
    await row.locator("[data-action=close]").click();
    await select(owner, "#app:not(.sharing)").waitFor();
    assert.ok(net.routes.at(-1).signal.aborted);
    await act("[data-action=closed]");
    await row.locator("[data-action=reopen]").click();
    await act("[data-action=closed]");
    await row.locator("[data-action=open]").click();
    assert.equal(await select(owner, composer).inputValue(), draft);
    await invite();
    assert.equal((await joinChat(expired, net.forward)).error, "ended");
    await restart();
    assert.ok(net.routes.at(-1).signal.aborted);
    assert.equal(original().chat.history.length, 6);
    assert.equal(await select(owner, composer).inputValue(), draft);
    assert.equal(net.routes.length, 3);
    console.log("Stop after a declined request, close, reopen, link revocation and reload passed.");

    const idle = await joinChat(await invite(), net.forward);
    assert.equal((await idle.read()).view.messages.length, 6);
    const accountsFile = join(profile, "agent-accounts.json");
    await writeFile(accountsFile, JSON.stringify({ Codex: { Studio: defaults } }));
    assert.equal((await idle.read()).error, "ended");
    assert.ok(net.routes.at(-1).signal.aborted);
    await select(owner, "#app:not(.sharing)").waitFor();
    await writeFile(accountsFile, JSON.stringify({ Codex: { Studio: account } }));
    console.log("Pointing the named account at a different profile ended an idle connection on reconnect without a chat save.");

    const kept = await joinChat(await invite(), net.forward);
    for (const delayed of [false, true]) {
      const link = await invite(false, 15);
      await net.phone(owner.context().browser(), link, async (page) => {
        await status(page, "Connection lost");
        await select(page, "textarea").fill("Hold my draft");
        const reconnect = select(page, "[data-reconnect]");
        if (delayed) {
          await page.clock.setFixedTime(new Date(Date.now() + 16 * 60_000));
          await reconnect.click();
        } else await page.clock.fastForward(16 * 60_000);
        assert.match(await select(page, ".link-info").innerText(), /Access expired/);
        assert.equal(await reconnect.isVisible(), false);
        assert.equal(await select(page, "textarea").inputValue(), "Hold my draft");
        assert.equal(await select(page, "[data-submit]").isDisabled(), true);
        assert.equal(await page.evaluate(() => window.reads), 1, "tried to read again after access expired");
        if (!delayed) await capturePage(page, "390-phone-expired");
        await click(page, "[data-disconnect]");
        await click(page, "[data-leave]");
        await select(owner, ".link-action small").filter({ hasText: "1 linked" }).waitFor();
      }, async (page) => {
        await page.clock.install();
        await page.addInitScript(() => {
          const send = window.fetch;
          window.reads = 0;
          window.fetch = (url, options) => {
            if (!url.endsWith("/api/view")) return send(url, options);
            window.reads++;
            return Promise.reject(new TypeError("Offline"));
          };
        });
      });
    }
    console.log("An offline phone retired the expired link with its draft intact, even with a delayed timer. No further reads.");
    await openComputers(owner);
    await act("#shelf [data-remote=connections]");
    await act("#connections [data-links]");
    const devices = select(owner, "#chat-links .linked-device");
    const pair = async (name) => {
      await select(owner, "#chat-links [data-name]").fill(name);
      await select(owner, "#chat-links [data-duration]").selectOption("15");
      await act("#chat-links [data-invite]");
      await select(owner, ".link-result").filter({ hasText: "Copied" }).waitFor();
      await devices.filter({ hasText: name }).filter({ hasText: "15 minutes" }).waitFor();
      return clipboard.at(-1);
    };
    const canceled = await pair("Spare tablet");
    await devices.filter({ hasText: "Spare tablet" }).locator("[data-revoke]").click();
    await act(".change-access [type=submit]");
    await devices.filter({ hasText: "Spare tablet" }).waitFor({ state: "detached" });
    assert.equal((await joinChat(canceled, net.forward)).error, "ended");
    assert.equal((await kept.read()).view.messages.length, 6);
    const short = await pair("Phone");
    const start = Date.now();
    const phone = await joinChat(short, net.forward);
    assert.ok(phone.view.expiresAt >= start + 900_000 && phone.view.expiresAt <= Date.now() + 900_000);
    await devices.filter({ hasText: "Phone" }).locator("[data-rename]").click();
    await select(owner, ".change-access input").fill("Device 1");
    await act(".change-access [type=submit]");
    await select(owner, ".change-access [role=alert]").filter({ hasText: "unique" }).waitFor();
    await select(owner, ".change-access input").fill("Travel phone");
    await act(".change-access [type=submit]");
    const travel = devices.filter({ hasText: "Travel phone" });
    await travel.waitFor();
    await fit(owner);
    await capture("linked-devices");
    await owner.setViewportSize({ width: 390, height: 820 });
    await fit(owner);
    await capturePage(owner, "390-linked-devices");
    await travel.locator("[data-revoke]").click();
    await capturePage(owner, "390-revoke-device");
    await act(".change-access [data-cancel]");
    assert.ok((await phone.read()).view);
    await travel.locator("[data-revoke]").click();
    await act(".change-access [type=submit]");
    await travel.waitFor({ state: "detached" });
    assert.equal((await phone.read()).error, "ended");
    assert.equal((await joinChat(short, net.forward)).error, "ended");
    assert.equal((await kept.read()).view.messages.length, 6);
    assert.equal(original().draft, draft);
    await owner.setViewportSize({ width: 1170, height: 820 });
    await act("#chat-links [data-close]");
    assert.deepEqual(permissions, []);
    await kept.leave();
    await select(owner, "#app:not(.sharing)").waitFor();
    console.log("Canceled an unused link, renamed a timed device and canceled then confirmed revocation. The other link and local draft survived.");

    const retained = [];
    for (let i = 0; i < 7; i++) retained.push(await joinChat(await invite(), net.forward));
    await net.phone(owner.context().browser(), await invite(), async (page) => {
      await select(owner, ".link-action small").filter({ hasText: "8 linked" }).waitFor();
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await openComputers(owner);
      await act("#shelf [data-remote=links]");
      await select(owner, ".link-result").filter({ hasText: "Revoke a device" }).waitFor();
      assert.equal(await select(owner, "[data-invite]").isVisible(), false);
      assert.equal(await select(owner, ".linked-device [data-revoke]").count(), 8);
      await capture("all-devices");
      await act("#chat-links [data-close]");
      // Keep Playwright's intercepted connection alive while the page sends its final request.
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
      await select(owner, ".link-action small").filter({ hasText: "7 linked" }).waitFor();
    });
    retained.push(await joinChat(await invite(), net.forward));
    for (const client of retained) assert.equal((await client.read()).view.messages.length, 6);
    await openComputers(owner);
    await act("#shelf [data-remote=links]");
    await act("#chat-links [data-stop]");
    await select(owner, "#app:not(.sharing)").waitFor();
    assert.ok(net.routes.at(-1).signal.aborted);
    await act("#chat-links [data-close]");
    console.log("A cached phone stayed linked. Page exit freed one of eight slots, a fresh device joined and the other seven kept working.");

    await net.phone(owner.context().browser(), await invite(), async (page) => {
      await writeFile(hold, "");
      const before = (await calls()).length;
      async function tryWhileOpen(selector) {
        await act(selector);
        const input = select(page, "textarea");
        await input.fill("Do not run while changing this chat");
        await click(page, "[data-submit]");
        const declined = await Promise.race([
          status(page, "Declined").then(() => true),
          select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor().then(() => false),
        ]);
        if (!declined) {
          await rm(hold);
          await select(owner, ".partial").waitFor({ state: "detached" });
        }
        assert.ok(declined, "a linked agent started under an open settings dialog");
        assert.equal((await calls()).length, before);
        assert.equal(await input.inputValue(), "Do not run while changing this chat");
      }
      await tryWhileOpen("[data-action=attach]");
      await owner.keyboard.press("Escape");
      await tryWhileOpen("[data-action=models]");
      await tryWhileOpen("[data-action=agent-settings]");
      await owner.keyboard.press("Escape");
      await tryWhileOpen("[data-action=mode]");
      await owner.keyboard.press("Escape");
      await tryWhileOpen("[data-action=attach]");
      await act('#project-picker [data-project=""]');
      await status(page, /Sharing ended|Connection lost/);
      await rm(hold);
      assert.equal(original().chat.project, null);
      // The session went with the project. The setting waits for the next one.
      assert.equal(original().chat.agent.remember, true);
      assert.equal(original().chat.agentSession, undefined);
      assert.equal(original().chat.history.length, 6);
      assert.equal(original().draft, draft);
      assert.equal(await select(owner, "#saving").textContent(), "");
      assert.equal(await select(owner, ".response").count(), 3);
    });
    console.log("A delayed agent could not start under the project, provider, account or access picker. Changing to No project left history, drafts and saving intact.");

    await act("#new");
    // A new chat keeps the last account. This one uses the default sign-in.
    await act("[data-action=models]");
    await select(owner, "#model-picker [name=account]").selectOption("");
    await act('#model-picker [data-model=""]:enabled');
    await send(owner, "Read <strong>literally</strong> with no project");
    const projectless = await invite();
    await net.phone(owner.context().browser(), projectless, async (page) => {
      assert.equal(await select(page, ".link-project").innerText(), "No project");
      assert.equal(await select(page, ".link-tools small").innerText(), "Read only");
      assert.equal(await select(page, ".link-user strong").count(), 0);
      assert.match(await select(page, ".link-user").innerText(), /<strong>/);
      const input = select(page, "textarea");
      await input.fill("Keep the chat here");
      await input.press("Enter");
      assert.equal(await input.inputValue(), "Keep the chat here\n");
      await click(page, "[data-submit]");
      await select(page, ".link-assistant").nth(1).waitFor();
      await page.waitForFunction(() => document.querySelector("textarea").value === "");
      assert.equal((await calls()).at(-1).edit, false);
      assert.equal((await calls()).length, 6);
      const { rows, selected } = createWorkspaceStore(profile).load();
      const local = rows.find(({ chat }) => chat.id === selected).chat;
      assert.match(local.title, /with no project/);
      assert.ok(rows.some((r) => r.chat.unsent && r.draft === "Unrelated chat on the host"));
      assert.equal(local.machineId, "local");
      assert.equal(local.project, null);
      assert.equal(local.history[2].text, "Keep the chat here\n");
      assert.equal(local.history[3].text, "Read only");
      await writeFile(hold, "");
      await input.fill("Complete this after I leave");
      await click(page, "[data-submit]");
      await select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor();
      await click(page, "[data-disconnect]");
      await click(page, "[data-leave]");
      await select(page, "h1").filter({ hasText: "Disconnected" }).waitFor();
      await select(owner, "#app:not(.sharing)").waitFor();
      assert.ok(net.routes.at(-1).signal.aborted);
      await rm(hold);
      await select(owner, ".response").nth(2).waitFor();
      const finished = createWorkspaceStore(profile).load().rows.find(({ chat }) => chat.id === selected);
      assert.equal(finished.chat.history[4].text, "Complete this after I leave");
      assert.equal(finished.chat.history[5].text, "Read only");
    });
    console.log("Projectless replies stayed local and read only. Disconnect revoked the link while an already running turn finished.");

    await rm(join(defaults, "auth.json"));
    const issued = clipboard.length;
    await openComputers(owner);
    await act("#shelf [data-remote=links]");
    await act("[data-invite]");
    await select(owner, ".link-result").filter({ hasText: "agent account" }).waitFor();
    assert.equal(clipboard.length, issued);
    await act("#chat-links [data-close]");
    await act("#new");
    await send(owner, "Check the weather");
    assert.doesNotMatch((await calls()).at(-1).input, /no project|Keep the chat here/);
    const afterSignOut = (await calls()).length;
    await net.phone(owner.context().browser(), await invite(), async (page) => {
      const long = "Review the packing list with these notes.\n" + "More detail from the route.\n".repeat(24) +
        "Last instruction beyond the original preview <b>keep this</b>";
      await select(page, "textarea").fill(long);
      await click(page, "[data-submit]");
      await act("#review-linked");
      await select(owner, "#linked-approval h2").filter({ hasText: "Allow this request?" }).waitFor();
      const preview = select(owner, "#linked-approval pre");
      assert.equal(await preview.textContent(), long);
      assert.equal(await preview.locator("b").count(), 0);
      assert.ok(await preview.evaluate((node) => node.scrollHeight > node.clientHeight));
      await preview.focus();
      await preview.press("End");
      await owner.waitForFunction(() => document.querySelector("#linked-approval pre").scrollTop > 0);
      await act("#linked-approval [data-decline]");
      await status(page, "Declined");
      assert.equal(await select(page, "textarea").inputValue(), long);
      assert.equal((await calls()).length, afterSignOut);
      await select(page, "textarea").fill("Check the forecast for the coastal walk");
      await click(page, "[data-submit]");
      await act("#review-linked");
      await select(owner, "#linked-approval .check-login").filter({ hasText: "sign-in" }).waitFor();
      assert.equal(permissions.at(-1).info.editable, false);
      await status(page, "Waiting for approval");
      await writeFile(join(defaults, "auth.json"), "new fixture");
      await act("#linked-approval [data-allow]");
      await status(page, /Sharing ended|Connection lost/);
      assert.equal((await calls()).length, afterSignOut);
      assert.ok(net.routes.at(-1).signal.aborted);
    });
    console.log("With no verifiable sign-in, the full linked prompt, Decline and a profile change before launch passed. No live accounts, devices or Tailscale routes.");

    await rm(join(defaults, "auth.json"));
    for (const exit of ["withdraw", "stop sharing", "revoke sender"]) {
      await net.phone(owner.context().browser(), await invite(), async (page) => {
        const before = (await calls()).length;
        await select(page, "textarea").fill("Never launch: " + exit);
        await click(page, "[data-submit]");
        await act("#review-linked");
        await select(owner, "#linked-approval .check-login").filter({ hasText: "sign-in" }).waitFor();
        const pending = permissions.at(-1).signal;
        const focus = (value) => owner.evaluate((value) => {
          document.hasFocus = () => value;
          if (value) window.dispatchEvent(new Event("focus"));
        }, value);
        const top = (state) => select(owner, `nav .now .row[data-top=${state}]`);
        if (exit === "withdraw") {
          await focus(false);
          await click(page, "[data-disconnect]");
          await click(page, "[data-leave]");
        } else if (exit === "stop sharing") {
          await act("#linked-approval [data-end]");
          await status(page, /Sharing ended|Connection lost/);
        } else {
          await act("#linked-approval [data-revoke]");
          await act(".change-access [type=submit]");
          await status(page, /Sharing ended|Connection lost|Access/);
        }
        await select(owner, "#linked-approval").waitFor({ state: "detached" });
        assert.equal(pending.aborted, true, exit);
        assert.equal((await calls()).length, before, exit);
        // Nobody here saw a sender withdraw behind another app.
        if (exit === "withdraw") await top("attention").filter({ hasText: "Stopped" }).waitFor({ state: "attached" });
        await focus(true);
        await top("open").waitFor({ state: "attached" });
        assert.equal(await top("attention").count(), 0, exit);
      });
      await select(owner, "#app:not(.sharing)").waitFor();
    }
    console.log("With no verifiable sign-in, withdrawing, stopping sharing or revoking the sender during approval prevented the launch.");
    await net.phone(owner.context().browser(), await invite(), async (page) => {
      const before = (await calls()).length;
      await writeFile(hold, "");
      await select(page, "textarea").fill("Make a packing checklist");
      await click(page, "[data-submit]");
      await act("#review-linked");
      await act("#linked-approval [data-allow]");
      await select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor();
      const input = select(owner, composer);
      await input.fill("Private follow-up on the host");
      await input.press("Enter");
      await input.fill(draft);
      await status(page, "Waiting for a reply");
      assert.equal(net.routes.at(-1).signal.aborted, false);
      await rm(hold);
      await status(page, /Sharing ended|Connection lost/);
      await select(owner, ".response").nth(2).waitFor();
      assert.ok(net.routes.at(-1).signal.aborted);
      assert.equal((await calls()).length, before + 2);
      assert.doesNotMatch(await select(page, "body").innerText(), /Private follow-up|Private draft/);
      assert.equal(await input.inputValue(), draft);
      const { rows, selected } = createWorkspaceStore(profile).load();
      assert.equal(rows.find(({ chat }) => chat.id === selected).chat.history.at(-2).text, "Private follow-up on the host");
    });
    await writeFile(join(defaults, "auth.json"), "fixture");
    console.log("With no verifiable sign-in, an approved phone turn ran, then sharing ended and the queued local turn finished privately.");

    for (const failure of ["follow-up", "replacement", "completion"]) {
      const replace = failure === "replacement";
      await act("#new");
      await send(owner, replace ? "Plan a break" : "Plan a return route");
      const before = (await calls()).length;
      const local = replace ? "Stop and take another route" : "Add a stop on the way";
      await net.phone(owner.context().browser(), await invite(), async (page) => {
        await writeFile(hold, "");
        await select(page, "textarea").fill("Check this from my phone");
        await click(page, "[data-submit]");
        await select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor();
        const input = select(owner, composer);
        await input.fill(local);
        if (replace) await act("[data-action=replace]");
        else {
          await input.press("Enter");
          await input.fill(draft);
          await owner.waitForFunction((draft) => {
            const saved = JSON.parse(sessionStorage.getItem("syl:workspace"));
            return saved.rows.find(({ chat }) => chat.id === saved.selected).draft === draft;
          }, draft);
        }
        // Refuse the completion once, or all writes after a successful completion.
        await owner.evaluate((failure) => {
          const save = window.sylWorkspace.save;
          let completed = false;
          window.sylWorkspace.save = (state) => {
            const row = state.rows.find(({ chat }) => chat.id === state.selected);
            if (completed || (!row.inFlight && failure === "completion")) {
              // The desktop revokes access when a workspace write fails.
              void window.sylHost.stop();
              if (!completed) window.sylWorkspace.save = save;
              return { error: "Storage full" };
            }
            completed = !row.inFlight;
            return save(state);
          };
        }, failure);
        if (replace) await act("#message-dialog [data-confirm]");
        else await rm(hold);
        await select(owner, "#saving").filter({ hasText: "Storage full" }).waitFor();
        if (replace) await rm(hold);
        await status(page, /Sharing ended|Connection lost/);
        assert.ok(net.routes.at(-1).signal.aborted);
        if (replace) assert.equal(await input.inputValue(), local);
        else assert.equal(await select(owner, "[data-action=queue-toggle]").textContent(), "Resume");
        assert.doesNotMatch(await select(page, "body").innerText(), /Private draft|Stop and take|Add a stop/);
      });
      await restart();
      assert.equal((await calls()).length, before + 1);
      const answers = failure === "follow-up" ? 2 : 1;
      assert.equal(await select(owner, ".response").count(), answers);
      assert.equal(await select(owner, composer).inputValue(), replace ? "" : draft);
      assert.deepEqual(await select(owner, ".queue-edit .clip").allTextContents(), [local],
        "a failed handoff lost the local " + failure);
      await act('[aria-label="Resume queue"]');
      await select(owner, ".response").nth(answers).waitFor();
      const requests = await calls();
      assert.equal(requests.length, before + 2);
      assert.equal(JSON.parse(requests.at(-1).input.split("\n")[1]).at(-1).text, local);
      assert.equal(await select(owner, ".queue-edit").count(), 0);
    }
    console.log("Storage refusal at completion or the next launch revoked sharing and preserved the draft, queue and confirmed replacement. Each resumed exactly once.");
  });
} finally {
  process.env = env;
  await rm(dir, { recursive: true, force: true });
}
