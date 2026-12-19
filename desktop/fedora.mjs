import { BrowserWindow, ipcMain, session } from "electron";
import { restrictFedora } from "./fedora-network.mjs";
import { FedoraAccessDenied, FedoraGatewayError, fedoraConnection, gatewayHost } from "../src/fedora.mjs";

export function attachFedora(parent, trusted, profile) {
  let gateway;
  let live;
  let opening = false;
  let remote;

  function fedoraWindow(origin) {
    if (!remote) {
      remote = session.fromPartition("persist:syl-fedora");
      remote.setPermissionRequestHandler((_web, _name, respond) => respond(false));
      remote.setPermissionCheckHandler(() => false);
      remote.on("will-download", (event) => event.preventDefault());
      restrictFedora(remote.webRequest, origin);
    }
    if (live && !live.isDestroyed()) return live;
    const win = new BrowserWindow({
      title: "Fedora · Syl Connect",
      width: 1120,
      height: 820,
      backgroundColor: "#1c1c21",
      show: false,
      webPreferences: { session: remote, sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("page-title-updated", (e) => e.preventDefault());
    win.webContents.on("will-navigate", (e, url) => {
      if (new URL(url).origin !== origin) e.preventDefault();
    });
    win.on("closed", () => {
      if (live === win) live = undefined;
    });
    live = win;
    return win;
  }

  parent.on("closed", () => {
    if (live && !live.isDestroyed()) live.destroy();
  });

  async function openLive(id) {
    if (opening) throw new Error("Fedora is already opening.");
    opening = true;
    try {
      const getDestination = await gateway.prepareDestination(id);
      if (parent.isDestroyed()) return;
      const win = fedoraWindow(gateway.origin);
      try {
        await gateway.signIn((url, options) => remote.fetch(url, options));
        if (win.isDestroyed()) return;
        await win.loadURL(getDestination());
        win.show();
        win.focus();
      } catch (error) {
        if (!win.isDestroyed() && !win.isVisible()) win.destroy();
        if (error instanceof FedoraGatewayError) throw error;
        throw new Error("Couldn’t open the live Fedora window. Check Syl Connect and retry.");
      }
    } finally {
      opening = false;
    }
  }
  ipcMain.handle("syl:fedora", async (event, action, id) => {
    if (!trusted(event)) return { error: "Fedora is unavailable here." };
    try {
      gateway ??= fedoraConnection(gatewayHost(profile));
      if (action === "list") return { value: await gateway.list() };
      if (action === "read") return { value: await gateway.read(id) };
      if (action === "open") {
        await openLive(id);
        return { value: true };
      }
      throw new Error("Choose another Fedora action.");
    } catch (error) {
      return { error: error.message, denied: error instanceof FedoraAccessDenied };
    }
  });
}
