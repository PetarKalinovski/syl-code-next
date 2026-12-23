// Checks load this before the app. The computer running them is often in use,
// so no window may appear or take focus. The page still draws and accepts input.
const { app, BrowserWindow, dialog, shell } = require("electron");

if (process.platform === "darwin") app.setActivationPolicy("prohibited");

// Record what the system reports, whatever the app is told below. launchApp
// fails a check whose window was ever on screen or in front.
const { isVisible, isFocused } = BrowserWindow.prototype;
globalThis.windowsSeen = 0;
globalThis.lookForWindows = () => {
  for (const win of BrowserWindow.getAllWindows())
    if (isVisible.call(win) || isFocused.call(win)) globalThis.windowsSeen++;
  return globalThis.windowsSeen;
};
setInterval(globalThis.lookForWindows, 50).unref();

const shown = new WeakSet();
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = function () {
  shown.add(this);
  this.emit("show");
};
BrowserWindow.prototype.hide = function () {
  shown.delete(this);
  this.emit("hide");
};
BrowserWindow.prototype.isVisible = function () { return shown.has(this); };
BrowserWindow.prototype.focus = () => {};

// A check supplies its own answer before the app uses one of these.
for (const [host, names] of [
  [dialog, ["showMessageBox", "showOpenDialog", "showSaveDialog", "showErrorBox"]],
  [shell, ["openExternal", "openPath", "showItemInFolder"]],
])
  for (const name of names)
    host[name] = (...args) => {
      const detail = args.filter((arg) => typeof arg === "string").join(" ");
      throw new Error(`The check did not replace ${name}. ${detail}`);
    };
