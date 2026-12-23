const { contextBridge, ipcRenderer } = require("electron");

async function invoke(...args) {
  const result = await ipcRenderer.invoke("syl:folders", ...args);
  if (result.error) throw new Error(result.error);
  return result.value;
}

contextBridge.exposeInMainWorld("sylWorkspace", {
  load: () => ipcRenderer.sendSync("syl:workspace", "load"),
  save: (snapshot, switchKey) => ipcRenderer.sendSync("syl:workspace", "save", snapshot, switchKey),
});

contextBridge.exposeInMainWorld("sylUpdates", {
  command: (action, token) => ipcRenderer.invoke("syl:updates", action, token),
  onCheck: (check) => { ipcRenderer.on("syl:check-updates", () => check()); },
  onChange: (receive) => { ipcRenderer.on("syl:update-state", (_, state) => receive(state)); },
});

contextBridge.exposeInMainWorld("sylTasks", {
  command: (action, value) => ipcRenderer.invoke("syl:tasks", action, value),
  onChange: (receive) => { ipcRenderer.on("syl:task-state", (_, view) => receive(view)); },
});

contextBridge.exposeInMainWorld("sylHost", {
  invite: (id, options) => ipcRenderer.invoke("syl:hosting", "invite", id, options),
  rename: (id, name) => ipcRenderer.invoke("syl:hosting", "rename", id, name),
  revoke: (id) => ipcRenderer.invoke("syl:hosting", "revoke", id),
  stop: () => ipcRenderer.invoke("syl:hosting", "stop"),
  finish: (ticket, status) => ipcRenderer.invoke("syl:hosting", "finish", { ticket, status }),
  decide: (id, allowed) => ipcRenderer.invoke("syl:hosting", "decide", { id, allowed }),
  onApproval: (receive) => { ipcRenderer.on("syl:linked-approval", (_, request) => receive(request)); },
  onState: (receive) => { ipcRenderer.on("syl:sharing", (_, state) => receive(state)); },
  onMessage: (receive) => { ipcRenderer.on("syl:incoming", (_, message) => receive(message)); },
});

contextBridge.exposeInMainWorld("sylLinks", {
  join: (link) => ipcRenderer.invoke("syl:linked", "join", link),
  read: (id, after) => ipcRenderer.invoke("syl:linked", "read", id, after),
  reply: (id, message) => ipcRenderer.invoke("syl:linked", "reply", id, message),
  leave: (id) => ipcRenderer.invoke("syl:linked", "leave", id),
});

contextBridge.exposeInMainWorld("sylTransfers", {
  check: (link) => ipcRenderer.invoke("syl:transfer", "check", link),
  send: (link, copy) => ipcRenderer.invoke("syl:transfer", "send", link, copy),
  receive: (id, project) => ipcRenderer.invoke("syl:transfer", "receive", id, project),
  stop: (id) => ipcRenderer.invoke("syl:transfer", "stop", id),
  onChange: (receive) => {
    const listener = (_, update) => receive(update);
    ipcRenderer.on("syl:transfer-event", listener);
    return () => ipcRenderer.removeListener("syl:transfer-event", listener);
  },
});

contextBridge.exposeInMainWorld("sylLegacy", {
  preview: (token) => ipcRenderer.invoke("syl:legacy", "preview", token),
  sample: (token, index) => ipcRenderer.invoke("syl:legacy", "sample", token, index),
  prepare: (token) => ipcRenderer.invoke("syl:legacy", "prepare", token),
  cancel: (token) => ipcRenderer.invoke("syl:legacy", "cancel", token),
});

contextBridge.exposeInMainWorld("sylChatFiles", {
  open: () => ipcRenderer.invoke("syl:chat-file", "open"),
  save: (copy) => ipcRenderer.invoke("syl:chat-file", "save", copy),
});

contextBridge.exposeInMainWorld("sylRemote", {
  names: () => ipcRenderer.invoke("syl:remote", "names"),
  rename: (id, name) => ipcRenderer.invoke("syl:remote", "rename", id, name),
  status: () => ipcRenderer.invoke("syl:remote", "status"),
  savedList: (searchId) => ipcRenderer.invoke("syl:remote", "savedList", { searchId }),
  savedRead: (ref) => ipcRenderer.invoke("syl:remote", "savedRead", ref),
  stopSaved: (searchId, requestId) => ipcRenderer.invoke("syl:remote", "stopSaved", { searchId, requestId }),
  connect: (ref) => ipcRenderer.invoke("syl:remote", "connect", ref),
  disconnect: (ref) => ipcRenderer.invoke("syl:remote", "disconnect", ref),
  open: (ref) => ipcRenderer.invoke("syl:remote", "open", ref),
  file: (ref, input) => ipcRenderer.invoke("syl:remote", "file", ref, input),
  tool: (ref, id) => ipcRenderer.invoke("syl:remote", "tool", ref, id),
  media: (ref, input) => ipcRenderer.invoke("syl:remote", "media", ref, input),
  releaseMedia: (ref, token) => ipcRenderer.invoke("syl:remote", "releaseMedia", ref, token),
  leave: (ref) => ipcRenderer.invoke("syl:remote", "leave", ref),
  reply: (ref, input) => ipcRenderer.invoke("syl:remote", "reply", ref, input),
  launch: (ref, input) => ipcRenderer.invoke("syl:remote", "launch", ref, input),
  setClosed: (ref, closed) => ipcRenderer.invoke("syl:remote", "setClosed", ref, closed),
  onChange: (receive) => {
    const listener = (_event, update) => receive(update);
    ipcRenderer.on("syl:remote-event", listener);
    return () => ipcRenderer.removeListener("syl:remote-event", listener);
  },
});

contextBridge.exposeInMainWorld("sylFedora", {
  list: () => ipcRenderer.invoke("syl:fedora", "list"),
  read: (id) => ipcRenderer.invoke("syl:fedora", "read", id),
  open: (id) => ipcRenderer.invoke("syl:fedora", "open", id),
});

contextBridge.exposeInMainWorld("sylAgents", {
  file: (project, ref) => ipcRenderer.invoke("syl:project-file", project, ref),
  fileScope: (input) => ipcRenderer.invoke("syl:file-scope", input),
  dictation: (id, enabled) => enabled && !navigator.userActivation?.isActive
    ? Promise.resolve(false) : ipcRenderer.invoke("syl:dictation", id, enabled),
  accounts: (provider, label) => ipcRenderer.invoke("syl:accounts", provider, label),
  status: (provider, label, age) => ipcRenderer.invoke("syl:status", provider, label, age),
  owner: (provider, label) => ipcRenderer.invoke("syl:owner", provider, label),
  models: (provider, label, profile) => ipcRenderer.invoke("syl:models", provider, label, profile),
  review: (token, index, project) => ipcRenderer.invoke("syl:review", "read", token, index, project),
  undo: (token, index, project) => ipcRenderer.invoke("syl:review", "undo", token, index, project),
  onProgress: (receive) => {
    const listener = (_event, update) => receive(update);
    ipcRenderer.on("syl:progress", listener);
    return () => ipcRenderer.removeListener("syl:progress", listener);
  },
  run: (request) => ipcRenderer.invoke("syl:agent", request),
  stop: (id, turnId) => ipcRenderer.invoke("syl:stop", id, turnId),
});

contextBridge.exposeInMainWorld("sylBranches", {
  inspect: (project) => ipcRenderer.invoke("syl:branch", "inspect", project),
  compare: (project, token, index) => ipcRenderer.invoke("syl:branch", "compare", project, token, index),
  merge: (project, token) => ipcRenderer.invoke("syl:branch", "merge", project, token),
  resolve: (project, token, index, side) => ipcRenderer.invoke("syl:branch", "resolve", project, token, index, side),
  close: (project, token) => ipcRenderer.invoke("syl:branch", "close", project, token),
});

contextBridge.exposeInMainWorld("sylTerminal", {
  start: (request) => ipcRenderer.invoke("syl:terminal", "start", request),
  attach: (id, project) => ipcRenderer.invoke("syl:terminal", "attach", { id, project }),
  write: (id, text) => ipcRenderer.invoke("syl:terminal", "write", { id, text }),
  resize: (id, cols, rows) => ipcRenderer.invoke("syl:terminal", "resize", { id, cols, rows }),
  read: (id) => ipcRenderer.invoke("syl:terminal", "read", { id }),
  end: (id) => ipcRenderer.invoke("syl:terminal", "end", { id }),
  onEvent: (receive) => {
    const listener = (_event, update) => receive(update);
    ipcRenderer.on("syl:terminal-event", listener);
    return () => ipcRenderer.removeListener("syl:terminal-event", listener);
  },
});

contextBridge.exposeInMainWorld("sylFolders", {
  platform: process.platform,
  machine: process.platform === "darwin" ? "This Mac" : "This computer",
  choose: () => invoke("choose"),
  repositories: () => invoke("repositories"),
  cancelListing: () => invoke("cancelListing"),
  clone: (root, parent, repository, name) => invoke("clone", root, parent, { repository, name }),
  cancelClone: () => invoke("cancelClone"),
  list: (root, path) => invoke("list", root, path),
  browse: (root, path, relative, directory) => invoke("browse", root, path, { relative, directory }),
  verify: (root, path) => invoke("verify", root, path),
  open: (root, path) => invoke("open", root, path),
  create: (root, parent, names) => invoke("create", root, parent, names),
});

// These actions need the user's own click on their button. A recent click elsewhere isn't enough.
let piButton, webUrl;
window.addEventListener("click", (event) => {
  const target = event.isTrusted ? event.target : null;
  piButton = target?.closest?.("#computer button")?.dataset.pi;
  webUrl = target?.closest?.(".web-link")?.dataset.url;
}, true);
window.addEventListener("click", () => { piButton = webUrl = null; });

contextBridge.exposeInMainWorld("sylWeb", {
  open(url) {
    if (!webUrl || webUrl !== url) return Promise.resolve(false);
    webUrl = null;
    return ipcRenderer.invoke("syl:open-link", url);
  },
});

function piAction(action, id, key, data) {
  if (piButton !== action) return Promise.resolve({ error: "Use the Pi screen controls." });
  piButton = null;
  return ipcRenderer.invoke("syl:computer", action, id, key, data);
}
contextBridge.exposeInMainWorld("sylComputer", {
  open: (id) => ipcRenderer.invoke("syl:computer", "open", id),
  send: (id, key, bytes) => ipcRenderer.invoke("syl:computer", "send", id, key, bytes),
  take: (id, key) => piAction("take", id, key),
  release: (id, key) => ipcRenderer.invoke("syl:computer", "release", id, key),
  paste: (id, key) => piAction("paste", id, key),
  copy: (id, key, text) => piAction("copy", id, key, text),
  close: (id) => ipcRenderer.invoke("syl:computer", "close", id),
  onEvent: (receive) => {
    const listener = (_, update) => receive(update);
    ipcRenderer.on("syl:computer-event", listener);
    return () => ipcRenderer.removeListener("syl:computer-event", listener);
  },
});
