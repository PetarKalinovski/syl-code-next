import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { attachFolders } from "../desktop/folder-ipc.mjs";

test("only the trusted page can start or cancel a clone, and leaving it stops Git", async () => {
  const contents = new EventEmitter();
  const trusted = {};
  let handle;
  let active;
  const access = {
    perform(action, root, path, options) {
      assert.equal(action, "clone");
      assert.equal(root, "/chosen");
      assert.equal(path, "/chosen/work");
      assert.equal(options.repository, "org/one");
      assert.equal(options.name, "one");
      active = options.signal;
      return new Promise((_, reject) => {
        active.addEventListener("abort", () => reject(new Error("cancelled")));
      });
    },
  };
  attachFolders({
    win: { webContents: contents },
    trusted: (event) => event === trusted,
    access: () => access,
    ipcMain: { handle: (name, operation) => {
      assert.equal(name, "syl:folders");
      handle = operation;
    } },
  });
  const start = (event) => handle(event, "clone", "/chosen", "/chosen/work", {
    name: "one", repository: "org/one", signal: false,
  });
  assert.match((await start({})).error, /unavailable/);
  assert.equal(active, undefined);
  const job = start(trusted);
  assert.match((await start(trusted)).error, /already/);
  await handle({}, "cancelClone");
  contents.emit("did-start-navigation", { isMainFrame: false });
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  assert.equal(active.aborted, false);
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.deepEqual(await job, { error: "cancelled" });
  const next = start(trusted);
  contents.emit("destroyed");
  assert.deepEqual(await next, { error: "cancelled" });
});
