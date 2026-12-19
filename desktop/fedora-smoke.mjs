import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { offlineEnv } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const dir = await mkdtemp(join(tmpdir(), "syl-fedora-"));
const profile = join(dir, "profile");
const errors = [];
let app;
try {
  await mkdir(profile);
  await writeFile(join(profile, "syl-connect-host"), "gateway.example.ts.net\n");
  app = await electron.launch({
    executablePath: require("electron"),
    args: ["--user-data-dir=" + profile, join(import.meta.dirname, "main.mjs")],
    env: await offlineEnv(dir),
    timeout: 15000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await app.evaluate(({ session }) => {
    const origin = "https://gateway.example.ts.net:8897";
    const api = "https://gateway.example.ts.net:8894/syl-phone/api/";
    const state = (globalThis.remoteFixture = {
      connected: true,
      signedIn: false,
      paired: 0,
      requests: [],
    });
    globalThis.fetch = async (url, opts) => {
      state.requests.push([url, opts.body]);
      if (url === api + "machines")
        return Response.json({
          machines: [
            { id: "pi", chats: [{ id: "private", title: "Other machine" }] },
            {
              id: "fedora-1",
              origin,
              connected: state.connected,
              hostOpen: state.connected,
              chats: [
                ...(state.ambiguous
                  ? [{ id: "one", title: "A different chat", project: "Workspace" }]
                  : []),
                { id: "one", title: "Improve image loading", project: "Gallery" },
                ...(state.connected
                  ? []
                  : Array.from({ length: 36 }, (_, index) => ({
                      id: "older-" + index,
                      title: "Saved conversation " + (index + 1),
                      project: "Workspace",
                    }))),
                { id: "two", title: "Restore the project list", project: "Workspace" },
                { id: "three", title: "Review the mobile layout", project: "Mobile" },
                { id: "four", title: "Speed up video playback", project: "Gallery" },
              ],
            },
          ],
        });
      if (url === api + "chat?machine=fedora-1&chat=one") return Response.json({ messages: [] });
      if (url === api + "chat?machine=fedora-1&chat=two")
        return Response.json({
          messages: [
            { role: "user", text: "Where did the project list go?" },
            { role: "assistant", text: "Look in <nav>." },
          ],
        });
      if (url === origin + "/.well-known/t3/environment")
        return Response.json({ platform: { os: "linux" }, environmentId: "linux-id" });
      if (url === api + "pair-machine" && JSON.parse(opts.body).machine === "fedora-1") {
        if (state.limited) return new Response(null, { status: 429 });
        state.paired++;
        return Response.json({ pairingUrl: origin + "/pair#token=fixture1234" });
      }
      throw new Error("Unexpected request");
    };
    session.fromPartition("persist:syl-fedora").protocol.handle("https", async (req) => {
      if (req.url === origin + "/api/auth/session" && state.pause) {
        globalThis.started.resolve();
        await globalThis.resume.promise;
        return Response.json({ authenticated: true });
      }
      if (req.url === origin + "/linux-id/one") {
        state.navigated = true;
        return new Response("Wrong chat");
      }
      if (req.url === origin + "/api/auth/session")
        return Response.json({ authenticated: state.signedIn });
      if (
        req.url === origin + "/api/auth/browser-session" &&
        req.method === "POST" &&
        (await req.json()).credential === "fixture1234"
      ) {
        state.signedIn = true;
        return Response.json({});
      }
      if (state.signedIn && req.url === origin + "/linux-id/two")
        return new Response("<h1>Live Fedora chat</h1>", { headers: { "content-type": "text/html" } });
      return new Response("Unexpected destination", { status: 404 });
    });
  });
  const click = (selector) => page.locator(selector).click();
  const draft = page.locator("textarea");
  const devices = page.locator("#computers");
  const state = () => app.evaluate(() => globalThis.remoteFixture);
  const snap = async (name) => {
    if (process.env.SYL_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.SYL_SCREENSHOTS, name + ".png"), scale: "css" });
  };
  await draft.fill("Stay on my Mac");
  assert.equal((await state()).requests.length, 0);
  await click("header .host");
  await page.locator("[data-chat=two]").waitFor();
  assert.equal(await page.locator("[data-chat]").count(), 4);
  await snap("fedora");
  await app.evaluate(() => {
    globalThis.remoteFixture.ambiguous = true;
  });
  await click("[data-refresh]");
  await page.locator("[data-chat=two]").waitFor();
  assert.equal(await page.locator("[data-chat=one]").count(), 0, "ambiguous chat reached the picker");
  assert.equal(await page.locator("[data-chat]").count(), 3);
  assert.match(await page.locator(".source").innerText(), /duplicate IDs/);
  await snap("fedora-conflict");
  await click("[data-chat=two]");
  await page.locator(".remote-history").waitFor();
  await click("[data-home]");
  assert.equal(await page.locator("[data-chat=one]").count(), 0);
  assert.match(await page.locator(".source").innerText(), /duplicate IDs/);
  await app.evaluate(() => {
    globalThis.remoteFixture.ambiguous = false;
  });
  await click("[data-refresh]");
  await page.locator("[data-chat=one]").waitFor();
  assert.equal(await page.locator("[data-chat]").count(), 4);
  assert.doesNotMatch(await page.locator(".source").innerText(), /duplicate IDs/);
  assert.equal(await draft.inputValue(), "Stay on my Mac");
  console.log(
    "Fedora hid both conflicting rows, kept the other chats readable and restored the unique chat on refresh.",
  );
  await click("[data-chat=one]");
  await page.locator(".remote-history").waitFor();
  await app.evaluate(() => {
    globalThis.remoteFixture.pause = true;
    globalThis.started = Promise.withResolvers();
    globalThis.resume = Promise.withResolvers();
  });
  await click("[data-live]");
  await app.evaluate(() => globalThis.started.promise);
  await click(".heading [data-cancel]");
  await devices.waitFor({ state: "detached" });
  await app.evaluate(() => {
    globalThis.remoteFixture.ambiguous = true;
  });
  await click("header .host");
  await page.locator("[data-chat=two]").waitFor();
  assert.equal(await page.locator("[data-chat=one]").count(), 0);
  const navigated = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isVisible());
    const done = new Promise((resolve) => {
      win.once("show", resolve);
      win.once("closed", resolve);
    });
    globalThis.remoteFixture.pause = false;
    globalThis.resume.resolve();
    await done;
    return !!globalThis.remoteFixture.navigated;
  });
  assert.equal(navigated, false, "a stale chat opened after sign-in");
  await app.evaluate(() => {
    globalThis.remoteFixture.ambiguous = false;
  });
  await click("[data-refresh]");
  await click("[data-chat=one]");
  await page.locator(".remote-history").waitFor();
  await app.evaluate(() => {
    globalThis.remoteFixture.ambiguous = true;
  });
  await click("[data-live]");
  await page.locator("#remote-error:not(:empty)").waitFor();
  await click("[data-home]");
  await page.locator("[data-chat=two]").waitFor();
  assert.equal(await page.locator("[data-chat=one]").count(), 0, "Back showed an ambiguous chat");
  assert.match(await page.locator(".source").innerText(), /duplicate IDs/);
  console.log(
    "A new duplicate during sign-in stopped navigation. Back after a live conflict showed only unique choices.",
  );
  await devices.locator("[type=search]").fill("workSPACE");
  assert.equal(await page.locator("[data-chat]").count(), 1);
  await click("[data-chat=two]");
  await page.locator(".remote-history").waitFor();
  assert.equal(await page.locator(".remote-history .answer").innerText(), "Look in <nav>.");
  assert.equal((await state()).paired, 0);
  await app.evaluate(() => {
    globalThis.remoteFixture.limited = true;
  });
  await click("[data-live]");
  await page.locator("#remote-error:not(:empty)").waitFor();
  assert.match(await page.locator("#remote-error").innerText(), /ten minutes/);
  assert.ok(await page.locator("[data-live]").isDisabled());
  await app.evaluate(() => {
    globalThis.remoteFixture.limited = false;
  });
  await click("[data-refresh]");
  await click("[data-chat=two]");
  await page.locator(".remote-history").waitFor();
  await click("[data-live]");
  await page.waitForFunction(
    () => !document.querySelector("#computers") || document.querySelector("#remote-error")?.textContent,
  );
  assert.equal(
    (await page.locator("#remote-error").count())
      ? await page.locator("#remote-error").textContent()
      : "",
    "",
  );
  const live = app.windows().find((w) => w !== page);
  assert.ok(live);
  assert.equal(live.url(), "https://gateway.example.ts.net:8897/linux-id/two");
  assert.equal(await live.locator("h1").innerText(), "Live Fedora chat");
  assert.equal(
    await live.evaluate(
      () =>
        !!(
          window.sylTerminal ||
          window.sylAgents ||
          window.sylFolders ||
          window.sylWorkspace ||
          window.sylChatFiles ||
          window.sylFedora ||
          window.require
        ),
    ),
    false,
  );
  await live.close();
  assert.equal((await state()).paired, 1);
  assert.ok(!JSON.stringify((await state()).requests).includes("Stay on my Mac"));
  assert.equal(await draft.inputValue(), "Stay on my Mac");
  console.log(
    "The desktop searched only Fedora and displayed saved text. Explicit live access opened the exact Linux chat in a separate window with no local bridges. No Mac draft was sent.",
  );
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.remoteFixture.connected = false;
    BrowserWindow.getAllWindows()[0].setContentSize(390, 754);
  });
  await page.waitForFunction(() => innerWidth === 390);
  await click("header .host");
  await page.locator("[data-chat=two]").waitFor();
  assert.ok(await page.locator("[data-live]").isDisabled());
  assert.ok(await devices.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const filter = devices.locator("[type=search]");
  await filter.fill("workspace");
  await page.locator("[data-chat=two]").scrollIntoViewIfNeeded();
  const offset = await page.locator(".remote-list").evaluate((el) => el.scrollTop);
  assert.ok(offset > 0);
  await click("[data-chat=two]");
  await page.locator(".remote-history").waitFor();
  assert.ok(await page.locator("[data-live]").isDisabled());
  await page.keyboard.press("Escape");
  await page.locator("[data-chat=two]").waitFor();
  assert.equal(await filter.inputValue(), "workspace");
  assert.equal(
    await page.locator(".remote-list").evaluate((el) => el.scrollTop),
    offset,
    "returning to Fedora lost the list position",
  );
  assert.ok(await page.locator("[data-chat=two]").evaluate((el) => document.activeElement === el));
  await snap("fedora-narrow");
  console.log(
    "Back restored the filtered Fedora list, scroll offset and keyboard focus after opening the 37th match.",
  );
  await page.keyboard.press("Escape");
  await devices.waitFor({ state: "detached" });
  assert.equal((await state()).paired, 1);
  await page.reload();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Stay on my Mac");
  assert.doesNotMatch(
    await readFile(join(profile, "workspace.json"), "utf8"),
    /fixture1234|Restore the project list|Look in/,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Offline saved history worked at 390 pixels. Live actions were disabled. Back, close and reload kept the local draft without copying remote messages or credentials.",
  );
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
