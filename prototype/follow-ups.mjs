import { stagedChips } from "./chat-references.mjs";
import { escape, icon } from "./icons.mjs";

export function statusBadge(work, draft) {
  const label = work?.label;
  if (!label) return "";
  const description = label === "Approval" ? "Waiting for approval" : label;
  const extra = work.items.length ? " · " + work.items.length + " queued" : draft && !work.active ? " · Draft" : "";
  return `<em class="turn-status" data-state="${label}">${description}${extra}</em>`;
}

// Whether a queued message goes out by itself once the reply ends or is stopped.
const goesNext = (work) => Boolean(work.active && work.items.length && !work.paused);

export function runningControls(work, model, access, coordinator) {
  const { stopping } = work.active;
  return `
    <button data-action="stop" aria-label="Stop" title="${goesNext(work) ? "Stop this reply and send the next queued message" : "Stop this reply"}" ${stopping ? "disabled" : ""}>
      <span class="stop"></span>${stopping ? "Stopping…" : "Stop"}
    </button>
    ${coordinator ? `<button class="run-agent" data-action="coordinator" title="Change coordinator · ${escape(coordinator)}"
      aria-label="Change coordinator" ${stopping ? "disabled" : ""}>${icon("model", 16)}<span class="clip">${escape(coordinator)}</span>${icon("down", 14)}</button>` :
      `<span class="run-agent clip">${escape(model)} · ${escape(access)}</span>`}
    <button data-action="replace" title="Stop this reply and send the new message" hidden>Stop &amp; send</button>
    <button data-action="send" class="send queue-send" title="Queue a follow-up" disabled>Queue ${icon("arrow", 16)}</button>`;
}

const chatCount = ({ chats }) => chats.length === 1 ? "1 chat" : chats.length + " chats";

export function queueMarkup(work, quiet = false) {
  if (!work?.items.length) return "";
  const action = work.paused ? "Resume" : "Pause";
  const wait = work.active?.stopping || work.active?.handoff ? "disabled" : "";
  return `<section class="follow-ups" aria-label="Follow-ups">
    <div class="queue-header">
      <strong>${work.items.length} queued${work.paused ? " · Paused" : ""}</strong>
      ${goesNext(work) ? '<small class="clip">Stop sends the next one</small>' : ""}
      <button data-action="queue-toggle" aria-label="${action} queue" ${wait}>${action}</button>
    </div>
    <ol>${work.items.map(({ text, quoted }, index) => `
      <li><span>${index + 1}</span>
        <button class="queue-edit" data-action="queue-edit" data-index="${index}" title="${quiet ? "Edit follow-up" : escape(text)}"
                aria-label="Edit follow-up ${index + 1}${quiet ? "" : ", " + escape(text.slice(0, 100))}${quoted ? `, quotes ${chatCount(quoted)}` : ""}">
          <span class="clip">${quiet ? "Queued message" : escape(text)}</span>${quoted ? `<small>${icon("chat", 13)}${chatCount(quoted)}</small>` : ""}${icon("write", 16)}
        </button>
        <button class="queue-now" data-action="queue-send" data-index="${index}" aria-label="Send follow-up ${index + 1} now"
                title="${work.active ? "Stop this reply and send this message now" : "Send this message now"}" ${wait}>Send now</button>
        <button class="square" data-action="queue-remove" data-index="${index}" aria-label="Remove follow-up ${index + 1}" title="Remove">${icon("close", 17)}</button>
      </li>`).join("")}</ol>
  </section>`;
}

// `quoted` has a chip for each chat the message quotes and says who receives them.
export function messageDialog(work, text, accept, quoted = { chips: [] }) {
  const dialog = document.createElement("dialog");
  dialog.id = "message-dialog";
  dialog.setAttribute("aria-labelledby", "message-heading");
  dialog.innerHTML = `
    <h2 id="message-heading">Edit follow-up</h2>
    <textarea rows="5" aria-label="Follow-up message" autofocus></textarea>
    ${quoted.chips.length ? `<div class="quoted"><p>${escape(quoted.receiver)}</p><div class="chat-chips">${stagedChips(quoted.chips)}</div></div>` : ""}
    <footer><button data-cancel>Cancel</button><button data-confirm>Save changes</button></footer>`;
  const input = dialog.querySelector("textarea");
  const confirm = dialog.querySelector("[data-confirm]");
  const keys = new Set(quoted.chips.map(({ key }) => key));
  for (const button of dialog.querySelectorAll(".quoted button")) {
    button.onclick = () => {
      keys.delete(button.dataset.key);
      button.parentElement.remove();
      if (!keys.size) dialog.querySelector(".quoted").remove();
      input.focus();
    };
  }
  work.editing = true;
  input.value = text;
  input.oninput = () => { confirm.disabled = !input.value.trim(); };
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  confirm.onclick = () => dialog.close("apply");
  dialog.onclose = () => {
    work.editing = false;
    dialog.remove();
    if (dialog.returnValue === "apply") accept(input.value, keys);
  };
  document.body.append(dialog);
  dialog.showModal();
}
