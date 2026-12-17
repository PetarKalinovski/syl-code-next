import { escape, icon } from "./icons.mjs";

// Message objects survive sidebar switches. Keep review handles and file names
// out of serialized chats, agent prompts and transferred copies.
const reviews = new WeakMap();

export function rememberReview(chat, review) {
  reviews.set(chat.history.at(-1), { ...review, project: chat.project, notes: new Map(), undone: new Set() });
}

function label(count) {
  return count + (count === 1 ? " file changed" : " files changed");
}

export function reviewAction(chat, index, running) {
  const review = reviews.get(chat.history[index]);
  if (!review) return "";
  if (!review.files.length) return '<small class="review-missing">Some edits couldn’t be captured for review.</small>';
  if (chat.project !== review.project) {
    return '<small class="review-missing">Select the original project to review these changes.</small>';
  }
  return `<button class="review-action" data-index="${index}" data-action="review" aria-haspopup="dialog"
      title="Review reported edits from this reply" ${running ? "disabled" : ""}>
    ${icon("file", 16)}${label(review.files.length)}${review.partial ? " · Partial" : ""}${icon("right", 15)}
  </button>`;
}

function lineLabel(line) {
  if (line.kind === "remove") return "Removed line " + line.oldLine;
  return (line.kind === "add" ? "Added line " : "Line ") + line.newLine;
}

function renderRow(line, index) {
  if (line.skipped) return `<div class="diff-gap">${line.skipped} unchanged ${line.skipped === 1 ? "line" : "lines"}</div>`;
  const sign = line.kind === "add" ? "+" : line.kind === "remove" ? "−" : "";
  return `<button class="diff-line ${line.kind}" data-line="${index}" aria-pressed="false"
      tabindex="${index ? -1 : 0}" title="${lineLabel(line)}">
    <span aria-hidden="true">${line.oldLine ?? ""}</span><span aria-hidden="true">${line.newLine ?? ""}</span>
    <b aria-label="${lineLabel(line)}">${sign}</b><code>${escape(line.text)}${line.end ? `<small>${line.end}</small>` : ""}</code>
  </button>`;
}

export function openReview(chat, position, project, trigger, append) {
  const review = reviews.get(chat.history[position]);
  if (!review?.files.length || !project || project.path !== review.project) return;
  const { files, token, notes } = review;
  const api = window.sylAgents;
  const scope = { root: project.root, path: project.path };
  const dialog = document.createElement("dialog");
  dialog.id = "change-review";
  dialog.setAttribute("aria-labelledby", "review-title");
  dialog.innerHTML = `
    <div class="review-heading">
      <div><h2 id="review-title">${label(files.length)}</h2>
      <small class="clip">${escape(project.name)} · ${escape(chat.history[position].provider)}</small></div>
      <button class="square" data-close aria-label="Close review" autofocus>${icon("close", 19)}</button>
    </div>
    <div class="review-files" role="group" aria-label="Changed files">${files.map(({path, kind}, i) =>
      `<button data-file="${i}" title="${escape(path)}">${icon("file", 16)}
        <span class="clip">${escape(path)}</span><small>${review.undone.has(i) ? "Undone" : kind}</small></button>`).join("")}</div>
    <div class="diff-bar">
      <span class="diff-path"></span>
      <span class="diff-count"></span>
      <button data-undo hidden>${icon("reopen", 15)}Undo file</button>
    </div>
    <div class="review-error" role="alert"></div>
    <div class="diff-body" aria-label="Line changes" role="region"></div>
    <div class="review-footer">
      <div class="review-hint">Select a line to comment or ask for an explanation.</div>
      <div class="line-reply" hidden>
        <div><label for="review-note"></label><button data-clear aria-label="Clear line selection" class="square">${icon("close", 15)}</button></div>
        <textarea id="review-note" rows="2" placeholder="Comment on this line…"></textarea>
        <div><button data-explain>Explain this</button><button data-add>Add to draft ${icon("right", 16)}</button></div>
      </div>
      <small>${review.partial ? "Some edits couldn’t be captured. " : ""}Reported edits only. Shell commands may change other files.</small>
    </div>`;
  document.body.append(dialog);
  const find = (s) => dialog.querySelector(s);
  const body = find(".diff-body");
  const error = find(".review-error");
  const reply = find(".line-reply");
  const note = find("#review-note");
  const add = find("[data-add]");
  const undo = find("[data-undo]");
  const buttons = Array.from(find(".review-files").children);
  let index;
  let rows;
  let selected;
  let busy = false;
  let request = 0;
  const resize = new ResizeObserver(() => selected?.scrollIntoView({ block: "nearest" }));
  resize.observe(body);

  function clear() {
    if (selected) selected.setAttribute("aria-pressed", "false");
    selected = null;
    reply.hidden = true;
    find(".review-hint").hidden = false;
  }

  function select(button) {
    clear();
    selected = button;
    selected.setAttribute("aria-pressed", "true");
    find(".review-hint").hidden = true;
    reply.hidden = false;
    find("label").textContent = lineLabel(rows[button.dataset.line]);
    note.value = notes.get(index + "/" + button.dataset.line) ?? "";
    add.disabled = !note.value.trim();
    selected.scrollIntoView({ block: "nearest" });
    note.focus({ preventScroll: true });
  }

  function addToDraft(explain) {
    const line = rows[selected.dataset.line];
    const key = index + "/" + selected.dataset.line;
    const excerpt = line.text.length > 500 ? line.text.slice(0, 500) + "…" : line.text;
    const context = files[index].path + " · " + lineLabel(line) + "\n> " + excerpt;
    const text = explain ? "Please explain this change.\n" + context : context + "\n" + note.value.trim();
    if (!explain) notes.delete(key);
    dialog.close("draft");
    append(text);
  }

  function markUndone() {
    review.undone.add(index);
    undo.hidden = true;
    buttons[index].querySelector("small").textContent = "Undone";
    find(".diff-path").textContent = "Undone · " + files[index].path;
  }

  async function show(next) {
    const id = ++request;
    clear();
    index = next;
    review.index = next;
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
    buttons[index].scrollIntoView({ block: "nearest" });
    const file = files[index];
    find(".diff-path").textContent = (files.length === 1 ? file.kind + " · " : "") + file.path;
    find(".diff-count").replaceChildren();
    error.textContent = "";
    undo.hidden = true;
    body.textContent = "Loading changes…";
    try {
      const result = await api.review(token, next, scope);
      if (!dialog.open || request !== id) return;
      if (result.error) throw new Error(result.error);
      const diff = result.diff;
      if (diff.tooLarge) {
        body.textContent = "Too many lines changed for inline review. Check this file in your editor.";
        return;
      }
      rows = diff.rows;
      find(".diff-count").innerHTML = `<span>+${diff.added}</span><span>−${diff.removed}</span>`;
      body.innerHTML = rows.length ? rows.map(renderRow).join("") : "Empty file";
      body.scrollTop = 0;
      if (result.undone) markUndone();
      else undo.hidden = false;
    } catch (e) {
      if (!dialog.open || request !== id) return;
      body.replaceChildren();
      error.textContent = e.message;
    }
  }

  undo.onclick = async () => {
    if (busy) return;
    busy = true;
    error.textContent = "";
    undo.disabled = true;
    try {
      const result = await api.undo(token, index, scope);
      if (result.error) error.textContent = result.error;
      if (result.undone) markUndone();
    } catch {
      error.textContent = "Couldn’t confirm undo. Check the file before trying again.";
    } finally {
      undo.disabled = false;
      busy = false;
    }
  };
  buttons.forEach((button, i) => { button.onclick = () => { if (!busy && i !== index) show(i); }; });
  body.onclick = (event) => {
    const line = event.target.closest("[data-line]");
    if (line && !busy) select(line);
  };
  body.onkeydown = (event) => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    const step = event.key === "ArrowUp" ? "previousElementSibling" : "nextElementSibling";
    let next = event.target[step];
    while (next && !next.matches("[data-line]")) next = next[step];
    if (next) {
      event.preventDefault();
      event.target.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  };
  note.oninput = () => {
    const key = index + "/" + selected.dataset.line;
    if (note.value) notes.set(key, note.value);
    else notes.delete(key);
    add.disabled = !note.value.trim();
  };
  find("[data-clear]").onclick = () => { selected.focus(); clear(); };
  add.onclick = () => { if (!busy) addToDraft(false); };
  find("[data-explain]").onclick = () => { if (!busy) addToDraft(true); };
  find("[data-close]").onclick = () => { if (!busy) dialog.close(); };
  dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
  dialog.onclose = () => {
    resize.disconnect();
    dialog.remove();
    if (dialog.returnValue !== "draft") trigger.focus({ preventScroll: true });
  };
  dialog.showModal();
  show(review.index ?? 0);
}
