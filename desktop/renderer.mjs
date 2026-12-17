if (window.sylFolders) {
  const { registerTerminal, registerRemote } = await import("../prototype/chat.mjs");
  if (window.sylRemote) {
    const { mountRemotes } = await import("./remote-sidebar.mjs");
    const { names = {} } = await window.sylRemote.names().catch(() => ({}));
    registerRemote((options) => mountRemotes({ ...options, names }));
  }
  registerTerminal(async () => (await import("./terminal-view.mjs")).createDrawer);
}
