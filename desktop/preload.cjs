const { contextBridge, ipcRenderer } = require("electron");

async function invoke(...args) {
  const result = await ipcRenderer.invoke("syl:folders", ...args);
  if (result.error) throw new Error(result.error);
  return result.value;
}

contextBridge.exposeInMainWorld("sylFolders", {
  machine: process.platform === "darwin" ? "This Mac" : "This computer",
  choose: () => invoke("choose"),
  list: (root, path) => invoke("list", root, path),
  open: (root, path) => invoke("open", root, path),
  create: (root, parent, names) => invoke("create", root, parent, names),
});
