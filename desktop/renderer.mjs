if (window.sylFolders) {
  const { registerTerminal, registerRemote } = await import("../prototype/chat.mjs");
  if (window.sylRemote) {
    const { mountRemotes } = await import("./remote-sidebar.mjs");
    const { annotate } = await import("./feedback.mjs");
    const { names = {} } = await window.sylRemote.names().catch(() => ({}));
    registerRemote((options) => mountRemotes({ ...options, names, annotate }));
  }
  registerTerminal(async () => (await import("./terminal-view.mjs")).createDrawer);
  if (window.sylUpdates) {
    const { mountUpdates } = await import("./updates.mjs");
    await mountUpdates(window.sylUpdates);
  }
}

if (window.sylComputer) {
  const { openComputer } = await import("./computer-view.mjs");
  document.addEventListener("click", (event) => {
    if (event.isTrusted && event.target.closest('header [data-action="computer"]')) openComputer();
  });
}
