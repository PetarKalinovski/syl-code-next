import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, errors, noOverflow, phone, snap } from "../phone/touch.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";

function fixtures() {
  const same = { id: "same", title: "work chat", project: "Gallery", parent: "main", work: true };
  const machines = [
    { id: "fedora-1", label: "Fedora", connected: false, snapshotAt: 1600000000,
      chats: [same, { id: "main", title: "Color balance", project: "Gallery" }] },
    { id: "pi", label: "Pi", connected: true, chats: [same,
      { id: "main", title: "Tide charts", project: "Gallery" }] },
  ];
  for (let i = 0; i < 12; i++)
    machines[0].chats.push({ id: "item-" + i, title: "Notes " + i, project: "Sketches" });
  const reads = [];
  const access = { denied: true, hold: Promise.withResolvers() };
  let offline = true;
  async function request(input, options) {
    const url = new URL(input);
    assert.equal(options.method, "GET");
    if (url.pathname === "/syl-phone/api/machines") return Response.json({ machines });
    assert.equal(url.pathname, "/syl-phone/api/chat");
    const machine = url.searchParams.get("machine");
    const chat = url.searchParams.get("chat");
    assert.ok(machines.find((m) => m.id === machine)?.chats.some((c) => c.id === chat));
    reads.push(machine + "/" + chat);
    if (access.denied) {
      if (reads.length === 1) await access.hold.promise;
      else return new Response("", { status: 403 });
    }
    if (offline && machine === "fedora-1" && chat === "same") {
      offline = false;
      return new Response("", { status: 503 });
    }
    const text = machine === "fedora-1" && chat === "same" ? "Ultramarine tint <img onerror=alert(1)>" : "Another shade";
    return Response.json({ messages: [
      { role: "user", text }, { role: "assistant", text: "Adjust hue" },
      { role: "assistant", text: "Ultramarine", notification: true },
    ] });
  }
  return { request, reads, access };
}

async function check(page, reads, access, mobile, capture) {
  const get = (s) => page.locator(s);
  const input = get(mobile ? ".search input" : "#saved-search input");
  const button = get(mobile ? "#text-search button:first-child" : "#saved-search [data-text]");
  const rows = get(mobile ? "#results .chat" : "#saved-search .remote-list button");
  await rows.first().waitFor();
  const refresh = get(mobile ? "#refresh" : "#saved-search [data-refresh]");
  const denied = page.getByText(/isn’t authorized for Syl Connect/);
  await input.fill("Gallery");
  assert.equal(await rows.count(), 4);
  try {
    await button.click();
    await denied.waitFor({ timeout: 5000 });
    assert.equal(reads.length, 2);
    assert.equal(await rows.count(), 0);
    assert.ok(await input.isDisabled());
    assert.ok(await button.isHidden());
    await capture("search-denied");
  } finally {
    access.hold.resolve();
    console.log("Saved chat requests through batch denial:", reads.length);
  }
  await refresh.click();
  await rows.first().click();
  await denied.waitFor();
  assert.equal(reads.length, 3);
  assert.ok(await input.isDisabled());
  assert.equal(await rows.count(), 0);
  access.denied = false;
  reads.length = 0;
  await refresh.click();
  await rows.first().waitFor();
  await input.fill("Pi Gallery tide");
  assert.equal(await rows.count(), 2);
  await input.fill("Fedora color work");
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /work chat · Color balance/);
  await input.fill("ultramarine");
  assert.equal(await rows.count(), 0);
  assert.equal(reads.length, 0);
  await button.click();
  const retry = page.getByText("Retry 1 unavailable", { exact: true });
  await retry.waitFor();
  assert.equal(reads.length, 12);
  assert.equal(await rows.count(), 0);
  assert.match(await button.innerText(), /Search message text \(4\)/);
  await capture("search-retry");
  await retry.click();
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /Fedora/);
  assert.match(await rows.innerText(), /Text match/);
  assert.equal(reads.length, 13);
  assert.equal(reads.at(-1), "fedora-1/same");
  await capture("search-matches");
  await rows.click();
  const feed = get(mobile ? "#reader article" : "#saved-search .remote-history");
  await feed.getByText(/Ultramarine tint/).waitFor();
  assert.doesNotMatch(await feed.innerText(), /Another shade/);
  assert.equal(await feed.locator("img").count(), 0);
  assert.equal(reads.length, 14);
  assert.equal(reads.at(-1), "fedora-1/same");
  await get(mobile ? "#reader article" : "[data-place]").getByText(/Earlier messages may be missing.*Attachments unavailable/).waitFor();
  if (mobile) {
    await get("#identity").click();
    await get("#info-sync").getByText(/Stale/).waitFor();
    await noOverflow(page);
    await capture("search-sync");
    await page.getByRole("button", { name: "Close chat details" }).click();
    await get("#back").click();
  } else {
    assert.match(await get("#saved-search [data-place]").innerText(), /Stale/);
    await capture("search-reader");
    await page.keyboard.press("Escape");
  }
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.equal(await input.inputValue(), "ultramarine");
  assert.equal(reads.length, 14);
  return rows;
}

async function desktop(width) {
  const profile = await mkdtemp(join(tmpdir(), "syl-search-"));
  const { request, reads, access } = fixtures();
  const live = remoteFixture();
  const fullLabel = "Big Sur Production Host";
  live.fedora.machine.label = fullLabel;
  let saved = false;
  try {
    await headlessDesktop({
      width, profile,
      setup(bridge) {
        attachRemotes({ ...bridge, ...live, profile,
          request: (url, options) => saved ? request(url, options) : live.request(url, options) });
      },
    }, async ({ page, capture, snapshot }) => {
      const get = (s) => page.locator(s);
      const sidebar = async () => {
        if (!await get("aside").isVisible()) await get("main:visible [data-action=show]").click();
      };
      await get("#compose textarea").fill("Keep my private draft");
      await sidebar();
      await openComputers(page);
      await get('#shelf [data-machine="fedora-1"][data-remote=connect]').click();
      const first = get('nav [data-machine="fedora-1"][data-remote=open][data-chat="chat-1"]');
      await first.waitFor();
      const search = get("#search");
      const coverage = get("nav [role=status]");
      await search.fill("production");
      assert.equal(await first.count(), 1, "the gateway name should find the live computer");
      await search.fill("fedora latest route");
      assert.equal(await first.count(), 0);
      assert.match(await coverage.innerText(), /Open a chat to include recent text/);
      await search.fill("");
      assert.equal(await coverage.count(), 0);
      await first.click();
      const feed = get("#remote-feed");
      await feed.getByText(/Fedora has the latest route/).waitFor();
      await get("#remote-chat [data-remote=copy]").click();
      assert.match(await get(".copy-route span").innerText(), /Fedora.*Big Sur Production Host/);
      await get(".handoff [data-cancel]").click();
      await sidebar();
      await search.fill("fedora latest route");
      await first.waitFor();
      assert.match(await coverage.innerText(), /recent text from 1 chat opened here/);
      await search.fill("helicopter");
      assert.equal(await get("nav .results p").innerText(), "No chats found");
      live.fedora.append("chat-1", "assistant", "The helicopter landed.");
      await feed.getByText("The helicopter landed.").waitFor({ state: "attached" });
      assert.equal(await first.count(), 1);
      assert.equal(await search.inputValue(), "helicopter");
      const result = await first.elementHandle();
      live.fedora.append("chat-1", "assistant", "The crew arrived.");
      await feed.getByText("The crew arrived.").waitFor({ state: "attached" });
      assert.ok(await result.evaluate((row) => row.isConnected), "an unchanged result should keep its row");
      await search.fill("macbook latest route");
      assert.equal(await first.count(), 0);
      await search.fill("Gallery");
      saved = true;
      await get("[data-action=search-saved]").click();
      const rows = await check(page, reads, access, false, async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#saved-search, #saved-search section, .saved-tools, #saved-search .remote-history")]
          .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map((e) => e.className)), []);
        await capture(name);
      });
      await rows.click();
      await get("#saved-search [data-copy]").click();
      assert.equal(await get(".handoff select").inputValue(), "No project");
      await get(".handoff [data-confirm]").click();
      await get("#saved-search").waitFor({ state: "detached" });
      const after = await snapshot();
      const copy = after.rows.find((r) => r.chat.id === after.selected);
      assert.equal(copy.chat.project, null);
      assert.equal(copy.chat.machineId, "local");
      assert.equal(copy.chat.history.length, 2);
      assert.match(copy.chat.history[0].text, /Ultramarine/);
      assert.ok(after.rows.some((r) => r.draft === "Keep my private draft"));
      assert.equal(live.commands.length, 0);
      console.log(width, "live text, exact host, saved metadata first, denial, retry and a reviewed projectless copy passed.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

try {
  for (const width of [1170, 390]) await desktop(width);
  const html = await readFile("dist/phone-workspace.html", "utf8");
  for (const [width, height] of [[390, 812], [320, 640], [640, 320]]) {
    const page = await phone(width, height);
    const { request, reads, access } = fixtures();
    const uri = "https://gateway.test-tail.ts.net:8894/syl-phone/phone-workspace.html";
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (req.url() === uri) return route.fulfill({ contentType: "text/html", body: html });
      const res = await request(req.url(), { method: req.method() });
      return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
    });
    await page.goto(uri);
    await check(page, reads, access, true, async (name) => {
      await noOverflow(page);
      await snap(page, width + "-" + name);
    });
    await page.close();
    console.log(width, "phone metadata, same-ID scoped text, retry, sync details and Back passed.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
