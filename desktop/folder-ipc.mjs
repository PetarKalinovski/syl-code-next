import { listRepositories } from "../src/git-clone.mjs";
import { browseProject } from "../src/change-files.mjs";

export function attachFolders({ win, trusted, dialog, ipcMain, access }) {
  let listing;
  let cloning;
  let browsing;
  function stop() {
    listing?.abort();
    cloning?.abort();
    browsing?.abort();
  }
  win.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  win.webContents.on("render-process-gone", stop);
  win.webContents.once("destroyed", stop);

  ipcMain.handle("syl:folders", async (event, action, root, path, options) => {
    const active = access();
    if (!trusted(event) || !active) return { error: "Folder access is unavailable here." };
    try {
      if (action === "browse") {
        browsing?.abort();
        const request = (browsing = new AbortController());
        try {
          const grant = await active.verifyGrant(root, path);
          const value = await browseProject(grant, options.relative, options.directory, request.signal);
          const current = await active.verifyGrant(root, path);
          if (request.signal.aborted || current !== grant || access() !== active || !trusted(event))
            return { error: "Project access changed. Reopen Files." };
          return { value };
        } finally {
          if (request === browsing) browsing = undefined;
        }
      }
      if (action === "choose") {
        const result = await dialog.showOpenDialog(win, {
          title: "Choose a folder to browse",
          buttonLabel: "Choose folder",
          properties: ["openDirectory"],
        });
        if (result.canceled) return { value: null };
        return { value: await active.choose(result.filePaths[0]) };
      }
      if (action === "repositories") {
        listing?.abort();
        const request = (listing = new AbortController());
        try {
          return { value: await listRepositories(request.signal) };
        } finally {
          if (request === listing) listing = undefined;
        }
      }
      if (action === "cancelListing") {
        listing?.abort();
        return {};
      }
      if (action === "cancelClone") {
        cloning?.abort();
        return {};
      }
      if (action === "clone") {
        if (cloning) throw new Error("A repository is already being cloned.");
        cloning = new AbortController();
        try {
          const { repository, name } = options;
          const value = await active.perform("clone", root, path, {
            repository, name, signal: cloning.signal,
          });
          return { value };
        } finally {
          cloning = undefined;
        }
      }
      return { value: await active.perform(action, root, path, options) };
    } catch (error) {
      return { error: error.message || "Could not access this folder." };
    }
  });
}
