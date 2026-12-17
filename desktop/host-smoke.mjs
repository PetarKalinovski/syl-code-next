import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    "#app, aside, header, #chat-links, .link-input, main, .link-bottom, .link-tools, .link-history",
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
  Object.assign(process.env, { PATH: bin, HOME: dir, TMPDIR: dir });
  const net = hostFixture();
  const clipboard = [];
  const permissions = [];
  let approval;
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
        if (!approval) return true;
        approval.arrived.resolve(signal);
        return approval.choice.promise;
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
    const invite = async (initial = false) => {
      const previous = clipboard.length;
      if (initial) {
        await act("header .host");
        await act("#computers [data-manage]");
      } else await act("nav [data-remote=links]");
      await act("[data-invite]");
      await select(owner, ".link-result").filter({ hasText: "Copied" }).waitFor();
      assert.equal(clipboard.length, previous + 1);
      assert.ok(parseNextLink(clipboard.at(-1)));
      await fit(owner);
      if (initial) await capture("host-invite");
      await act("#chat-links [data-close]");
      return clipboard.at(-1);
    };

    await act('nav [data-machine="pi"][data-remote=connect]');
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
    await act('[data-value="Ask to edit"]');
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
      assert.doesNotMatch(await select(phone, "body").innerText(), /Studio|Private draft|workspace.json/);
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
        await guestAct("nav [data-remote=links]");
        await page.setViewportSize({ width: 360, height: 390 });
        await fit(page);
        await select(page, "#chat-links input").fill("invalid");
        await guestAct("[data-join]");
        await select(page, "#chat-links [role=alert]").filter({ hasText: "full private link" }).waitFor();
        await page.setViewportSize({ width: 390, height: 820 });
        await select(page, "#chat-links input").fill(another);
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
        await phoneInput.fill(second);
        await click(phone, "[data-submit]");
        await status(page, "busy");
        assert.ok(await select(page, "[data-submit]").isDisabled());
        await select(owner, ".partial").filter({ hasText: "Reading the sample" }).waitFor();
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
        assert.equal(permissions.at(-1).info.shared, true);
        assert.equal(permissions.at(-1).text, second);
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
        console.log("Phone and second desktop shared the original session. Identical chat IDs, drafts, approvals and busy state stayed separate.");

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

        approval = { arrived: Promise.withResolvers(), choice: Promise.withResolvers() };
        dropBeforeSend = true;
        connected = false;
        await input.fill("Decline this edit");
        await guestAct("[data-submit]");
        await status(page, "Connection lost");
        connected = true;
        await guestAct("[data-reconnect]");
        await select(page, "[data-retry]").waitFor();
        assert.equal(permissions.length, 3);
        await guestAct("[data-retry]");
        await approval.arrived.promise;
        approval.choice.resolve(false);
        await status(page, "Declined");
        assert.equal(await input.inputValue(), "Decline this edit");
        assert.equal(permissions.length, 4);
        assert.equal((await calls()).length, 4);
        await guestAct("[data-disconnect]");
        await guestAct("[data-cancel]");
        assert.equal(await input.inputValue(), "Decline this edit");
        await guestAct("[data-disconnect]");
        await guestAct("[data-leave]");
        await select(page, composer).waitFor();
        await select(owner, ".link-action small").filter({ hasText: "1 linked" }).waitFor();
        assert.equal(await select(page, composer).inputValue(), "Guest local draft");
        console.log("A lost receipt reconciled without resending. A missed request needed an explicit retry. Denied edits never ran.");
      });

      approval = { arrived: Promise.withResolvers(), choice: Promise.withResolvers() };
      await select(phone, "textarea").fill("Never launch after revocation");
      await click(phone, "[data-submit]");
      await status(phone, "Waiting for a reply");
      const signal = await approval.arrived.promise;
      await act(".brand [data-remote=links]");
      await act("[data-stop]");
      await select(owner, ".link-result").filter({ hasText: "stopped" }).waitFor();
      assert.ok(signal.aborted);
      approval.choice.resolve(true);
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
    console.log("Stop during approval, close, reopen, link revocation and reload passed.");

    await act("#new");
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
      await click(page, "[data-disconnect]");
      await select(page, "h1").filter({ hasText: "Disconnected" }).waitFor();
      await select(owner, "#app:not(.sharing)").waitFor();
      assert.ok(net.routes.at(-1).signal.aborted);
    });
    console.log("Projectless replies stayed local and read only. Phone disconnect stopped the last link. No live accounts, devices or Tailscale routes.");
  });
} finally {
  process.env = env;
  await rm(dir, { recursive: true, force: true });
}
