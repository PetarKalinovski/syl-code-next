import { folderLabel, parentPath, planProject, suggestCloneName } from "../src/projects.mjs";
import { escape, icon } from "./icons.mjs";
import { sampleRepositories } from "./sample.mjs";

const github = __GITHUB_REPOS__;
const repositories = github ?? sampleRepositories;
const pageSize = 50;
const actions = [
  ["open", "Open folder", "folderOpen"],
  ["create", "New folder", "folderPlus"],
  ["clone", "Clone from Git", "branch"],
];

export function pickProject({
  machines,
  projects,
  folders,
  machineId,
  selected,
  locked,
  reconnect,
  accept,
}) {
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
  const paths = new Map(machines.map((m) => [m.id, m.home + "/src"]));
  let path = paths.get(host.id);
  let query = "";
  let limit = pageSize;
  const pending = [];
  let creating = "";
  let manual = false;
  let repository = "";
  let cloneName = "";
  let suggested = true;

  function projectAt(path) {
    return projects.find((p) => p.machineId === host.id && p.path === path);
  }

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
    const choices = projects.filter((p) => p.machineId === host.id);
    return `<div class="project-actions">
      ${actions.map(([id, label, symbol]) => `<button data-view="${id}"><span>${icon(symbol, 22)}</span>${label}</button>`).join("")}
    </div>
    <div class="project-options">
      ${[null, ...choices]
        .map((p) => {
          const checked = selected === (p?.path ?? null) && host.id === machineId;
          const label = escape(p?.name ?? "No project");
          const duplicate =
            p &&
            choices.some((other) => p !== other && p.name.toLowerCase() === other.name.toLowerCase());
          return `<button class="option" data-value="${label}" data-project="${escape(p?.path ?? "")}" title="${escape(p?.path ?? label)}" aria-pressed="${checked}">
          ${icon(p ? "folder" : "chat")}<span class="project-name">${label}${duplicate ? `<small>${escape(parentPath(p.path))}</small>` : ""}</span>${checked ? icon("check", 17) : ""}
        </button>`;
        })
        .join("")}
    </div>`;
  }

  function crumbs() {
    const segments = [path];
    while (segments[0] !== "/") segments.unshift(parentPath(segments[0]));
    return `<div class="trail">
      <button data-path="${escape(parentPath(path))}" aria-label="Up one folder" title="Up one folder" ${path === "/" ? "disabled" : ""}>${icon("arrow", 17)}</button>
      <div class="crumbs" role="group" aria-label="Folder path">
      ${segments.map((part) => `<button data-path="${escape(part)}" title="${escape(part)}" ${part === path ? 'aria-current="location"' : ""}>${part === "/" ? "" : icon("right", 13)}<span>${escape(folderLabel(part) ?? "/")}</span></button>`).join("")}
      </div>
      <button data-path="${host.home}" aria-label="Home folder" title="Home folder">${icon("home", 18)}</button>
    </div>`;
  }

  function inNewFolder() {
    return pending.some((item) => item.machineId === host.id && item.path === path);
  }

  function updateCreateActions() {
    const useCurrent = !creating && inNewFolder();
    const blank = !creating.trim();
    find("[data-enter-folder]").disabled = blank;
    const confirm = find(".confirm");
    confirm.disabled = blank && !useCurrent;
    confirm.textContent = useCurrent ? "Use this folder" : "Create project";
  }

  function browse() {
    const children = new Set();
    for (const item of [...folders, ...pending, ...projects]) {
      if (item.machineId === host.id && parentPath(item.path) === path) children.add(item.path);
    }
    const rows = [...children]
      .sort((a, b) => a.localeCompare(b))
      .map((child) => {
        const label = escape(folderLabel(child));
        return `<button class="option" data-folder="${label}" data-path="${escape(child)}">
        ${icon("folder")}<span>${label}</span>${icon("right", 16)}</button>`;
      });
    const openRoot = view === "open" && path === "/";
    const action =
      view === "destination" ? "Use this folder" : view === "open" ? "Open folder" : "Create project";
    const creatingHere = view === "create" && inNewFolder();
    const empty = creatingHere
      ? `<div class="new-directory">${icon("folderOpen", 26)}Start your project here or add a subfolder.</div>`
      : "<p>No subfolders</p>";
    return `${crumbs()}
      <div class="project-options entries">${rows.join("") || empty}</div>
      <form autocomplete="off">
        ${view === "create" ? folderInput(creating, creatingHere ? "Subfolder name (optional)" : "Folder name") : ""}
        ${openRoot ? '<p class="root-note">Choose a folder to open as a project.</p>' : ""}
        ${footer(action, openRoot)}
      </form>`;
  }

  function results() {
    const term = query.trim().toLowerCase();
    const matches = term
      ? repositories.filter((repo) => repo.toLowerCase().includes(term))
      : repositories;
    const count = term ? `${matches.length} of ${repositories.length}` : repositories.length;
    return `<div class="result-count" role="status">${github ? "GitHub" : "Sample repositories"} · ${count}</div>
    <div class="project-options entries">
    ${
      matches
        .slice(0, limit)
        .map((fullName) => {
          const [owner, repo] = fullName.split("/");
          return `<button class="option" data-repo="${escape(fullName)}" title="${escape(fullName)}">
        ${icon("repository")}<span><span class="owner">${escape(owner)}/</span>${escape(repo)}</span>${icon("right", 16)}</button>`;
        })
        .join("") || `<p>${term ? "No matching repositories" : "No repositories available"}</p>`
    }
    ${matches.length > limit ? '<button class="option more" data-more>Show more repositories</button>' : ""}
    </div>`;
  }

  function search() {
    return `<div class="repo-search">${icon("search", 18)}
      <input type="search" aria-label="Search repositories" placeholder="Search owner or repo" value="${escape(query)}" spellcheck="false" autocapitalize="off" autocomplete="off">
    </div>
    <div class="results">${results()}</div>
    <button class="manual" data-manual>${icon("branch", 17)}Use a Git URL${icon("right", 16)}</button>`;
  }

  function folderInput(value, label = "Folder name") {
    return `<label>${label}
      <input name="folder" placeholder="my-project" value="${escape(value)}" spellcheck="false" autocapitalize="off">
    </label>`;
  }

  function footer(action, disabled = false) {
    const enter =
      view === "create"
        ? `<button type="button" data-enter-folder>${icon("folderPlus", 18)}Create &amp; enter</button>`
        : "";
    return `<footer class="${enter ? "create-actions" : ""}"><button type="button" data-cancel>Cancel</button>
      ${enter}
      <button class="confirm" ${disabled ? "disabled" : ""}>${action}</button></footer>`;
  }

  function checkout() {
    return `<form autocomplete="off">
      ${
        manual
          ? `<label>Git repository
        <input name="repository" placeholder="owner/repo or Git URL" value="${escape(repository)}" spellcheck="false" autocapitalize="off">
      </label>`
          : `<button type="button" class="checkout-repo" data-view="clone">${icon("repository")}<span>${escape(repository)}</span>${icon("down", 16)}</button>`
      }
      <div class="parent-label">Destination</div>
      <button type="button" class="parent" data-view="destination">
        ${icon("folderOpen")}<span>${escape(path)}</span><span>Change</span>
      </button>
      ${folderInput(cloneName)}
      ${footer("Clone repository")}
    </form>`;
  }

  const screens = { list, open: browse, create: browse, clone: search, checkout, destination: browse };
  const titles = {
    list: selected === undefined ? "Project for new chat" : "Choose project",
    ...Object.fromEntries(actions.map(([id, label]) => [id, label])),
    checkout: "Clone repository",
    destination: "Choose destination",
  };

  function render(focus) {
    const back = view === "destination" ? "checkout" : view === "checkout" ? "clone" : "list";
    dialog.innerHTML = `<div class="picker-title">
      ${view === "list" ? "" : `<button class="square" data-view="${back}" aria-label="Back to ${titles[back]}">${icon("back", 20)}</button>`}
      <h2 id="picker-title">${titles[view]}</h2>
      <button class="square" aria-label="Cancel project selection" data-cancel>${icon("close", 20)}</button>
    </div>
    ${destinations()}
    ${
      host.online
        ? screens[view]()
        : `<p class="unavailable">${host.name} is offline. Your chat hasn’t changed.</p>
      <button data-reconnect class="connection">Reconnect in demo · ${host.name}</button>`
    }
    <div role="alert"></div>
    <small>Demo · Folders and Git operations are simulated</small>`;
    if (host.online && view === "create") updateCreateActions();
    dialog.scrollTop = 0;
    const control =
      (focus && find(focus)) ||
      find("[data-reconnect], .option[aria-pressed=true]") ||
      find("input, .option, .confirm:not(:disabled)") ||
      find(".crumbs [aria-current]") ||
      find("[data-cancel]");
    control.focus();
    if (view === "create" && control.name === "folder") {
      find(".create-actions").scrollIntoView({ block: "nearest" });
    }
  }

  function choose(project, added = false) {
    dialog.close("selected");
    accept(
      host.id,
      project,
      added,
      pending.filter((item) => item.machineId === host.id),
    );
  }

  function submit(name, enter = false) {
    if (view === "destination") {
      paths.set(host.id, path);
      view = "checkout";
      return render(".parent");
    }
    const opening = view === "open" || (view === "create" && !enter && !name && inNewFolder());
    const existing = opening && projectAt(path);
    if (existing) return choose(existing);
    const result = planProject({
      machines,
      projects,
      folders: [...folders, ...pending],
      name: opening ? folderLabel(path) : name,
      parent: opening ? parentPath(path) : path,
      action: opening ? "open" : view === "checkout" ? "clone" : "create",
      repository,
      selection: { machineId: host.id, source: "user" },
    });
    if (!result.ok) {
      const alert = find('[role="alert"]');
      alert.textContent = result.error;
      alert.scrollIntoView({ block: "nearest" });
      return;
    }
    if (!enter) return choose(result.project, true);
    pending.push(result.project);
    creating = "";
    path = result.project.path;
    paths.set(host.id, path);
    render('[name="folder"]');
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
      if (host.id === data.host) return;
      host = machines.find((m) => m.id === data.host);
      path = paths.get(host.id);
      render(`[data-host="${host.id}"]`);
    } else if (data.view) {
      const previous = view;
      view = data.view;
      if (previous === "destination") path = paths.get(host.id);
      render(
        view === "list" ? `[data-view="${previous}"]` : previous === "destination" ? ".parent" : null,
      );
    } else if ("project" in data) {
      choose(projectAt(data.project) ?? null);
    } else if ("enterFolder" in data) {
      submit(creating, true);
    } else if (data.path) {
      path = data.path;
      if (view !== "destination") paths.set(host.id, path);
      render();
    } else if ("more" in data) {
      limit += pageSize;
      find(".results").innerHTML = results();
      dialog.querySelectorAll("[data-repo]")[limit - pageSize].focus();
    } else if (data.repo || "manual" in data) {
      const fromUrl = "manual" in data;
      if (manual !== fromUrl || (!fromUrl && data.repo !== repository)) {
        repository = data.repo ?? "";
        cloneName = suggestCloneName(repository);
        suggested = true;
      }
      manual = fromUrl;
      view = "checkout";
      render(manual ? "[name=repository]" : ".confirm");
    }
  });

  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const search = event.target.type === "search";
    if (search && event.key === "Enter") {
      event.preventDefault();
      return find("[data-repo]")?.click();
    }
    if (!search && !event.target.closest(".entries")) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const rows = [...dialog.querySelectorAll("[type=search], .entries .option")];
    const index = rows.indexOf(event.target);
    rows[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  });
  dialog.addEventListener("input", (event) => {
    const { name, value, type } = event.target;
    find('[role="alert"]').textContent = "";
    if (type === "search") {
      query = value;
      limit = pageSize;
      find(".results").innerHTML = results();
    } else if (name === "repository") {
      repository = value;
      if (suggested) {
        cloneName = suggestCloneName(value);
        find('[name="folder"]').value = cloneName;
      }
    } else if (view === "create") {
      creating = value;
      updateCreateActions();
    } else {
      cloneName = value;
      suggested = !value;
    }
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = new FormData(event.target);
    if (fields.has("repository")) repository = fields.get("repository");
    submit(fields.get("folder"));
  });
  dialog.showModal();
  render();
}
