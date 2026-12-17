if (window.sylFolders) {
  const { registerTerminal, registerRemote } = await import("../prototype/chat.mjs");
  if (window.sylRemote) registerRemote((await import("./remote-sidebar.mjs")).mountRemotes);
  registerTerminal(async () => (await import("./terminal-view.mjs")).createDrawer);
}
