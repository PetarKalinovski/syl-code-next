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

contextBridge.exposeInMainWorld("sylAgents", {
  run: (request) => ipcRenderer.invoke("syl:agent", request),
  stop: (id) => ipcRenderer.invoke("syl:stop", id),
});

contextBridge.exposeInMainWorld("sylFolders", {
  machine: process.platform === "darwin" ? "This Mac" : "This computer",
  choose: () => invoke("choose"),
  list: (root, path) => invoke("list", root, path),
  verify: (root, path) => invoke("verify", root, path),
  open: (root, path) => invoke("open", root, path),
  create: (root, parent, names) => invoke("create", root, parent, names),
});
