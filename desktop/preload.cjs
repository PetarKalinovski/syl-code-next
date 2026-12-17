const { contextBridge, ipcRenderer } = require("electron");

async function invoke(...args) {
  const result = await ipcRenderer.invoke("syl:folders", ...args);
  if (result.error) throw new Error(result.error);
  return result.value;
}

contextBridge.exposeInMainWorld("sylWorkspace", {
  load: () => ipcRenderer.sendSync("syl:workspace", "load"),
  save: (snapshot) => ipcRenderer.sendSync("syl:workspace", "save", snapshot),
});

contextBridge.exposeInMainWorld("sylChatFiles", {
  open: () => ipcRenderer.invoke("syl:chat-file", "open"),
  save: (copy) => ipcRenderer.invoke("syl:chat-file", "save", copy),
});

contextBridge.exposeInMainWorld("sylFedora", {
  list: () => ipcRenderer.invoke("syl:fedora", "list"),
  read: (id) => ipcRenderer.invoke("syl:fedora", "read", id),
  open: (id) => ipcRenderer.invoke("syl:fedora", "open", id),
});

contextBridge.exposeInMainWorld("sylAgents", {
  accounts: (provider) => ipcRenderer.invoke("syl:accounts", provider),
  onProgress: (receive) => {
    const listener = (_event, update) => receive(update);
    ipcRenderer.on("syl:progress", listener);
    return () => ipcRenderer.removeListener("syl:progress", listener);
  },
  run: (request) => ipcRenderer.invoke("syl:agent", request),
  stop: (id) => ipcRenderer.invoke("syl:stop", id),
});

contextBridge.exposeInMainWorld("sylFolders", {
  machine: process.platform === "darwin" ? "This Mac" : "This computer",
  choose: () => invoke("choose"),
  repositories: () => invoke("repositories"),
  cancelListing: () => invoke("cancelListing"),
  clone: (root, parent, repository, name) => invoke("clone", root, parent, { repository, name }),
  cancelClone: () => invoke("cancelClone"),
  list: (root, path) => invoke("list", root, path),
  verify: (root, path) => invoke("verify", root, path),
  open: (root, path) => invoke("open", root, path),
  create: (root, parent, names) => invoke("create", root, parent, names),
});
