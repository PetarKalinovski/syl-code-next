import { escape, icon } from "./icons.mjs";

const control = (name, label, symbol) =>
  `<button class="square" data-files="${name}" title="${label}" aria-label="${label}">${icon(symbol, 17)}</button>`;
const sizeLabel = (size) => size < 1024 ? size + " B" :
  size < 1024 ** 2 ? Math.ceil(size / 1024) + " KB" : (size / 1024 ** 2).toFixed(1) + " MB";

export function projectFiles(project, folders, closed) {
  const app = document.querySelector("#app");
  const panel = document.createElement("section");
  panel.id = "project-files";
  panel.setAttribute("aria-label", "Project files");
  panel.innerHTML = `<div class="files-bar">${icon("folderOpen", 18)}<strong>Files</strong>
    ${control("refresh", "Refresh files", "refresh")}${control("close", "Close files", "close")}</div>
    <div class="files-path"></div><div class="files-body"></div>`;
  const path = panel.querySelector(".files-path");
  const body = panel.querySelector(".files-body");
  const small = matchMedia("(max-width: 1030px)");
  const dialog = document.createElement("dialog");
  dialog.id = "files-overlay";
  dialog.setAttribute("aria-label", "Files");
  let parts = [];
  let directory = true;
  let request = 0;
  let disposed = false;

  function mount() {
    if (small.matches) {
      dialog.append(panel);
      document.body.append(dialog);
      dialog.showModal();
    } else {
      dialog.close();
      dialog.remove();
      app.append(panel);
    }
    panel.querySelector('[data-files="close"]').focus();
  }

  function close(restoreFocus = true) {
    if (disposed) return;
    disposed = true;
    small.removeEventListener("change", mount);
    dialog.close();
    dialog.remove();
    panel.remove();
    closed(restoreFocus);
  }

  function message(text) {
    const node = document.createElement("p");
    node.setAttribute("role", "status");
    node.textContent = text;
    body.replaceChildren(node);
  }

  function listing({ entries, partial }) {
    body.innerHTML = `<label>${icon("search", 15)}<input type="search" placeholder="Filter this folder" aria-label="Filter this folder"></label>
      <div class="files-list"></div><small role="status"></small>`;
    const list = body.querySelector(".files-list");
    const count = body.querySelector("small");
    const input = body.querySelector("input");
    function filter(offset = 0) {
      const query = input.value.toLowerCase();
      const matches = entries.filter((item) => item.name.toLowerCase().includes(query));
      const shown = matches.slice(offset, offset + 200);
      count.textContent = (matches.length > shown.length ? (offset + 1) + "–" + (offset + shown.length) + " of " : "") +
        matches.length + (matches.length === 1 ? " item" : " items") + (partial ? " · Folder partially listed" : "");
      list.innerHTML = shown.map((item, index) =>
        `<button data-item="${index}" title="${escape(item.name)}">
          ${icon(item.directory ? "folder" : "file", 16)}<span class="clip">${escape(item.name)}</span>
          ${item.directory ? icon("right", 14) : `<small>${sizeLabel(item.size)}</small>`}</button>`).join("") ||
        `<p>${query ? "No matches in this folder." : "No files to show here."}</p>`;
      list.scrollTop = 0;
      if (offset) list.insertAdjacentHTML("afterbegin", '<button data-page="-200">Previous 200</button>');
      if (offset + shown.length < matches.length)
        list.insertAdjacentHTML("beforeend", '<button data-page="200">More files</button>');
      list.onclick = (event) => {
        const page = event.target.closest("[data-page]");
        if (page) {
          filter(offset + Number(page.dataset.page));
          list.querySelector("[data-item]").focus();
          return;
        }
        const item = shown[event.target.closest("[data-item]")?.dataset.item];
        if (item) load([...parts, item.name], item.directory);
      };
    }
    input.oninput = () => filter();
    filter();
  }

  function preview({ image, contents }) {
    body.replaceChildren();
    if (image) {
      const photo = document.createElement("img");
      photo.alt = parts.at(-1);
      photo.onerror = () => {
        if (photo.isConnected) message("Couldn’t decode this image.");
      };
      photo.src = image;
      body.append(photo);
    } else if (!contents) message("This file is empty.");
    else {
      const code = document.createElement("pre");
      code.tabIndex = 0;
      code.setAttribute("aria-label", "File preview");
      const lines = document.createElement("span");
      lines.setAttribute("aria-hidden", "true");
      lines.textContent = Array.from({ length: contents.split(/\r\n?|\n/).length }, (_, i) => i + 1).join("\n");
      const text = document.createElement("code");
      text.textContent = contents.replace(/\r\n?/g, "\n");
      code.append(lines, text);
      body.append(code);
    }
  }

  async function load(next, isDirectory) {
    const id = ++request;
    parts = next;
    directory = isDirectory;
    const labels = [project.name, ...parts];
    path.innerHTML = (parts.length ? control("up", "Parent folder", "back") : "") +
      `<div>${labels.map((label, i) => i < parts.length
        ? `<button data-depth="${i}">${escape(label)}</button>${icon("right", 12)}`
        : `<b>${escape(label)}</b>`).join("")}</div>`;
    const crumbs = path.querySelector("div");
    crumbs.scrollLeft = crumbs.scrollWidth;
    if (body.contains(document.activeElement)) (path.querySelector("button") || panel.querySelector("button")).focus();
    message("Loading…");
    try {
      const value = await folders.browse(project.root, project.path, parts.join("/"), directory);
      if (disposed || id !== request) return;
      if (directory) listing(value);
      else preview(value);
    } catch (error) {
      if (!disposed && id === request) message(error.message || "Couldn’t load these files.");
    }
  }

  panel.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.depth) load(parts.slice(0, Number(button.dataset.depth)), true);
    if (button.dataset.files === "up") load(parts.slice(0, -1), true);
    if (button.dataset.files === "refresh") load(parts, directory);
    if (button.dataset.files === "close") close();
  });
  dialog.oncancel = (event) => { event.preventDefault(); close(); };
  dialog.onclick = (event) => { if (event.target === dialog) close(); };
  small.addEventListener("change", mount);
  mount();
  load([], true);
  return { close };
}
