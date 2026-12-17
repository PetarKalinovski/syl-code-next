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
import { headlessDesktop } from "./headless.mjs";
import { remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

const profile = await mkdtemp(join(tmpdir(), "syl-media-"));
const ffmpeg = promisify(execFile);
const fixture = remoteFixture();
const { fedora } = fixture;
const video = "coast.webm", image = "trail.png";
const projectFiles = new Map([["draft.webm", video], ["draft.png", image]]);
let approvals = 0, revision;
const files = new Map();
const requests = [];
let serve, origin, corrupt = false;
let gate;
const server = createServer(async (req, res) => {
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  try {
    if (req.url.startsWith("/preview/")) {
      const client = new Request("syl-media:/" + req.url, { headers: req.headers, signal: controller.signal });
      const response = await serve(client);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return res.end();
      return await pipeline(Readable.fromWeb(response.body), res);
    }
    const name = req.url.split("/").at(-1);
    const bytes = files.get(name);
    if (!bytes || req.url !== "/api/assets/fixture.sig/" + name) return res.writeHead(404).end();
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const start = Number(from);
    const end = Math.min(bytes.length - 1, Number(to));
    const row = { name, start, end, sent: 0 };
    requests.push(row);
    if (gate && name === video && start >= 4 * mediaChunk && start < bytes.length * 0.65) {
      await Promise.race([gate.promise, once(res, "close")]);
      if (controller.signal.aborted) return;
    }
    const data = bytes.subarray(start, end + 1);
    row.sent = data.length;
    res.writeHead(206, {
      "Content-Type": name === video ? "video/webm" : "image/png",
      "Content-Range": "bytes " + start + "-" + end + "/" + bytes.length,
      "Content-Length": data.length,
    }).end(corrupt && name === image ? Buffer.alloc(data.length) : data);
  } catch {
    res.destroy();
  }
});

async function request(url, options) {
  const path = new URL(url).pathname;
  if (!path.startsWith("/api/assets/")) {
    const reply = await fixture.request(url, options);
    if (path === "/oauth/token" && options.body.get("scope") === "orchestration:read filesystem:read")
      return Response.json({ ...await reply.json(), scope: options.body.get("scope") });
    return reply;
  }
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
    const result = await handler(...args);
    if (args[1] === "media" && result.url)
      result.url = result.url.replace("syl-media:/", origin);
    return result;
  }) };
  attachRemotes({ ...bridge, ...fixture, ipcMain, request, approveMedia: () => ++approvals > 1 });
}

async function exercise(width) {
  await headlessDesktop({ profile, width, setup, mediaOrigin: origin }, async ({ page, capture }) => {
    page.setDefaultTimeout(12_000);
    const one = (selector) => page.locator(selector);
    const modal = one(".media-viewer[open]");
    const player = modal.locator("video");
    const playing = () => page.waitForFunction(() => {
      const video = document.querySelector(".media-viewer video");
      return video?.readyState >= 2 && !video.paused && !video.seeking;
    });
    const open = (name) => one("[data-media-message]").filter({ hasText: name }).click();
    const close = () => modal.getByLabel("Close preview").click();
    const capturePixel = (element) => element.evaluate((source) => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(source, 0, 0);
      return ctx.getImageData(0, 0, 1, 1).data[3];
    });
    const check = async (name) => {
      assert.equal(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1), true);
      await capture("media-" + name);
    };
    if (width < 680) await one("main:visible [data-action=show]").click();
    await one('[data-machine="fedora-1"][data-remote="connect"]').click();
    await one('[data-machine="fedora-1"][data-chat="chat-1"][data-remote="open"]').click();
    await one("[data-media-message]").first().waitFor();
    assert.equal(requests.length, 0);
    await page.evaluate(() => {
      const metrics = window.mediaMetrics = { stalls: 0, thumbnail: false };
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
    if (width > 680) {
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
      assert.equal(await capturePixel(player), 255);
      await check("seek");
      const metrics = await page.evaluate(() => window.mediaMetrics);
      await player.evaluate((video) => video.play());
      const atDrop = await player.evaluate((video) => video.currentTime);
      [...fedora.sockets].find((s) => s.stream === "shell").drop();
      await modal.getByRole("button", { name: "Reconnect" }).waitFor();
      await check("offline");
      await modal.getByRole("button", { name: "Reconnect" }).click();
      await playing();
      const restored = await player.evaluate((video) => video.currentTime);
      assert.ok(Math.abs(restored - atDrop) < 0.75);
      assert.ok(fixture.commands.every((c) => c.tag === "assets.createUrl"));
      console.log(JSON.stringify({
        route: "Chromium over loopback, simulated pairing and disconnect, one forced stall before seek",
        firstFrameMs: metrics.firstFrameMs, firstFrameBytes, stallsIncludingForcedWait: metrics.stalls,
        fixtureBytes: files.get(video).length, throughSeekBytes: totalBytes,
        seekRanges: seekReads.map(({ start, end }) => [start, end]),
        secondsAtDisconnect: atDrop, secondsRestored: restored,
      }));
      const paused = await player.evaluate((video) => { video.pause(); return video.currentTime; });
      [...fedora.sockets].find((s) => s.stream === "thread").drop();
      await modal.getByRole("button", { name: "Reconnect" }).click();
      await page.waitForFunction((at) => {
        const video = document.querySelector(".media-viewer video");
        return video?.readyState >= 2 && video.paused && !video.seeking && Math.abs(video.currentTime - at) < 0.15;
      }, paused);
      await close();
    }

    const reconnect = async () => {
      [...fedora.sockets].find((s) => s.stream === "shell").drop();
      await modal.getByRole("button", { name: "Reconnect" }).click();
    };
    const reopen = async (type) => {
      const before = approvals;
      await reconnect();
      const button = modal.getByRole("button", { name: "Open current file" });
      await button.or(modal.locator(type)).waitFor();
      assert.equal(approvals, before, "Unverified file requested access automatically");
      assert.equal(await modal.locator(type).count(), 0);
      const warning = await modal.getByRole("status").innerText();
      assert.match(warning, /Can’t verify this file’s version/);
      if (type === "video") assert.match(warning, /Last position 0:04/);
      else assert.doesNotMatch(warning, /position/);
      await check("unverified-" + type);
      await button.click();
    };
    if (width > 680) {
      await open("draft.webm");
      await modal.getByText("Project preview canceled.").waitFor();
      await modal.getByRole("button", { name: "Retry" }).click();
      const atDrop = await player.evaluate(async (v) => {
        await v.play();
        v.currentTime = 4.25;
        await new Promise((resolve) => v.addEventListener("seeked", resolve, { once: true }));
        return v.currentTime;
      });
      await reopen("video");
      await page.waitForFunction(() => {
        const v = document.querySelector(".media-viewer video");
        return v?.readyState >= 2 && !v.seeking;
      });
      const restored = await player.evaluate((v) => ({ paused: v.paused, time: v.currentTime }));
      assert.ok(restored.paused && Math.abs(restored.time - atDrop) < 0.25);
      console.log("Unverified project video reopened on request", { atDrop, restored });
      await close();

      revision = "first";
      await open("draft.webm");
      await player.evaluate((v) => v.play());
      await reconnect();
      await playing();
      revision = "replacement";
      await reconnect();
      await modal.getByText(/The file changed/).waitFor();
      assert.equal(await player.count(), 0);
      console.log("Matching project revision resumed. Changed revision blocked.");
      await close();
    }
    await open("draft.png");
    await modal.locator("img").waitFor();
    await reopen("img");
    await modal.locator("img").waitFor();
    console.log(width + "px unversioned project image reopened only after confirmation.");
    await close();

    corrupt = true;
    await open(image);
    await modal.getByRole("button", { name: "Retry" }).waitFor();
    await check("retry");
    corrupt = false;
    const mark = requests.length;
    await modal.getByRole("button", { name: "Retry" }).click();
    await modal.locator("img").waitFor();
    assert.equal(await modal.locator("img").evaluate((img) => img.naturalWidth), 1440);
    assert.equal(await capturePixel(modal.locator("img")), 255);
    assert.equal(await page.evaluate(() => window.mediaMetrics.thumbnail), true);
    assert.equal(requests.slice(mark).reduce((sum, r) => sum + r.sent, 0), files.get(image).length);
    await check("image");
    if (width > 680) {
      const before = fixture.commands.length;
      const original = fedora.environment.environmentId;
      [...fedora.sockets].find((s) => s.stream === "shell").drop();
      fedora.environment.environmentId = "other-computer";
      await modal.getByRole("button", { name: "Reconnect" }).click();
      await modal.getByText(/computer or project changed/).waitFor();
      assert.equal(fixture.commands.length, before);
      fedora.environment.environmentId = original;
    }
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });
    assert.deepEqual(fixture.errors, []);
    requests.length = 0;
    console.log(width + "px image preview, retry, full decode and dismissal passed.");
  });
}

try {
  const input = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"];
  await ffmpeg("ffmpeg", [...input, "testsrc2=size=640x360:rate=12", "-t", "20",
    "-vf", "noise=alls=20:allf=t", "-c:v", "libvpx", "-threads", "2",
    "-deadline", "realtime", "-cpu-used", "8", "-g", "12", "-b:v", "3M", join(profile, video)]);
  await ffmpeg("ffmpeg", [...input, "testsrc2=size=1440x810", "-vf", "noise=alls=18",
    "-frames:v", "1", "-update", "1", join(profile, image)]);
  for (const name of [video, image]) files.set(name, await readFile(join(profile, name)));
  const message = fedora.histories.get("chat-1").messages.at(-1);
  message.text += " [Clip](draft.webm) [Image](draft.png)";
  message.attachments = [
    { id: "movie", type: "file", name: video, mimeType: "video/webm", sizeBytes: files.get(video).length },
    { id: "photo", type: "image", name: image, mimeType: "image/png", sizeBytes: files.get(image).length },
  ];
  fedora.intercept = ({ tag, payload, exit }) => {
    assert.equal(tag, "assets.createUrl");
    const { resource } = payload;
    let name = resource.fileName;
    if (resource._tag === "draft-workspace-file") {
      assert.equal(resource.cwd, "/work/notes");
      name = projectFiles.get(resource.path);
      assert.ok(name);
    } else assert.equal(resource._tag, "attachment");
    exit({
      relativeUrl: "/api/assets/fixture.sig/" + name, expiresAt: Date.now() + 60_000,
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
} finally {
  gate?.resolve();
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
