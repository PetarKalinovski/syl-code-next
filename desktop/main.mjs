import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalFolders } from "../src/local-folders.mjs";

app.setName("Syl Code Next");
if (!app.commandLine.hasSwitch("user-data-dir"))
  app.setPath("userData", join(app.getPath("appData"), "Syl Code Next"));
const page = join(import.meta.dirname, "index.html");

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    title: "Syl Code Next",
    width: 1170,
    height: 810,
    minWidth: 360,
    minHeight: 390,
    backgroundColor: "#1c1c21",
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: "syl-local",
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));

  const roots = new Map();
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) roots.clear();
  });

  ipcMain.handle("syl:folders", async (event, action, root, path, names) => {
    if (
      event.sender !== contents ||
      event.senderFrame !== contents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href
    ) {
      return { error: "Folder access is unavailable here." };
    }
    try {
      if (action === "choose") {
        const result = await dialog.showOpenDialog(win, {
          title: "Choose a folder to browse",
          buttonLabel: "Choose folder",
          properties: ["openDirectory"],
        });
        if (result.canceled) return { value: null };
        const scope = await createLocalFolders(result.filePaths[0]);
        roots.set(scope.root, scope);
        return { value: scope.root };
      }
      const scope = roots.get(root);
      if (!scope) return { error: "Choose a folder on this computer first." };
      if (action === "list") return { value: await scope.list(path) };
      if (action === "open") return { value: await scope.open(path) };
      if (action === "create") return { value: await scope.create(path, names) };
      return { error: "Unknown folder action." };
    } catch (error) {
      return { error: error.message || "Could not access this folder." };
    }
  });
  app.on("window-all-closed", () => app.quit());
  win.once("ready-to-show", () => win.show());
  await win.loadFile(page);
});
