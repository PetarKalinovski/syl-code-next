import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { dirname } from "node:path";
import { attachRemotes } from "../desktop/remote-ipc.mjs";
import { attachmentFixture, photo } from "../desktop/attachment-fixture.mjs";
import { withAgentFiles } from "../src/agent-files.mjs";
import { checkedBytes, messageFiles } from "../src/attachments.mjs";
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
  await assert.rejects(withAgentFiles("Codex", [image, text], "Read", null, async (input, paths) => {
    [path] = paths;
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readFile(path), photo);
    assert.match(input, /"contents":"abc"/);
    assert.doesNotMatch(input, /iVBOR/);
    throw new Error("test failure");
  }), /test failure/);
  await assert.rejects(stat(path), { code: "ENOENT" });
  await withAgentFiles("Claude Code", [image], "Read", null, async (input, paths, stream) => {
    assert.ok(stream);
    assert.deepEqual(paths, []);
    const content = JSON.parse(input).message.content;
    assert.equal(content[1].source.data, photo.toString("base64"));
  });
  await assert.rejects(withAgentFiles("Claude Code", [{ ...text, bytes: Buffer.from([0, 1, 2]) }],
    "Read", null, assert.fail), /UTF-8 files/);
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

async function setup(t) {
  const fixture = attachmentFixture();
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
    assert.ok((await task).error);
    assert.equal(sent().length, 0);
    assert.equal(uploads.length, 1);
  });
}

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
  assert.equal(commands.filter(({ tag }) => tag === "projects.readFile").length, 1);
});

test("cleanup never removes an unrelated directory at a replaced temporary path", async (t) => {
  let path;
  await assert.rejects(withAgentFiles("Codex", [image], "Read", null, async (_, [copy]) => {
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

test("the provider becoming unavailable during upload prevents the remaining uploads and dispatch", async (t) => {
  const { fedora, reply, sent, uploads, pending } = await setup(t);
  fedora.hold = () => { fedora.config.providers[0].enabled = false; };
  assert.ok((await reply()).error);
  assert.equal(uploads.length, 1);
  assert.equal(sent().length, 0);
  assert.equal(pending.size, 0);
});
