import { escape, icon } from "./icons.mjs";

const short = (id) => id ? `<code title="${escape(id)}">${escape(id.slice(0, 9))}</code>` : "No commits";
const count = (n) => n + (n === 1 ? " file" : " files");
const label = (value) => `<bdi>${escape(String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�"))}</bdi>`;
const row = (name, value, tone = "") =>
  `<div class="branch-row"><span>${name}</span><strong class="${tone}">${label(value)}</strong></div>`;

function localFile(file, index) {
  const { path, state, conflict, current, incoming } = file;
  const status = conflict ? "Conflict" : state === "??" ? "Untracked" :
    state[0] === " " ? "Unstaged" : state[1] === " " ? "Staged" : "Staged + edited";
  return `<li><div class="branch-path">${label(path)}<small class="${conflict ? "warn" : ""}">${status}</small></div>
    ${current && incoming ? `<details class="branch-diff" data-compare="${index}">
        <summary>Compare sides</summary><div></div></details>
      <div class="branch-sides">
      <button data-index="${index}" data-side="2">Use current ${short(current)}</button>
      <button data-index="${index}" data-side="3">Use incoming ${short(incoming)}</button></div>`
      : conflict ? "<small>Resolve this file in your editor.</small>" : ""}</li>`;
}

function files(title, length, rows, open = false) {
  if (!length) return "";
  return `<details ${open ? "open" : ""}><summary>${title} · ${count(length)}</summary>
    <ul>${rows.join("")}${length > rows.length ? "<li>Showing the first " + rows.length + " files.</li>" : ""}</ul>
  </details>`;
}

function card(view) {
  const { branch, head, repository, pull, changes, total, conflicts, operations, localChecks } = view;
  const current = pull.head === head;
  const committed = current && pull.total ? null : view.committed;
  const complete = pull.state === "Merged" || pull.state === "Closed without merging";
  const checks = pull.checks?.summary ?? (localChecks ? localChecks + " local checks passed" : "Unavailable");
  const review = pull.review?.summary ?? (localChecks ? "Local repo-flow approval" : "Unavailable");
  const details = pull.checks?.checks;
  const conflict = conflicts ? conflicts + " local" : complete ? "None locally" : pull.conflicts ?? "None locally";
  return `<div class="branch-name">${icon("branch")}<strong>${label(branch || "Detached HEAD")}</strong>${short(head)}</div>
    <div class="branch-meta">${repository ? label(repository) + " · " : ""}
      ${total ? count(total) + " changed locally" : operations.length ? "Git operation in progress" : "Clean working tree"}</div>
    ${pull.number ? `<div class="branch-pr">
      <strong>PR #${pull.number}</strong><span>into ${label(pull.base)}</span>
      <strong class="branch-state">${escape(pull.state)}</strong></div>
      ${current ? "" : `<p class="warn">The checks and reviews below belong to PR head ${short(pull.head)}.</p>`}` : ""}
    <div class="branch-summary">
      ${row("Checks", checks, current && pull.checks?.passed ? "ok" : pull.checks ? "warn" : "")}
      ${row("Independent review", review, current && pull.review?.source === "github" ? "ok" : pull.review ? "warn" : "")}
      ${row("Conflicts", conflict, conflicts || pull.conflicts?.startsWith("Conflicts") ? "warn" : "")}
    </div>
    ${details?.length ? `<details><summary>Check results</summary><ul>${details.map(({ name, state }) =>
      `<li class="branch-path">${label(name ?? "Unknown")}<small>${label(state ?? "Unknown")}</small></li>`).join("")}</ul></details>` : ""}
    ${files("Working tree", total, changes.map(localFile), true)}
    ${committed ? files("Branch vs " + label(committed.target), committed.total,
      committed.files.map(({ path, state }) => `<li class="branch-path">${label(path)}
        <small>${({ A: "Added", D: "Deleted", M: "Modified" })[state] ?? "Changed"}</small></li>`), !total) : ""}
    ${files("Pull request", pull.total, (pull.files ?? []).map(({ path, changeType }) =>
      `<li class="branch-path">${label(path)}<small>${label(changeType?.toLowerCase() ?? "changed")}</small></li>`), !total)}
    ${conflicts && changes.some((file) => file.current)
      ? "<p>Choose a whole file to stage. Syl saves both sides and the working copy first.</p>" : ""}
    ${view.canMerge ? `<button class="branch-merge" data-merge>${icon("shield", 16)}Review merge…</button>`
      : !complete ? `<p>${escape(pull.reason)}</p>` : ""}`;
}

export function openBranchReview(project, trigger) {
  const api = window.sylBranches;
  if (!api || project?.machineId !== "local") return;
  const scope = { machineId: "local", root: project.root, path: project.path };
  const dialog = document.createElement("dialog");
  dialog.id = "branch-review";
  dialog.setAttribute("aria-labelledby", "branch-title");
  dialog.innerHTML = `<div class="branch-heading">
      <h2 id="branch-title">Branch review</h2>
      <button class="square" data-refresh aria-label="Refresh review">${icon("refresh", 18)}</button>
      <button class="square" data-close aria-label="Close branch review" autofocus>${icon("close", 19)}</button>
    </div>
    <div class="branch-scroll">
      <div role="alert"></div><div role="status"></div>
      <div class="branch-card"></div>
    </div>`;
  document.body.append(dialog);
  const find = (selector) => dialog.querySelector(selector);
  const content = find(".branch-card");
  const alert = find("[role=alert]");
  const status = find("[role=status]");
  const close = find("[data-close]");
  const refresh = find("[data-refresh]");
  let token;
  let writing = false;

  async function load(message = "", error = "") {
    token = undefined;
    refresh.disabled = true;
    alert.textContent = error;
    status.textContent = message;
    content.textContent = "Checking this branch…";
    try {
      const view = await api.inspect(scope);
      if (!dialog.open) {
        if (view.token) await api.close(scope, view.token);
        return;
      }
      if (view.error) content.textContent = view.error;
      else {
        token = view.token;
        content.innerHTML = card(view);
      }
    } catch {
      content.textContent = "Couldn’t load the branch. Try refreshing.";
    } finally {
      refresh.disabled = false;
    }
  }

  content.addEventListener("toggle", async ({ target }) => {
    if (!target.matches("[data-compare]") || !target.open || !token || writing) return;
    const output = target.querySelector("div");
    if (output.childNodes.length) return;
    const handle = token;
    output.textContent = "Comparing…";
    try {
      const { diff, error } = await api.compare(scope, handle, Number(target.dataset.compare));
      if (!dialog.open || handle !== token) return;
      if (error || diff.tooLarge) {
        output.textContent = error || "Too many differences. Compare in your editor.";
        return;
      }
      const lines = diff.rows.map(({ kind, text, skipped, end }) => skipped
        ? `<span>… ${skipped} unchanged lines</span>`
        : `<span class="${kind}">${kind === "add" ? "+" : kind === "remove" ? "−" : " "}${escape(text)}${end ? " · " + end : ""}</span>`);
      output.innerHTML = "<small>− Current · + Incoming</small><pre>" + lines.join("") + "</pre>";
    } catch {
      output.textContent = "Couldn’t compare the files. Refresh and try again.";
    }
  }, true);

  content.onclick = async (event) => {
    const button = event.target.closest("button");
    if (!button || writing || !token) return;
    const { side, index } = button.dataset;
    const handle = token;
    token = undefined;
    writing = true;
    close.disabled = refresh.disabled = true;
    content.inert = true;
    alert.textContent = "";
    status.textContent = "Waiting for confirmation…";
    let message = "";
    let error = "";
    let unverified = false;
    try {
      const result = side ? await api.resolve(scope, handle, Number(index), side) : await api.merge(scope, handle);
      if (result.cancelled) message = "Cancelled. Syl made no changes.";
      if (result.merged) message = "PR #" + result.merged + " merged and closed.";
      if (result.resolved) message = "Staged " + result.resolved + ".";
      if (result.recovery) message += (message ? "\n" : "") + "Recovery copies in " + result.recovery;
      error = result.error ?? "";
      unverified = result.unverified;
    } catch {
      unverified = true;
      error = "Couldn’t verify the result. Check the branch before trying again.";
    } finally {
      writing = false;
      close.disabled = false;
      content.inert = false;
      find(".branch-scroll").scrollTop = 0;
      close.focus();
      if (unverified) {
        content.replaceChildren();
        refresh.disabled = false;
        status.textContent = "";
        alert.textContent = error;
      } else await load(message, error);
    }
  };
  refresh.onclick = () => load();
  close.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (writing) event.preventDefault(); };
  dialog.onclose = () => {
    if (token) api.close(scope, token).catch(() => {});
    dialog.remove();
    (trigger.isConnected ? trigger : document.querySelector('[data-action="branch-review"]'))?.focus({ preventScroll: true });
  };
  dialog.showModal();
  load();
}
