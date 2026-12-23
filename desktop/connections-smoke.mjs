import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fedoraConnection } from "../src/fedora.mjs";
import { headlessDesktop } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

async function exercise(width) {
  const profile = await mkdtemp(join(tmpdir(), "syl-connections-"));
  const fixture = remoteFixture();
  const { fedora, mac, pi, calls, commands } = fixture;
  const at = Date.now();
  fedora.machine.snapshotAt = new Date(at - 2 * 3600_000).toISOString();
  fedora.machine.chats.push({ id: "chat-1", title: "Map the shoreline" });
  mac.machine.hostOpen = false;
  mac.machine.snapshotAt = at - 5 * 60_000;
  pi.machine.connected = false;
  pi.machine.snapshotAt = "2025-02-31T10:00:00Z";
  let offline = false;
  try {
    await headlessDesktop({
      profile, width,
      setup(bridge) {
        attachRemotes({
          ...bridge, ...fixture, profile,
          request(url, options) {
            if (offline) throw new Error("Gateway offline");
            return fixture.request(url, options);
          },
        });
        const saved = fedoraConnection(fixture.hostname, async (url) => {
          assert.ok(url.endsWith("/syl-phone/api/machines"));
          return Response.json({ machines: fixture.machines });
        });
        bridge.ipcMain.handle("syl:fedora", async (_, action) => {
          if (action === "list") return { value: await saved.list() };
          if (action === "read") return { value: [{ role: "user", text: "Saved shoreline notes" }] };
          throw new Error("Unexpected window");
        });
      },
    }, async ({ page, capture, snapshot, restart }) => {
      const find = (selector) => page.locator(selector);
      const manager = find("#connections");
      const sidebar = async () => {
        if (!await find("aside").isVisible()) await find("main:visible [data-action=show]").click();
      };
      const manage = async () => {
        await sidebar();
        await openComputers(page);
        await find("#shelf [data-remote=connections]").click();
        await manager.locator(".gateway small").filter({ hasText: "Gateway reachable" }).waitFor();
      };
      const close = () => manager.locator("[data-close]").click();
      const check = async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
          "#app, aside, nav, .computers-title, dialog, .host-name, .host-detail, .host, .link-input, .connection-actions",
        )].filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.id || el.className)), []);
        await capture(name);
      };
      const local = find("#compose textarea");
      await local.fill("Keep my local notes");
      assert.equal(calls.length, 0);
      await find("header .host").click();
      await find("#computers .source").filter({ hasText: "Stale" }).waitFor();
      await check("computers");
      await find("#computers [data-chat]").click();
      await find("#computers .source").filter({ hasText: /Read only.*Stale/ }).waitFor();
      await find("#computers [data-home]").click();
      await find("#computers [data-connections]").click();
      const row = manager.locator('[data-host="fedora-1"]');
      const button = row.locator("[data-connect]");
      await row.locator(".availability").filter({ hasText: "Available" }).waitFor();
      assert.match(await row.innerText(), /2h ago · Stale/);
      assert.match(await manager.innerText(), /Syl Code closed/);
      assert.match(await manager.innerText(), /Offline or asleep/);
      assert.equal(await manager.locator('[data-host="pi"] .saved-age').innerText(), "Saved list · Sync time unknown");
      assert.equal(await manager.locator("[data-connect]:disabled").count(), 2);
      await check("connections");
      await row.locator("[data-rename]").click();
      const editor = find(".change-access input");
      await editor.fill("Studio <img>");
      await editor.press("Enter");
      await row.getByText("Fedora · Studio <img>").waitFor();
      assert.equal(await page.locator("img").count(), 0);
      mac.machine.hostOpen = null;
      await manager.locator("[data-refresh]").click();
      await manager.locator('[data-host="petars-macbook-pro"] .availability').filter({ hasText: "Status unknown" }).waitFor();
      offline = true;
      await manager.locator("[data-refresh]").click();
      await manager.getByText(/Couldn’t reach/).waitFor();
      assert.equal(await manager.locator("[data-connect]:enabled").count(), 0);
      await check("gateway-offline");
      offline = false;
      await close();
      await manage();
      assert.ok(calls.length >= 3 && calls.every((c) => c.method === "GET" && c.path.endsWith("/machines")));
      assert.equal(commands.length, 0);
      assert.equal(fedora.sockets.size, 0);
      console.log(width, "gateway, stale list, invalid sync date, closed, offline, unknown, retry and rename passed without pairing.");

      await row.locator("[data-rename]").click();
      await editor.fill("Studio");
      await editor.press("Enter");
      await row.locator("select").selectOption("15");
      await button.click();
      await row.getByText(/Connected until/).waitFor();
      await check("connected");
      await close();
      await sidebar();
      await find('nav [data-machine="fedora-1"][data-remote=open][data-chat="chat-1"]').click();
      await find("#remote-feed article").waitFor();
      const field = find("#remote-chat textarea");
      const notice = find("#remote-bottom .notice");
      await field.fill("Keep this on Fedora");
      await manage();
      await button.click();
      await row.getByText("Disconnected", { exact: true }).waitFor();
      assert.equal(fedora.sockets.size, 0);
      assert.equal(await row.locator("select").inputValue(), "15");
      await close();
      if (await find("aside").isVisible() && width < 680) await page.keyboard.press("Escape");
      await notice.filter({ hasText: "You disconnected" }).waitFor();
      assert.equal(await field.inputValue(), "Keep this on Fedora");
      fedora.delayRead = () => [...fedora.sockets].find((s) => s.stream === "shell").drop();
      await notice.getByText("Reconnect").click();
      await notice.filter({ hasText: "Connection lost" }).waitFor();
      assert.doesNotMatch(await find("#remote-feed").innerText(), /Opening on/,
        "the chat still claimed to be opening after the host disconnected");
      fedora.delayRead = null;
      await notice.getByText("Reconnect").click();
      await find("#remote-feed article").waitFor();
      await notice.waitFor({ state: "hidden" });
      const shell = [...fedora.sockets].find((s) => s.stream === "shell");
      shell.drop();
      await notice.filter({ hasText: "Connection lost" }).waitFor();
      assert.match(await find("#remote-feed").innerText(), /last messages received from Fedora/);
      await check("connection-lost");
      await manage();
      await button.click();
      await row.getByText(/Connected until/).waitFor();
      assert.equal(await field.inputValue(), "Keep this on Fedora");
      const clock = Date.now;
      try {
        Date.now = () => clock() + 16 * 60_000;
        fedora.append("chat-1", "assistant", "Late message");
      } finally {
        Date.now = clock;
      }
      await row.getByText(/Connection time expired/).waitFor();
      assert.equal(fedora.sockets.size, 0);
      assert.equal(await page.getByText("Late message").count(), 0);
      await check("connection-expired");
      await close();
      assert.equal(await field.inputValue(), "Keep this on Fedora");
      assert.equal(commands.length, 0);
      assert.ok(!calls.some(({ path }) => path.endsWith("/pair")));
      assert.doesNotMatch(JSON.stringify(await snapshot()), /secret|Studio|Keep this on Fedora/);
      await sidebar();
      await find("nav [data-remote=home]").click();
      const count = calls.length;
      await restart();
      assert.equal(calls.length, count);
      assert.equal(await local.inputValue(), "Keep my local notes");
      await manage();
      await row.getByText("Fedora · Studio").waitFor();
      await manager.locator("[data-links]").click();
      await find("#chat-links").waitFor();
      await find("#chat-links [data-close]").click();
      assert.equal(page.context().pages().length, 1);
      assert.deepEqual(fixture.errors, []);
      console.log(width, "deliberate disconnect, network loss and expiry stayed distinct. Reconnect kept the Fedora draft. No sends, Pi pairing or extra windows.");
    });
    const count = calls.length;
    await headlessDesktop({
      profile, width, setup: (bridge) => attachRemotes({ ...bridge, ...fixture, profile }),
    }, async ({ page }) => {
      if (!await page.locator("aside").isVisible()) await page.locator("main:visible [data-action=show]").click();
      await openComputers(page);
      const fedoraButton = page.locator('#shelf [data-machine="fedora-1"][data-remote=connect]');
      assert.equal(await page.evaluate(() => localStorage.length), 0);
      assert.match(await fedoraButton.innerText(), /Fedora · Studio/);
      assert.equal(calls.length, count);
      await page.locator("#shelf [data-remote=connections]").click();
      const row = page.locator('#connections [data-host="fedora-1"]');
      await row.locator("[data-rename]").click();
      const editor = page.locator(".change-access input");
      await editor.fill("");
      await editor.press("Enter");
      await row.getByText("Fedora", { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.sylRemote.names()), { names: {} });
      console.log(width, "a fresh isolated desktop recovered only the local computer nickname. Clearing it restored the original name.");
    });
  } finally {
    await rm(profile, { force: true, recursive: true });
  }
}

for (const width of [1170, 390]) await exercise(width);
