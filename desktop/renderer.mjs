if (window.sylFolders) {
  const { registerTerminal } = await import("../prototype/chat.mjs");
  registerTerminal(async () => (await import("./terminal-view.mjs")).createDrawer);
}
