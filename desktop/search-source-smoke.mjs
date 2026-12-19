import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { browser, errors, phone, snap } from "../phone/touch.mjs";
import { decodeHandoff } from "../src/handoff.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

const label = "Production workstation 59 · Shared studio in the south wing";
const chat = { id: "same", title: "Notes" };
const machines = [{ id: "desk", label, chats: [chat] }, { id: "pi", label: "Pi", chats: [chat] }];
const messages = [{ role: "user", text: "Keep the original colors." }];
const hostname = "gateway.test-tail.ts.net";

function reply(url) {
  if (url.pathname === "/syl-phone/api/machines") return { machines };
  assert.equal(url.pathname, "/syl-phone/api/chat");
  assert.equal(url.searchParams.get("machine"), "desk");
  assert.equal(url.searchParams.get("chat"), chat.id);
  return { messages };
}

async function review(page, capture) {
  const route = page.locator(".copy-route span");
  const from = await route.innerText();
  await capture();
  assert.ok(await page.locator(".handoff, .copy-route, .copy-route span, .copy-actions").evaluateAll(
    (items) => items.every((item) => item.scrollWidth <= item.clientWidth + 1)), "overflow in copy review");
  assert.ok(await page.locator(".copy-route strong").evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length === 1;
  }), "short destination should fit on one line");
  assert.equal(await page.locator("#copy-title").innerText(), chat.title);
  return from;
}

for (const width of [390, 1170]) test(width + "px desktop verifies the saved source before copying", async () => {
  const profile = await mkdtemp(join(tmpdir(), "syl-source-"));
  try {
    await headlessDesktop({
      profile, width,
      setup(bridge) {
        attachRemotes({ ...bridge, profile, hostname, request: async (uri) => Response.json(reply(new URL(uri))) });
      },
    }, async ({ page, capture, snapshot }) => {
      await page.keyboard.press("Control+k");
      await page.locator("#search").fill(label);
      await page.locator("[data-action=search-saved]").click();
      const rows = page.locator("#saved-search .remote-list button");
      await rows.first().waitFor();
      assert.equal(await rows.count(), 1);
      assert.ok(!(await rows.innerText()).includes(label));
      await rows.click();
      await page.locator("#saved-search [data-copy]:enabled").waitFor();
      const place = await page.locator("#saved-search [data-place]").innerText();
      await capture("saved-source");
      await page.locator("#saved-search [data-copy]").click();
      const from = await review(page, () => capture("copy-source"));
      await page.locator(".handoff [data-confirm]").click();
      await page.locator("#saved-search").waitFor({ state: "detached" });
      const { rows: saved, selected } = await snapshot();
      const copy = saved.find((r) => r.chat.id === selected).chat;
      assert.equal(copy.machineId, "local");
      assert.deepEqual(copy.history, messages);
      assert.ok(!JSON.stringify(copy).includes(label));
      assert.ok([place, from].every((text) => text.includes("desk") && text.includes(label)),
        JSON.stringify({ place, from }));
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("320px phone identifies the saved source without exporting it", async (t) => {
  const page = await phone(320, 640);
  t.after(() => page.close());
  const uri = "https://" + hostname + ":8894/syl-phone/phone-workspace.html";
  await page.route("**/*", (route) => route.request().url() === uri
    ? route.fulfill({ path: "dist/phone-workspace.html" })
    : route.fulfill({ json: reply(new URL(route.request().url())) }));
  await page.goto(uri);
  await page.locator("#inbox input").fill(label);
  await page.locator("#results .chat").tap();
  await page.locator("#download").tap();
  const from = await review(page, () => snap(page, "saved-copy-source"));
  const ready = page.waitForEvent("download");
  await page.locator(".handoff [data-confirm]").tap();
  const copy = decodeHandoff(await readFile(await (await ready).path()));
  assert.deepEqual(copy, { version: 1, title: chat.title, messages });
  assert.ok(from.includes("desk") && from.includes(label), from);
});

after(async () => {
  await browser.close();
  assert.deepEqual(errors, []);
});
