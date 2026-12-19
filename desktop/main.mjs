import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
import { attachTasks } from "./task-ipc.mjs";
import { attachDictation } from "./dictation-permission.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { projectAccess } from "./projects.mjs";
import { attachHosting } from "./hosting.mjs";
import { attachLinkedChats } from "./linked-ipc.mjs";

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
    const win = new BrowserWindow({
      title: "Syl Code Next",
      icon: app.isPackaged && process.platform === "linux" ? join(process.resourcesPath, "../syl.png") : undefined,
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
    let quiet = false;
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
    attachDictation({ contents, trusted, ipcMain, page: pathToFileURL(page).href });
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
      async confirm({ provider, account, path, instruction, signal }) {
        const { response } = await dialog.showMessageBox(win, {
          type: "question", signal, defaultId: 0, cancelId: 0,
          message: "Allow " + provider + " to edit the task folder once?",
          detail: [path, account || "Current CLI sign-in",
            provider === "Codex" ? "Codex can change files and run commands in its workspace sandbox." :
              "Claude Code can read and edit project files.",
            instruction.slice(0, 1000) + (instruction.length > 1000 ? "…" : "")].join("\n\n"),
          buttons: ["Decline", "Allow once"],
        });
        return response === 1;
      },
    });
    app.once("will-quit", tasks.stopAll);
    app.once("will-quit", attachTransfers({
      contents, ipcMain, trusted, verifyGrant, copyLink: (link) => clipboard.writeText(link),
    }));
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) access = undefined;
    });
    ipcMain.on("syl:workspace", (event, action, snapshot) => {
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
              ? { projects: saved.projects, rows: saved.rows, selected: saved.selected, legacyProjects: saved.legacyProjects, quiet }
              : null,
            error: loadError,
          };
          return;
        }
        if (loadError || !access || action !== "save")
          throw new Error(loadError || "Workspace is not ready.");
        // Revoke access even when the updated workspace cannot be written.
        tasks.saving(snapshot);
        const data = { ...snapshot, version: 1, grants: access.remember(snapshot.projects) };
        quiet = snapshot.quiet === true;
        store.save(data);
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
    const { reserveProject } = attachAgents({
      contents, trusted, ipcMain,
      verifyGrant, accounts, hosting, quiet: () => quiet,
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
      async approve(info, signal, text) {
        if (info.shared) return hosting.approve(info, signal, text);
        const { provider, account, cwd } = info;
        const { response } = await dialog.showMessageBox(win, {
          type: "question", signal,
          message: "Allow " + provider + " to edit this project for one message?",
          detail: [cwd, account || "Current CLI sign-in",
            text.length > 240 ? text.slice(0, 240) + "…" : text,
            provider === "Codex"
            ? "Codex can change files and run commands in its workspace sandbox."
            : "Claude Code can read and edit project files.",
            "Syl compares local text files in memory so you can review reported edits."].join("\n\n"),
          buttons: ["Decline", "Allow once"],
          defaultId: 0,
          cancelId: 0,
        });
        return response === 1;
      },
    });
    attachBranchReviews({ win, contents, trusted, ipcMain, verifyGrant, reserveProject, dialog });
    attachFolders({ win, trusted, dialog, ipcMain, access: () => access });
    attachComputer({ contents, trusted, ipcMain, clipboard, hostname: gatewayHost(profile) });
    attachTerminals({ contents, trusted, ipcMain, verifyGrant: (root, path) => access.verifyGrant(root, path) });
    app.on("window-all-closed", () => app.quit());
    win.once("ready-to-show", () => win.show());
    await win.loadFile(page);
  });
