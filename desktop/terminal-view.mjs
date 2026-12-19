import { Terminal } from "../node_modules/@xterm/xterm/lib/xterm.mjs";
import { FitAddon } from "../node_modules/@xterm/addon-fit/lib/addon-fit.mjs";
import { icon } from "../prototype/icons.mjs";

function enableResizing(panel) {
  const grip = panel.querySelector(".terminal-grip");
  function resize(height) {
    const maximum = Math.floor(window.innerHeight * 0.64);
    const value = Math.max(120, Math.min(height, maximum));
    panel.style.height = value + "px";
    grip.setAttribute("aria-valuenow", String(value));
    grip.setAttribute("aria-valuemax", String(maximum));
  }
  grip.onpointerdown = (event) => {
    if (event.button === 0) grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = (event) => {
    if (grip.hasPointerCapture(event.pointerId)) resize(window.innerHeight - event.clientY);
  };
  grip.onkeydown = (event) => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    resize(panel.offsetHeight + (event.key === "ArrowUp" ? 24 : -24));
  };
  resize(Math.round(window.innerHeight * 0.34));
}

export function createDrawer(panel, api) {
  panel.innerHTML = `<div class="terminal-grip" tabindex="0" role="separator" aria-label="Resize terminal"
      aria-orientation="horizontal" aria-valuemin="120"></div>
    <div class="terminal-bar">
      ${icon("terminal", 17)}
      <span class="terminal-host"></span>
      <span class="terminal-project clip"></span>
      <span class="terminal-state" role="status"></span>
      <button class="shell-action"></button>
      <button class="square" data-action="terminal" title="Hide terminal" aria-label="Hide terminal">
        ${icon("close", 16)}
      </button>
    </div>
    <div class="terminal-note" role="alert"></div>`;
  enableResizing(panel);
  const sessions = new Map();
  const find = (selector) => panel.querySelector(selector);
  const action = find(".shell-action");
  const state = find(".terminal-state");
  const note = find(".terminal-note");
  let active;
  let activation = 0;

  function render(entry) {
    if (entry !== active) return;
    const ended = entry.state === "Exited";
    const canEnd = entry.state === "Running";
    state.textContent = ended && Number.isInteger(entry.code) ? "Exit " + entry.code :
      canEnd ? "" : entry.state;
    action.textContent = ended ? "Restart" : entry.confirm ? "Confirm end" : "End shell";
    action.disabled = !ended && !canEnd;
    note.textContent = entry.confirm ? "Ending the shell stops its running command." : entry.error;
  }

  function disconnected(entry, message) {
    if (entry.state === "Exited") return;
    entry.error = message || "Terminal disconnected. Open the project again.";
    entry.term.options.disableStdin = true;
    render(entry);
  }

  async function deliver(entry, request) {
    try {
      const result = await request;
      if (result.error) disconnected(entry, result.error);
    } catch {
      disconnected(entry);
    }
  }

  function fit(entry) {
    if (entry === active && !panel.hidden && entry.surface.clientHeight) entry.fit.fit();
  }
  const observer = new ResizeObserver(() => { if (active) fit(active); });
  observer.observe(panel);

  function remove(entry) {
    sessions.delete(entry.project.path);
    observer.unobserve(entry.surface);
    entry.term.dispose();
    entry.surface.remove();
  }

  function create(host, project) {
    if (sessions.size >= 8) {
      const expired = [...sessions.values()].find((item) => item.state === "Exited");
      if (expired) remove(expired);
    }
    const surface = document.createElement("div");
    surface.className = "shell-display";
    panel.append(surface);
    observer.observe(surface);
    const term = new Terminal({
      cursorBlink: false, cursorStyle: "bar", scrollback: 4000, fontSize: 13,
      fontFamily: "Menlo, 'DejaVu Sans Mono', monospace", lineHeight: 1.2,
      disableStdin: true, linkHandler: { activate() {} },
      theme: {
        background: "#15151a", foreground: "#e0deeb", cursor: "#c5b7ff",
        selectionBackground: "#4c415e", green: "#92dbbc", cyan: "#95d6e4", blue: "#acbaff",
      },
    });
    const entry = {
      id: crypto.randomUUID(), state: "Starting", term, fit: new FitAddon(), surface,
      host, project, error: "",
    };
    term.loadAddon(entry.fit);
    term.open(surface);
    term.onData((text) => {
      if (entry !== active || entry.state !== "Running" || entry.error) return;
      if (text.length > 65536) {
        note.textContent = "Paste up to 65,536 characters at once.";
        return;
      }
      deliver(entry, api.write(entry.id, text));
    });
    term.onResize(({ cols, rows }) => {
      if (entry.state === "Running") deliver(entry, api.resize(entry.id, cols, rows));
    });
    sessions.set(project.path, entry);
    return entry;
  }

  api.onEvent(({ id, text, exited, code, error }) => {
    const entry = [...sessions.values()].find((item) => item.id === id);
    if (!entry) return;
    if (exited) {
      entry.term.options.disableStdin = true;
      Object.assign(entry, { state: "Exited", code, error: error || "", confirm: false });
      render(entry);
    } else if (text !== undefined) {
      entry.term.write(text, () => api.read(id).catch(() => {}));
    }
  });

  function hide() {
    activation++;
    if (active) {
      active.surface.hidden = true;
      active.confirm = false;
      active = undefined;
    }
  }

  async function start(entry) {
    const { id, host, project } = entry;
    const { cols, rows } = entry.term;
    try {
      const { error } = await api.start({
        id, machineId: host.id, project: { root: project.root, path: project.path }, cols, rows,
      });
      if (entry.state === "Exited") return;
      if (error) throw new Error(error);
      entry.state = "Running";
      if (cols !== entry.term.cols || rows !== entry.term.rows) {
        await deliver(entry, api.resize(id, entry.term.cols, entry.term.rows));
      }
    } catch (error) {
      entry.state = "Exited";
      entry.error = error.message;
    }
    render(entry);
  }

  async function show(host, project) {
    if (active?.project.path === project.path) return;
    hide();
    const current = activation;
    find(".terminal-host").textContent = host.name;
    const label = find(".terminal-project");
    label.textContent = project.name;
    label.title = project.path;
    const origin = document.activeElement;
    const existing = sessions.get(project.path);
    const entry = existing ?? create(host, project);
    active = entry;
    entry.project = project;
    entry.surface.hidden = false;
    entry.term.options.disableStdin = true;
    render(entry);
    fit(entry);
    // Reopening while the shell is still starting must also recheck the folder.
    entry.startup ??= start(entry);
    await entry.startup;
    if (activation !== current || entry.state !== "Running") return;
    if (existing) {
      try {
        const { error } = await api.attach(entry.id, { root: project.root, path: project.path });
        if (activation !== current || entry.state !== "Running") return;
        if (error) throw new Error(error);
        entry.error = "";
      } catch (error) {
        if (activation === current) disconnected(entry, error.message);
        return;
      }
    }
    if (!entry.error) {
      entry.term.options.disableStdin = false;
      const focused = document.activeElement;
      if (focused === origin || focused === document.body) entry.term.focus();
    }
    render(entry);
  }

  action.onclick = () => {
    const entry = active;
    if (entry.state === "Exited") {
      remove(entry);
      active = undefined;
      show(entry.host, entry.project);
    } else if (!entry.confirm) {
      entry.confirm = true;
      render(entry);
    } else {
      entry.state = "Ending";
      entry.confirm = false;
      render(entry);
      deliver(entry, api.end(entry.id));
    }
  };
  action.onblur = () => {
    if (active?.confirm) {
      active.confirm = false;
      render(active);
    }
  };
  return { show, hide };
}
