import { escape, icon } from "./icons.mjs";

export function statusBadge(work, draft) {
  const label = work?.label;
  if (!label) return "";
  const description = label === "Approval" ? "Waiting for approval" : label;
  const extra = work.items.length ? " · " + work.items.length + " queued" : draft && !work.active ? " · Draft" : "";
  return `<em class="turn-status" data-state="${label}">${description}${extra}</em>`;
}

export function runningControls(model, access, stopping, coordinator) {
  return `
    <button data-action="stop" aria-label="Stop" title="Stop this reply" ${stopping ? "disabled" : ""}>
      <span class="stop"></span>${stopping ? "Stopping…" : "Stop"}
    </button>
    ${coordinator ? `<button class="run-agent" data-action="coordinator" title="Change coordinator · ${escape(coordinator)}"
      aria-label="Change coordinator" ${stopping ? "disabled" : ""}>${icon("model", 16)}<span class="clip">${escape(coordinator)}</span>${icon("down", 14)}</button>` :
      `<span class="run-agent clip">${escape(model)} · ${escape(access)}</span>`}
    <button data-action="replace" title="Stop this reply and send the new message" hidden>Stop &amp; send</button>
    <button data-action="send" class="send queue-send" title="Queue a follow-up" disabled>Queue ${icon("arrow", 16)}</button>`;
}

export function queueMarkup(work, quiet = false) {
  if (!work?.items.length) return "";
  const action = work.paused ? "Resume" : "Pause";
  return `<section class="follow-ups" aria-label="Follow-ups">
    <div class="queue-header">
      <strong>${work.items.length} queued${work.paused ? " · Paused" : ""}</strong>
      <button data-action="queue-toggle" aria-label="${action} queue" ${work.active?.stopping || work.active?.handoff ? "disabled" : ""}>${action}</button>
    </div>
    <ol>${work.items.map(({ text }, index) => `
      <li><span>${index + 1}</span>
        <button class="queue-edit" data-action="queue-edit" data-index="${index}" title="${quiet ? "Edit follow-up" : escape(text)}"
                aria-label="Edit follow-up ${index + 1}${quiet ? "" : ", " + escape(text.slice(0, 100))}">
          <span class="clip">${quiet ? "Queued message" : escape(text)}</span>${icon("write", 16)}
        </button>
        <button class="square" data-action="queue-remove" data-index="${index}" aria-label="Remove follow-up ${index + 1}" title="Remove">${icon("close", 17)}</button>
      </li>`).join("")}</ol>
  </section>`;
}

export function messageDialog(work, text, replace, accept) {
  const dialog = document.createElement("dialog");
  dialog.id = "message-dialog";
  dialog.setAttribute("aria-labelledby", "message-heading");
  dialog.innerHTML = `
    <h2 id="message-heading">${replace ? "Stop this reply and send instead?" : "Edit follow-up"}</h2>
    ${replace ? '<p class="replacement"></p><p>Syl will replace the running message and pause other follow-ups. Any file edits will stay.</p>' :
      '<textarea rows="5" aria-label="Follow-up message" autofocus></textarea>'}
    <p data-finished hidden>The reply has already ended. Your message is still in the composer.</p>
    <footer><button data-cancel ${replace ? "autofocus" : ""}>Cancel</button>
      <button data-confirm>${replace ? "Stop &amp; send" : "Save changes"}</button></footer>`;
  const input = dialog.querySelector("textarea");
  const confirm = dialog.querySelector("[data-confirm]");
  const turn = work.active;
  work.editing = true;
  if (replace) {
    dialog.querySelector(".replacement").textContent = text;
  } else {
    input.value = text;
    input.oninput = () => { confirm.disabled = !input.value.trim(); };
  }
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  confirm.onclick = () => {
    if (replace && work.active !== turn) {
      dialog.querySelector("[data-finished]").hidden = false;
      confirm.disabled = true;
      return;
    }
    dialog.close("apply");
  };
  dialog.onclose = () => {
    work.editing = false;
    dialog.remove();
    if (dialog.returnValue === "apply") accept(input ? input.value : text);
  };
  document.body.append(dialog);
  dialog.showModal();
}
