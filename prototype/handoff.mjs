import { makeHandoff, portableMessages } from "../src/handoff.mjs";
import { icon } from "./icons.mjs";

export function destinationPicker(label, projects) {
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Destination project");
  const options = [null, ...projects];
  for (const project of options) {
    const option = document.createElement("option");
    option.textContent = project?.name ?? "No project";
    option.value = project?.path ?? "No project";
    if (project) option.textContent += " · " + project.path;
    select.append(option);
  }
  const path = document.createElement("small");
  select.onchange = () => { path.textContent = options[select.selectedIndex]?.path ?? ""; };
  label.append(select, path);
  return () => options[select.selectedIndex];
}

// Take one snapshot. A streaming response must never change the text after it was reviewed.
export function reviewCopy({ title, history, from, to, save, saved = false, commit, share, projects, note }) {
  const messages = portableMessages(history);
  const dialog = document.createElement("dialog");
  dialog.className = "handoff";
  dialog.setAttribute("aria-labelledby", "copy-title");
  dialog.innerHTML = `
  <div class="copy-route"><span dir="auto"></span>${icon("right", 16)}<strong></strong></div>
  <h2 id="copy-title" dir="auto" tabindex="-1" autofocus></h2>
  ${projects ? '<label class="copy-project">Destination project</label>' : ""}
  <div class="copy-options">
    <span role="status"></span>
    <div role="group" aria-label="Messages to copy"></div>
  </div>
  <div class="copy-history" aria-label="Text to copy" role="region" tabindex="0"></div>
  <p class="copy-note"></p>
  <p class="copy-error" role="alert"></p>
  <div class="copy-actions"><button data-cancel>Cancel</button>
  ${share ? "<button data-share>Share…</button>" : ""}
  <button data-confirm></button></div>`;
  const find = (selector) => dialog.querySelector(selector);
  const confirm = find("[data-confirm]");
  const cancel = find("[data-cancel]");
  const shareButton = find("[data-share]");
  const ranges = find("[role=group]");
  const error = find(".copy-error");
  const count = find("[role=status]");
  const historyView = find(".copy-history");
  const project = projects && destinationPicker(find(".copy-project"), projects);
  find(".copy-route span").textContent = from;
  find(".copy-route strong").textContent = to;
  find("h2").textContent = title?.trim() ? title : "Untitled chat";
  confirm.textContent = save || "Create local chat";
  find(".copy-note").textContent = note ??
    (saved
      ? "Only loaded text is included. Saved chats can be out of date. "
      : "Only loaded text is included. ") +
    (save
      ? "Anyone with the .sylchat file can read it. Keep it private."
      : projects ? "This creates a separate chat. Files and drafts stay behind. Nothing runs until you send."
        : "The new chat starts under No project. Nothing runs until you send.");
  let copy,
    result,
    busy = false;

  function select(n) {
    if (busy) return;
    error.textContent = "";
    for (const button of ranges.children)
      button.setAttribute("aria-pressed", Number(button.value) === n);
    count.textContent = n + (n === 1 ? " message" : " messages");
    historyView.replaceChildren();
    copy = null;
    confirm.disabled = true;
    if (shareButton) shareButton.disabled = true;
    try {
      copy = makeHandoff({ title, history: messages.slice(-n) });
    } catch (e) {
      error.textContent = e.message;
      return;
    }
    confirm.disabled = false;
    if (shareButton) shareButton.disabled = false;
    for (const message of copy.messages) {
      const row = document.createElement("p");
      const label = document.createElement("b");
      label.textContent = message.role === "user" ? "User" : "Assistant";
      const text = document.createElement("span");
      text.dir = "auto";
      text.textContent = message.text;
      row.append(label, text);
      historyView.append(row);
    }
    historyView.scrollTop = 0;
  }

  const all = messages.length;
  if (all > 2) {
    for (const n of [2, 10, all].filter((n, i, list) => n <= all && i === list.indexOf(n))) {
      const button = document.createElement("button");
      button.value = String(n);
      button.textContent = n === all ? "All " + n : "Last " + n;
      button.onclick = () => select(n);
      ranges.append(button);
    }
  }
  select(Math.min(10, all));
  cancel.onclick = () => dialog.close();
  dialog.addEventListener("cancel", (e) => {
    if (busy) e.preventDefault();
  });
  async function submit(action) {
    if (!copy || busy) return;
    busy = cancel.disabled = confirm.disabled = true;
    if (project) find("select").disabled = true;
    if (shareButton) shareButton.disabled = true;
    error.textContent = "";
    try {
      result = await action(copy, project?.());
      if (result) dialog.close();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      busy = cancel.disabled = confirm.disabled = false;
      if (project) find("select").disabled = false;
      if (shareButton) shareButton.disabled = false;
    }
  }
  confirm.onclick = () => submit(commit);
  if (shareButton) shareButton.onclick = () => submit(share);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        resolve(result);
      },
      { once: true },
    ),
  );
}
