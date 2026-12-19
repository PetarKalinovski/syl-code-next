import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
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

// Drive just the Pi renewal. Playwright uses its own Node timers while waiting for the UI.
async function takeWithClock(take) {
  const timers = mock.method(globalThis, "setTimeout");
  try { await take(); }
  finally { timers.mock.restore(); }
  const renewal = timers.mock.calls.find(({ arguments: [, delay] }) => delay === 60_000);
  assert.ok(renewal);
  clearTimeout(renewal.result);
  return (elapsed) => {
    const next = Date.now() + elapsed;
    const clock = mock.method(Date, "now", () => next);
    try { renewal.arguments[0](); }
    finally { clock.mock.restore(); }
  };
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
      fixture.onHold = (holder) => { fixture.deny = holder === "petar"; };
      await button("take").click();
      await view();
      await check("pi-denied");
      assert.match(await screen.locator("[data-hint]").innerText(), /couldn’t confirm control/);
      assert.deepEqual(fixture.holders, ["petar", "syl"]);
      fixture.onHold = undefined;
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
      async function leaveCanvas(action) {
        const start = fixture.inputs.length;
        await canvas.click();
        await page.keyboard.down("ControlLeft");
        // Ctrl-click opens a context menu on macOS. Move focus before releasing Ctrl.
        await button(action).focus();
        await page.keyboard.up("ControlLeft");
        await button(action).click();
        await canvas.click();
        await page.keyboard.press("v");
        assert.equal(await mode.innerText(), "In control");
        assert.equal(fixture.field, fixture.local);
        assert.equal(fixture.reads, 1);
        assert.equal(fixture.provided, 1);
        assert.deepEqual(fixture.inputs.slice(start).filter(([key]) => key !== "pointer"),
          [[0xffe3, 1], [0xffe3, 0], [0x76, 1], [0x76, 0]]);
      }
      await leaveCanvas("size");
      assert.equal((await canvas.boundingBox()).width, 1024);
      await button("size").click();
      fixture.socket.copy("From Pi ✓");
      await screen.getByText(/Pi text ready/).waitFor();
      assert.deepEqual(fixture.writes, []);
      const write = fixture.clipboard.writeText;
      const denied = Promise.withResolvers();
      fixture.clipboard.writeText = () => denied.promise;
      await leaveCanvas("copy");
      assert.equal(await screen.locator("[data-hint]").innerText(), "Copying from Pi…");
      assert.ok(await button("copy").isDisabled());
      assert.ok(await button("paste").isDisabled());
      denied.reject(new Error("denied"));
      await screen.getByText(/clipboard permissions/).waitFor();
      assert.deepEqual(fixture.writes, []);
      const done = Promise.withResolvers();
      fixture.clipboard.writeText = async (text) => { await done.promise; write(text); };
      await button("copy").click();
      fixture.socket.copy("New selection");
      assert.equal(await screen.locator("[data-hint]").innerText(), "Copying from Pi…");
      assert.ok(await button("copy").isDisabled());
      done.resolve();
      await screen.getByText(/Pi text ready/).waitFor();
      assert.ok(await button("copy").isEnabled());
      assert.deepEqual(fixture.writes, ["From Pi ✓"]);
      fixture.clipboard.writeText = write;
      await button("copy").click();
      await screen.getByText(/Copied text from Pi/).waitFor();
      assert.deepEqual(fixture.writes, ["From Pi ✓", "New selection"]);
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
      assert.deepEqual(fixture.holders, ["petar", "syl", "petar", "syl", "petar", "syl"]);
      fixture.deferRequest = true;
      fixture.local = "Cancelled offer";
      const socket = fixture.socket;
      await page.clock.install();
      let advance = await takeWithClock(take);
      for (const end of ["hidden", "expired", "renewal denied"]) {
        await button("paste").click();
        await screen.getByText(/press Ctrl\+V once/).waitFor();
        const start = fixture.inputs.length, holds = fixture.holders.length;
        let released;
        fixture.onHold = (holder) => {
          fixture.deny = end === "renewal denied" && holder === "petar";
          if (holder === "syl") released = fixture.inputs.slice(start);
        };
        await page.keyboard.down("ShiftLeft");
        const { x, y } = await canvas.boundingBox();
        await page.mouse.move(x + 30, y + 30);
        await page.mouse.down();
        await page.mouse.move(x + 80, y + 60);
        await page.clock.fastForward(50); // Flush noVNC's throttled drag.
        if (end === "hidden") {
          await page.evaluate(() => {
            Object.defineProperty(document, "hidden", { configurable: true, value: true });
            document.dispatchEvent(new Event("visibilitychange"));
            delete document.hidden;
          });
        } else {
          // Wake the main process after the lease, or deny its on-time renewal.
          advance(end === "expired" ? 120_001 : 60_000);
        }
        await view();
        fixture.onHold = undefined;
        assert.deepEqual(fixture.holders.slice(holds), end === "renewal denied" ? ["petar", "syl"] : ["syl"]);
        assert.equal(socket.readyState, 1);
        if (end !== "hidden") assert.match(await screen.locator("[data-hint]").innerText(), /Control ended/);
        const keys = released.filter(([key]) => key !== "pointer");
        const pointer = released.filter(([key]) => key === "pointer");
        const drag = pointer.findLast(([, mask]) => mask === 1);
        assert.ok(drag);
        assert.deepEqual({ keys, last: pointer.at(-1) }, {
          keys: [[0xffe1, 1], [0xffe1, 0]], last: ["pointer", 0, ...drag.slice(2)],
        }, end + ": release Shift and the drag before resuming Syl");
        await page.mouse.up();
        await page.keyboard.up("ShiftLeft");
        await screen.locator("[data-viewer]").click();
        await canvas.focus();
        await page.keyboard.press("A");
        advance = await takeWithClock(take);
        assert.deepEqual(fixture.inputs.slice(start), released);
        assert.ok(await button("copy").isDisabled());
        // TigerVNC may request a previous offer after a fresh takeover.
        socket.requestText();
        socket.copy("New session");
        await screen.getByText(/Pi text ready/).waitFor();
        assert.equal(fixture.provided, 1);
        assert.deepEqual(fixture.writes, ["From Pi ✓", "New selection"]);
      }
      socket.close();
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
      await canvas.click();
      await page.keyboard.press("Escape");
      await screen.waitFor({ state: "detached" });
      const overlay = await page.locator("#noVNC_mouse_capture_elem").isVisible();
      const box = await draft.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      assert.deepEqual({ overlay, focused: await draft.evaluate((el) => document.activeElement === el) },
        { overlay: false, focused: true }, "Escape after a Pi click must let the first click focus the draft");
      await capture("pi-closed");
      assert.equal(await draft.inputValue(), "Keep these local notes");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /sample|Stale text|From Pi|Hello/);
      assert.deepEqual(fixture.holders.slice(-4), ["petar", "syl", "petar", "syl"]);
      assert.ok(fixture.sockets.every((s) => s.readyState === 3));
      console.log(width, "password, Pi screen, takeover, one UTF-8 paste across toolbar focus, copy, held input release on hide, expiry and denied renewal, reconnect, fallback and first click after Escape passed.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
