import { folderLabel, folderName, parentPath, planProject, suggestCloneName } from "../src/projects.mjs";
import { escape, icon } from "./icons.mjs";
import { sampleRepositories } from "./sample.mjs";

const github = typeof __GITHUB_REPOS__ === "undefined" ? null : __GITHUB_REPOS__;
const pageSize = 50;
const actions = [
  ["open", "Open folder", "folderOpen"],
  ["create", "New folder", "folderPlus"],
  ["clone", "Clone from Git", "branch"],
];

// With leave, cancelling the computer's own folder window or choosing a folder
// that's refused closes the picker and hands over the reason, instead of staying.
// A new folder's name and a clone's repository are kept here to be corrected.
export function pickProject({
  machines,
  projects,
  folders,
  local,
  machineId,
  selected,
  locked,
  required = false,
  importChats,
  reconnect,
  accept,
  leave,
}) {
  const dialog = document.createElement("dialog");
  dialog.id = "project-picker";
  dialog.classList.toggle("local-picker", Boolean(local));
  dialog.setAttribute("aria-labelledby", "picker-title");
  document.body.append(dialog);
  const trigger = document.activeElement;
  dialog.addEventListener(
    "close",
    () => {
      stopListing();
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
  const paths = new Map(machines.map((m) => [m.id, m.home ? m.home + "/src" : "/"]));
  let root = "/";
  let busy = false;
  let path = paths.get(host.id);
  let query = "";
  let limit = pageSize;
  const pending = [];
  let creating = "";
  let repositories = local ? null : github ?? sampleRepositories;
  let listing;
  let discoveryError = "";
  let destination;
  let manual = false;
  let repository = "";
  let cloneName = "";
  let suggested = true;

  function stopListing() {
    if (!listing) return;
    listing = undefined;
    local.cancelListing().catch(() => {});
  }

  async function discover() {
    discoveryError = "";
    repositories = null;
    limit = pageSize;
    find(".results").innerHTML = results();
    const request = (listing = local.repositories());
    try {
      const names = await request;
      if (request === listing) repositories = names;
    } catch (error) {
      if (request === listing) discoveryError = error.message || "Couldn’t reach GitHub.";
    } finally {
      if (request === listing) {
        listing = undefined;
        if (dialog.open && view === "clone") find(".results").innerHTML = results();
      }
    }
  }

  function projectAt(path) {
    return projects.find((p) => p.machineId === host.id && p.path === path);
  }

  function destinations() {
    if (local)
      return `<div class="fixed-host">${icon(host.icon, 17)}${host.name}
      ${["create", "destination"].includes(view) ? "<button data-change-root>Change location</button>" : ""}
    </div>`;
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
    ${importChats ? `<button class="option" data-import-chats aria-haspopup="dialog">
      ${icon("archive")}Import from Syl Code${icon("right", 16)}</button>` : ""}
    <div class="project-options">
      ${[...(required ? [] : [null]), ...choices]
        .map((p) => {
          const checked = selected === (p?.path ?? null) && host.id === machineId;
          const label = escape(p?.name ?? "No project");
          const duplicate =
            p &&
            choices.some((other) => p !== other && p.name.toLowerCase() === other.name.toLowerCase());
          return `<button class="option" data-value="${label}" data-project="${escape(p?.path ?? "")}" title="${escape(p?.path ?? label)}" aria-pressed="${checked}">
          ${icon(p ? "folder" : "chat")}<span class="project-name">${label}${duplicate || (local && p) ? `<small><bdi>${escape(parentPath(p.path))}</bdi></small>` : ""}</span>${checked ? icon("check", 17) : ""}
        </button>`;
        })
        .join("")}
    </div>`;
  }

  function crumbs() {
    const segments = [path];
    while (segments[0] !== root && segments[0] !== "/") segments.unshift(parentPath(segments[0]));
    return `<div class="trail">
      <button data-path="${escape(parentPath(path))}" aria-label="Up one folder" title="Up one folder" ${path === root ? "disabled" : ""}>${icon("arrow", 17)}</button>
      <div class="crumbs" role="group" aria-label="Folder path">
      ${segments.map((part) => `<button data-path="${escape(part)}" title="${escape(part)}" ${part === path ? 'aria-current="location"' : ""}>${part === root ? "" : icon("right", 13)}<span>${escape(folderLabel(part) ?? "/")}</span></button>`).join("")}
      </div>
      ${local ? "" : `<button data-path="${host.home}" aria-label="Home folder" title="Home folder">${icon("home", 18)}</button>`}
    </div>`;
  }

  function inNewFolder(target = path) {
    return pending.some((item) => item.machineId === host.id && item.path === target);
  }

  function updateCreateActions() {
    const useCurrent = !creating && inNewFolder();
    const blank = !creating.trim();
    find("[data-enter-folder]").disabled = blank;
    const confirm = find(".confirm");
    confirm.disabled = blank && !useCurrent;
    confirm.textContent = useCurrent && !local ? "Use this folder" : "Create project";
  }

  function browse() {
    const children = new Set();
    const items = local ? [...folders, ...pending] : [...folders, ...pending, ...projects];
    for (const item of items) {
      if (item.machineId === host.id && parentPath(item.path) === path) children.add(item.path);
    }
    const rows = [...children]
      .sort((a, b) => a.localeCompare(b))
      .map((child) => {
        const label = escape(folderLabel(child));
        return `<button class="option" data-folder="${label}" data-path="${escape(child)}">
        ${icon("folder")}<span>${label}</span>${local && inNewFolder(child) ? "<small>Planned</small>" : ""}${icon("right", 16)}</button>`;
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
    if (!repositories) {
      return discoveryError
        ? `<div class="repo-status"><span role="alert">${escape(discoveryError)}</span>
          <button data-refresh>Try again</button></div>`
        : '<div class="repo-status" role="status">Finding your GitHub repositories…</div>';
    }
    const term = query.trim().toLowerCase();
    const matches = term
      ? repositories.filter((repo) => repo.toLowerCase().includes(term))
      : repositories;
    const count = term ? `${matches.length} of ${repositories.length}` : repositories.length;
    return `<div class="result-count" role="status">${local || github ? "GitHub" : "Sample repositories"} · ${count}
      ${local ? "<button data-refresh>Refresh</button>" : ""}</div>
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

  function previewClone() {
    const name = folderName(cloneName);
    const value = destination && name ? (path === "/" ? "" : path) + "/" + name : "";
    find(".clone-path").textContent = value;
    find(".confirm").disabled = !destination || !cloneName.trim() || !repository.trim();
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
        ${icon("folderOpen")}${local && !destination ? "Choose a folder" : `<span>${escape(path)}</span><span>Change</span>`}
      </button>
      ${folderInput(cloneName)}
      ${local ? '<output class="clone-path" aria-label="Project path"></output>' : ""}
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
    <small>${local ? localNote() : "Demo · Folders and Git operations are simulated"}</small>`;
    if (host.online && view === "create") updateCreateActions();
    if (local && view === "checkout") previewClone();
    dialog.scrollTop = 0;
    const control =
      (focus && find(focus)) ||
      find("[data-reconnect], .option[aria-pressed=true]") ||
      find("input, .option, .confirm:not(:disabled)") ||
      find(".crumbs [aria-current]") ||
      find("[data-cancel]");
    control.focus();
    if (local && view === "clone" && !repositories && !listing) discover();
    if (view === "create" && control.name === "folder") {
      find(".create-actions").scrollIntoView({ block: "nearest" });
    }
  }

  function localNote() {
    if (view === "clone") return "Uses the GitHub CLI account on this computer.";
    if (view === "checkout") return "Cloning creates a new folder and opens it as a project.";
    if (view === "destination") return "Choose a parent folder for the new project.";
    if (view === "create") return "Create project writes only the selected path to disk.";
    return "Choose a recent project or open a folder on this computer.";
  }

  function showError(message) {
    const alert = find(':scope > [role="alert"]');
    alert.textContent = message;
    alert.scrollIntoView({ block: "nearest" });
  }

  async function withLocalAccess(work, { cloning = false, stay = !leave } = {}) {
    if (busy) return;
    busy = cloning ? "clone" : "folder";
    const focused = document.activeElement;
    const controls = dialog.querySelectorAll(
      busy === "clone" ? "input, button:enabled:not([data-cancel])" : "input, button:enabled",
    );
    for (const control of controls) control.disabled = true;
    dialog.setAttribute("aria-busy", "true");
    const note = find(":scope > small");
    find(':scope > [role="alert"]').textContent = "";
    note.textContent = busy === "clone" ? "Cloning repository…" : "Working…";
    if (busy === "clone") find("footer [data-cancel]").focus({ preventScroll: true });
    try {
      await work();
    } catch (error) {
      const message = error.message || "Could not access this folder.";
      if (stay) showError(message);
      else quit(message);
    } finally {
      busy = false;
      dialog.removeAttribute("aria-busy");
      note.textContent = localNote();
      for (const control of controls) control.disabled = false;
      if (dialog.open && dialog.contains(focused)) focused.focus({ preventScroll: true });
    }
  }

  function browseLocal(nextView, target) {
    const stay = !leave || nextView === "destination";
    return withLocalAccess(async () => {
      let location = root;
      let next = target;
      let children;
      if (next) {
        try {
          children = inNewFolder(next) ? [] : await local.list(location, next);
        } catch (error) {
          if (view !== "checkout" || nextView !== "destination") throw error;
          next = undefined;
        }
      }
      if (!next) {
        location = await local.choose();
        if (!location) {
          if (!stay) quit("");
          return;
        }
        next = location;
        children = await local.list(location, next);
        pending.length = 0;
      }
      root = location;
      view = nextView;
      path = next;
      folders = children.map((child) => ({ machineId: host.id, path: child, name: folderLabel(child) }));
      render();
    }, { stay });
  }

  // The computer's own folder window already asked which folder.
  function openLocal() {
    return withLocalAccess(async () => {
      const location = await local.choose();
      if (location) useGrant(location, await local.open(location, location));
      else if (leave) quit("");
    });
  }

  function useGrant(root, path) {
    const existing = projectAt(path);
    if (existing) existing.root = root;
    choose(existing ?? { machineId: host.id, path, name: folderLabel(path), root }, !existing);
  }

  function useLocalFolder(target, create = false) {
    const cloning = view === "checkout";
    return withLocalAccess(async () => {
      let selectedPath;
      if (cloning) {
        selectedPath = await local.clone(root, path, repository.trim(), folderLabel(target));
      } else if (create) {
        const names = [folderLabel(target)];
        let parent = parentPath(target);
        while (inNewFolder(parent)) {
          names.unshift(folderLabel(parent));
          parent = parentPath(parent);
        }
        selectedPath = await local.create(root, parent, names);
      } else {
        selectedPath = await local.open(root, target);
      }
      useGrant(root, selectedPath);
    }, { cloning, stay: !leave || cloning || create });
  }

  function quit(reason) {
    dialog.close();
    leave(reason);
  }

  function choose(project, added = false) {
    dialog.close("selected");
    accept(host.id, project, added, local ? [] : pending.filter((item) => item.machineId === host.id));
  }

  function submit(name, enter = false) {
    if (busy) return;
    if (view === "destination") {
      if (local) destination = { root, path };
      paths.set(host.id, path);
      view = "checkout";
      return render(".parent");
    }
    if (local && view === "checkout" && !destination) return showError("Choose a destination.");
    const opening = view === "open" || (view === "create" && !enter && !name && inNewFolder());
    if (local && opening) return useLocalFolder(path, view === "create");
    const existing = opening && projectAt(path);
    if (existing) return choose(existing);
    const result = planProject({
      machines,
      projects,
      folders: local ? [...folders, ...pending, { machineId: host.id, path }] : [...folders, ...pending],
      name: opening ? folderLabel(path) : name,
      parent: opening ? parentPath(path) : path,
      action: opening ? "open" : view === "checkout" ? "clone" : "create",
      repository,
      selection: { machineId: host.id, source: "user" },
    });
    if (!result.ok) return showError(result.error);
    if (local && !enter) return useLocalFolder(result.project.path, view === "create");
    if (!enter) return choose(result.project, true);
    pending.push(result.project);
    creating = "";
    path = result.project.path;
    paths.set(host.id, path);
    render('[name="folder"]');
  }

  function cancelClone() {
    if (busy !== "clone") return;
    busy = "stopping";
    find(":scope > small").textContent = "Cancelling clone…";
    local.cancelClone().catch((error) => showError(error.message));
  }

  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
    cancelClone();
  });
  dialog.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (busy) {
      if (button?.hasAttribute("data-cancel")) cancelClone();
      return;
    }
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
    if (importChats && "importChats" in data) {
      dialog.close();
      return importChats();
    }
    if (local && "refresh" in data) return discover();
    if (local && "changeRoot" in data) return browseLocal(view);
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
      if (local && data.view === "open") return openLocal();
      if (local && data.view === "create") return browseLocal(data.view);
      if (local && data.view === "destination") return browseLocal("destination", destination?.path);
      const previous = view;
      if (previous === "clone") stopListing();
      view = data.view;
      if (previous === "destination") {
        if (local) root = destination?.root ?? "/";
        path = destination?.path ?? paths.get(host.id);
      }
      render(
        view === "list" ? `[data-view="${previous}"]` : previous === "destination" ? ".parent" : null,
      );
    } else if ("project" in data) {
      const project = projectAt(data.project);
      if (local && project) {
        return withLocalAccess(async () => {
          await local.verify(project.root, project.path);
          choose(project);
        });
      }
      choose(project ?? null);
    } else if ("enterFolder" in data) {
      submit(creating, true);
    } else if (data.path) {
      if (local) return browseLocal(view, data.path);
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
      stopListing();
      manual = fromUrl;
      if (destination) ({ root, path } = destination);
      view = "checkout";
      render(manual ? "[name=repository]" : local && !destination ? ".parent" : ".confirm");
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
    find(':scope > [role="alert"]').textContent = "";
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
    if (local && view === "checkout") previewClone();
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
