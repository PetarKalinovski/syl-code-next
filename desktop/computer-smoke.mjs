import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computerFixture } from "./computer-fixture.mjs";
import { attachComputer } from "./computer-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";

// Send a fixture window as a real TightPNG framebuffer update through noVNC.
async function framebuffer(page) {
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 576;
    const screen = canvas.getContext("2d");
    screen.fillStyle = "#29435a";
    screen.fillRect(0, 0, 1024, 576);
    screen.fillStyle = "#dfe6ed";
    screen.fillRect(124, 80, 776, 416);
    screen.fillStyle = "#172536";
    screen.fillRect(124, 80, 776, 48);
    screen.fillRect(160, 236, 704, 188);
    screen.fillStyle = "#f1f5ff";
    screen.font = "18px sans-serif";
    screen.fillText("Notes   ·   Offline Pi fixture", 146, 111);
    screen.fillStyle = "#172536";
    screen.font = "26px sans-serif";
    screen.fillText("Release checklist", 160, 194);
    screen.fillStyle = "#d9e1ef";
    screen.font = "20px monospace";
    screen.fillText("Review changes and run the tests.", 182, 282);
    screen.fillRect(182, 312, 2, 26);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const png = Buffer.from(image, "base64");
  const n = png.length;
  return Buffer.concat([Buffer.from([
    0, 0, 0, 1, 0, 0, 0, 0, 4, 0, 2, 64, 255, 255, 254, 252, 160,
    128 | n & 127, 128 | (n >> 7) & 127, n >> 14,
  ]), png]);
}

for (const width of [1170, 390]) {
  const fixture = computerFixture();
  const profile = await mkdtemp(join(tmpdir(), "syl-pi-screen-"));
  try {
    await headlessDesktop({
      width, profile,
      setup(bridge) { attachComputer({ ...bridge, ...fixture }); },
    }, async ({ page, capture, snapshot }) => {
      const screen = page.locator("#computer");
      const mode = screen.locator("[data-mode]");
      const canvas = screen.locator("canvas");
      const button = (name) => screen.locator("[data-pi=" + name + "]");
      const signIn = async (value = "sample") => {
        const input = screen.getByLabel("Screen password");
        await input.fill(value);
        await input.press("Enter");
      };
      const view = () => mode.filter({ hasText: "View only" }).waitFor();
      const take = async () => {
        await button("take").click();
        await mode.filter({ hasText: "In control" }).waitFor();
      };
      const check = async (name) => {
        assert.deepEqual(await screen.evaluate((el) => [...el.querySelectorAll(
          ".computer-bar,.computer-stage,.computer-tools,[data-hint],button",
        )].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.outerHTML)), []);
        await capture(name);
      };
      const draft = page.locator("#compose textarea");
      await draft.fill("Keep these local notes");
      assert.equal(fixture.checks, 0);
      fixture.frame = await framebuffer(page);
      await page.locator('header [data-action="computer"]').click();
      await signIn("wrong");
      await screen.getByText(/Check the screen password/).waitFor();
      assert.deepEqual(fixture.holders, []);
      await button("retry").click();
      await signIn();
      await view();
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#computer canvas");
        return canvas?.getContext("2d").getImageData(0, 0, 1, 1).data[0] === 41;
      });
      await screen.locator("[data-viewer]").click();
      await page.keyboard.press("A");
      assert.deepEqual(fixture.inputs, []);
      assert.ok(await button("paste").isDisabled());
      assert.equal(fixture.reads, 0);
      fixture.socket.copy("Late reply while viewing only");
      fixture.socket.incoming([0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 76, 53, 10, 0]);
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#computer canvas");
        return !canvas || canvas.getContext("2d").getImageData(0, 0, 1, 1).data[0] === 76;
      });
      assert.equal(await mode.innerText(), "View only");
      assert.deepEqual(fixture.writes, []);
      await check("pi-view-only");
      await button("size").click();
      assert.equal((await canvas.boundingBox()).width, 1024);
      if (width === 390) {
        await screen.locator("[data-viewer]").hover();
        await page.mouse.wheel(210, 0);
        await page.waitForFunction(() => document.querySelector("#computer canvas").parentNode.scrollLeft > 0);
      }
      await check("pi-actual-size");
      await button("size").click();
      assert.ok((await canvas.boundingBox()).width <= width);
      await page.evaluate(() => document.querySelector("#computer [data-pi=take]").click());
      assert.deepEqual(fixture.holders, []);
      await take();
      assert.equal(fixture.reads, 0);
      await canvas.click();
      await button("paste").click();
      await screen.getByText(/Sent Ctrl\+V once/).waitFor();
      await check("pi-control");
      assert.equal(fixture.field, fixture.local);
      assert.equal(fixture.reads, 1);
      assert.deepEqual(fixture.inputs.filter(([key]) => key !== "pointer"),
        [[0xffe3, 1], [0x76, 1], [0x76, 0], [0xffe3, 0]]);
      assert.ok(fixture.inputs.some(([key, mask]) => key === "pointer" && mask === 1));
      fixture.socket.copy("From Pi ✓");
      await screen.getByText(/Pi text ready/).waitFor();
      assert.deepEqual(fixture.writes, []);
      await button("copy").click();
      await screen.getByText(/Copied text from Pi/).waitFor();
      assert.deepEqual(fixture.writes, ["From Pi ✓"]);
      const delayed = Promise.withResolvers();
      fixture.local = delayed.promise;
      await button("paste").click();
      await screen.getByText(/Reading this computer/).waitFor();
      await button("take").click();
      await view();
      await take();
      delayed.resolve("Stale text");
      await button("take").click();
      await view();
      assert.equal(fixture.field, "Hello · Здраво");
      assert.equal(fixture.reads, 2);
      assert.ok(await button("copy").isDisabled());
      await take();
      // A TigerVNC clipboard offer can outlive a user gesture. A delayed
      // server request on this same socket must not retrieve the old text.
      fixture.deferRequest = true;
      fixture.local = "Cancelled offer";
      await button("paste").click();
      await screen.getByText(/press Ctrl\+V once/).waitFor();
      // Hide during a drag. Both releases must arrive before Syl resumes.
      const start = fixture.inputs.length;
      let released = [];
      fixture.onHold = (holder) => {
        if (holder === "syl") released = fixture.inputs.slice(start);
      };
      await page.keyboard.down("ShiftLeft");
      const { x, y } = await canvas.boundingBox();
      await page.mouse.move(x + 30, y + 30);
      await page.mouse.down();
      await page.mouse.move(x + 80, y + 60);
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.hidden;
      });
      await view();
      await page.mouse.up();
      await page.keyboard.up("ShiftLeft");
      await screen.locator("[data-viewer]").click();
      await page.keyboard.press("A");
      await take();
      fixture.onHold = undefined;
      assert.deepEqual(released.filter(([key]) => key !== "pointer"), [[0xffe1, 1], [0xffe1, 0]]);
      const pointer = released.filter(([key]) => key === "pointer");
      assert.ok(pointer.some(([, mask]) => mask === 1));
      assert.deepEqual(pointer.at(-1), ["pointer", 0]);
      assert.deepEqual(fixture.inputs.slice(start), released);
      fixture.socket.requestText();
      fixture.socket.copy("New session");
      await screen.getByText(/Pi text ready/).waitFor();
      assert.equal(fixture.provided, 1);
      assert.deepEqual(fixture.writes, ["From Pi ✓"]);
      fixture.socket.close();
      await button("retry").waitFor();
      fixture.extended = false;
      fixture.local = "Здраво";
      await button("retry").click();
      await signIn();
      await view();
      await take();
      await canvas.click();
      await button("paste").click();
      await screen.getByText(/only supports Latin-1/).waitFor();
      assert.equal(fixture.socket.remote, undefined);
      fixture.local = "Clipboard only";
      await button("paste").click();
      await screen.getByText(/press Ctrl\+V once/).waitFor();
      await check("pi-manual-paste");
      assert.equal(fixture.socket.remote, "Clipboard only");
      assert.equal(fixture.field, "Hello · Здраво");
      await page.keyboard.press("Escape");
      await screen.waitFor({ state: "detached" });
      assert.equal(await draft.inputValue(), "Keep these local notes");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /sample|Stale text|From Pi|Hello/);
      assert.equal(fixture.holders.join(","), "petar,syl,petar,syl,petar,syl,petar,syl,petar,syl");
      assert.ok(fixture.sockets.every((s) => s.readyState === 3));
      console.log(width, "password, Pi screen, takeover, UTF-8 paste, copy, held input release, reconnect, fallback and draft passed.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
