import { checkFiles, limits, picked } from "../src/attachments.mjs";
import { escape, icon } from "./icons.mjs";

export const fileSize = (n) => n < 1024 ? n + " B" : n < 1024 ** 2 ? Math.ceil(n / 1024) + " KiB" :
  (n / 1024 ** 2).toFixed(1) + " MiB";

export function clearFiles(draft) {
  for (const key of ["files", "fileTarget", "missingFiles", "fileError", "fileProgress", "invalidSelection"]) delete draft[key];
}

export async function readFiles(draft, { current, update, read = (file) => file.arrayBuffer() }) {
  const files = [];
  for (const file of draft.files) {
    if (!current()) throw new Error("Stopped before sending. Check your destination.");
    draft.fileProgress = "Reading file " + (files.length + 1) + " of " + draft.files.length + "…";
    update();
    try {
      files.push({ ...picked(file), bytes: new Uint8Array(await read(file)) });
    } catch {
      throw new Error("Couldn’t read " + file.name + ". Retry or select the file again.");
    }
  }
  return files;
}

export function uploadProgress(draft, done, total) {
  draft.fileProgress = done === total ? "Uploaded " + total + " of " + total + " · Checking destination…" :
    "Uploading " + (done + 1) + " of " + total + "…";
}

export function fileTray({ box, state, changed, retry, phone = false }) {
  const tray = document.createElement("div");
  tray.className = "file-tray";
  tray.hidden = true;
  const add = document.createElement("button");
  add.type = "button";
  add.className = "pick-file";
  add.title = "Attach files";
  add.setAttribute("aria-label", add.title);
  add.innerHTML = icon("plus", 18);
  if (phone) {
    box.before(tray);
    box.prepend(add);
  } else {
    box.prepend(tray);
  }
  const files = document.createElement("input");
  files.type = "file";
  files.multiple = files.hidden = true;
  files.setAttribute("aria-label", "Files");
  const photos = files.cloneNode();
  photos.accept = "image/*";
  photos.setAttribute("aria-label", "Photos");
  box.append(files);
  if (phone) box.append(photos);
  const choose = document.createElement("div");
  choose.className = "pick-options";
  choose.hidden = true;
  choose.innerHTML = "<button>Photos</button><button>Files</button>";
  if (phone) tray.after(choose);

  function stage(selection, { source = state(), omit = [] } = {}) {
    const { draft, target, label, locked, allow } = state();
    if (!allow || locked || source.draft !== draft || source.target !== target ||
        (draft.fileTarget && draft.fileTarget.key !== target))
      return { ok: false, error: "The destination changed or is busy. Select the original chat and try again." };
    // Apply removals and the new image together only if the selection fits.
    const kept = (draft.files ?? []).filter((file, i) => file !== omit[i]);
    const next = [...kept, ...selection];
    let items;
    try { items = next.map(picked); } catch (error) { return { ok: false, error: error.message }; }
    try { checkFiles(items); } catch (error) {
      return { ok: false, error: error.message, files: draft.files?.slice() };
    }
    draft.files = next;
    draft.fileTarget ??= { key: target, label };
    delete draft.invalidSelection;
    delete draft.missingFiles;
    delete draft.fileError;
    return { ok: true };
  }

  function attach(selection, source) {
    if (!selection.length || !box.isConnected) return;
    const result = stage(selection, { source });
    const { draft, locked } = state();
    if (!result.ok && !locked && (!source || source.draft === draft)) {
      draft.invalidSelection = true;
      draft.fileError = result.error;
    }
    changed();
  }

  function pick(input) {
    const selected = state();
    choose.hidden = true;
    input.value = "";
    input.onchange = () => { attach(input.files, selected); input.value = ""; };
    input.click();
  }
  add.onclick = () => {
    if (phone) choose.hidden = !choose.hidden;
    else pick(files);
  };
  choose.firstChild.onclick = () => pick(photos);
  choose.lastChild.onclick = () => pick(files);
  box.onpaste = (event) => {
    if (!event.clipboardData?.files.length) return;
    event.preventDefault();
    attach(event.clipboardData.files);
  };
  const transcript = box.closest("#workspace, #reader, main")?.querySelector("#feed, #remote-feed, article, .work-body");
  const targets = transcript ? [box, transcript] : [box];
  for (const target of targets) {
    target.ondragover = (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };
    target.ondrop = (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      attach(event.dataTransfer.files);
    };
  }
  tray.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { draft, locked } = state();
    if (locked) return;
    if (button.hasAttribute("data-retry-file")) return retry();
    if (button.hasAttribute("data-remove-file")) {
      draft.files.splice(Number(button.dataset.removeFile), 1);
      if (!draft.files.length) clearFiles(draft);
    } else {
      delete draft.fileError;
      if (draft.invalidSelection) delete draft.invalidSelection;
      else delete draft.missingFiles;
    }
    changed();
  };

  function render() {
    const { draft, target, allow, locked, busy, localProvider } = state();
    const mismatch = draft.fileTarget && draft.fileTarget.key !== target;
    add.disabled = locked || !allow || Boolean(mismatch);
    if (add.disabled) choose.hidden = true;
    if (!phone && !add.isConnected) box.querySelector(".controls").prepend(add);
    const disabled = locked ? "disabled" : "";
    const checkDelivery = draft.missingFiles && draft.attempt;
    const error = draft.invalidSelection ? draft.fileError :
      checkDelivery ? "This phone didn’t save the files. Edit the draft to attach them again." :
      draft.missingFiles ? "Only text was recovered. Reattach the files or continue without them." :
      mismatch ? "Destination changed. Remove these files before using another destination." : draft.fileError;
    const list = (draft.files ?? []).map((file, index) => `
      <div class="file-row">${icon("file", 15)}
        <bdi title="${escape(file.name)}">${escape(file.name)}</bdi><span>${fileSize(file.size)}</span>
        <button type="button" data-remove-file="${index}" aria-label="Remove ${escape(file.name)}" ${disabled}>${icon("close", 15)}</button>
      </div>`).join("");
    const destination = list ? draft.fileTarget.label.map((item) => "<bdi>" + escape(item) + "</bdi>").join(" · ") : "";
    const maximum = `Up to ${limits.files} files · ${limits.totalMiB} MiB total · ${limits.imageMiB} MiB per image` +
      (localProvider === "Claude Code" || localProvider === "Antigravity" ? ` · ${limits.textKiB} KiB of UTF-8 text in total` : "");
    const markup = (list ? '<div class="file-target">On send · ' + destination + '</div>' : "") +
      (error ? `<div class="file-error" role="alert">${escape(error)}
        ${draft.fileError && !draft.invalidSelection && list && !mismatch && allow ? '<button data-retry-file ' + disabled + '>Retry send</button>' : ""}
        ${mismatch || checkDelivery ? "" : '<button data-dismiss-file ' + disabled + '>' + (!draft.invalidSelection && draft.missingFiles ? "Continue without files" : "Dismiss") + '</button>'}
      </div>` : "") +
      (busy && draft.fileProgress ? '<div role="status">' + escape(draft.fileProgress) + '</div>' : "") +
      (list && !busy ? '<div class="file-limits">' + maximum + '</div>' : "") + list;
    if (tray.markup !== markup) {
      tray.innerHTML = markup;
      tray.markup = markup;
      if (busy || error) tray.scrollTop = 0;
    }
    tray.hidden = !markup;
    return Boolean(draft.invalidSelection || draft.missingFiles || mismatch);
  }

  return { stage, render, dispose() {
    tray.remove(); choose.remove(); add.remove(); files.remove(); photos.remove();
    box.onpaste = null;
    for (const target of targets) target.ondrop = target.ondragover = null;
  } };
}
