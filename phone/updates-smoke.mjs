import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { browser, errors, noOverflow, phone, snap } from "./touch.mjs";
import { mount } from "./workspace-fixture.mjs";

const html = await readFile("dist/phone-workspace.html", "utf8");
const current = html.match(/name="syl-workspace-version" content="([^"]+)"/)[1];
const build = (version) => html.replace('content="' + current + '"', 'content="' + version + '"');

try {
  {
    const page = await phone(390, 812);
    await mount(page);
    const row = page.locator("#results .chat").first();
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    await page.exposeFunction("navigationStarted", () => started.promise);
    await page.route("**/syl-phone/phone-workspace.html", async (route) => {
      if (route.request().isNavigationRequest()) {
        started.resolve();
        await slow.promise;
      }
      await route.fulfill({ contentType: "text/html", body: build("2.10.0") });
    });
    await page.getByRole("button", { name: "Fedora", exact: true }).tap();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const reload = page.getByRole("button", { name: "Reload", exact: true });
    await reload.waitFor();
    const chat = await row.boundingBox();
    // Chromium defers Playwright callbacks while navigating. Mobile WebKit skips beforeunload.
    await page.evaluate(({ x, y }) => {
      const navigating = new Promise((resolve) =>
        window.addEventListener("beforeunload", () => requestAnimationFrame(resolve), { once: true }));
      Promise.race([navigating, window.navigationStarted()]).then(() => {
        document.elementFromPoint(x + 20, y + 20).click();
        const blocked = document.querySelector("#reader").hidden;
        document.querySelector("#workspace-reload button")?.click();
        console.log("During reload: " + (blocked ? "blocked" : "opened"));
      });
    }, chat);
    const result = page.waitForEvent("console", { predicate: (message) => message.text().startsWith("During reload:") });
    const tap = reload.tap();
    try {
      assert.equal((await result).text(), "During reload: blocked", "a slow reload must prevent opening a new draft");
    } finally {
      slow.resolve();
    }
    await tap;
    await row.tap();
    await page.locator("#compose textarea").fill("After cancellation");
    assert.equal(await page.locator('meta[name="syl-workspace-version"]').getAttribute("content"), current);
    assert.equal(await page.locator("#compose textarea").inputValue(), "After cancellation");
    await page.close();
    console.log("A delayed navigation blocked a tap on a chat. Cancel stopped the reload and allowed a new draft on the original page.");
  }
  for (const [width, height] of [[640, 320], [320, 568], [430, 900]]) {
    const page = await phone(width, height);
    const { commands } = await mount(page);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const banner = page.locator("#workspace-update");
    const reload = button("Reload");
    const row = page.locator("#results .chat").first();
    await row.waitFor();
    let deployed = "2.10.0", opened = 0, checked = 0;
    await page.route("**/syl-phone/phone-workspace.html*", (route) => {
      const request = route.request();
      assert.equal(new URL(request.url()).search, "");
      if (request.isNavigationRequest()) opened++;
      else {
        checked++;
        assert.equal(request.headers().range, "bytes=0-1023");
        assert.ok(!request.headers().referer && !request.headers().authorization && !request.headers().cookie);
        if (!deployed) return route.abort();
      }
      return route.fulfill({ contentType: "text/html", body: build(deployed) });
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await banner.getByText("Syl 2.10.0 is ready").waitFor();
    assert.equal(opened, 0);
    await noOverflow(page);
    await snap(page, width + "-update");
    await button("Later").tap();
    await banner.waitFor({ state: "hidden" });
    await button("Refresh chats").tap();
    await reload.waitFor();
    await button("Fedora").tap();
    await row.tap();
    assert.ok(await banner.isHidden());
    await page.locator("#compose textarea").fill("Keep this draft");
    await button("Back to chats").tap();
    await reload.tap();
    await banner.getByText(/Enable recovery in Drafts/).waitFor();
    await snap(page, width + "-update-draft");
    const dock = await page.locator("#dock").boundingBox();
    assert.ok(dock.y + dock.height <= height, "draft warning covers the bottom controls");
    assert.ok((await page.locator("#results").boundingBox()).height >= 44, "no usable chat row");
    assert.equal(opened, 0);
    await button("Drafts").tap();
    await button("Enable recovery").tap();
    await page.getByText("Recovery is on", { exact: true }).waitFor();
    await button("Go back").tap();
    await banner.waitFor();
    assert.ok(await banner.locator("small").isHidden(), "the resolved draft warning must clear on return");

    deployed = null;
    await reload.tap();
    await banner.getByText(/Reconnect and try again/).waitFor();
    deployed = "2.11.0";
    await reload.tap();
    await banner.getByText("Syl 2.11.0 is ready").waitFor();
    assert.equal(opened, 0, "a changed offer needs a second choice");
    await Promise.all([page.waitForEvent("load"), reload.tap()]);
    await row.waitFor();
    assert.equal(await page.locator('meta[name="syl-workspace-version"]').getAttribute("content"), deployed);
    assert.equal(opened, 1);
    await button("Fedora").tap();
    await row.tap();
    assert.equal(await page.locator("#compose textarea").inputValue(), "Keep this draft");
    assert.equal(commands.length, 0);
    assert.ok(checked >= 6);
    await page.close();
    console.log(width, "Later left the phone open. Reload protected the unsaved draft, recovered from an outage and reconfirmed a changed build. One reload restored the draft without sending.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
