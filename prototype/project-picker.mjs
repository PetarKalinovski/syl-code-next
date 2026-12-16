import { planProject, suggestCloneName } from "../src/projects.mjs";
import { escape, icon } from "./icons.mjs";
import { folders } from "./sample.mjs";

const actions = [
  ["open", "Open folder", "folderOpen"],
  ["create", "New folder", "folderPlus"],
  ["clone", "Clone from Git", "branch"],
];

export function pickProject({ machines, projects, machineId, selected, locked, reconnect, accept }) {
  const dialog = document.createElement("dialog");
  dialog.id = "project-picker";
  dialog.setAttribute("aria-labelledby", "picker-title");
  document.body.append(dialog);
  const trigger = document.activeElement;
  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
      if (dialog.returnValue !== "selected" && !trigger?.isConnected && trigger?.dataset.action) {
        document.querySelector(`[data-action="${trigger.dataset.action}"]`)?.focus();
      }
    },
    { once: true },
  );
  const find = (selector) => dialog.querySelector(selector);
  let host = machines.find((m) => m.id === machineId);
  let view = "list";
  let suggested = true;
  const values = { repository: "", clone: "", create: "" };

  function destinations() {
    if (locked) return `<p class="fixed-host">${icon(host.icon, 17)}This chat stays on ${host.name}</p>`;
    return `<div class="destinations" role="group" aria-label="Machine">
      ${machines
        .map(
          (
            m,
          ) => `<button data-host="${m.id}" aria-label="${m.name}${m.online ? "" : ", offline"}" aria-pressed="${m === host}" title="${m.name} · ${m.online ? "Online" : "Offline"}">
        ${icon(m.icon, 17)}<span>${m.name}</span><span>${m.id === "mac" ? "Mac" : m.id === "pi" ? "Pi" : m.name}</span>
        <b class="dot ${m.online ? "" : "off"}"></b>
      </button>`,
        )
        .join("")}
    </div>`;
  }

  function list() {
    const choices = [null, ...projects.filter((p) => p.machineId === host.id)];
    return `<div class="project-options">
      ${choices
        .map((p) => {
          const checked = selected === (p?.name ?? null) && host.id === machineId;
          const label = escape(p?.name ?? "No project");
          return `<button class="option" data-value="${label}" aria-pressed="${checked}">
          ${icon(p ? "folder" : "chat")}<span class="clip">${label}</span>${checked ? icon("check", 17) : ""}
        </button>`;
        })
        .join("")}
    </div>
    <div class="project-actions">
      ${actions.map(([id, label, symbol]) => `<button data-view="${id}">${icon(symbol, 19)}${label}${icon("right", 15)}</button>`).join("")}
    </div>`;
  }

  function browse() {
    const available = folders.filter(
      (folder) =>
        folder.machineId === host.id &&
        !projects.some((p) => p.machineId === host.id && p.name === folder.name),
    );
    return `<p class="path">${host.name} <span>~/src</span></p>
      <div class="project-options">
        ${
          available
            .map(
              ({ name }) => `<button class="option" data-folder="${escape(name)}">
          ${icon("folder")}${escape(name)}${icon("right", 16)}</button>`,
            )
            .join("") || "<p>All sample folders here are already in Projects.</p>"
        }
      </div>`;
  }

  function form() {
    const cloning = view === "clone";
    return `<form autocomplete="off">
      ${
        cloning
          ? `<label>Git repository
        <input name="repository" placeholder="owner/repo or Git URL" value="${escape(values.repository)}" spellcheck="false" autocapitalize="off">
      </label>`
          : ""
      }
      <label>Folder name on ${host.name}
        <span class="folder-input"><span>~/src/</span><input name="folder" placeholder="my-project" value="${escape(values[view])}" spellcheck="false" autocapitalize="off"></span>
      </label>
      <footer><button type="button" data-cancel>Cancel</button>
        <button class="confirm">${cloning ? "Clone repository" : "Create folder"}</button>
      </footer>
    </form>`;
  }

  function render(focus) {
    const title =
      actions.find(([id]) => id === view)?.[1] ??
      (selected === undefined ? "Project for new chat" : "Choose project");
    dialog.innerHTML = `<div class="picker-title">
      ${view === "list" ? "" : `<button class="square" data-view="list" aria-label="Back to projects">${icon("back", 20)}</button>`}
      <h2 id="picker-title">${title}</h2>
      <button class="square" aria-label="Cancel project selection" data-cancel>${icon("close", 20)}</button>
    </div>
    ${destinations()}
    ${
      !host.online
        ? `<p class="unavailable">${host.name} is offline. Your chat hasn’t changed.</p>
         <button data-reconnect class="connection">Reconnect in demo · ${host.name}</button>`
        : view === "list"
          ? list()
          : view === "open"
            ? browse()
            : form()
    }
    <div role="alert"></div>
    <small>Demo · Folders and Git operations are simulated</small>`;
    dialog.scrollTop = 0;
    const control =
      (focus && find(focus)) ||
      find("input, .option[aria-pressed=true], [data-reconnect]") ||
      find(".option") ||
      find("[data-host][aria-pressed=true]") ||
      find("[data-cancel]");
    control.focus({ preventScroll: true });
  }

  function choose(project, added = false) {
    dialog.close("selected");
    accept(host.id, project, added);
  }

  function submit(name) {
    const result = planProject({
      machines,
      projects,
      folders,
      name,
      action: view,
      repository: values.repository,
      selection: { machineId: host.id, source: "user" },
    });
    if (result.ok) return choose(result.project, true);
    find('[role="alert"]').textContent = result.error;
  }

  dialog.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) {
      if (event.target === dialog) {
        const box = dialog.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          dialog.close();
      }
      return;
    }
    const data = button.dataset;
    if ("cancel" in data) dialog.close();
    else if ("reconnect" in data) {
      machines = reconnect(host.id);
      host = machines.find((m) => m.id === host.id);
      render();
    } else if (data.host) {
      host = machines.find((m) => m.id === data.host);
      render(`[data-host="${host.id}"]`);
    } else if (data.view) {
      const previous = view;
      view = data.view;
      render(view === "list" ? `[data-view="${previous}"]` : null);
    } else if (data.value) {
      choose(projects.find((p) => p.machineId === host.id && p.name === data.value) ?? null);
    } else if (data.folder) submit(data.folder);
  });
  dialog.addEventListener("input", (event) => {
    const { name, value } = event.target;
    find('[role="alert"]').textContent = "";
    if (name === "repository") {
      values.repository = value;
      if (suggested) {
        values.clone = suggestCloneName(value);
        find('[name="folder"]').value = values.clone;
      }
    } else {
      values[view] = value;
      if (view === "clone") suggested = !value;
    }
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = new FormData(event.target);
    if (view === "clone") values.repository = fields.get("repository");
    submit(fields.get("folder"));
  });
  dialog.showModal();
  render();
}
