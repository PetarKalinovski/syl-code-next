import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { keepWorking, saveBounds, savedBounds, withoutReload } from "../desktop/window.mjs";

const screens = [{ workArea: { x: 0, y: 25, width: 1440, height: 875 } }];

test("the window opens where it was, unless that screen is gone", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "syl-window-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.deepEqual(savedBounds(dir, screens), {});
  const bounds = { x: 100, y: 60, width: 900, height: 700 };
  saveBounds(dir, { getNormalBounds: () => bounds, isMaximized: () => false });
  assert.deepEqual(savedBounds(dir, screens), bounds);
  saveBounds(dir, { getNormalBounds: () => ({ ...bounds, x: 1900 }), isMaximized: () => true });
  assert.deepEqual(savedBounds(dir, screens), { width: 900, height: 700, maximized: true });
  assert.deepEqual(savedBounds(dir, [...screens, { workArea: { x: 1440, y: 0, width: 1920, height: 1080 } }]),
    { ...bounds, x: 1900, maximized: true });
  for (const broken of ["", "null", "[]", '{"x":0,"y":30,"width":10,"height":10}', '{"x":"0","y":30,"width":900,"height":700}']) {
    await writeFile(join(dir, "window.json"), broken);
    assert.deepEqual(savedBounds(dir, screens), {}, broken);
  }
  // A profile that can't be written doesn't keep the window open.
  saveBounds(join(dir, "missing"), { getNormalBounds: () => bounds, isMaximized: () => false });
  assert.match(await readFile(join(dir, "window.json"), "utf8"), /"0"/);
});

test("the packaged menu can't reload the app", () => {
  const items = [{ role: "editmenu" }, { role: "viewmenu", submenu: { items: [{ role: "reload" }] } }, { role: "windowmenu" }];
  const menu = withoutReload(items);
  assert.deepEqual([menu[0], menu[2]], [items[0], items[2]]);
  assert.deepEqual(menu[1].submenu.map(({ role }) => role), ["resetZoom", "zoomIn", "zoomOut", undefined, "togglefullscreen"]);
});

const settled = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

function desktop(platform, { working = false, full = false } = {}) {
  const log = [], asked = [];
  const event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  const state = { working };
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isFullScreen: () => full, show: () => log.push("show"), hide: () => log.push("hide"),
    setFullScreen(value) { log.push("full " + value); win.emit("leave-full-screen"); },
  });
  const app = Object.assign(new EventEmitter(), { quit() { log.push("quit"); return quit(); } });
  const dialog = { showMessageBox: () => new Promise((resolve, reject) => asked.push((response) =>
    response instanceof Error ? reject(response) : resolve({ response }))) };
  keepWorking({ app, win, dialog, working: () => state.working, save: () => log.push("save"), platform,
    async finish() { await new Promise(setImmediate); log.push("replies saved"); } });
  const send = (target, name) => { const e = event(); target.emit(name, e); return e.prevented; };
  function quit() { return send(app, "before-quit") || send(win, "close"); }
  return { log, asked, state, app, win, quit, close: () => send(win, "close") };
}

test("closing the window of a Mac app keeps it running, and opening it again shows it", () => {
  const mac = desktop("darwin", { working: true });
  assert.equal(mac.close(), true);
  mac.app.emit("activate");
  assert.deepEqual(mac.log, ["save", "hide", "show"]);
  assert.equal(mac.asked.length, 0);
  const full = desktop("darwin", { full: true });
  assert.equal(full.close(), true);
  assert.deepEqual(full.log, ["save", "full false", "hide"]);
  const linux = desktop("linux");
  assert.equal(linux.close(), false);
  assert.deepEqual(linux.log, ["save"]);
});

for (const platform of ["darwin", "linux"])
  test(`quitting on ${platform} asks first while something works`, async () => {
    const idle = desktop(platform);
    assert.equal(idle.quit(), false);
    assert.equal(idle.asked.length, 0);

    const busy = desktop(platform, { working: true });
    assert.equal(busy.quit(), true);
    assert.equal(busy.quit(), true);
    assert.equal(busy.asked.length, 1, "One question at a time");
    busy.asked[0](0);
    await settled();
    assert.ok(!busy.log.includes("quit"));
    assert.equal(busy.quit(), true);
    // Without an answer nothing stops.
    busy.asked[1](new Error("The question couldn't be shown."));
    await settled();
    assert.ok(!busy.log.includes("replies saved") && !busy.log.includes("quit"));
    assert.equal(busy.quit(), true);
    busy.asked[2](1);
    // Asking to quit again while the replies end asks no second question.
    assert.equal(busy.quit(), true);
    await settled();
    assert.equal(busy.asked.length, 3);
    assert.deepEqual(busy.log.slice(-3), ["replies saved", "quit", "save"]);
  });

test("closing the last window elsewhere asks as well, because that quits", async () => {
  const linux = desktop("linux", { working: true });
  assert.equal(linux.close(), true);
  linux.asked[0](1);
  await settled();
  assert.deepEqual(linux.log, ["save", "show", "replies saved", "quit", "save"]);
});
