import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { mediaChunk } from "../src/media-range.mjs";
import { openComputers } from "./remote-fixture.mjs";
import { checkFeedback, checkRepeatedAdd } from "./feedback-smoke.mjs";
import { headlessDesktop } from "./headless.mjs";
import { attachmentFixture } from "./attachment-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

const profile = await mkdtemp(join(tmpdir(), "syl-media-"));
const ffmpeg = promisify(execFile);
const fixture = attachmentFixture();
const { fedora } = fixture;
const video = "coast.webm", replacement = "replacement.webm", image = "trail.png";
const projectFiles = new Map([["draft.webm", video], ["draft.png", image]]);
let approvals, revision, attachmentTag, previews = 0;
const files = new Map();
const requests = [];
const issuedUrls = new Map();
let serve, origin, corrupt;
let gate;
const server = createServer(async (req, res) => {
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  try {
    if (req.url.startsWith("/preview/")) {
      // Stall one preview before forwarding its read so Retry can cancel it
      // without racing the protocol's response to a released URL.
      if (gate) {
        gate.url ??= req.url;
        const start = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1]);
        if (gate.url === req.url && gate.blockSeek && start > 0) {
          await once(res, "close");
          return;
        }
        if (gate.url === req.url && start >= 4 * mediaChunk && start < files.get(video).length * 0.65) {
          await Promise.race([gate.promise, once(res, "close")]);
          if (controller.signal.aborted) return;
        }
      }
      const client = new Request("syl-media:/" + req.url, { headers: req.headers, signal: controller.signal });
      const response = await serve(client);
      if (gate && req.url !== gate.url && response.body) gate.returnedBytes = true;
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return res.end();
      return await pipeline(Readable.fromWeb(response.body), res);
    }
    const name = req.url.split("/").at(-1);
    const bytes = files.get(name);
    const attachment = issuedUrls.get(req.url);
    if (!bytes || attachment === undefined) return res.writeHead(404).end();
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const start = Number(from);
    const end = Math.min(bytes.length - 1, Number(to));
    const data = bytes.subarray(start, end + 1);
    requests.push({ name, start, end, sent: data.length });
    res.writeHead(206, {
      "Content-Type": name === image ? "image/png" : "video/webm",
      "Content-Range": "bytes " + start + "-" + end + "/" + bytes.length,
      "Content-Length": data.length,
      ...(attachment && attachmentTag && { ETag: attachmentTag }),
    }).end(corrupt === name ? Buffer.alloc(data.length) : data);
  } catch {
    res.destroy();
  }
});

async function request(url, options) {
  const path = new URL(url).pathname;
  if (!path.startsWith("/api/assets/")) return fixture.request(url, options);
  assert.equal(url, fedora.machine.origin + path);
  assert.equal(options.redirect, "error");
  assert.equal(options.credentials, "omit");
  const result = await fetch(origin + path, options);
  return new Response(result.body, result);
}

function setup(bridge) {
  bridge.contents.session = { protocol: { handle(scheme, handler) {
    assert.equal(scheme, "syl-media");
    serve = handler;
  } } };
  const ipcMain = { handle: (name, handler) => bridge.ipcMain.handle(name, async (...args) => {
    if (args[1] === "media") previews++;
    const result = await handler(...args);
    if (args[1] === "media" && result.url)
      result.url = result.url.replace("syl-media:/", origin);
    return result;
  }) };
  attachRemotes({ ...bridge, ...fixture, ipcMain, request, approveMedia: () => ++approvals > 1 });
}

async function exercise(width) {
  approvals = 0;
  revision = undefined;
  attachmentTag = '"v1"';
  await headlessDesktop({ profile, width, setup, mediaOrigin: origin }, async ({ page, capture }) => {
    page.setDefaultTimeout(12_000);
    const one = (selector) => page.locator(selector);
    const modal = one(".media-viewer[open]");
    const player = modal.locator("video");
    const playing = () => page.waitForFunction(() => {
      const video = document.querySelector(".media-viewer video");
      return video?.readyState >= 2 && !video.paused && !video.seeking;
    });
    // Chromium can report NETWORK_IDLE between the last two ranges after a
    // seek. Wait for the end of the clip before disconnecting near its end.
    const buffered = (options = {}) => page.waitForFunction(({ paused = false, throughEnd = false }) => {
      const video = document.querySelector(".media-viewer video");
      if (!video || video.readyState < 2 || video.seeking || video.paused !== paused) return false;
      if (!paused && !video.currentTime) return false;
      const ranges = video.buffered;
      return video.networkState === HTMLMediaElement.NETWORK_IDLE &&
        (!throughEnd || (ranges.length > 0 && ranges.end(ranges.length - 1) >= video.duration));
    }, options);
    const dropVideo = async (stream) => {
      const { url, time } = await player.evaluate((v) => ({ url: v.currentSrc, time: v.currentTime }));
      assert.ok(url.startsWith(origin + "/preview/"));
      [...fedora.sockets].find((s) => s.stream === stream).drop();
      const retired = await fetch(url, { headers: { Range: "bytes=0-" }, redirect: "error" });
      assert.equal(retired.status, 404);
      assert.equal((await retired.arrayBuffer()).byteLength, 0);
      return time;
    };
    const open = (name) => one("[data-media-message]").filter({ hasText: name }).click();
    const close = () => modal.getByLabel("Close preview").click();
    const retry = () => modal.getByRole("button", { name: "Retry" }).click();
    const decoded = () => page.waitForFunction(() => {
      const source = document.querySelector(".media-viewer .media-stage :is(video, img)");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(source, 0, 0);
      return ctx.getImageData(0, 0, 1, 1).data[3] === 255;
    });
    const check = async (name) => {
      assert.equal(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1), true);
      await capture("media-" + name);
    };
    if (width < 680) await one("main:visible [data-action=show]").click();
    await openComputers(page);
    await one('[data-machine="fedora-1"][data-remote="connect"]').click();
    await one('[data-machine="fedora-1"][data-chat="chat-1"][data-remote="open"]').click();
    await one("[data-media-message]").first().waitFor();
    const draft = "Keep this unsent draft through preview and reconnect.";
    const composer = one("#remote-chat textarea");
    await composer.fill(draft);
    assert.equal(requests.length, 0);
    await page.evaluate(() => {
      const metrics = window.mediaMetrics = { stalls: 0, thumbnail: false, plays: 0 };
      document.addEventListener("play", () => metrics.plays++, true);
      document.addEventListener("click", (event) => {
        if (event.target.closest?.("[data-media-message]")) metrics.start = performance.now();
      }, true);
      new MutationObserver(() => {
        const element = document.querySelector(".media-viewer video");
        if (document.querySelector(".media-viewer canvas")) metrics.thumbnail = true;
        if (element && !metrics.started) {
          metrics.started = true;
          element.requestVideoFrameCallback(() => {
            metrics.firstFrameMs = Math.round(performance.now() - metrics.start);
          });
          element.addEventListener("waiting", () => {
            if (metrics.firstFrameMs && !element.seeking && !element.paused) metrics.stalls++;
          });
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const exerciseAttachment = async () => {
      gate = Promise.withResolvers();
      await open(video);
      await page.waitForFunction(() => window.mediaMetrics.firstFrameMs > 0);
      const firstFrameBytes = requests.reduce((sum, r) => sum + r.sent, 0);
      // Hold a single in-flight read until playback stalls. Once the bridge
      // recovers the browser must seek without reading the skipped middle.
      await page.waitForFunction(() => window.mediaMetrics.stalls > 0);
      const beforeSeek = requests.length;
      const position = await player.evaluate((video) => {
        video.pause();
        return video.currentTime = video.duration * 0.85;
      });
      assert.ok(Number.isFinite(position) && position > 10);
      gate.resolve();
      gate = null;
      await page.waitForFunction((time) => {
        const player = document.querySelector(".media-viewer video");
        return !player.seeking && player.readyState >= 2 && Math.abs(player.currentTime - time) < 0.1;
      }, position);
      const seekReads = requests.slice(beforeSeek);
      assert.ok(seekReads.some((row) => row.start > files.get(video).length * 0.65));
      assert.ok(requests.every((r) => r.end - r.start < mediaChunk));
      const totalBytes = requests.reduce((sum, r) => sum + r.sent, 0);
      assert.ok(totalBytes < files.get(video).length);
      assert.ok(!requests.some((row) => row.start >= 8 * mediaChunk && row.start < files.get(video).length * 0.65));
      await decoded();
      await check("seek");
      const metrics = await page.evaluate(() => window.mediaMetrics);
      await player.evaluate((video) => video.play());
      await buffered({ throughEnd: true });
      const atDrop = await dropVideo("shell");
      await modal.getByRole("button", { name: "Reconnect" }).waitFor();
      await check("offline");
      await modal.getByRole("button", { name: "Reconnect" }).click();
      await playing();
      const restored = await player.evaluate((video) => video.currentTime);
      assert.ok(Math.abs(restored - atDrop) < 0.75);
      console.log(JSON.stringify({
        width, route: "Chromium over loopback, simulated pairing and disconnect, one forced stall before seek",
        firstFrameBytesMeaning: "Bytes sent by the time Playwright observed the first frame",
        firstFrameMs: metrics.firstFrameMs, firstFrameBytes, stallsIncludingForcedWait: metrics.stalls,
        fixtureBytes: files.get(video).length, throughSeekBytes: totalBytes,
        seekRanges: seekReads.map(({ start, end }) => [start, end]),
        secondsAtDisconnect: atDrop, secondsRestored: restored,
      }));
      await buffered({ throughEnd: true });
      await player.evaluate((video) => video.pause());
      const paused = await dropVideo("thread");
      await modal.getByRole("button", { name: "Reconnect" }).click();
      await page.waitForFunction((at) => {
        const video = document.querySelector(".media-viewer video");
        return video?.readyState >= 2 && video.paused && !video.seeking && Math.abs(video.currentTime - at) < 0.15;
      }, paused);
      await buffered({ paused: true });
      await close();
    };
    await exerciseAttachment();

    const reconnect = async () => {
      [...fedora.sockets].find((s) => s.stream === "shell").drop();
      await modal.getByRole("button", { name: "Reconnect" }).click();
    };
    const blockedSeek = async (intent) => {
      gate = { blockSeek: true };
      await open(video);
      await playing();
      if (!intent) await player.evaluate((v) => v.currentTime = 4.25);
      else await player.evaluate(async (v) => {
        v.pause();
        v.currentTime = 3.75;
        await new Promise((resolve) => v.addEventListener("seeking", resolve, { once: true }));
        const play = new Promise((resolve) => v.addEventListener("play", resolve, { once: true }));
        v.play().catch(() => {});
        await play;
      });
      await modal.getByRole("button", { name: "Retry" }).waitFor();
      assert.ok(await player.evaluate((v) => v.seeking && !v.paused && v.readyState < 3));
      if (intent === "Pause") await player.evaluate((v) => v.pause());
    };
    const originalBytes = files.get(video);
    const swapped = Buffer.alloc(originalBytes.length);
    files.get(replacement).copy(swapped);
    for (const action of [reconnect, retry]) {
      for (const [initial, tag, reason] of [
        ['"v1"', '"v2"', "changed ETag"],
        ['"v1"', undefined, "missing ETag"],
        [undefined, '"v2"', "no original validator"],
      ]) {
        attachmentTag = initial;
        await blockedSeek();
        const plays = await page.evaluate(() => window.mediaMetrics.plays);
        files.set(video, swapped);
        attachmentTag = tag;
        await action();
        await page.waitForFunction(() => {
          const v = document.querySelector(".media-viewer video");
          return v?.error || (v?.readyState >= 2 && !v.seeking) ||
            document.querySelector(".media-viewer [role=status]").textContent.includes("Close this preview");
        });
        assert.ok(!gate.returnedBytes, "forwarded replacement bytes to the player");
        assert.equal(await page.evaluate(() => window.mediaMetrics.plays), plays);
        assert.equal(await player.count(), 0);
        assert.match(await modal.getByRole("status").innerText(), /Close this preview and open it again/);
        assert.equal(await modal.getByRole("button", { name: "Retry" }).count(), 0);
        console.log(width + "px " + action.name + " blocked before playback: " + reason);
        if (action === reconnect && !initial) await check("unverified-attachment");
        gate = null;
        await close();
        files.set(video, originalBytes);
        attachmentTag = '"v1"';
      }
    }
    for (const action of [reconnect, retry]) {
      for (const intent of ["Play", "Pause"]) {
        await blockedSeek(intent);
        await action();
        await page.waitForFunction(() => {
          const v = document.querySelector(".media-viewer video");
          return v?.readyState >= 2 && !v.seeking;
        });
        const restored = await player.evaluate((v) => ({ paused: v.paused, time: v.currentTime }));
        console.log(width + "px buffered " + intent + " after " + action.name, restored);
        assert.equal(restored.paused, intent === "Pause");
        assert.ok(Math.abs(restored.time - 3.75) < 0.5);
        await buffered({ paused: intent === "Pause" });
        gate = null;
        await close();
      }
    }

    const reopen = async (type, action, scenario, position) => {
      const before = previews;
      const plays = await page.evaluate(() => window.mediaMetrics.plays);
      await action();
      const button = modal.getByRole("button", { name: "Open current file" });
      await button.or(modal.locator(type)).waitFor();
      assert.equal(previews, before, scenario + " requested a fresh URL before confirmation");
      assert.equal(await modal.locator(type).count(), 0);
      const warning = await modal.getByRole("status").innerText();
      assert.match(warning, /Can’t verify this file’s version/);
      if (type === "video") {
        const seconds = String(Math.floor(position)).padStart(2, "0");
        assert.ok(warning.includes("Last position 0:" + seconds), warning);
      } else assert.doesNotMatch(warning, /position/);
      await check("unverified-" + (action === reconnect ? type : scenario.replaceAll(" ", "-")));
      await button.click();
      await modal.locator(type).waitFor();
      assert.equal(previews, before + 1);
      if (type === "video") {
        await page.waitForFunction(() => {
          const v = document.querySelector(".media-viewer video");
          return v?.readyState >= 2 && !v.seeking;
        });
        await decoded();
        const restored = await player.evaluate((v) => ({ paused: v.paused, time: v.currentTime }));
        assert.ok(restored.paused && Math.abs(restored.time - position) < 0.25);
        assert.equal(await page.evaluate(() => window.mediaMetrics.plays), plays);
        await buffered({ paused: true });
        console.log(width + "px unverified video reopened paused after " + scenario, { position, restored });
      }
    };
    await open("draft.webm");
    await modal.getByText("Project preview canceled.").waitFor();
    await retry();
    await player.evaluate(async (v) => {
      await v.play();
      v.currentTime = 4.25;
      await new Promise((resolve) => v.addEventListener("seeked", resolve, { once: true }));
    });
    await buffered();
    const atDrop = await player.evaluate((v) => v.currentTime);
    await reopen("video", reconnect, "reconnect", atDrop);
    await close();

    const failedVideo = async (name) => {
      corrupt = video;
      await open(name);
      await modal.getByText(/Playback interrupted/).waitFor();
      corrupt = undefined;
    };
    await failedVideo("draft.webm");
    await reopen("video", retry, "failed retry", 0);
    await close();

    gate = Promise.withResolvers();
    await open("draft.webm");
    await page.waitForFunction(() => {
      const v = document.querySelector(".media-viewer video");
      return v?.currentTime > 1 && !v.paused && v.readyState < 3;
    });
    await modal.getByText("Buffering…").waitFor();
    const stalled = await player.evaluate((v) => v.currentTime);
    projectFiles.set("draft.webm", replacement);
    await reopen("video", retry, "stalled retry", stalled);
    assert.ok(Math.abs(await player.evaluate((v) => v.duration) - 10) < 0.1);
    gate.resolve();
    gate = null;
    projectFiles.set("draft.webm", video);
    await close();

    await failedVideo(video);
    await retry();
    await buffered();
    await close();

    revision = "first";
    await failedVideo("draft.webm");
    await retry();
    await buffered();
    await reconnect();
    await buffered();
    revision = "replacement";
    await reconnect();
    await modal.getByText(/The file changed/).waitFor();
    assert.equal(await player.count(), 0);
    console.log(width + "px attachment and matching revision retried. Changed revision blocked.");
    await close();

    corrupt = image;
    await open("draft.png");
    await modal.getByRole("button", { name: "Retry" }).waitFor();
    corrupt = undefined;
    await reopen("img", retry, "image retry");
    await reopen("img", reconnect, "image reconnect");
    console.log(width + "px unversioned project image reopened only after confirmation.");
    const projectPrompts = approvals;
    const { thread } = fedora.histories.get("chat-1");
    thread.settledOverride = "settled";
    fedora.emit(thread);
    await one("#remote-chat [data-remote=reopen]").waitFor({ state: "attached" });
    assert.equal(await modal.locator("img").count(), 0, "A closed chat kept its project image");
    await modal.getByText(/Reopen this chat/).waitFor();
    await close();
    thread.settledOverride = null;
    fedora.emit(thread);
    await one("#remote-chat [data-remote=reopen]").waitFor({ state: "detached" });
    await open("draft.png");
    await modal.locator("img").waitFor();
    assert.equal(approvals, projectPrompts + 1);
    assert.equal(await composer.inputValue(), draft);
    console.log(width + "px closing a chat retired the project image. Reopening required a new grant.");
    for (const type of ["image", "video"]) {
      const isVideo = type === "video";
      if (isVideo) {
        await open("draft.webm");
        await playing();
        await player.evaluate((v) => { v.currentTime = 16; });
        await buffered({ throughEnd: true });
      }
      await decoded();
      const element = await modal.locator(isVideo ? "video" : "img").elementHandle();
      const grants = [...fedora.sockets].filter((s) => !s.stream);
      assert.equal(grants.length, 1);
      const before = approvals;
      grants[0].drop();
      const incoming = "Still connected after " + type + " access ended at " + width;
      fedora.append("chat-1", "assistant", incoming);
      await one("#remote-feed").getByText(incoming).waitFor({ state: "attached" });
      assert.equal(await modal.locator(".media-stage > *").count(), 0, type + " remained after losing access");
      await modal.getByText(/Project access ended/).waitFor();
      if (isVideo) assert.ok(await element.evaluate((v) => v.paused && !v.hasAttribute("src")));
      assert.equal(approvals, before);
      await close();
      assert.equal(await composer.inputValue(), draft);
      await open("draft.png");
      await modal.locator("img").waitFor();
      assert.equal(approvals, before + 1);
      await close();
      console.log(width + "px " + type + " cleared after media access ended. Chat and draft survived.");
    }

    corrupt = image;
    await open(image);
    await modal.getByRole("button", { name: "Retry" }).waitFor();
    await check("retry");
    corrupt = undefined;
    const mark = requests.length;
    await page.evaluate(() => { window.mediaMetrics.thumbnail = false; });
    await retry();
    await modal.locator("img").waitFor();
    assert.equal(await modal.locator("img").evaluate((img) => img.naturalWidth), 1440);
    await decoded();
    assert.equal(await page.evaluate(() => window.mediaMetrics.thumbnail), true);
    assert.equal(requests.slice(mark).reduce((sum, r) => sum + r.sent, 0), files.get(image).length);
    await check("image");
    assert.equal(await composer.inputValue(), draft);
    const annotatedDraft = await checkFeedback({ page, capture, width, fixture, video, image });

    const before = fixture.commands.length;
    const original = fedora.environment.environmentId;
    [...fedora.sockets].find((s) => s.stream === "shell").drop();
    fedora.environment.environmentId = "other-computer";
    await modal.getByRole("button", { name: "Reconnect" }).click();
    await modal.getByText(/computer or project changed/).waitFor();
    assert.equal(fixture.commands.length, before);
    fedora.environment.environmentId = original;
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });
    assert.equal(await composer.inputValue(), annotatedDraft);
    assert.ok(fixture.commands.every((c) => c.tag === "assets.createUrl"));
    assert.deepEqual(fixture.errors, []);
    requests.length = 0;
    console.log(width + "px image preview, retry, full decode, dismissal and unsent draft passed.");
  });
}

try {
  const input = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"];
  await ffmpeg("ffmpeg", [...input, "testsrc2=size=640x360:rate=12", "-t", "20",
    "-vf", "noise=alls=20:allf=t", "-c:v", "libvpx", "-threads", "2",
    "-deadline", "realtime", "-cpu-used", "8", "-g", "12", "-b:v", "3M", join(profile, video)]);
  await ffmpeg("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", join(profile, video),
    "-t", "10", "-c", "copy", join(profile, replacement)]);
  await ffmpeg("ffmpeg", [...input, "testsrc2=size=1440x810", "-vf", "noise=alls=18",
    "-frames:v", "1", "-update", "1", join(profile, image)]);
  for (const name of [video, replacement, image]) files.set(name, await readFile(join(profile, name)));
  const message = fedora.histories.get("chat-1").messages.at(-1);
  message.text += " [Clip](draft.webm) [Image](draft.png)";
  message.attachments = [
    { id: "movie", type: "file", name: video, mimeType: "video/webm", sizeBytes: files.get(video).length },
    { id: "photo", type: "image", name: image, mimeType: "image/png", sizeBytes: files.get(image).length },
  ];
  const handleChat = fedora.intercept;
  fedora.intercept = (event) => {
    const { tag, payload, exit } = event;
    if (tag !== "assets.createUrl") return handleChat(event);
    const { resource } = payload;
    let name = resource.fileName;
    if (resource._tag === "draft-workspace-file") {
      assert.equal(resource.cwd, "/work/notes");
      name = projectFiles.get(resource.path);
      assert.ok(name);
    } else assert.equal(resource._tag, "attachment");
    const relativeUrl = "/api/assets/fixture." + crypto.randomUUID() + "/" + name;
    issuedUrls.set(relativeUrl, !resource.path);
    exit({
      relativeUrl,
      expiresAt: Date.now() + 60_000,
      ...(resource.path && name === video && { fileRevision: revision }),
      ...(name === image && { imageDimensions: { width: 1440, height: 810 } }),
    });
    return true;
  };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  await exercise(1170);
  await exercise(390);
  for (const width of [1170, 390]) {
    await headlessDesktop({ profile, width, setup, mediaOrigin: origin }, ({ page }) =>
      checkRepeatedAdd(page, fixture, width));
  }
} finally {
  gate?.resolve?.();
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
