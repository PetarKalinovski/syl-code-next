import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile, readFile, symlink, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { attachChatFiles } from "../desktop/chat-files.mjs";
import { makeHandoff, maxHandoffBytes } from "../src/handoff.mjs";

const copy = makeHandoff({
  title: "A portable chat",
  history: [{ role: "user", text: "Keep it private." }],
});
async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "syl-chat-files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "conversation.sylchat");
  const trusted = {};
  let route;
  const dialog = {
    showOpenDialog: async () => ({ filePaths: [path] }),
    showSaveDialog: async () => ({ filePath: path }),
  };
  attachChatFiles({
    win: {},
    trusted: (e) => e === trusted,
    dialog,
    ipcMain: {
      handle(name, handler) {
        assert.equal(name, "syl:chat-file");
        route = handler;
      },
    },
  });
  return {
    path,
    directory,
    dialog,
    route,
    open: () => route(trusted, "open"),
    save: (chat = copy) => route(trusted, "save", chat),
  };
}

test("a private file round-trips, never overwrites and never takes a path from the page", async (t) => {
  const { path, directory, route, open, save } = await setup(t);
  assert.ok((await route({}, "save", copy)).error);
  assert.ok((await route({}, "open")).error);
  assert.ok((await save({ ...copy, path })).error);
  assert.deepEqual(await readdir(directory), []);
  assert.deepEqual(await save(), { value: true });
  assert.equal((await stat(path)).mode & 0o077, 0);
  assert.deepEqual(await open(), { value: copy });
  assert.ok((await save({ ...copy, title: "Replaced" })).error);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), copy);
});

test("chat files reject oversize, wrong format, changed selection and symbolic links", async (t) => {
  const { path, directory, open, save, dialog } = await setup(t);
  const privateFile = join(directory, "other.json");
  await writeFile(privateFile, JSON.stringify(copy));
  await symlink(privateFile, path);
  assert.ok((await open()).error);
  assert.ok((await save()).error);
  await rm(path);
  await writeFile(path, "{ private text }");
  const invalid = await open();
  assert.ok(invalid.error);
  assert.doesNotMatch(invalid.error, /private text/);
  await writeFile(path, Buffer.alloc(maxHandoffBytes + 1, 32));
  assert.match((await open()).error, /2 MiB/);
  dialog.showOpenDialog = async () => ({ filePaths: [privateFile] });
  assert.match((await open()).error, /sylchat/);
  dialog.showSaveDialog = async () => ({ filePath: join(directory, "copy.md") });
  assert.match((await save()).error, /sylchat/);
  assert.equal(await readFile(privateFile, "utf8"), JSON.stringify(copy));
});

test("an interrupted write leaves no partial file and the same name can be retried", async (t) => {
  const fixture = await setup(t);
  const handle = await open(fixture.directory, "r");
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  const original = prototype.writeFile;
  const injected = t.mock.method(prototype, "writeFile", async function () {
    await original.call(this, "incomplete");
    throw Object.assign(new Error("write interrupted"), { code: "EIO" });
  });
  assert.ok((await fixture.save()).error);
  assert.equal(injected.mock.callCount(), 1);
  injected.mock.restore();
  assert.deepEqual(await readdir(fixture.directory), []);
  assert.deepEqual(await fixture.save(), { value: true });
  assert.deepEqual(await fixture.open(), { value: copy });
});

test("a single chooser can be canceled without changing disk or returning a file", async (t) => {
  const { directory, open, save, dialog } = await setup(t);
  const choice = Promise.withResolvers();
  dialog.showOpenDialog = () => choice.promise;
  const pending = open();
  assert.ok((await save()).error);
  choice.resolve({ canceled: true });
  assert.deepEqual(await pending, { value: null });
  dialog.showSaveDialog = async () => ({ canceled: true });
  assert.deepEqual(await save(), { value: null });
  assert.deepEqual(await readdir(directory), []);
});
