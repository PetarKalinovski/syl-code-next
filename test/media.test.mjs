import assert from "node:assert/strict";
import test from "node:test";
import { mediaResource, messageMedia, mediaPath } from "../src/media.mjs";
import { mediaChunk, rangeReader, signedMediaUrl } from "../src/media-range.mjs";

const root = "/work/notes";
const video = { id: "one", name: "clip.webm", mimeType: "video/webm", sizeBytes: 2_000_000 };
const url = "https://origin.invalid/api/assets/token.sig/clip.webm";
const request = (range) => new Request("syl-media://preview/token", {
  headers: range ? { Range: "bytes=" + range } : {},
});

test("a message grants only inline chat attachments and safe links in its own project", () => {
  const msg = {
    attachments: [
      { type: "file", ...video, source: { private: "private context" } },
      { type: "image", ...video }, { ...video, type: "file", id: "../two" },
      { ...video, type: "file", id: "two", name: "../other.webm" },
      { ...video, type: "file", id: "html", mimeType: "text/html" },
    ],
    text: "[clip](./clip.webm) ![Image](</work/notes/a%20b.png>) [alt](a%20b.png)",
  };
  assert.deepEqual(messageMedia(msg, root), [
    video,
    { name: "clip.webm", mimeType: "video/webm", path: "clip.webm" },
    { name: "a b.png", mimeType: "image/png", path: "a b.png" },
  ]);
  assert.deepEqual(messageMedia(msg), [video]);
  for (const raw of [
    "https://example.org/foo.png", "//host/foo.mp4", "/work/notes2/clip.webm",
    "/work/notes/../a.png", "./.ssh/key.png", "a/~/file.mp4", "~user/doc.png",
    "a/./clip.webm", "x\\file.png", "file:///secret.mp4", "a/%2e./clip.mp4",
    "a%2f..%2ffile.png", "%252e%252e/file.png", "%00file.png", "%ba.png",
    "a/clip.mp4?download", "a:b.mp4", "a/.hidden.png", "a.svg", "x.html",
  ]) {
    assert.equal(mediaPath(raw, root), undefined, raw);
    assert.throws(() => mediaResource({ path: raw }, root));
  }
  assert.equal(mediaPath("picture.png", "/"), undefined);
  assert.deepEqual(mediaResource({ path: "path/image.jpg" }, root),
    { _tag: "draft-workspace-file", cwd: root, path: "path/image.jpg" });
});

test("only a fresh, same-origin signed asset path can become an upstream URL", () => {
  const origin = "https://media.example:1234";
  const expiresAt = Date.now() + 60000;
  const relativeUrl = "/api/assets/payload.sig/%D1%81%20test.mp4";
  assert.equal(signedMediaUrl(origin, { relativeUrl, expiresAt }), origin + relativeUrl);
  for (const bad of [
    "https://example.invalid/api/assets/payload.sig/foo.png", "//other/api/assets/payload.sig/foo.png",
    "/api/assets/payload.sig/../leak", "/api/assets/payload.sig/%2E%2E", "/api/assets/payload.sig/%2F",
    "/api/assets/payload.sig/%5c", "/api/assets/payload.sig/a\nb", "/api/assets/token/file",
    relativeUrl + "#fragment", relativeUrl + "?value", "/api/assets/payload.sig/%.png",
  ]) assert.throws(() => signedMediaUrl(origin, { relativeUrl: bad, expiresAt }));
  assert.throws(() => signedMediaUrl(origin, { relativeUrl, expiresAt: Date.now() - 1 }));
});

function mock(get, media = video) {
  const calls = [];
  const controller = new AbortController();
  const read = rangeReader({
    url, media, signal: controller.signal, checkAccess() {},
    request(input, options) {
      assert.equal(input, url);
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      assert.deepEqual(Object.keys(options.headers).sort(), ["Accept-Encoding", "Range"]);
      calls.push(options.headers.Range);
      return get(options.headers.Range, options.signal);
    },
  });
  return { calls, read, controller };
}

function chunk(start, end, size = video.sizeBytes, mimeType = video.mimeType) {
  return new Response(new Uint8Array(end - start + 1), {
    status: 206,
    headers: {
      "content-type": mimeType, "content-range": "bytes " + start + "-" + end + "/" + size,
      "content-length": String(end - start + 1), "set-cookie": "private",
    },
  });
}

test("seeks clip open, closed and suffix ranges without reading intermediate bytes", async () => {
  const replies = [chunk(80, 82), chunk(1500000, 1500000 + mediaChunk - 1),
    chunk(1999997, 1999999), chunk(0, mediaChunk - 1)];
  const { read, calls } = mock(() => replies.shift());
  for (const [range, length] of [["80-82", 3], ["1500000-", mediaChunk], ["-3", 3], ["0-999999", mediaChunk]]) {
    const result = await read(request(range));
    assert.equal(result.status, 206);
    assert.equal(result.headers.get("accept-ranges"), "bytes");
    assert.equal(result.headers.get("set-cookie"), null);
    assert.equal((await result.arrayBuffer()).byteLength, length);
  }
  for (const bad of ["0-1,3-5", "-", "-0", "1-0", "2000000-", "9007199254740992-"]) {
    const result = await read(request(bad));
    assert.equal(result.status, 416);
    assert.equal(result.headers.get("content-range"), "bytes */2000000");
  }
  assert.deepEqual(calls, ["bytes=80-82", "bytes=1500000-1762143", "bytes=-3", "bytes=0-262143"]);
});

test("a bad bridge response cannot trigger a full download or cross-file byte splice", async () => {
  let canceled = false;
  const full = new Response(new ReadableStream({ cancel() { canceled = true; } }));
  const encoded = chunk(0, 3);
  encoded.headers.set("content-encoding", "gzip");
  const claimed = chunk(0, 3);
  claimed.headers.set("content-length", "4000");
  const redirected = chunk(0, 3);
  Object.defineProperty(redirected, "url", { value: "https://another.invalid" });
  for (const reply of [
    full, encoded, claimed, redirected, chunk(1, 4), chunk(0, 5), chunk(0, 3, 50000),
    chunk(0, 3, video.sizeBytes, "text/html"),
    new Response("123", chunk(0, 3)), new Response("12345", chunk(0, 3)),
  ]) {
    const { read, calls } = mock(() => reply);
    await assert.rejects(read(request("0-3")));
    assert.deepEqual(calls, ["bytes=0-3"]);
  }
  assert.ok(canceled);
});

test("a complete image is streamed in bounded reads and cancellation stops subsequent reads", async () => {
  const size = mediaChunk * 2 + 3;
  const media = { mimeType: "image/png" };
  const get = (range) => {
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range);
    return chunk(+start, Math.min(+end, size - 1), size, media.mimeType);
  };
  const { read, calls } = mock(get, media);
  const response = await read(request());
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal((await response.arrayBuffer()).byteLength, size);
  assert.deepEqual(calls, ["bytes=0-262143", "bytes=262144-524287", "bytes=524288-524290"]);
  const next = mock(get, media);
  const reader = (await next.read(request())).body.getReader();
  await reader.read();
  next.controller.abort();
  await assert.rejects(reader.read());
  assert.equal(next.calls.length, 1);
});

test("the same preview never combines equal-length ranges with different or missing ETags", async () => {
  const tagged = (response, value) => {
    if (value !== null) response.headers.set("etag", value);
    return response;
  };
  const first = '"revision-1"';
  const media = { mimeType: "image/png", sizeBytes: mediaChunk + 2 };
  for (const next of ['"revision-2"', null, 'W/"revision-1"', first]) {
    const responses = [
      tagged(chunk(0, mediaChunk - 1, media.sizeBytes, media.mimeType), first),
      tagged(chunk(mediaChunk, mediaChunk + 1, media.sizeBytes, media.mimeType), next),
    ];
    const image = mock(() => responses.shift(), media);
    const response = await image.read(request());
    assert.equal(response.headers.has("etag"), false);
    if (next === first) assert.equal((await response.arrayBuffer()).byteLength, media.sizeBytes);
    else await assert.rejects(response.arrayBuffer(), /verify/);
    const parts = [tagged(chunk(10, 12), first), tagged(chunk(200, 202), next)];
    const video = mock(() => parts.shift());
    assert.equal((await video.read(request("10-12"))).status, 206);
    const seek = video.read(request("200-202"));
    if (next === first) assert.equal((await seek).status, 206);
    else await assert.rejects(seek, /verify/);
  }
});

test("overlapping seeks pin the first response before its body finishes", async () => {
  const started = Promise.withResolvers();
  let finish;
  const first = new Response(new ReadableStream({
    pull(controller) {
      finish = () => { controller.enqueue(new Uint8Array(3)); controller.close(); };
      started.resolve();
    },
  }, { highWaterMark: 0 }), chunk(0, 2));
  first.headers.set("etag", '"original"');
  const other = chunk(30, 32);
  other.headers.set("etag", '"replacement"');
  const { read } = mock((range) => range === "bytes=0-2" ? first : other);
  const pending = read(request("0-2"));
  await started.promise;
  try {
    await assert.rejects(read(request("30-32")), /verify/);
  } finally {
    finish();
  }
  assert.equal((await pending).status, 206);
});

test("range errors retain the verified file length and a preview cannot exceed the image budget", async () => {
  const media = { mimeType: "image/png" };
  const missing = mock(() => new Response(null, {
    status: 416, headers: { "content-range": "bytes */80" },
  }), media);
  const result = await missing.read(request("100-"));
  assert.equal(result.status, 416);
  assert.equal(result.headers.get("content-range"), "bytes */80");
  const oversized = mock(() => chunk(0, mediaChunk - 1, 33 * 1024 * 1024, media.mimeType), media);
  await assert.rejects(oversized.read(request()));
  assert.equal(oversized.calls.length, 1);
});
