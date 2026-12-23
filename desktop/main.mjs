import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, screen, shell } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { attachUpdates, updateMenu } from "./update-ipc.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";
import { gatewayHost } from "../src/fedora.mjs";
import { attachRemotes } from "./remote-ipc.mjs";
import { attachFedora } from "./fedora.mjs";
import { attachLegacyImport } from "./legacy-ipc.mjs";
import { attachChatFiles } from "./chat-files.mjs";
import { attachTransfers } from "./transfer-ipc.mjs";
import { attachComputer } from "./computer-ipc.mjs";
import { attachTerminals } from "./terminal-ipc.mjs";
import { attachBranchReviews } from "./branch-ipc.mjs";
import { attachFolders } from "./folder-ipc.mjs";
import { agentAccounts } from "./agent-accounts.mjs";
import { agentStatus } from "./agent-status.mjs";
import { attachTasks } from "./task-ipc.mjs";
import { taskTools } from "./task-tools.mjs";
import { attachDictation } from "./dictation-permission.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { projectAccess } from "./projects.mjs";
import { webLink } from "../src/web-links.mjs";
import { attachHosting } from "./hosting.mjs";
import { attachLinkedChats } from "./linked-ipc.mjs";
import { keepWorking, saveBounds, savedBounds, withoutReload } from "./window.mjs";

protocol.registerSchemesAsPrivileged([{
  scheme: "syl-media",
  privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true, stream: true },
}]);
app.setName("Syl Code Next");
if (app.isPackaged && process.platform === "darwin") {
  const extras = ["/opt/homebrew/bin", join(app.getPath("home"), ".local/bin"), "/usr/local/bin"];
  process.env.PATH = [...new Set([...extras, ...(process.env.PATH ?? "").split(":").filter(Boolean)])].join(":");
}
if (!app.commandLine.hasSwitch("user-data-dir"))
  app.setPath("userData", join(app.getPath("appData"), "Syl Code Next"));
const page = join(import.meta.dirname, "index.html");

if (!app.requestSingleInstanceLock()) app.quit();
else
  app.whenReady().then(async () => {
    const { maximized, ...bounds } = savedBounds(app.getPath("userData"), screen.getAllDisplays());
    const win = new BrowserWindow({
      title: "Syl Code Next",
      icon: app.isPackaged && process.platform === "linux" ? join(process.resourcesPath, "../syl.png") : undefined,
      width: 1170,
      height: 810,
      ...bounds,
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
    let quiet = false, replying = false;
    app.on("second-instance", () => {
      if (quiet) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());

    const trusted = (event) =>
      event.sender === contents &&
      event.senderFrame === contents.mainFrame &&
      event.senderFrame?.url === pathToFileURL(page).href;
    // The page asks only after a click. The address is checked again here.
    ipcMain.handle("syl:open-link", async (event, url) => {
      const link = trusted(event) && webLink(url);
      return link ? shell.openExternal(link.href).then(() => true, () => false) : false;
    });
    attachDictation({ contents, trusted, ipcMain, page: pathToFileURL(page).href });
    const checkForUpdates = attachUpdates({
      contents, trusted, ipcMain, packaged: app.isPackaged, version: app.getVersion(),
      revision: JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).revision,
      home: app.getPath("home"), openPackage: (path) => shell.openPath(path),
    });
    if (checkForUpdates) {
      const template = updateMenu(Menu.getApplicationMenu().items, checkForUpdates);
      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    }
    if (app.isPackaged) Menu.setApplicationMenu(Menu.buildFromTemplate(withoutReload(Menu.getApplicationMenu().items)));
    const profile = app.getPath("userData");
    const store = createWorkspaceStore(profile);
    let access;
    let loadError;
    const accounts = agentAccounts(profile);
    const verifyGrant = (root, path) => access.verifyGrant(root, path);
    const hosting = attachHosting({
      contents, ipcMain, trusted, accounts, verifyGrant, load: store.load,
      copy: (link) => clipboard.writeText(link),
    });
    app.once("will-quit", hosting.stop);
    const tasks = attachTasks({
      contents, trusted, ipcMain, verifyGrant, profile, accounts, hosting, load: store.load,
    });
    app.once("will-quit", tasks.stopAll);
    const tools = taskTools(tasks.agentTasks);
    app.once("will-quit", tools.close);
    app.once("will-quit", attachTransfers({
      contents, ipcMain, trusted, verifyGrant, copyLink: (link) => clipboard.writeText(link),
    }));
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) access = undefined;
    });
    ipcMain.on("syl:workspace", (event, action, snapshot, switchKey) => {
      if (!trusted(event)) {
        event.returnValue = { error: "This workspace is unavailable." };
        return;
      }
      try {
        if (action === "load") {
          let saved;
          try {
            saved = store.load();
            loadError = null;
          } catch (error) {
            loadError = error.message;
          }
          quiet = Boolean(saved?.quiet);
          access = projectAccess(saved?.grants);
          event.returnValue = {
            value: saved
              ? { projects: saved.projects, rows: saved.rows, selected: saved.selected,
                  legacyProjects: saved.legacyProjects, folded: saved.folded, choices: saved.choices,
                  elsewhere: saved.elsewhere, sidebarWidth: saved.sidebarWidth, quiet }
              : null,
            error: loadError,
          };
          return;
        }
        if (loadError || !access || action !== "save")
          throw new Error(loadError || "Workspace is not ready.");
        // Revoke access even when the updated workspace cannot be written.
        const switched = tasks.saving(snapshot, switchKey);
        const data = { ...snapshot, version: 1, grants: access.remember(snapshot.projects) };
        quiet = snapshot.quiet === true;
        replying = snapshot.rows.some((row) => row.inFlight);
        store.save(data);
        switched();
        // Check delegated results before waking readers of the shared history.
        tasks.saved(data);
        hosting.saved(data);
        event.returnValue = {};
      } catch (error) {
        hosting.stop();
        event.returnValue = { error: error.message };
      }
    });

    attachFedora(win, trusted, profile);
    attachLinkedChats({ contents, trusted, ipcMain });
    attachRemotes({
      contents, trusted, ipcMain, profile, hostname: gatewayHost(profile),
      async approveFile({ label, title, root, path }, signal) {
        const { response } = await dialog.showMessageBox(win, {
          type: "question", signal,
          message: "Allow file previews on " + label + "?",
          detail: [title, root, path,
            "Syl will request read access to preview text files you open in this project. Leaving this chat or disconnecting ends access.",
          ].join("\n\n"),
          buttons: ["Cancel", "Allow previews"], defaultId: 0, cancelId: 0,
        });
        return response === 1;
      },
      async approveMedia({ label, title, root, path }, signal) {
        const { response } = await dialog.showMessageBox(win, {
          type: "question", signal,
          message: "Allow project previews on " + label + "?",
          detail: [title, root, path,
            "Syl will request file read access to preview media you open from this chat. Leaving this chat or disconnecting ends access.",
          ].join("\n\n"),
          buttons: ["Cancel", "Allow previews"], defaultId: 0, cancelId: 0,
        });
        return response === 1;
      },
    });
    attachChatFiles({ win, trusted, dialog, ipcMain });
    attachLegacyImport({ win, contents, trusted, dialog, ipcMain, profile, load: store.load });
    const { reserveProject, stopReplies } = attachAgents({
      contents, trusted, ipcMain, status: agentStatus(accounts),
      verifyGrant, accounts, hosting, taskTools: tools,
      previous: (id) => store.load()?.rows.find(({ chat }) => chat.id === id)?.chat.agentSession,
      async confirmUndo({ project, path, remove }) {
        const { response } = await dialog.showMessageBox(win, {
          type: "warning",
          message: remove ? "Remove the added file?" : "Restore the file from before this reply?",
          detail: [path, project, "This undoes all changes to this file during the turn, including any simultaneous edits. The Git index stays unchanged."].join("\n\n"),
          buttons: ["Cancel", remove ? "Remove file" : "Restore file"],
          defaultId: 0, cancelId: 0,
        });
        return response === 1;
      },
      approve: (info, signal, text) => hosting.approve(info, signal, text),
    });
    attachBranchReviews({ win, contents, trusted, ipcMain, verifyGrant, reserveProject, dialog });
    attachFolders({ win, trusted, dialog, ipcMain, access: () => access });
    attachComputer({ contents, trusted, ipcMain, clipboard, hostname: gatewayHost(profile) });
    attachTerminals({ contents, trusted, ipcMain, verifyGrant: (root, path) => access.verifyGrant(root, path) });
    app.on("window-all-closed", () => app.quit());
    keepWorking({
      app, win, dialog, save: () => saveBounds(profile, win), working: () => replying || tasks.working(),
      // The page saves every stopped reply with its chat. An agent that doesn't end can't hold up quitting.
      async finish() {
        stopReplies();
        for (const end = Date.now() + 3_000; replying && Date.now() < end;) await wait(25);
      },
    });
    win.once("ready-to-show", () => {
      if (maximized) win.maximize();
      win.show();
    });
    await win.loadFile(page);
  });
