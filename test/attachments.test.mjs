import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { previewFile } from "../src/change-files.mjs";
import { feedbackAttachment } from "../desktop/remote-chat.mjs";
import { attachRemotes } from "../desktop/remote-ipc.mjs";
import { attachmentFixture, photo } from "../desktop/attachment-fixture.mjs";
import { withAgentFiles } from "../src/agent-files.mjs";
import { checkedBytes, frameTime, messageFiles } from "../src/attachments.mjs";
import { phoneDrafts } from "../src/phone-drafts.mjs";

const image = { name: "frame.png", sizeBytes: photo.length, type: "image", mimeType: "image/png", bytes: photo };
const text = { name: "snippet.txt", type: "file", mimeType: "text/plain", sizeBytes: 3, bytes: Buffer.from("abc") };

test("file selections have finite bounds and carry no arbitrary metadata into history", () => {
  for (const patch of [{ name: "../unsafe" }, { name: "a\\b" }, { name: "abc\u202etxt" },
    { mimeType: "image/svg+xml" }, { sizeBytes: 0 }, { sizeBytes: 10 * 1024 * 1024 + 1 }, { bytes: photo.slice(2) }])
    assert.throws(() => checkedBytes([{ ...image, ...patch }]));
  assert.throws(() => checkedBytes(Array(9).fill(text)), /eight/);
  assert.throws(() => checkedBytes([{ ...text, sizeBytes: 21 * 1024 * 1024 }]), /20 MiB/);
  const files = messageFiles({ attachments: [{ ...image, id: "secret", dataUrl: "secret", signedUrl: "private" }] });
  assert.deepEqual(files, [{ name: image.name, type: image.type, mimeType: image.mimeType, sizeBytes: photo.length }]);
});

test("Codex uses a private temporary copy even if the turn fails. Claude streams the same bytes on stdin", async () => {
  let path;
  await assert.rejects(withAgentFiles("Codex", [image, text], () => "Read", null, async (input, paths) => {
    [path] = paths;
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readFile(path), photo);
    assert.match(input, /"contents":"abc"/);
    assert.doesNotMatch(input, /iVBOR/);
    throw new Error("test failure");
  }), /test failure/);
  await assert.rejects(stat(path), { code: "ENOENT" });
  await withAgentFiles("Claude Code", [image], () => "Read", null, async (input, paths, stream) => {
    assert.ok(stream);
    assert.deepEqual(paths, []);
    const content = JSON.parse(input).message.content;
    assert.equal(content[1].source.data, photo.toString("base64"));
  });
  await assert.rejects(withAgentFiles("Claude Code", [{ ...text, bytes: Buffer.from([0, 1, 2]) }],
    () => "Read", null, assert.fail), /UTF-8 files/);
});

test("phone recovery restores text and a missing-file warning without file names, IDs, bytes or URLs", () => {
  let value = null;
  const storage = { getItem: () => value, setItem: (_, next) => { value = next; } };
  const drafts = phoneDrafts(storage, () => {});
  drafts.enable();
  drafts.save("fedora-1", "same", { text: "Please check", files: [image], fileTarget: { key: "secret" } });
  assert.doesNotMatch(value, /secret|frame.png|bytes|image|signature/);
  const recovered = phoneDrafts(storage, () => {});
  assert.deepEqual(recovered.get("fedora-1", "same"),
    { text: "Please check", environment: undefined, missingFiles: true });
  assert.equal(recovered.get("pi", "same"), undefined);
});

async function setup(t, fixture = attachmentFixture()) {
  const contents = new EventEmitter();
  const updates = [];
  contents.isDestroyed = () => false;
  contents.send = (_, payload) => updates.push(payload);
  let invoke;
  const event = {};
  attachRemotes({
    ...fixture, contents, trusted: (e) => e === event, approveFile: () => true,
    ipcMain: { handle(_, callback) { invoke = callback; } },
  });
  const call = (...args) => invoke(event, ...args);
  const ref = { machineId: fixture.fedora.id, connectionId: crypto.randomUUID() };
  const { environmentId, catalog } = await call("connect", ref);
  Object.assign(ref, { environmentId, chatId: "chat-1", watchId: crypto.randomUUID() });
  const { view, destination } = await call("open", ref);
  ref.destination = destination;
  t.after(() => {
    contents.emit("destroyed");
    assert.deepEqual(fixture.errors, []);
    assert.doesNotMatch(JSON.stringify(updates), /signature|secret-|hidden command|private failure|iVBOR/);
  });
  const reply = () => call("reply", ref, { text: "Check this", id: crypto.randomUUID(), files: [image, text] });
  const sent = () => fixture.commands.filter((x) => x.payload.type === "message.dispatch");
  return { ...fixture, catalog, call, invoke, ref, updates, view, reply, sent };
}

test("uploads use only the selected host. The dispatch contains validated metadata and no file bytes", async (t) => {
  const { call, ref, reply, uploads, updates, sent, pending, view } = await setup(t);
  assert.deepEqual(view.tools, [{ id: "command-1", label: "Command output · exit 0" }]);
  assert.equal((await call("tool", ref, "command-1")).output, "2 tests passed\n0 failed");
  assert.equal((await call("tool", ref, "other")).output, undefined);
  assert.deepEqual(await reply(), {});
  assert.deepEqual(uploads.map((u) => u.machine), ["fedora-1", "fedora-1"]);
  assert.deepEqual(uploads.map((u) => u.bytes), [photo, text.bytes]);
  assert.equal(sent().length, 1);
  assert.deepEqual(sent()[0].payload.attachments.map((a) => a.name), [image.name, text.name]);
  assert.doesNotMatch(JSON.stringify(sent()), /signature|bytes|secret-/);
  assert.deepEqual(updates.filter((e) => e.upload).map((e) => e.upload.done), [0, 1, 1, 2]);
  assert.equal(pending.size, 0);
});

test("unsafe upload URLs and rejected POSTs block the whole message. Retry sends once", async (t) => {
  const { fedora, reply, sent, uploads, pending } = await setup(t);
  for (const path of ["https://other.invalid", "//other", "/api/attachments/upload/../other",
    "/api/attachments/upload/sig?redirect=1", "/api/attachments/upload/slot.sig#x"]) {
    fedora.link = path;
    assert.match((await reply()).error, /Upload failed/);
    assert.equal(uploads.length, 0);
    assert.equal(pending.size, 0);
  }
  delete fedora.link;
  fedora.failUpload = true;
  assert.match((await reply()).error, /Upload failed/);
  assert.equal(sent().length, 0);
  assert.equal(pending.size, 0);
  fedora.failUpload = false;
  assert.deepEqual(await reply(), {});
  assert.equal(sent().length, 1);
});

for (const cause of ["project", "leave", "disconnect"]) {
  test("before dispatch a late " + cause + " change invalidates a file upload", async (t) => {
    const { fedora, call, ref, reply, sent, uploads } = await setup(t);
    const start = Promise.withResolvers(), release = Promise.withResolvers();
    fedora.hold = () => { start.resolve(); return release.promise; };
    const task = reply();
    await start.promise;
    if (cause === "project") fedora.shell.projects[0].workspaceRoot = "/elsewhere";
    else await call(cause, ref);
    release.resolve();
    const { error } = await task;
    assert.ok(error);
    if (cause === "leave") assert.match(error, /Upload stopped.*retry/);
    assert.equal(sent().length, 0);
    assert.equal(uploads.length, 1);
  });
}

test("hosts without a no-follow reader never receive a file request", async (t) => {
  const fixture = attachmentFixture();
  delete fixture.fedora.config.projectFileNoFollow;
  const { call, ref, commands } = await setup(t, fixture);
  const result = await call("file", ref, { path: "src/parse.js", line: 2 });
  assert.match(result.error, /without following links/);
  assert.equal(commands.length, 0);
});

test("losing only the file connection retires its preview without disturbing the chat", async (t) => {
  const { call, ref, fedora, updates, reply, sent } = await setup(t);
  const read = () => call("file", ref, { path: "src/parse.js", line: 2 });
  assert.match((await read()).contents, /return n/);
  const file = [...fedora.sockets].find((socket) => !socket.stream);
  file.drop();
  assert.deepEqual(updates.filter((event) => event.previewRevoked), [{
    machineId: ref.machineId, environmentId: ref.environmentId, connectionId: ref.connectionId,
    watchId: ref.watchId, chatId: ref.chatId, previewRevoked: true,
  }]);
  assert.equal(fedora.sockets.size, 2);
  assert.deepEqual(await reply(), {});
  assert.equal(sent().length, 1);
  assert.match((await read()).contents, /return n/);
  await call("leave", ref);
  assert.equal(updates.filter((event) => event.previewRevoked).length, 1);
});

test("remote previews use only the no-follow method for regular files, linked files and linked folders", async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "syl-remote-read-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { dev, ino } = await stat(folder, { bigint: true });
  const grant = { root: folder, path: folder, device: String(dev), inode: String(ino) };
  await mkdir(join(folder, "src"));
  await writeFile(join(folder, "src/main.txt"), "First\nSecond");
  await symlink("src/main.txt", join(folder, "link.txt"));
  await symlink("src", join(folder, "other"));
  const { fedora, call, ref, commands } = await setup(t);
  fedora.intercept = ({ tag, payload, exit }) => {
    if (tag !== "projects.readFileNoFollow") return false;
    assert.equal(payload.cwd, "/work/notes");
    const { relativePath } = payload;
    void previewFile(grant, relativePath).then(
      ({ contents }) => exit({ relativePath, contents, truncated: false }),
      () => exit({ relativePath, exists: false }),
    );
    return true;
  };
  const read = (path) => call("file", ref, { path, line: 2 });
  assert.equal((await read("src/main.txt")).contents, "First\nSecond");
  for (const path of ["link.txt", "other/main.txt"]) {
    const result = await read(path);
    assert.ok(result.error);
    assert.equal(result.contents, undefined);
  }
  assert.deepEqual(commands.map(({ tag }) => tag), Array(3).fill("projects.readFileNoFollow"));
});

test("project previews reject private paths, stale watches, forged hosts and roots", async (t) => {
  const { call, invoke, ref, commands, fedora } = await setup(t);
  const valid = { path: "src/parse.js", line: 2 };
  assert.ok((await invoke({}, "file", ref, valid)).error);
  for (const path of ["/etc/passwd", "secret/../../x", ".env", "%2e%2e/steal", "secrets.toml"])
    assert.ok((await call("file", ref, { path, line: 1 })).error);
  assert.ok((await call("file", { ...ref, watchId: crypto.randomUUID() }, valid)).error);
  assert.equal(commands.length, 0);
  assert.match((await call("file", ref, valid)).contents, /return n/);
  fedora.shell.projects[0].workspaceRoot = "/moved";
  assert.ok((await call("file", ref, valid)).error);
  assert.equal(commands.filter(({ tag }) => tag === "projects.readFileNoFollow").length, 1);
});

test("cleanup never removes an unrelated directory at a replaced temporary path", async (t) => {
  let path;
  await assert.rejects(withAgentFiles("Codex", [image], () => "Read", null, async (_, [copy]) => {
    path = copy;
    const folder = dirname(copy);
    await rename(folder, folder + ".moved");
    t.after(async () => {
      await unlink(copy.replace(folder, folder + ".moved"));
      await rmdir(folder + ".moved");
      await unlink(copy);
      await rmdir(folder);
    });
    await mkdir(folder);
    await writeFile(copy, "unrelated", { flag: "wx" });
  }), /Temporary files/);
  assert.equal(await readFile(path, "utf8"), "unrelated");
});

test("feedback uses the original frame timestamp, rounding across minutes and hours", () => {
  assert.equal(frameTime(0), "0:00.000");
  assert.equal(frameTime(3661.123), "1:01:01.123");
  assert.equal(frameTime(59.9999), "1:00.000");
});

test("feedback binds to the original draft, message, watch and live reader", async (t) => {
  const { ref, catalog, view } = await setup(t);
  const { destination, environmentId, connectionId } = ref;
  const reader = {
    ref, view, reader: destination, host: { environmentId, connectionId, catalog, live: true },
    draft: { text: "Keep this", destination },
  };
  const control = new AbortController();
  const event = { ref: { ...ref }, media: { name: "clip.mp4" }, messageId: view.messages[0].id, signal: control.signal };
  let shown = reader;
  const attached = [];
  const file = new File([photo], "frame.png", { type: "image/png" });
  const attach = feedbackAttachment(event, () => shown, (file, text) => {
    attached.push({ file, text });
    return { ok: true };
  });
  const item = { file, notes: "Check spacing", seconds: 1.25 };
  assert.ok(attach(item).ok);
  assert.deepEqual(attached, [{ file, text: "Keep this\n\nFeedback on clip.mp4 at 0:01.250\nCheck spacing" }]);
  shown = { ...reader, ref: { ...ref, machineId: "pi" } };
  assert.equal(attach(item).ok, false);
  shown = reader;
  ref.watchId = crypto.randomUUID();
  assert.equal(attach(item).ok, false);
  ref.watchId = event.ref.watchId;
  control.abort();
  assert.equal(attach(item).ok, false);
  assert.equal(attached.length, 1);
});

test("a new chat with a file never starts after its project folder changes during upload", async (t) => {
  const { ref, call, fedora, commands, uploads, pending } = await setup(t);
  const { projectId, workspaceRoot, instanceId, model } = ref.destination;
  fedora.hold = () => { fedora.shell.projects[0].workspaceRoot = "/elsewhere"; };
  const response = await call("launch", { ...ref, chatId: null }, {
    projectId, workspaceRoot, instanceId, model, files: [image], text: "Review",
    threadId: crypto.randomUUID(), messageId: crypto.randomUUID(), commandId: crypto.randomUUID(),
  });
  assert.ok(response.error);
  assert.equal(uploads.length, 1);
  assert.equal(pending.size, 0);
  assert.equal(commands.filter((item) => item.tag === "orchestration.launchThread").length, 0);
});

for (const move of ["newer project event", "delayed shell response"]) test(
  "a folder move in the " + move + " blocks a file launch",
  async (t) => {
    const { ref, call, fedora, commands, uploads, pending, updates } = await setup(t);
    const { projectId, workspaceRoot, instanceId, model } = ref.destination;
    const project = fedora.shell.projects[0];
    const captured = Promise.withResolvers(), release = Promise.withResolvers();
    fedora.hold = () => {
      if (move === "delayed shell response") project.workspaceRoot = "/moved";
      fedora.delayShell = () => { captured.resolve(); return release.promise; };
    };
    const launch = call("launch", { ...ref, chatId: null, watchId: crypto.randomUUID() }, {
      projectId, workspaceRoot, instanceId, model, files: [image], text: "Review",
      threadId: crypto.randomUUID(), messageId: crypto.randomUUID(), commandId: crypto.randomUUID(),
    });
    await captured.promise;
    project.workspaceRoot = move === "newer project event" ? "/moved" : workspaceRoot;
    project.title = "Updated notes";
    const shell = [...fedora.sockets].find((socket) => socket.stream === "shell");
    shell.chunk({ kind: "project.updated", sequence: ++fedora.shell.snapshotSequence, project });
    release.resolve();
    const result = await launch;
    const latest = updates.findLast((row) => row.catalog).catalog;
    assert.equal(latest.projects.find((p) => p.id === projectId).workspaceRoot, project.workspaceRoot);
    assert.equal(commands.filter((item) => item.tag === "orchestration.launchThread").length, 0);
    assert.ok(result.error);
    assert.equal(uploads.length, 1);
    assert.equal(pending.size, 0);
  },
);

test("the provider becoming unavailable during upload prevents the remaining uploads and dispatch", async (t) => {
  const { fedora, reply, sent, uploads, pending } = await setup(t);
  fedora.hold = () => { fedora.config.providers[0].enabled = false; };
  assert.ok((await reply()).error);
  assert.equal(uploads.length, 1);
  assert.equal(sent().length, 0);
  assert.equal(pending.size, 0);
});
