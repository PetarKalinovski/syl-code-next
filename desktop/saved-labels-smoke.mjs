import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { browser, errors, noOverflow, phone, snap } from "../phone/touch.mjs";
import { savedCatalog } from "../src/catalog.mjs";
import { decodeHandoff } from "../src/handoff.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

const parent = "Private project ".repeat(32).trimEnd() + "!";
const work = { title: "Work chat", project: "Gallery", work: true, parent: "main" };
const shared = "Campaign planning for the next exhibition ".repeat(3);
const chats = [
  { ...work, id: "work-a12345" }, { ...work, id: "work-b67890" },
  { ...work, id: "solo", title: "Only child", project: "Studio" },
  { id: "main", title: parent },
  { id: "chat-c33333", title: "Notes" }, { id: "chat-d44444", title: "Notes" },
  { ...work, id: "work-e55555", parent: "first" }, { ...work, id: "work-f66666", parent: "second" },
  { id: "first", title: shared + "one" }, { id: "second", title: shared + "two" },
  { id: "chat-g77777", title: "Notes", project: shared + "one" },
  { id: "chat-h88888", title: "Notes", project: shared + "two" },
];
const machines = [{ id: "fedora-1", label: "Fedora", connected: false, chats }];
const messages = [{ role: "user", text: "Try another shade." }];

// Text content includes IDs hidden by desktop ellipsis and phone line clamping.
async function visibleIds(labels, ids) {
  await labels.nth(1).waitFor();
  assert.equal(await labels.count(), ids.length);
  return labels.evaluateAll((nodes, ids) => ids.map((id, i) => {
    const label = nodes[i];
    const start = label.textContent.indexOf(id);
    if (start < 0) return false;
    const range = document.createRange();
    range.setStart(label.firstChild, start);
    range.setEnd(label.firstChild, start + id.length);
    const text = range.getBoundingClientRect();
    const box = label.getBoundingClientRect();
    return text.width > 0 && text.height > 0 &&
      text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom &&
      document.elementFromPoint(text.x + text.width / 2, text.y + text.height / 2) === label;
  }), ids);
}

async function clippedIds(input, labels, capture) {
  const clipped = [];
  for (const [name, query, ids] of [
    ["siblings", "Gallery private", ["a12345", "b67890"]],
    ["parents", "Gallery campaign", ["e55555", "f66666"]],
    ["projects", "Notes campaign", ["g77777", "h88888"]],
  ]) {
    await input.fill(query);
    const visible = await visibleIds(labels, ids);
    await capture(name);
    clipped.push(...ids.filter((_, i) => !visible[i]));
  }
  return clipped;
}

async function desktop(width) {
  const profile = await mkdtemp(join(tmpdir(), "syl-labels-"));
  try {
    await headlessDesktop({
      profile, width,
      setup(bridge) {
        attachRemotes({ ...bridge, profile, hostname: "gateway.test-tail.ts.net",
          request: async () => Response.json({ machines }) });
        let denied = false;
        bridge.ipcMain.handle("syl:fedora", (_, action) => {
          if (action === "list") return { value: { ...savedCatalog(chats), fullLabel: "Big Sur Production Host" } };
          assert.equal(action, "read");
          if (denied) return { value: messages };
          denied = true;
          return { denied: true, error: "Access denied" };
        });
      },
    }, async ({ page, capture }) => {
      await page.locator("header .host").click();
      const check = (selector, prefix) => clippedIds(page.locator(selector + " input"),
        page.locator(selector + " .remote-list span.clip"), (name) => capture(prefix + "-" + name));
      const picker = await check("#computers", "fedora");
      const field = page.locator("#computers input");
      await field.fill("production");
      assert.equal(await page.locator("#computers .remote-list button").count(), chats.length);
      const row = page.locator("#computers .remote-list button").first();
      await row.click();
      await page.locator("#remote-error").getByText("Access denied").waitFor();
      assert.equal(await row.count(), 0);
      await page.locator("#computers [data-refresh]").click();
      await row.click();
      await page.locator("#computers [data-copy]").click();
      assert.match(await page.locator(".copy-route span").innerText(), /Fedora.*Big Sur Production Host/);
      await page.locator(".handoff [data-cancel]").click();
      await page.locator("#computers [data-home]").click();
      await field.clear();
      await page.locator("#computers [data-search-saved]").click();
      const search = await check("#saved-search", "saved");
      assert.deepEqual({ picker, search }, { picker: [], search: [] });
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
for (const width of [390, 1170])
  test(width + "px desktop shows each repeated title’s ID in the Fedora picker and saved search", () => desktop(width));

async function inbox(t, chatId) {
  const page = await phone(320, 640);
  t.after(() => page.close());
  const uri = "https://gateway.test-tail.ts.net:8894/syl-phone/phone-workspace.html";
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.href === uri) return route.fulfill({ path: "dist/phone-workspace.html" });
    if (url.pathname === "/syl-phone/api/machines") return route.fulfill({ json: { machines } });
    if (url.pathname === "/syl-phone/api/chat" && url.searchParams.get("machine") === "fedora-1" &&
        url.searchParams.get("chat") === chatId) return route.fulfill({ json: { messages } });
    return route.abort();
  });
  await page.goto(uri);
  return page;
}

test("320px phone shows each repeated title’s ID above the two-line clamp", async (t) => {
  const page = await inbox(t);
  const clipped = await clippedIds(page.locator(".search input"), page.locator("#results .chat strong"), async (name) => {
    await snap(page, "saved-" + name);
    await noOverflow(page);
  });
  assert.deepEqual(clipped, []);
});

for (const [id, ...markers] of [["solo", parent], ["chat-c33333", "c33333"], ["work-a12345", parent, "a12345"]]) {
  test("320px phone keeps " + id + " display metadata out of preview and download", async (t) => {
    const page = await inbox(t, id);
    const index = chats.findIndex((chat) => chat.id === id);
    const { title } = chats[index];
    await page.locator("#results .chat").nth(index).tap();
    const heading = await page.locator("#reader article h1").textContent();
    for (const text of [title, ...markers]) assert.ok(heading.includes(text));
    await page.locator("#download").tap();
    const confirm = page.locator(".handoff [data-confirm]");
    const preview = await page.locator("#copy-title").textContent();
    assert.deepEqual({ enabled: await confirm.isEnabled(), title: preview }, { enabled: true, title });
    const ready = page.waitForEvent("download");
    await confirm.tap();
    const file = await ready;
    const copy = decodeHandoff(await readFile(await file.path()));
    assert.deepEqual(copy, { version: 1, title, messages });
  });
}

after(async () => {
  await browser.close();
  assert.deepEqual(errors, []);
});
