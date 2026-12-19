import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { remoteFixture } from "../desktop/remote-fixture.mjs";
import { attachRemotes } from "../desktop/remote-ipc.mjs";
import { mediaChunk } from "../src/media-range.mjs";

const attachment = {
  type: "file", id: "movie", mimeType: "video/mp4", name: "clip.mp4", sizeBytes: 1024,
};
const file = "public/notes.mp4";

async function setup(t) {
  const fixture = remoteFixture();
  const { fedora } = fixture;
  fedora.config.projectFileNoFollow = true;
  const history = fedora.histories.get("chat-1");
  const last = history.messages.at(-1);
  last.text = "[Watch](" + file + ")";
  last.attachments = [attachment];
  const approvals = [], scopes = [], reads = [], events = [];
  let handle, serve;
  const contents = new EventEmitter();
  contents.session = { protocol: { handle(scheme, handler) {
    assert.equal(scheme, "syl-media");
    serve = handler;
  } } };
  contents.isDestroyed = () => false;
  contents.send = (_, update) => events.push(update);
  const local = {};
  const call = (...args) => handle(local, ...args);
  const state = { allow: false, allowFile: false, grant: true, revision: "version" };
  let issuance = 0;
  fedora.intercept = ({ tag, payload, exit }) => {
    if (tag === "projects.readFileNoFollow") {
      exit({ relativePath: payload.relativePath, contents: "notes", truncated: false });
      return true;
    }
    assert.equal(tag, "assets.createUrl");
    exit({
      relativeUrl: "/api/assets/private.sig" + ++issuance + "/clip.mp4", expiresAt: Date.now() + 60000,
      fileRevision: state.revision, sourcePath: "/private/media",
    });
    return true;
  };
  attachRemotes({
    ...fixture, contents, trusted: (event) => event === local,
    ipcMain: { handle: (_, fn) => { handle = fn; } },
    approveFile(info) {
      approvals.push(info);
      return state.allowFile;
    },
    approveMedia(info) {
      approvals.push(info);
      return state.allow;
    },
    async request(url, options) {
      const path = new URL(url).pathname;
      if (path.startsWith("/api/assets/")) {
        reads.push({ url, options });
        await state.hold?.(options.signal);
        const full = options.headers.Range === "bytes=0-" + (mediaChunk - 1);
        const headers = {
          "content-type": "video/mp4", "content-range": full ? "bytes 0-1023/1024" : "bytes 10-11/1024",
        };
        if (state.etag !== undefined) headers.etag = state.etag;
        const body = state.body?.() ?? (full ? new Uint8Array(1024) : "ab");
        return new Response(body, { status: 206, headers });
      }
      const reply = await fixture.request(url, options);
      if (path === "/api/auth/websocket-ticket/rpc" && state.denyTicket)
        return new Response(null, { status: 403 });
      if (path === "/oauth/token") {
        const scope = options.body.get("scope");
        scopes.push(scope);
        if (scope.includes("filesystem")) {
          const data = await reply.json();
          if (state.fileSeconds) data.expires_in = state.fileSeconds;
          return Response.json({ ...data, scope: state.grant ? "filesystem:read orchestration:read" : "orchestration:read" });
        }
      }
      return reply;
    },
  });
  t.after(() => {
    contents.emit("destroyed");
    assert.equal(fedora.sockets.size, 0);
    assert.deepEqual(fixture.errors, []);
  });
  async function connect() {
    const address = { machineId: fedora.id, connectionId: crypto.randomUUID() };
    const joined = await call("connect", address);
    assert.equal(joined.error, undefined);
    const ref = { ...address, environmentId: joined.environmentId, chatId: "chat-1", watchId: crypto.randomUUID() };
    const opened = await call("open", ref);
    assert.equal(opened.error, undefined);
    assert.doesNotMatch(JSON.stringify(opened), /secret|private/);
    return ref;
  }
  const ref = await connect();
  const item = (index = 0) => ({
    messageId: last.id, index, asset: index === 0 ? attachment.id : file, token: crypto.randomUUID(),
  });
  const read = (url, range = "10-11") => serve(new Request(url, { headers: { range: "bytes=" + range } }));
  return { ...fixture, state, handle, connect, call, ref, item, approvals, scopes, reads, read, events };
}

test("an authenticated attachment gives only the active chat a temporary local media URL", async (t) => {
  const { fedora, ref, call, handle, item, approvals, scopes, commands, read, reads } = await setup(t);
  const input = item();
  assert.ok((await handle({}, "media", ref, input)).error);
  for (const wrong of ["machineId", "chatId", "watchId", "connectionId", "environmentId"])
    assert.ok((await call("media", { ...ref, [wrong]: "other" }, input)).error);
  assert.ok((await call("media", ref, { ...input, asset: "another" })).error);
  assert.ok((await call("media", ref, { ...input, messageId: "another" })).error);
  assert.equal(commands.length, 0);
  const result = await call("media", ref, { ...input, url: "https://untrusted.invalid", path: "/etc/other" });
  assert.match(result.url, /^syl-media:\/\/preview\/[\w-]+$/);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|ts\.net/);
  assert.equal((await read(result.url + "?redirect=1")).status, 404);
  assert.equal(reads.length, 0);
  assert.equal(await (await read(result.url)).text(), "ab");
  assert.deepEqual(approvals, []);
  assert.deepEqual(scopes, ["orchestration:read orchestration:operate"]);
  assert.deepEqual(commands, [{
    machine: fedora.id, tag: "assets.createUrl",
    payload: { resource: {
      _tag: "attachment", attachmentId: "movie", fileName: "clip.mp4", mimeType: "video/mp4", disposition: "inline",
    } },
  }]);
  assert.equal(reads[0].url, fedora.machine.origin + "/api/assets/private.sig1/clip.mp4");
  assert.equal(reads[0].options.headers.Range, "bytes=10-11");
  await call("releaseMedia", ref, input.token);
  assert.equal((await read(result.url)).status, 404);
});

test("recovery stays with the original message and file even if two resources share a revision", async (t) => {
  const { ref, call, item, state, read, approvals, commands, fedora, connect } = await setup(t);
  state.allow = true;
  const input = item();
  const first = await call("media", ref, input);
  assert.equal(await (await read(first.url)).text(), "ab");
  const other = await call("media", ref, { ...item(1), previewId: input.token });
  assert.equal(other.url, undefined);
  assert.ok(other.error);
  assert.equal(approvals.length, 0);
  assert.equal(commands.length, 1);
  assert.equal(await (await read(first.url)).text(), "ab");

  await call("disconnect", ref);
  const last = fedora.histories.get("chat-1").messages.at(-1);
  last.attachments = [{ ...attachment, id: "other-clip" }];
  const next = await connect();
  const replacement = { ...item(), asset: "other-clip" };
  const retry = await call("media", next, { ...replacement, previewId: input.token });
  assert.equal(retry.url, undefined);
  assert.ok(retry.error);
  assert.equal(commands.length, 1);
  assert.ok((await call("media", next, replacement)).url);
});

for (const mode of ["Retry", "Reconnect"]) {
  test(mode + " preserves the original attachment ETag across fresh URLs until closed", async (t) => {
    const { ref, item, call, connect, state, read, reads } = await setup(t);
    state.revision = undefined;
    state.etag = '"original"';
    let address = ref;
    let input = item();
    const previewId = input.token;
    const first = await call("media", address, input);
    assert.equal(await (await read(first.url)).text(), "ab");
    async function recover() {
      if (mode === "Reconnect") {
        await call("disconnect", address);
        address = await connect();
      } else await call("releaseMedia", address, input.token);
      input = { ...item(), previewId };
      const previousUrl = reads.at(-1).url;
      const reply = await call("media", address, input);
      assert.notEqual(reads.at(-1).url, previousUrl, "each attempt must use a newly signed URL");
      assert.doesNotMatch(JSON.stringify(reply), /original|replacement|private/);
      return reply;
    }
    let pulled = 0;
    state.body = () => new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(attachment.sizeBytes).fill(99));
        controller.close();
      },
    }, { highWaterMark: 0 });
    for (const tag of ['"replacement"', undefined, 'W/"original"', '"replacement"']) {
      state.etag = tag;
      const renewed = await recover();
      assert.equal(renewed.url, undefined, "unexpected recovery with " + tag);
      assert.equal(renewed.invalid, true);
      assert.match(renewed.error, /close this preview/i);
      assert.equal(pulled, 0);
    }
    state.body = undefined;
    state.hold = () => { throw new Error("Connection interrupted"); };
    const interrupted = await recover();
    assert.ok(interrupted.error && !interrupted.invalid);
    state.hold = undefined;
    state.etag = '"original"';
    const renewed = await recover();
    const before = reads.length;
    const firstRange = await read(renewed.url, "0-");
    assert.equal(firstRange.status, 206);
    assert.equal(firstRange.headers.has("etag"), false);
    assert.equal((await firstRange.arrayBuffer()).byteLength, 1024);
    assert.equal(reads.length, before, "downloaded the verified first range twice");
    state.etag = '"replacement"';
    assert.equal((await read(renewed.url)).status, 502);
    await call("releaseMedia", address, input.token);
    const fresh = await call("media", address, item());
    assert.equal(await (await read(fresh.url)).text(), "ab");
  });
}

test("disconnect during verification cannot deliver a late URL or reset the pin", async (t) => {
  const { ref, item, call, state, read, connect } = await setup(t);
  state.etag = '"original"';
  const input = item();
  const first = await call("media", ref, input);
  assert.equal((await read(first.url)).status, 206);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  state.hold = (signal) => { entered.resolve(signal); return resume.promise; };
  const retry = (address) => call("media", address, { ...item(), previewId: input.token });
  const pending = retry(ref);
  const signal = await Promise.race([entered.promise, pending]);
  assert.ok(signal instanceof AbortSignal);
  await call("disconnect", ref);
  assert.equal(signal.aborted, true);
  resume.resolve();
  assert.equal((await pending).url, undefined);
  state.hold = undefined;
  state.etag = undefined;
  assert.equal((await retry(await connect())).invalid, true);
});

test("an attachment without a strong original validator requires a fresh preview", async (t) => {
  const { ref, item, call, state, read, connect } = await setup(t);
  state.revision = undefined;
  let address = ref;
  for (const tag of [undefined, 'W/"weak"', "unquoted", '"a", "b"']) {
    state.etag = tag;
    const input = item();
    const first = await call("media", address, input);
    assert.equal(await (await read(first.url)).text(), "ab");
    await call("releaseMedia", address, input.token);
    const retry = () => call("media", address, { ...item(), previewId: input.token });
    assert.match((await retry()).error, /close this preview/i);
    await call("disconnect", address);
    address = await connect();
    state.etag = '"later"';
    state.revision = "later";
    assert.match((await retry()).error, /close this preview/i);
    state.revision = undefined;
  }
});

test("a stable asset revision allows recovery without an ETag and cannot disappear", async (t) => {
  const { ref, item, call, state, read } = await setup(t);
  const input = item();
  const first = await call("media", ref, input);
  assert.equal(await (await read(first.url)).text(), "ab");
  const retry = () => call("media", ref, { ...item(), previewId: input.token });
  assert.equal(await (await read((await retry()).url)).text(), "ab");
  for (const revision of [undefined, "replacement"]) {
    state.revision = revision;
    assert.match((await retry()).error, /file changed/i);
  }
});

test("project links need a separate grant, valid only for this chat on this host", async (t) => {
  const { ref, call, item, approvals, scopes, commands, state, connect, read } = await setup(t);
  assert.ok((await call("media", ref, { ...item(1), asset: "other.mp4" })).error);
  assert.equal(approvals.length, 0);
  assert.match((await call("media", ref, item(1))).error, /canceled/);
  assert.deepEqual(approvals, [{ label: "Fedora", title: "Map the shoreline", root: "/work/notes", path: file }]);
  assert.equal(scopes.length, 1);
  state.allow = true;
  state.grant = false;
  assert.ok((await call("media", ref, item(1))).error);
  assert.equal(commands.length, 0);
  state.grant = true;
  const opened = await call("media", ref, item(1));
  assert.ok(opened.url, opened.error);
  assert.equal(scopes.at(-1), "orchestration:read filesystem:read");
  assert.deepEqual(commands.at(-1).payload.resource, { _tag: "draft-workspace-file", cwd: "/work/notes", path: file });
  const again = await call("media", ref, item(1));
  assert.ok(again.url, again.error);
  assert.equal(approvals.length, 3);
  assert.equal((await read(opened.url)).status, 404);
  await call("leave", ref);
  assert.equal((await read(again.url)).status, 404);
  const fresh = { ...ref, watchId: crypto.randomUUID() };
  await call("open", fresh);
  assert.ok((await call("media", fresh, item(1))).url);
  assert.equal(approvals.length, 4);
  await call("disconnect", fresh);
  state.allow = false;
  const next = await connect();
  assert.match((await call("media", next, item(1))).error, /canceled/);
  assert.equal(approvals.length, 5);
});

for (const [first, second] of [["file", "media"], ["media", "file"]]) {
  test("project " + first + " approval does not authorize " + second + " previews in the same watch", async (t) => {
    const { ref, call, item, approvals, commands, scopes, state, read, fedora } = await setup(t);
    const text = { path: "public/notes.txt", line: 1 };
    const preview = (kind, watch = ref) => call(kind, watch, kind === "media" ? item(1) : text);

    state.allow = first === "media";
    state.allowFile = first === "file";
    assert.equal((await preview(first)).error, undefined);
    const denied = await preview(second);
    const paths = { file: text.path, media: file };
    assert.deepEqual(approvals.map((info) => info.path), [paths[first], paths[second]]);
    assert.match(denied.error, /canceled/);
    assert.equal(commands.length, 1);

    state.allow = true;
    state.allowFile = true;
    assert.equal((await preview(second)).error, undefined);
    state.allow = false;
    state.allowFile = false;
    assert.equal((await preview("file")).contents, "notes");
    const { url } = await preview("media");
    assert.equal(await (await read(url)).text(), "ab");
    assert.equal(approvals.length, 3);
    assert.deepEqual(scopes.slice(1), ["orchestration:read filesystem:read", "orchestration:read filesystem:read"]);

    assert.deepEqual(await call("leave", ref), {});
    assert.equal(fedora.sockets.size, 1);
    assert.equal((await read(url)).status, 404);
    const fresh = { ...ref, watchId: crypto.randomUUID() };
    assert.equal((await call("open", fresh)).error, undefined);
    assert.match((await preview("file", fresh)).error, /canceled/);
    assert.match((await preview("media", fresh)).error, /canceled/);
    assert.equal(approvals.length, 5);
  });
}

for (const change of ["project moves", "chat closes"]) {
  test("both project grants end when the " + change + " even if the chat later returns", async (t) => {
    const { ref, call, item, state, read, fedora, approvals } = await setup(t);
    const text = () => call("file", ref, { path: "public/notes.txt", line: 1 });
    const video = () => call("media", ref, item(1));
    state.allow = state.allowFile = true;
    assert.equal((await text()).contents, "notes");
    const { url } = await video();
    assert.equal(await (await read(url)).text(), "ab");
    const shell = [...fedora.sockets].find((s) => s.stream === "shell");
    const update = (changed) => {
      if (change === "chat closes") {
        const { thread } = fedora.histories.get("chat-1");
        thread.settledOverride = changed ? "settled" : null;
        fedora.emit(thread);
      } else {
        const project = fedora.shell.projects[0];
        project.workspaceRoot = changed ? "/new" : "/work/notes";
        shell.chunk({ kind: "project.updated", sequence: ++fedora.shell.snapshotSequence, project });
      }
    };
    update(true);
    assert.equal((await read(url)).status, 404);
    assert.equal(fedora.sockets.size, 2);
    state.allow = state.allowFile = false;
    update(false);
    assert.equal((await read(url)).status, 404);
    assert.match((await text()).error, /canceled/);
    assert.match((await video()).error, /canceled/);
    assert.equal(approvals.length, 4);
  });

  test("both project previews end when the " + change + " and returns in one shell chunk", async (t) => {
    const { ref, call, item, state, read, reads, fedora, approvals, events } = await setup(t);
    const text = () => call("file", ref, { path: "public/notes.txt", line: 1 });
    const shell = [...fedora.sockets].find((s) => s.stream === "shell");
    const update = (changed) => {
      const sequence = ++fedora.shell.snapshotSequence;
      if (change === "chat closes") {
        const { thread } = fedora.histories.get(ref.chatId);
        return { kind: "thread.updated", location: "active", sequence,
          thread: { ...thread, settledOverride: changed ? "settled" : null } };
      }
      const project = fedora.shell.projects[0];
      return { kind: "project.updated", sequence,
        project: { ...project, workspaceRoot: changed ? "/new" : project.workspaceRoot } };
    };
    // Put the watched row last so the reversal leaves even catalog ordering unchanged.
    const stale = update(true);
    shell.chunk(update(false));
    events.length = 0;
    state.allow = state.allowFile = true;
    assert.equal((await text()).contents, "notes");
    const input = item(1);
    const { url } = await call("media", ref, input);
    state.allow = state.allowFile = false;
    shell.chunk(stale, update(false));
    assert.equal(await (await read(url)).text(), "ab");
    assert.equal((await text()).contents, "notes");
    assert.deepEqual(events, []);

    shell.chunk(update(true), update(false));
    const result = await read(url);
    assert.deepEqual([result.status, (await result.arrayBuffer()).byteLength], [404, 0]);
    assert.equal(reads.length, 1);
    assert.equal(fedora.sockets.size, 2);
    assert.match((await text()).error, /canceled/);
    assert.match((await call("media", ref, item(1))).error, /canceled/);
    assert.deepEqual(approvals.map((info) => info.path), ["public/notes.txt", file, "public/notes.txt", file]);
    assert.deepEqual(events, [
      { ...ref, previewRevoked: true },
      { ...ref, mediaRevoked: input.token },
    ]);
  });
}

test("a denied project check expires the chat and allows a fresh connection", async (t) => {
  const { fedora, ref, call, item, state, events, connect, scopes } = await setup(t);
  state.allow = true;
  fedora.denyProjects = true;
  const result = await call("media", ref, item(1));
  assert.deepEqual(events, [{
    machineId: ref.machineId, connectionId: ref.connectionId, environmentId: ref.environmentId,
    error: "Live access expired.",
  }]);
  assert.equal(result.error, events[0].error);
  assert.equal(fedora.sockets.size, 0);
  assert.equal(scopes.length, 1);
  fedora.denyProjects = false;
  assert.ok((await call("media", await connect(), item(1))).url);
});

test("a denied file ticket and an expired file grant leave the chat usable", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { fedora, ref, call, item, state, events, approvals } = await setup(t);
  state.allow = true;
  state.denyTicket = true;
  assert.match((await call("media", ref, item(1))).error, /file read permission/);
  assert.equal(fedora.sockets.size, 2);
  assert.ok((await call("media", ref, item())).url);
  state.denyTicket = false;
  state.fileSeconds = 1;
  assert.ok((await call("media", ref, item(1))).url);
  now += 1000;
  assert.match((await call("media", ref, item(1))).error, /file read permission/);
  assert.equal(fedora.sockets.size, 2);
  assert.ok((await call("media", ref, item(1))).url);
  assert.equal(approvals.length, 3);
  assert.deepEqual(events, []);
});

test("losing the media grant retires only the matching project preview", async (t) => {
  const { ref, call, item, state, read, events, fedora, approvals } = await setup(t);
  const text = () => call("file", ref, { path: "public/notes.txt", line: 1 });
  state.allow = state.allowFile = true;
  assert.equal((await text()).contents, "notes");
  const other = new Set(fedora.sockets);
  const input = item(1);
  const { url } = await call("media", ref, input);
  const dropGrant = () => [...fedora.sockets].find((s) => !other.has(s)).drop();
  assert.equal(await (await read(url)).text(), "ab");
  dropGrant();
  const retired = await read(url);
  assert.equal(retired.status, 404);
  assert.equal((await retired.arrayBuffer()).byteLength, 0);
  assert.deepEqual(events, [{ ...ref, mediaRevoked: input.token }]);
  state.allow = state.allowFile = false;
  assert.equal((await text()).contents, "notes");
  assert.match((await call("media", ref, item(1))).error, /canceled/);
  assert.equal(approvals.length, 3);

  state.allow = true;
  assert.ok((await call("media", ref, item(1))).url);
  const attachment = await call("media", ref, item());
  dropGrant();
  assert.equal(events.length, 1);
  assert.equal(await (await read(attachment.url)).text(), "ab");
  assert.equal((await text()).contents, "notes");
});

test("a late project denial cannot retire a replacement connection", async (t) => {
  const { fedora, ref, call, item, state, events, connect } = await setup(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  fedora.delayProjects = () => { entered.resolve(); return resume.promise; };
  state.allow = true;
  const pending = call("media", ref, item(1));
  await entered.promise;
  await call("disconnect", ref);
  const next = await connect();
  fedora.denyProjects = true;
  resume.resolve();
  assert.ok((await pending).error);
  assert.deepEqual(events, []);
  assert.equal(fedora.sockets.size, 2);
  assert.ok((await call("media", next, item())).url);
});

test("chat credentials expiring during a media read revoke the preview and both sockets", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { fedora, ref, call, item, state, events, read } = await setup(t);
  const { url } = await call("media", ref, item());
  state.hold = () => { now += 3_600_000; };
  assert.equal((await read(url)).status, 502);
  assert.equal((await read(url)).status, 404);
  assert.equal(fedora.sockets.size, 0);
  assert.deepEqual(events.map((event) => event.error), ["Live access expired."]);
});

test("a moved root or changed host blocks file pairing even after approval", async (t) => {
  const { fedora, ref, call, item, state, scopes, commands } = await setup(t);
  state.allow = true;
  fedora.environment.environmentId = "replacement";
  assert.ok((await call("media", ref, item(1))).error);
  fedora.environment.environmentId = ref.environmentId;
  fedora.shell.projects[0].workspaceRoot = "/other";
  assert.ok((await call("media", ref, item(1))).error);
  assert.equal(scopes.length, 1);
  assert.deepEqual(commands, []);
});

test("disconnect revokes a URL immediately and drops late bytes", async (t) => {
  const { ref, call, item, state, read } = await setup(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  state.hold = (signal) => { entered.resolve(signal); return resume.promise; };
  const { url } = await call("media", ref, item());
  const pending = read(url);
  const signal = await entered.promise;
  await call("disconnect", ref);
  assert.equal(signal.aborted, true);
  resume.resolve();
  assert.equal((await pending).status, 502);
  assert.equal((await read(url)).status, 404);
});

test("No project cannot preview arbitrary files in the shared scratch directory", async (t) => {
  const { fedora, ref, call } = await setup(t);
  const msg = fedora.histories.get("other").messages[0];
  msg.text = "[Movie](neighbor/clip.mp4)";
  msg.attachments = [attachment];
  const result = await call("open", { ...ref, chatId: "other", watchId: crypto.randomUUID() });
  assert.deepEqual(result.view.messages[0].media.map((item) => item.id), ["movie"]);
});

test("closing during file approval cannot pair or mint a late preview", async (t) => {
  const { ref, state, call, item, approvals, commands, scopes } = await setup(t);
  const answer = Promise.withResolvers();
  state.allow = answer.promise;
  const input = item(1);
  const pending = call("media", ref, input);
  assert.equal(approvals.length, 1);
  await call("releaseMedia", ref, input.token);
  answer.resolve(true);
  assert.ok((await pending).error);
  assert.deepEqual(commands, []);
  assert.equal(scopes.length, 1);
});
