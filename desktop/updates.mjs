import { escape, icon } from "../prototype/icons.mjs";

export async function mountUpdates(api) {
  let view = await api.command("status");
  if (!view) return;
  const entry = document.createElement("div");
  entry.id = "update-entry";
  entry.innerHTML = '<button id="check-updates" aria-haspopup="dialog"></button>';
  document.querySelector("#shelf").before(entry);
  const check = entry.firstChild;
  const card = document.createElement("div");
  card.className = "update-tip";
  card.innerHTML = '<div role="status">' + icon("save", 17) + '<strong></strong></div>' +
    '<div><button data-review aria-haspopup="dialog">View update</button><button data-later>Later</button></div>';
  entry.append(card);
  const floating = card.cloneNode(true);
  const dialog = document.createElement("dialog");
  dialog.id = "update-dialog";
  dialog.setAttribute("aria-labelledby", "update-title");
  document.body.append(floating, dialog);

  async function command(action) {
    try {
      receive(await api.command(action, view.token));
    } catch {
      renderError("Syl couldn’t reach the updater. Reopen the app and try again.");
    }
  }
  function receive(next) {
    if (!next || next.sequence <= view.sequence) return;
    const progressOnly = view.stage === "downloading" && next.stage === view.stage;
    view = next;
    if (dialog.open && progressOnly) {
      dialog.querySelector("progress").value = view.progress;
      dialog.querySelector("#percent").textContent = view.progress + "%";
    } else render();
  }
  function review() {
    if (dialog.open || document.querySelector("dialog[open]")) return;
    details();
    dialog.showModal();
    renderEntry();
    if (["idle", "current", "error", "opened"].includes(view.stage) ||
        (view.stage === "available" && view.deferred && !view.error)) void command("check");
  }
  function later() {
    if (["available", "ready"].includes(view.stage)) void command("later");
    if (view.stage === "downloading") void command("cancel");
    dialog.close();
  }
  function renderEntry() {
    const prompt = view.stage === "available" && !view.deferred && !dialog.open;
    for (const tip of [card, floating]) {
      tip.hidden = !prompt;
      tip.querySelector("strong").textContent = "Syl " + view.version + " is available";
    }
    const label = {
      ready: "Update ready", installing: "Updating…", installed: "Reopen for update",
      downloading: "Downloading update", cancelling: "Cancelling…",
    }[view.stage] ?? "Check for updates";
    check.innerHTML = icon("refresh", 15) + label + '<small>' + escape(view.installed) + "</small>";
    check.setAttribute("aria-label", label);
  }
  function renderError(text) {
    dialog.innerHTML = '<h2 id="update-title">Update unavailable</h2><p role="alert">' + escape(text) +
      '</p><footer><button data-dismiss>Close</button></footer>';
  }
  function details() {
    const { mac, installed, stage, version, notes, size, progress, error } = view;
    const title = {
      idle: "Checking for updates…", checking: "Checking for updates…", current: "No newer release",
      available: "Syl " + version + " is available", downloading: "Downloading Syl " + version,
      cancelling: "Cancelling download…", ready: "Ready to update", installing: mac ? "Opening Installer…" : "Installing update…",
      opened: "Installer opened", installed: "Syl " + version + " is installed", error: "Update unavailable",
    }[stage];
    const text = {
      current: "You’re running Syl Code Next " + installed + ".",
      available: installed + " → " + version + "  ·  " + (mac ? "Mac, Apple silicon" : "Fedora, x86-64") +
        "  ·  " + Math.ceil(size / 1_000_000) + " MB",
      downloading: "Your chats can stay open. Syl will verify the file before installation.",
      ready: "Verified Syl " + version + ". " + (mac
        ? "Open Installer, then quit Syl before continuing. macOS may block this unnotarized package."
        : "Install for this account. Your chats stay open until you choose to quit and reopen Syl."),
      installed: "Finish your work, then quit and reopen Syl to use the new version.",
      opened: "Quit Syl when you’re ready, finish the steps in Installer, then reopen Syl.",
      installing: "Leave Syl open until this step finishes.",
    }[stage];
    const action = {
      available: ["download", error ? "Retry download" : "Download update"],
      ready: ["install", mac ? "Open Installer" : "Install update"],
      error: ["check", "Try again"],
    }[stage];
    const dismiss = action && stage !== "error" ? "Later" : stage === "downloading" ? "Cancel download" : "Close";
    dialog.innerHTML = '<div class="update-kicker">' + icon("save", 16) + 'Syl Code Next</div>' +
      '<h2 id="update-title" role="status">' + escape(title) + "</h2>" +
      (text ? "<p>" + escape(text) + "</p>" : "") +
      (stage === "available" ? '<div class="release-notes" dir="auto">' + escape(notes) + "</div>" : "") +
      (stage === "downloading" ? '<div class="update-progress"><progress aria-label="Download" max="100" value="' +
        progress + '"></progress><span id="percent">' + progress + "%</span></div>" : "") +
      (error ? '<p role="alert">' + escape(error) + "</p>" : "") +
      '<footer><button data-dismiss>' + dismiss + "</button>" +
      (action ? '<button data-step="' + action[0] + '">' + action[1] + "</button>" : "") + "</footer>";
    if (dialog.open) dialog.querySelector("[data-dismiss]").focus({ preventScroll: true });
  }
  function render() {
    renderEntry();
    if (dialog.open) details();
  }

  for (const tip of [card, floating]) {
    tip.querySelector("[data-review]").onclick = review;
    tip.querySelector("[data-later]").onclick = later;
  }
  check.onclick = review;
  dialog.oncancel = (event) => { event.preventDefault(); later(); };
  dialog.onclose = renderEntry;
  dialog.onclick = (event) => {
    const button = event.target.closest("button");
    if (!event.isTrusted || !button) return;
    if (button.hasAttribute("data-dismiss")) later();
    else if (button.dataset.step) void command(button.dataset.step);
  };
  api.onChange(receive);
  render();
  if (view.stage === "idle") void command("check");
  setInterval(() => {
    if (!dialog.open && ["current", "error", "available"].includes(view.stage)) void command("check");
  }, 6 * 60 * 60_000);
}
