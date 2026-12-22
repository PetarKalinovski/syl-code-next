import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { attachChatFiles } from "./chat-files.mjs";
import { headlessDesktop } from "./headless.mjs";
import { hostFixture } from "./host-fixture.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
import { attachTransfers } from "./transfer-ipc.mjs";

const sourceName = "studio-" + "a".repeat(48) + "-mac";
const click = (page, selector) => page.locator(selector).click();
const field = "#compose textarea";
async function send(page, text) {
  await page.locator(field).fill(text);
  await page.locator(field).press("Enter");
  await page.locator("#feed .response").filter({ hasText: "Received " + text }).waitFor();
}
async function fit(page) {
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(
    "dialog[open], .copy-history, .copy-actions, #transfer section, .copy-route, .copy-route span, .copy-project, header",
  )].filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
    .map((el) => el.id || el.className || el.nodeName)), []);
}
async function openTransfer(page) {
  await click(page, "main:visible header .host");
  await click(page, "#computers [data-transfer]");
  await page.locator("#transfer").waitFor();
}

async function exercise(width) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-copy-")));
  const project = join(dir, "No project");
  const path = join(dir, "Selected.sylchat");
  const link = hostFixture();
  let receivingLink, lose = true;
  const requests = [];
  const incoming = [];
  const remote = remoteFixture();
  async function desktop(name, exercise) {
    const profile = join(dir, name);
    await mkdir(profile);
    await headlessDesktop({
      profile, width, choose: () => project,
      setup(bridge) {
        attachRemotes({ ...bridge, ...remote, profile });
        attachChatFiles({ ...bridge, dialog: {
          showSaveDialog: () => ({ filePath: path }), showOpenDialog: () => ({ filePaths: [path] }),
        } });
        attachTransfers({
          ...bridge, sender: name === "sender" ? sourceName : "lab-fedora", tunnel: link.tunnel, copyLink: (value) => { receivingLink = value; },
          async request(url, options) {
            if (url.endsWith("/api/transfer")) {
              const payload = JSON.parse(options.body);
              assert.deepEqual(Object.keys(payload), ["sender", "copy"]);
              assert.equal(payload.sender, sourceName);
              requests.push(payload.copy);
            }
            const response = await link.forward(url, options);
            if (requests.length && lose) {
              lose = false;
              throw new Error("Lost receipt");
            }
            return response;
          },
        });
        bridge.ipcMain.handle("syl:fedora", () => ({ error: "Offline" }));
        const profileKey = (name === "sender" ? "a" : "b").repeat(64);
        bridge.ipcMain.handle("syl:accounts", (_, provider, label) =>
          label === undefined ? { accounts: [] } : { profile: profileKey });
        bridge.ipcMain.handle("syl:agent", (_, turn) => {
          assert.equal(turn.options.profile, profileKey);
          if (name === "receiver") incoming.push(turn);
          return { answer: "Received " + turn.text };
        });
      },
    }, exercise);
  }
  try {
    await mkdir(project);
    await desktop("sender", async ({ page, capture, snapshot }) => {
      await send(page, "Plan a walk");
      await send(page, "Bring the map");
      await page.locator(field).fill("Private draft");
      await openTransfer(page);
      await fit(page);
      assert.equal(link.routes.length, 0);
      await desktop("receiver", async ({ page: other, capture: incomingShot, snapshot: saved, restart }) => {
        const act = (selector) => click(other, selector);
        await act("[data-action=projects]");
        await act("[data-view=open]");
        await act("#project-picker .confirm");
        await other.locator(field).fill("Keep my local draft");
        await openTransfer(other);
        await fit(other);
        const picker = other.locator("#transfer select");
        assert.equal(await picker.inputValue(), "No project");
        await act("#transfer [data-receive]");
        await other.getByText(/Link copied for/).waitFor();
        const input = page.locator("#transfer input");
        await input.fill(receivingLink);
        await click(page, "#transfer [data-check]");
        assert.match(await page.locator(".copy-note").innerText(), /^No project\./);
        await page.keyboard.press("Escape");
        await page.locator(".handoff").waitFor({ state: "detached" });
        await act("#transfer [data-stop]");
        assert.equal(link.routes[0].signal.aborted, true);
        await picker.selectOption(project);
        await act("#transfer [data-receive]");
        await other.getByText(/Link copied for/).waitFor();
        await incomingShot("transfer-receive");
        await input.fill(receivingLink);
        const preview = async () => {
          await click(page, "#transfer [data-check]");
          await page.locator(".handoff").waitFor();
          assert.match(await page.locator(".copy-route").innerText(), /fedora.studio-tail.ts.net/);
          assert.equal(await page.locator(".copy-route span").innerText(), sourceName);
          assert.match(await page.locator(".copy-note").innerText(), /^Folder · No project\./);
          await click(page, '.copy-options [value="2"]');
          assert.equal(await page.locator('.copy-options [aria-pressed="true"]').innerText(), "Last 2");
          await fit(page);
        };
        await preview();
        await page.keyboard.press("Escape");
        await page.locator(".handoff").waitFor({ state: "detached" });
        assert.equal(requests.length, 0);
        await preview();
        await capture("transfer-preview");
        await click(page, ".handoff [data-confirm]");
        await page.getByText(/Delivery unconfirmed/).waitFor();
        await other.getByText("Review incoming text").waitFor();
        assert.equal(requests.length, 1);
        assert.equal(requests[0].messages.length, 2);
        assert.doesNotMatch(JSON.stringify(requests[0]), /Private draft|Received Plan|Trail|project|permission|provider/);
        assert.equal((await saved()).rows.filter((r) => !r.chat.unsent).length, 0);
        await click(page, ".handoff [data-confirm]");
        await page.getByText(/Copy delivered/).waitFor();
        assert.deepEqual(requests, [requests[0], requests[0]]);
        await act("#transfer [data-accept]");
        await fit(other);
        assert.equal(await other.locator(".copy-route span").innerText(), sourceName);
        assert.match(await other.locator(".copy-note").innerText(), /sender supplied/);
        assert.ok((await other.locator(".copy-note").innerText()).includes(project));
        await incomingShot("transfer-incoming");
        await act(".handoff [data-cancel]");
        await act("#transfer [data-accept]");
        await rename(project, project + "-old");
        await mkdir(project);
        await act(".handoff [data-confirm]");
        await other.locator(".copy-error").filter({ hasText: /changed/ }).waitFor();
        assert.equal(incoming.length, 0);
        await rm(project, { recursive: true });
        await rename(project + "-old", project);
        await act(".handoff [data-confirm]");
        await other.locator("#transfer").waitFor({ state: "detached" });
        assert.equal(link.routes[1].signal.aborted, true);
        assert.equal(incoming.length, 0);
        await restart();
        const rows = (await saved()).rows;
        assert.equal(rows.filter((r) => !r.chat.unsent).length, 1);
        assert.ok(rows.some((r) => r.draft === "Keep my local draft"));
        const received = rows.find((r) => !r.chat.unsent).chat;
        assert.equal(received.project, project);
        assert.equal(received.agent?.profile, undefined);
        assert.deepEqual(received.history, requests[0].messages);
        await send(other, "Add a compass");
        assert.equal(incoming.length, 1);
        assert.equal(incoming[0].machineId, "local");
        assert.equal(incoming[0].editable, "auto", "A received copy in a project replies in the default Auto mode");
        assert.equal(incoming[0].project.path, project);
        assert.deepEqual(incoming[0].history, requests[0].messages);
        console.log(width, "private loopback, stop and replace, last two messages, lost receipt, duplicate retry, receiver cancel, replaced project, reload and independent local reply passed.");
      });
      await click(page, "#transfer [data-close]");
      assert.equal(await page.locator(field).inputValue(), "Private draft");
      assert.equal((await snapshot()).rows[0].chat.history.length, 4);
      await click(page, "main header .host");
      await click(page, "#computers [data-export]");
      await click(page, '.copy-options [value="2"]');
      await click(page, ".handoff [data-confirm]");
      await page.getByText(/Saved. Open the file/).waitFor();
      assert.deepEqual(JSON.parse(await readFile(path, "utf8")), requests[0]);
      const original = await snapshot();
      await click(page, "#computers [data-import]");
      await click(page, ".handoff [data-confirm]");
      await page.locator("#computers").waitFor({ state: "detached" });
      const after = await snapshot();
      assert.equal(after.rows.length, original.rows.length + 1);
      assert.notEqual(after.selected, original.selected);
      const imported = after.rows.find((row) => row.chat.id === after.selected);
      assert.ok(!original.rows.some((row) => row.chat.id === imported.chat.id));
      assert.equal(imported.chat.project, null);
      assert.deepEqual(imported.chat.history, requests[0].messages);
      assert.equal(after.rows.find((row) => row.chat.id === original.selected).draft, "Private draft");
      if (!await page.locator("aside").isVisible()) await click(page, "main:visible [data-action=show]");
      await openComputers(page);
      await click(page, '#shelf [data-machine="fedora-1"][data-remote=connect]');
      await click(page, 'nav [data-machine="fedora-1"][data-remote=open][data-chat="chat-1"]');
      await page.locator("#remote-chat textarea").fill("Private remote draft");
      await click(page, "#remote-chat [data-remote=copy]");
      await fit(page);
      await capture("transfer-from-fedora");
      await click(page, ".handoff [data-confirm]");
      await page.locator("#feed").getByText(/Fedora has the latest route/).waitFor();
      assert.equal(remote.commands.length, 0);
      assert.doesNotMatch(JSON.stringify(await snapshot()), /Private remote draft/);
      assert.equal(page.context().pages().length, 1);
      console.log(width, "source draft and original intact, reviewed file export and import and direct copy from live Fedora with no remote command passed.");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
for (const width of [1170, 390]) await exercise(width);
