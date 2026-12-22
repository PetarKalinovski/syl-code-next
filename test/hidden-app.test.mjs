import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { appArguments } from "../desktop/hidden-app.mjs";

const root = join(import.meta.dirname, "..");

test("checks never open a window on the computer that runs them", async () => {
  // Any way to reach Electron has to name it, and any visible browser has to ask for one.
  const opens = (text) => /(?<![@.])\b_?electron\b|Electron\.app|headless:(?!\s*true\b)/.test(text);
  for (const text of ['import electron from "electron";\nspawn(electron, ["desktop/main.mjs"]);', 'import { _electron } from "playwright";',
    'spawn("npx", ["electron", "."]);', 'execSync("npx electron .");', 'execFile("node_modules/.bin/electron");', 'createRequire(url)("electron")',
    'spawn(join(dist, "Electron.app/Contents/MacOS/Electron"));', "chromium.launch({ headless: false })", "chromium.launch({ headless: !shown })"])
    assert.ok(opens(text), text);
  for (const text of ["chromium.launch({ headless: true })", "chromium.launch()", "if (process.versions.electron) return;"])
    assert.ok(!opens(text), text);

  const found = [];
  for (const folder of ["desktop", "phone", "prototype", "packaging", "scripts", "test"])
    for (const name of await readdir(join(root, folder), { recursive: true }))
      if (/\.(?:[cm]?js|sh|py)$/.test(name) && name !== "hidden-app.test.mjs" && opens(await readFile(join(root, folder, name), "utf8")))
        found.push(folder + "/" + name);
  // The app itself, the launcher for checks, and the installer build, which never starts the app.
  assert.deepEqual(found.sort(), ["desktop/fedora.mjs", "desktop/hidden-app.cjs", "desktop/hidden-app.mjs", "desktop/main.mjs",
    "desktop/preload.cjs", "packaging/build.mjs", "packaging/stage.mjs"], "Start the app with launchApp from desktop/hidden-app.mjs.");
});

test("the launcher for checks hides the app before it starts", async () => {
  const hidden = (args) => {
    const at = args.indexOf("-r");
    return at === 0 && args[1] === join(root, "desktop/hidden-app.cjs") && args.at(-1) === join(root, "desktop/main.mjs");
  };
  const args = appArguments("/tmp/profile");
  assert.ok(hidden(args));
  assert.ok(!hidden(args.slice(2)));

  // Stands in for Electron, so a window that does open can be tried without one.
  const code = await readFile(join(root, "desktop/hidden-app.cjs"), "utf8");
  const start = () => {
    const calls = [], windows = [], events = [];
    class BrowserWindow {
      static getAllWindows() { return windows; }
      constructor() { windows.push(this); }
      show() { this.visible = true; }
      showInactive() { this.visible = true; }
      focus() { this.focused = true; }
      isVisible() { return Boolean(this.visible); }
      isFocused() { return Boolean(this.focused); }
      emit(name) { events.push(name); }
    }
    const scope = {};
    const fake = { app: { setActivationPolicy: (policy) => calls.push(policy) }, BrowserWindow, dialog: {}, shell: {} };
    new Function("require", "globalThis", "setInterval", "process", code)(() => fake, scope, () => ({ unref() {} }), { platform: "darwin" });
    return { calls, events, scope, win: new BrowserWindow(), ...fake };
  };
  const app = start();
  assert.deepEqual(app.calls, ["prohibited"]);
  app.win.show();
  app.win.focus();
  assert.equal(app.win.isVisible(), true, "The app believes its window is shown.");
  assert.deepEqual(app.events, ["show"]);
  assert.equal(app.scope.lookForWindows(), 0, "The system never showed it.");
  assert.throws(() => app.shell.openExternal("https://example.org"), /did not replace openExternal/);
  for (const state of ["visible", "focused"]) {
    const { scope, win } = start();
    win[state] = true;
    assert.equal(scope.lookForWindows(), 1, "A window that is really " + state + " must be reported.");
    win[state] = false;
    assert.equal(scope.lookForWindows(), 1, "And stay reported.");
  }
});
