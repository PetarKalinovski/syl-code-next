import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const smallest = { width: 360, height: 390 };
const whole = (value) => Number.isSafeInteger(value) && Math.abs(value) < 100_000;

// Where the window was, as long as enough of it is on a screen that is still there.
export function savedBounds(profile, displays) {
  let bounds;
  try {
    bounds = JSON.parse(readFileSync(join(profile, "window.json"), "utf8"));
  } catch {
    return {};
  }
  const { x, y, width, height, maximized } = bounds ?? {};
  if (![x, y, width, height].every(whole) || width < smallest.width || height < smallest.height) return {};
  const visible = displays.some(({ workArea: area }) =>
    Math.min(x + width, area.x + area.width) - Math.max(x, area.x) >= 160 && y >= area.y - 1 && y < area.y + area.height - 80);
  return { width, height, ...(visible && { x, y }), ...(maximized === true && { maximized }) };
}

export function saveBounds(profile, win) {
  const file = join(profile, "window.json");
  try {
    writeFileSync(file + ".new", JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }), { mode: 0o600 });
    renameSync(file + ".new", file);
  } catch { /* The window opens at its usual size next time. */ }
}

// Reloading stops every reply, and nothing in the app needs it. An unpackaged copy keeps it.
export function withoutReload(items) {
  return items.map((item) => item.role !== "viewmenu" ? item : { label: "View", submenu: [
    { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
  ] });
}

// Closing the window of a Mac app doesn't quit it, so replies and tasks go on. Quitting while
// something works asks first, because that stops it.
// finish: ends the replies, so that what they wrote is saved with their chats.
export function keepWorking({ app, win, dialog, working, finish, save, platform = process.platform }) {
  let quitting = false, asking = false;
  async function ask() {
    if (asking) return;
    asking = true;
    win.show();
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: "question", message: "Quit while an agent is working?",
        detail: "Its reply stops. What it wrote and changed so far stays.",
        buttons: ["Cancel", "Quit"], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return;
      await finish();
      quitting = true;
    } catch {
      // Without an answer nothing stops.
      return;
    } finally {
      asking = false;
    }
    app.quit();
  }
  app.on("before-quit", (event) => {
    if (!quitting && !win.isDestroyed() && working()) {
      event.preventDefault();
      ask();
    } else quitting = true;
  });
  win.on("close", (event) => {
    save();
    if (quitting) return;
    if (platform === "darwin") {
      event.preventDefault();
      if (!win.isFullScreen()) return win.hide();
      // A full-screen window that hides leaves an empty screen behind.
      win.once("leave-full-screen", () => win.hide());
      win.setFullScreen(false);
    } else if (working()) {
      event.preventDefault();
      ask();
    }
  });
  app.on("activate", () => win.show());
}
