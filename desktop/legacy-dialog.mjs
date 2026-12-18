import { escape, icon } from "../prototype/icons.mjs";

function amount(n, word) {
  return n.toLocaleString() + " " + word + (n === 1 ? "" : "s");
}

function recovery(path, ready = false) {
  return `<div class="legacy-recovery">${icon("shield", 17)}<div>
    ${ready ? "Recovery copy saved" : "First, Syl will save your current workspace here"}
    <code>${escape(path)}</code>
  </div></div>`;
}

function chatPreview({ title, project, settled, parent, messages }, index) {
  const label = `<span><bdi>${escape(title)}</bdi>
    <small>${escape(project)} · ${amount(messages, "message")}${parent ? " · Has parent" : ""}</small></span>
    <span>${settled ? "Closed" : "Active"}</span>`;
  if (!messages) return `<div class="legacy-chat">${label}</div>`;
  return `<details data-sample="${index}"><summary class="legacy-chat">
    ${label}${icon("right", 14)}</summary><div class="legacy-excerpt" role="status"></div></details>`;
}

function review(data) {
  const { chats, projects, duplicates, knownProjects, attachments, skipped } = data;
  const closed = chats.filter((chat) => chat.settled).length;
  const seen = [duplicates && amount(duplicates, "chat"), knownProjects && amount(knownProjects, "project")]
    .filter(Boolean).join(" and ");
  const omitted = [attachments && amount(attachments, "attachment"), skipped && amount(skipped, "other message")]
    .filter(Boolean).join(" and ");
  return `<div class="legacy-file">${icon("file", 17)}<bdi class="clip">${escape(data.file)}</bdi> · Read only</div>
    ${seen ? `<p>Already imported · ${seen}. Your local copies stay as they are.</p>` : ""}
    ${data.recovery ? `
      <p class="legacy-count">${amount(chats.length, "new chat")} · ${closed} closed · ${amount(projects.length, "new project")}</p>
      <div class="legacy-list" aria-label="Copies to import" tabindex="0">
        ${projects.length ? `<details><summary>New project groups</summary>
          ${projects.map((name) => `<div class="legacy-name">${icon("archive", 15)}<bdi>${escape(name)}</bdi></div>`).join("")}
        </details>` : ""}
        ${chats.map(chatPreview).join("")}
      </div>
      <p>Only text and project names come over. No folder access, accounts or connections.
        ${omitted ? `Skipped ${omitted} in this file.` : ""}</p>
      ${recovery(data.recovery)}` : `<p>Nothing new to import.</p>`}`;
}

export function showImport({ flush, add }) {
  const dialog = document.createElement("dialog");
  dialog.id = "legacy-import";
  dialog.setAttribute("aria-labelledby", "legacy-title");
  document.body.append(dialog);
  const api = window.sylLegacy;
  let token, preview, undo, busy;

  function screen(title, body, buttons) {
    dialog.innerHTML = `<div class="picker-title">
      <h2 id="legacy-title">${title}</h2>
      <button data-dismiss class="square" aria-label="Close import">${icon("close")}</button>
      </div>${body}<div role="alert"></div><footer>${buttons}</footer>`;
    dialog.scrollTop = 0;
    if (dialog.open) dialog.querySelector("footer button")?.focus({ preventScroll: true });
  }
  const choose = '<button class="primary" data-choose>Choose database…</button>';
  const cancel = "<button data-dismiss>Cancel</button>";
  const done = '<button class="primary" data-dismiss>Done</button>';
  const unsaved = "Couldn’t save your current workspace. Check free space and permissions, then try again.";

  function start() {
    screen("Import from Syl Code", `
      <p>Quit Syl Code and make a separate copy of <strong>statev2.sqlite</strong>. Choose that copy to preview your chats, projects and closed chats.</p>
      <p>The original stays untouched. You can review the list before adding local copies.</p>`, cancel + choose);
  }

  function fail(error) {
    const alert = dialog.querySelector("[role=alert]");
    alert.textContent = error;
    alert.scrollIntoView({ block: "nearest" });
  }

  async function previewFile() {
    if (!flush()) return fail(unsaved);
    token = crypto.randomUUID();
    busy = "reading";
    screen("Import from Syl Code", '<p role="status">Reading the copy…</p>', cancel);
    try {
      const result = await api.preview(token);
      if (!dialog.open) return;
      if (!result.value) {
        start();
        if (result.error) fail(result.error);
        return;
      }
      preview = result.value;
      screen("Review import", review(preview), preview.recovery
        ? cancel + '<button class="primary" data-confirm>Import copies</button>' : cancel + choose);
    } catch {
      start();
      fail("Couldn’t read the copy. Choose the database again.");
    } finally {
      busy = null;
    }
  }

  async function commit() {
    if (!flush()) return fail(unsaved);
    busy = "saving";
    screen("Import from Syl Code", '<p role="status">Saving your recovery copy…</p>', "");
    dialog.querySelector("[data-dismiss]").disabled = true;
    try {
      const result = await api.prepare(token);
      if (!result.value) throw new Error(result.error);
      undo = add(result.value);
      screen("Import complete", `<p role="status">Added ${amount(preview.chats.length, "chat")} and ${amount(preview.projects.length, "project")} on this computer. Find active chats in the sidebar and closed chats under Closed.</p>
        <p>You can undo the import until you close this dialog.</p>${recovery(preview.recovery, true)}`,
        '<button data-undo>Undo import</button>' + done);
    } catch (error) {
      start();
      fail(error.message);
    } finally {
      busy = null;
    }
  }

  dialog.addEventListener("toggle", async ({ target }) => {
    if (!target.matches("details[data-sample]") || !target.open || busy) return;
    const body = target.querySelector(".legacy-excerpt");
    if (body.childNodes.length) return;
    body.textContent = "Reading preview…";
    try {
      const { value } = await api.sample(token, Number(target.dataset.sample));
      if (!value) throw new Error();
      body.innerHTML = `<small>Opening messages · Excerpts</small>` + value.map(({ role, text }) =>
        `<p><strong>${role === "user" ? "You" : "Assistant"}</strong> ${escape(text)}</p>`).join("");
    } catch {
      body.textContent = "Text preview unavailable.";
    }
  }, true);

  dialog.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button || busy === "saving") return;
    if (button.hasAttribute("data-dismiss")) return dialog.close();
    if (busy) return;
    if (button.hasAttribute("data-choose")) return previewFile();
    if (button.hasAttribute("data-confirm")) return commit();
    if (button.hasAttribute("data-undo")) {
      try {
        undo();
        screen("Import undone", "<p>Removed the copies from this import. Your recovery copy is still available.</p>" +
          recovery(preview.recovery, true), done);
      } catch (error) {
        fail(error.message);
      }
    }
  };
  dialog.oncancel = (event) => { if (busy === "saving") event.preventDefault(); };
  dialog.onclose = () => {
    if (token) api.cancel(token).catch(() => {});
    dialog.remove();
    document.querySelector('[data-action="add-project"]')?.focus({ preventScroll: true });
  };
  start();
  dialog.showModal();
  dialog.querySelector("[data-choose]").focus();
}
