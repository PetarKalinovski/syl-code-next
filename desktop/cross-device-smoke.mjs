import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mount } from "../phone/workspace-fixture.mjs";
import { browser, errors, noOverflow, phone, snap } from "../phone/touch.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { installEditFixture } from "./edit-fixture.mjs";
import { headlessDesktop } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

// Run node phone/build.mjs first so both clients use this checkout.
const profile = await realpath(await mkdtemp(join(tmpdir(), "syl-cross-device-")));
const environment = process.env;
try {
  const bin = await installEditFixture(profile);
  process.env = { HOME: profile, TMPDIR: profile, PATH: bin };
  for (const key of ["PLAYWRIGHT_BROWSERS_PATH", "SYL_SCREENSHOTS"])
    if (environment[key]) process.env[key] = environment[key];

  const account = join(profile, "personal-cli");
  await mkdir(account);
  await writeFile(join(account, "auth.json"), "synthetic personal fixture");
  await writeFile(join(profile, "agent-accounts.json"), JSON.stringify({ Codex: { Personal: account } }));
  const fixture = remoteFixture();
  const { fedora, commands } = fixture;
  const { thread, messages } = fedora.histories.get("chat-1");
  const folder = "/worktrees/shoreline";
  thread.worktreePath = folder;
  const mobile = await phone(390, 812);
  await headlessDesktop({
    profile, width: 1170,
    setup(bridge) {
      attachRemotes({ ...bridge, ...fixture, profile });
      attachAgents({ ...bridge, accounts: agentAccounts(profile), approve: () => false });
    },
  }, async ({ page, snapshot, capture }) => {
    const remote = page.locator("#remote-feed");
    const localName = (await page.locator("header .host").innerText()).trim();
    const field = page.locator("#remote-chat textarea");
    const row = page.locator('nav [data-machine="fedora-1"][data-remote=open][data-chat="chat-1"]');
    const reader = mobile.locator("#reader article");
    const tap = (name) => mobile.getByRole("button", { name, exact: true }).tap();
    const desktopReply = "How far is the coastal path?";
    const followUp = "Where can we stop for lunch?";
    const answer = "The lighthouse is halfway along the path.";

    await openComputers(page);
    await page.locator('#shelf [data-machine="fedora-1"][data-remote=connect]').click();
    await row.click();
    await remote.getByText(/Fedora has the latest route/).waitFor();
    const project = page.locator("#remote-chat .project-link");
    assert.equal(await project.innerText(), "Field notes");
    assert.equal(await project.getAttribute("title"), folder);
    await field.fill(desktopReply);
    await field.press("Enter");
    await remote.getByText(desktopReply).waitFor();
    fedora.append(thread.id, "assistant", "The path is six kilometres long.");

    await mount(mobile, { fixture });
    await tap("Live chats");
    await tap("Connect to Fedora");
    await mobile.locator("#live-rows .chat").filter({ hasText: thread.title }).tap();
    await reader.getByText(desktopReply).waitFor();
    await reader.getByText("The path is six kilometres long.").waitFor();
    await mobile.locator("#identity").tap();
    assert.equal(await mobile.locator("#info-project").innerText(), "Field notes");
    assert.ok((await mobile.locator("#route-info").innerText()).includes(folder));
    await tap("Close chat details");
    await mobile.waitForFunction(() => !history.state.action);

    const intercept = fedora.intercept;
    fedora.intercept = ({ payload, socket }) => {
      assert.equal(payload.type, "message.dispatch");
      socket.drop();
      return true;
    };
    const draft = mobile.locator("#compose textarea");
    await draft.fill(followUp);
    await tap("Send to Fedora");
    await mobile.getByText(/Delivery unconfirmed/).waitFor();
    fedora.intercept = intercept;
    await tap("Reconnect");
    const retry = mobile.getByRole("button", { name: "Retry on Fedora" });
    await retry.waitFor();
    assert.equal(await draft.inputValue(), followUp);
    assert.equal(commands.length, 2, "Reconnect dispatched a message");
    assert.ok(!messages.some((m) => m.text === followUp));
    await snap(mobile, "cross-device-retry");
    await retry.tap();
    await remote.getByText(followUp).waitFor();
    assert.deepEqual(commands[2], commands[1]);
    assert.equal(messages.filter((m) => m.text === followUp).length, 1);
    fedora.append(thread.id, "assistant", answer);
    await reader.getByText(answer).waitFor();
    await remote.getByText(answer).waitFor();
    await noOverflow(mobile);
    await snap(mobile, "cross-device-fedora");
    await field.fill("Private Fedora draft");
    await page.locator("#remote-chat [data-remote=copy]").click();
    await page.getByRole("button", { name: "Last 2" }).click();
    assert.equal(await page.locator(".copy-route span").innerText(), fedora.label + " · " + fedora.id);
    assert.equal(await page.locator(".copy-route strong").innerText(), localName);
    const selected = [{ role: "user", text: followUp }, { role: "assistant", text: answer }];
    assert.deepEqual(await page.locator(".copy-history span").allTextContents(), [followUp, answer]);
    await capture("cross-device-review");
    await page.locator(".handoff [data-confirm]").click();
    await page.locator("#feed").getByText(answer).waitFor();
    const copy = (await snapshot()).rows.find((r) => !r.chat.unsent).chat;
    assert.equal(copy.machineId, "local");
    assert.equal(copy.project, null);
    assert.equal(copy.agent?.profile, undefined);
    assert.deepEqual(copy.history, selected);
    assert.ok(!JSON.stringify(copy).includes(fedora.id), "Source machine ID leaked into the local copy");
    const calls = join(bin, "calls");
    await assert.rejects(readFile(calls), { code: "ENOENT" });
    await page.locator("[data-action=models]").click();
    await page.locator("[data-action=agent-settings]").click();
    await page.locator("#agent-settings [name=account]").selectOption("Personal");
    await page.locator("#agent-settings .apply").click();
    const localReply = "Write a packing list here.";
    const local = page.locator("#compose textarea");
    await local.fill(localReply);
    await local.press("Enter");
    await page.locator("#feed .response").getByText("Read only", { exact: true }).waitFor();
    const call = JSON.parse(await readFile(calls, "utf8"));
    assert.equal(dirname(call.cwd), await realpath(tmpdir()));
    assert.equal(call.edit, false);
    assert.equal(call.account, account);
    assert.deepEqual(JSON.parse(call.input.split("\n").at(-1)), [...selected, { role: "user", text: localReply }]);
    await capture("cross-device-local");
    const saved = await snapshot();
    assert.equal(saved.rows.find(({ chat }) => chat.id === copy.id).chat.agent.account, "Personal");
    const last = "Check the tides on Fedora.";
    await draft.fill(last);
    await tap("Send to Fedora");
    await reader.getByText(last).waitFor();
    await row.click();
    await remote.getByText(last).waitFor();
    assert.equal(await field.inputValue(), "Private Fedora draft");
    assert.ok(!messages.some((m) => m.text === localReply));
    assert.deepEqual(await snapshot(), saved);
    assert.deepEqual(JSON.parse(await readFile(calls, "utf8")), call);
    assert.equal(await project.getAttribute("title"), folder);
    assert.equal(thread.projectId, "work");
    assert.equal(thread.worktreePath, folder);
    assert.deepEqual(commands.map(({ machine, payload }) => [machine, payload.type, payload.threadId, payload.text]),
      [desktopReply, followUp, followUp, last].map((text) => [fedora.id, "message.dispatch", "chat-1", text]));
    await capture("cross-device-original");
  });
  assert.deepEqual([...errors, ...fixture.errors], []);
  console.log("Fedora kept the desktop and phone replies. Reconnect waited for retry. Only the reviewed pair reached the separate local Personal account.");
} finally {
  process.env = environment;
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
