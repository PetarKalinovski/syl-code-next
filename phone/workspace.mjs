import { forgetRemoved, matchesChat, terms } from "../src/saved-search.mjs";
import { clearFiles, fileTray, readFiles, uploadProgress } from "../prototype/attachments.mjs";
import { UploadFailed } from "../src/attachments.mjs";
import { openStream } from "../src/live-stream.mjs";
import { fileReference, previewUnavailable, projectText } from "../src/file-links.mjs";
import { sameDestination } from "../src/remote-catalog.mjs";
import { escape, icon } from "../prototype/icons.mjs";
import { LiveAccessDenied, phonePairing } from "../src/phone-pairing.mjs";
import { LaunchUnconfirmed, remoteHost } from "../src/remote-host.mjs";

export function phoneWorkspace(screen, source, drafts, read) {
  // A denied gateway pairing revokes the saved list. A host denial ends only its own live session.
  const request = (url, options) => url.startsWith(location.origin + "/syl-phone/api/")
    ? source.gateway(url.slice(location.origin.length), options) : fetch(url, options);
  const pairing = phonePairing(location.origin, request, "Syl Code Next");
  const find = (selector) => screen.querySelector(selector);
  let machines, operation, connection, filter, creating, busy;

  // A saved record must still be on the gateway. A live row can be newer than
  // that index, so it is checked on the selected host instead.
  async function connect(machine, savedId, signal, onClose) {
    const target = savedId === undefined
      ? await source.machine(machine.id, signal)
      : await source.target(machine.id, savedId, signal);
    if (!target.connected) throw new Error(machine.label + " is offline. Reconnect it to reply.");
    const session = await pairing.connect(target, signal);
    signal.throwIfAborted();
    session.checkAccess(signal);
    session.revoked.addEventListener("abort", () => onClose(session.revoked.reason), { signal, once: true });
    const link = { session, machine, signal };
    link.host = await remoteHost(session, {
      signal, onClose, onCatalog: () => link.changed?.(),
    });
    signal.throwIfAborted();
    return link;
  }

  async function file(link, destination, input, signal) {
    const { host, machine, session } = link;
    const root = destination.worktreePath ?? destination.workspaceRoot;
    const parsed = fileReference(input.path + ":" + input.line, root);
    if (!parsed || parsed.path !== input.path || parsed.line !== input.line ||
        destination.projectId === host.catalog.scratchId || signal.aborted ||
        !sameDestination(destination, host.route(destination.id))) return;
    if (!host.filePreviewMethod) return previewUnavailable;
    const label = machine.label + " · " + root;
    if (!confirm("Allow file read access to preview this file?\n\n" + label + "\n" + parsed.path))
      return { error: "Project preview canceled." };
    const controller = new AbortController();
    const reading = AbortSignal.any([controller.signal, signal, link.signal]);
    try {
      if (!await host.checkPreview(destination)) return;
      const target = await source.machine(machine.id, reading);
      const grant = phonePairing(location.origin, request, "Syl Code Next", session.checkAccess,
        { filesFor: session.environmentId });
      const access = await grant.connect(target, reading);
      const call = await openStream(access, {
        signal: reading, onClose() { controller.abort(); },
      });
      if (!await host.checkPreview(destination)) return;
      const method = host.filePreviewMethod;
      if (!method || !sameDestination(destination, host.route(destination.id))) return;
      access.checkAccess(reading);
      const result = await call(method, { cwd: root, relativePath: parsed.path });
      access.checkAccess(reading);
      if (!sameDestination(destination, host.route(destination.id))) return;
      return projectText(result, parsed.path, label);
    } finally {
      controller.abort();
    }
  }

  function stop(reason) {
    const previous = connection;
    screen.replaceChildren();
    operation?.abort();
    connection = operation = null;
    busy = creating = false;
    previous?.recentText.clear();
    previous?.lost?.(reason);
  }

  function frame(title, back = () => history.back()) {
    screen.innerHTML = `<header><div class="top">
      <button class="return" aria-label="Go back">${icon("back", 22)}</button>
      <h1>${escape(title)}</h1></div></header>
      <div class="work-body"></div><div class="work-status" role="status" hidden></div>`;
    find(".return").onclick = back;
    find(".return").focus({ preventScroll: true });
    return find(".work-body");
  }

  function notice(text) {
    const status = find(".work-status");
    status.hidden = !text;
    status.textContent = text;
  }

  function recovery() {
    const body = frame("Phone drafts");
    body.innerHTML = `<div class="padded">
      <h2>${drafts.enabled ? "Recovery is on" : "Keep drafts after reload?"}</h2>
      <p>On a private phone you can save unsent text, its destination and retry IDs in this browser. These are unencrypted and accessible to this site. Avoid secrets on shared devices.</p>
      <p>Files, pairing keys and messages you receive stay out of recovery. Reattach files after reload. Reconnecting never sends a draft.</p>
      <p>${drafts.size} draft${drafts.size === 1 ? "" : "s"} in this tab</p>
      <div id="recovered"></div>
      ${drafts.enabled ? "" : '<button class="primary" id="enable-drafts">Enable recovery</button>'}
      ${drafts.size || drafts.enabled ? '<button id="erase-drafts">Delete drafts and turn off</button>' : ""}
    </div>`;
    for (const { machine, chat, text, unconfirmed } of drafts.entries()) {
      const label = machines.find((m) => m.id === machine)?.label ?? machine;
      const item = document.createElement("details");
      const title = machines.find((m) => m.id === machine)?.chats.find((c) => c.id === chat)?.title;
      item.innerHTML = `<summary>${escape(label)} · ${escape(title || chat || "New chat")}</summary>
        ${unconfirmed ? "<small>Check delivery before deleting the retry ID.</small>" : ""}
        <pre>${escape(text)}</pre><button>Delete draft</button>`;
      const remove = item.querySelector("button");
      remove.onclick = () => {
        remove.textContent = "Confirm deletion";
        remove.onclick = () => { if (drafts.remove(machine, chat)) recovery(); };
      };
      find("#recovered").append(item);
    }
    const enable = find("#enable-drafts");
    if (enable) enable.onclick = () => { if (drafts.enable()) recovery(); };
    const erase = find("#erase-drafts");
    if (erase) erase.onclick = () => {
      erase.textContent = "Confirm deletion of all phone drafts";
      erase.onclick = () => { if (drafts.erase()) recovery(); };
    };
  }

  function choose(fresh, message = "", reason) {
    stop(reason);
    const body = frame(fresh ? "New chat" : "Live chats");
    body.innerHTML = '<div class="padded"><h2>Choose a computer</h2><p>' +
      (fresh ? "Choose the computer where the new chat will run." :
        "Connect to see recent chats, pending requests and closed chats.") + '</p></div>';
    for (const machine of machines) {
      const choice = document.createElement("button");
      choice.className = "chat host";
      choice.setAttribute("aria-label", (fresh ? "New chat on " : "Connect to ") + machine.label);
      choice.innerHTML = `<span class="device ${machine.icon}">${icon(machine.icon, 20)}</span>
        <span class="text"><strong>${escape(machine.label)}</strong>
        <small><bdi>${escape(machine.id)}</bdi> · ${machine.connected ? "Check live access" : "Offline"}</small></span>
        ${icon("right", 17)}`;
      choice.onclick = () => start(machine, fresh);
      body.append(choice);
    }
    if (!machines.length) notice("Refresh saved chats to find your computers.");
    else notice(message);
  }

  async function start(machine, fresh) {
    stop();
    const task = operation = new AbortController();
    const timer = setTimeout(() => task.abort(), 90000);
    const lost = (error) => {
      if (operation !== task) return;
      if (error instanceof LiveAccessDenied) choose(false, error.message, error);
      else choose(false, "Lost connection to " + machine.label + ". Reconnect to check your chat.");
    };
    frame(machine.label, () => choose(fresh)).innerHTML =
      '<div class="empty" role="status">Connecting to ' + escape(machine.label) + '…</div>';
    try {
      const link = await connect(machine, undefined, task.signal, lost);
      if (operation !== task) return;
      link.recentText = new Map();
      link.query = "";
      connection = link;
      filter = "recent";
      link.changed = () => {
        if (link !== connection) return;
        forgetRemoved(link.recentText, link.host.catalog);
        if (link.updateReader) link.updateReader();
        else if (!creating) rows();
      };
      if (fresh) compose();
      else list();
    } catch (error) {
      if (operation === task) choose(fresh, task.signal.aborted ? "Connection timed out." : error.message);
    } finally {
      clearTimeout(timer);
    }
  }

  function project(chat) {
    return connection.host.catalog.projects.find((p) => p.id === chat.projectId)?.title ?? "No project";
  }

  function open(id) {
    if (screen.hidden || !connection || connection.signal.aborted || creating) return;
    const { host, machine } = connection;
    const chat = host.catalog.chats.find((row) => row.id === id);
    if (!chat) return notice("Reconnect to check this chat on " + machine.label + ".");
    read(machine, { ...chat, project: project(chat) }, connection);
  }

  function list() {
    creating = false;
    const { machine } = connection;
    const body = frame(machine.label + " · Live", () => choose(false));
    find(".top").insertAdjacentHTML("beforeend", '<button class="end" aria-label="Disconnect from computer">' + icon("power") + '</button>');
    find(".end").onclick = () => choose(false, "Disconnected from " + machine.label + ".");
    body.innerHTML = `<div class="search">${icon("search", 19)}
      <input type="search" aria-label="Search live chats" placeholder="Title, project or recent text"
        enterkeyhint="search" autocomplete="off" spellcheck="false">
      <button aria-label="Clear live search" hidden>${icon("close", 17)}</button>
      </div><small id="live-coverage" role="status" hidden></small>
      <div class="tabs" aria-label="Live chats">
      <button data-tab="recent">Recent chats</button><button data-tab="needs">Needs you</button>
      <button data-tab="closed">Closed</button></div><div id="live-rows"></div>`;
    const input = find(".search input");
    input.value = connection.query;
    input.oninput = () => {
      connection.query = input.value;
      rows();
    };
    find(".search button").onclick = () => {
      input.value = "";
      input.oninput();
      input.focus();
    };
    for (const button of find(".tabs").children) button.onclick = () => {
      filter = button.dataset.tab;
      rows();
    };
    const draft = drafts.get(machine.id, null);
    screen.insertAdjacentHTML("beforeend", `<footer><button class="primary" id="new-live">${icon("write")}
      New chat on ${escape(machine.label)}${draft ? " · Draft" : ""}</button></footer>`);
    find("#new-live").onclick = compose;
    rows();
  }

  function rows() {
    const { machine, host, query, recentText } = connection;
    const words = terms(query);
    const chats = words.length ? host.catalog.chats.filter((chat) =>
      matchesChat(words, [machine.id, machine.label, machine.fullLabel, chat.title, project(chat)], recentText.get(chat.id)))
      : host.catalog.chats;
    find(".search button").hidden = !query;
    const coverage = find("#live-coverage");
    coverage.hidden = !words.length;
    coverage.textContent = recentText.size
      ? "Titles and projects, plus recent text from " + recentText.size +
        (recentText.size === 1 ? " chat" : " chats") + " opened here."
      : "Titles and projects only. Open a chat to include recent text.";
    const pending = chats.filter((chat) => chat.pending);
    find('[data-tab="needs"]').textContent = "Needs you" + (pending.length ? " · " + pending.length : "");
    for (const button of find(".tabs").children)
      button.setAttribute("aria-pressed", String(button.dataset.tab === filter));
    const visible = filter === "needs" ? pending : chats.filter((chat) => chat.closed === (filter === "closed"));
    const container = find("#live-rows");
    container.replaceChildren();
    if (!visible.length) {
      const empty = { needs: "No requests waiting.", closed: "No closed chats.", recent: "No active chats yet." };
      container.innerHTML = '<div class="empty">' +
        (words.length ? "No matching chats in this tab." : empty[filter]) + '</div>';
    }
    for (const chat of visible) {
      const action = chat.closed ? "Reopen" : "Close";
      const row = document.createElement("div");
      row.className = "live-row";
      const status = chat.pending ? "Needs you" : chat.closed ? "Closed" : chat.readOnly ? "Read only" : "";
      row.innerHTML = `<button class="chat${drafts.get(machine.id, chat.id) ? " draft" : ""}">
        <span class="text"><strong dir="auto">${escape(chat.title)}</strong>
        <small><bdi>${escape(project(chat))}</bdi>${status ? " · " + status : ""}</small></span></button>
        <button class="toggle" aria-label="${action} ${escape(chat.title)} on ${escape(machine.label)}">
        ${icon(chat.closed ? "reopen" : "archive", 19)}</button>`;
      row.firstChild.onclick = () => open(chat.id);
      const toggle = row.lastChild;
      toggle.disabled = busy;
      toggle.onclick = async () => {
        const link = connection;
        if (busy || link.host !== host) return;
        busy = true;
        notice("");
        rows();
        try {
          await host.setClosed(chat.id, !chat.closed);
          if (link === connection && !creating)
            notice(chat.closed ? "Reopened in Recent chats." : "Moved to Closed. Your chat history stays here.");
        } catch {
          if (link === connection && !creating)
            notice("Couldn’t confirm the change. Check for running work and reconnect.");
        } finally {
          if (link === connection) {
            busy = false;
            if (!creating) rows();
          }
        }
      };
      container.append(row);
    }
  }

  function compose() {
    const link = connection;
    const { machine, host, session } = link;
    const { catalog } = host;
    const draft = drafts.get(machine.id, null) ?? {
      text: "", environment: session.environmentId,
      destination: { projectId: null, scratchId: catalog.scratchId, scratchRoot: catalog.scratchRoot },
    };
    if (draft.environment !== session.environmentId || !draft.destination) {
      list();
      notice("This computer changed. Return to the original host to recover its new chat draft.");
      return;
    }
    creating = true;
    const body = frame("New chat · " + machine.label, list);
    body.innerHTML = `<div class="padded">
      <p>Ask first · Created when you send</p>
      <label>Project<select id="new-project"></select></label>
      <p id="new-path"></p>
      <label>Model<select id="new-model"></select></label>
      <button id="edit-new" hidden>Edit as a new attempt</button>
    </div>`;
    screen.insertAdjacentHTML("beforeend", `<footer><div class="new-compose">
      <textarea rows="2" placeholder="Message ${escape(machine.label)}" aria-label="First message on ${escape(machine.label)}"></textarea>
      <button class="primary" id="launch" aria-label="Send to ${escape(machine.label)}">${icon("arrow", 21)}</button>
    </div></footer>`);
    const project = find("#new-project"), model = find("#new-model"), field = find("textarea");
    const send = find("#launch"), edit = find("#edit-new"), back = find(".return");
    const target = draft.destination;
    let sending = false;
    const save = () => drafts.save(machine.id, null, draft);
    const active = () => link === connection && !link.signal.aborted && creating &&
      !screen.hidden && send.isConnected;
    const tray = fileTray({
      box: find(".new-compose"), phone: true, changed() { save(); controls(); }, retry: () => send.click(),
      state() {
        return {
          draft, allow: link === connection && project.selectedIndex >= 0 && model.selectedIndex > 0,
          locked: Boolean(sending || draft.attempt), busy: sending,
          target: JSON.stringify([machine.id, draft.environment, target.projectId, target.workspaceRoot,
            target.scratchRoot, target.instanceId, target.model]),
          label: [machine.label, "New chat", target.workspaceRoot ?? "No project", target.instanceId, target.model],
        };
      },
    });
    const projects = [{ id: null, title: "No project", workspaceRoot: undefined }, ...catalog.projects];
    for (const p of projects) project.add(new Option(p.title + (p.workspaceRoot ? " · " + p.workspaceRoot : "")));
    project.selectedIndex = projects.findIndex((p) => p.id === target.projectId &&
      (p.id !== null ? p.workspaceRoot === target.workspaceRoot :
        target.scratchRoot === catalog.scratchRoot &&
        (target.scratchId ? target.scratchId === catalog.scratchId : !draft.attempt)));
    function controls() {
      const locked = Boolean(draft.attempt);
      field.readOnly = sending || locked;
      model.disabled = project.disabled = sending || locked || Boolean(draft.files);
      edit.hidden = !locked || sending;
      back.disabled = sending;
      send.disabled = tray.render() || sending || !draft.text.trim() || project.selectedIndex < 0 ||
        (target.projectId === null && !target.scratchRoot) || model.selectedIndex <= 0;
      const action = locked ? "Retry on " : "Send to ";
      send.setAttribute("aria-label", action + machine.label);
      send.innerHTML = icon(locked ? "refresh" : "arrow", 21);
    }
    function models() {
      const rows = catalog.models.filter((m) => !m.disabledProjects.includes(target.projectId ?? catalog.scratchId));
      const placeholder = new Option("Choose a model");
      placeholder.disabled = true;
      model.replaceChildren(placeholder, ...rows.map((m) => new Option(m.label)));
      model.selectedIndex = 1 + rows.findIndex((m) => m.instanceId === target.instanceId && m.model === target.model);
      model.onchange = () => {
        const { instanceId, model: slug } = rows[model.selectedIndex - 1];
        Object.assign(target, { instanceId, model: slug });
        notice("");
        save();
        controls();
      };
      find("#new-path").textContent = target.workspaceRoot ?? "A separate workspace on " + machine.label;
      notice(project.selectedIndex < 0 ? "This project changed. Choose a project again." :
        draft.attempt ? "Delivery unconfirmed. Check Recent chats before retrying." :
        target.projectId === null && !catalog.scratchRoot ? "Choose a project on this computer." :
        !rows.length ? "No available Codex or Claude Code models for this project." :
        "");
      controls();
    }
    project.onchange = () => {
      const { id, workspaceRoot } = projects[project.selectedIndex];
      Object.assign(target, { projectId: id, workspaceRoot, scratchId: catalog.scratchId, scratchRoot: catalog.scratchRoot });
      models();
      save();
    };
    field.value = draft.text;
    field.oninput = () => { draft.text = field.value; save(); controls(); };
    edit.onclick = () => {
      draft.attempt = null;
      save();
      models();
      notice("Sending again will start a separate chat.");
    };
    send.onclick = async () => {
      if (!active() || send.disabled || sending) return;
      if (new TextEncoder().encode(draft.text).length > 128 * 1024)
        return notice("Shorten your message to 128 KiB or less.");
      sending = true;
      delete draft.fileError;
      const retry = draft.attempt;
      const attempt = retry ?? { threadId: crypto.randomUUID(), commandId: crypto.randomUUID(), messageId: crypto.randomUUID() };
      let storageFailed = false;
      notice("Starting on " + machine.label + "…");
      controls();
      try {
        const files = draft.files && await readFiles(draft, { current: active, update: controls });
        if (!active()) return;
        if (tray.render()) throw new Error("Check the file destination.");
        const id = await host.launch({ ...target, ...attempt, text: draft.text, files }, {
          current: () => active() && !tray.render(),
          progress(done, total) {
            if (active()) { uploadProgress(draft, done, total); controls(); }
          },
          beforeDispatch(projectId) {
            if (!active() || drafts.get(machine.id, null) !== draft) throw new Error();
            // A dropped socket can retire this screen before the launch promise settles.
            if (target.projectId === null) target.scratchId = projectId;
            draft.attempt = attempt;
            if (!save()) {
              storageFailed = true;
              throw new Error();
            }
          },
        });
        if (!active()) return;
        clearFiles(draft);
        draft.text = "";
        drafts.save(machine.id, null, draft);
        filter = "recent";
        link.query = "";
        list();
        if (host.catalog.chats.some((c) => c.id === id)) open(id);
        else notice("Sent. Reconnect to see the new chat.");
      } catch (error) {
        if (!active()) return;
        sending = false;
        if (error instanceof LaunchUnconfirmed) target.scratchId ??= error.scratchId;
        else if (!retry) draft.attempt = null;
        if (error instanceof UploadFailed) draft.fileError = error.message;
        save();
        controls();
        notice(storageFailed ? "Couldn’t save retry details. Check Drafts before sending." :
          draft.attempt ? "Delivery unconfirmed. Check Recent chats before retrying." :
          "Check this computer’s connection, project and model before sending.");
      }
    };
    models();
  }

  window.addEventListener("pagehide", () => {
    if (operation) choose(false, "Reconnect to check the latest chats.");
  });
  return {
    connect, stop, file, disconnect: () => choose(false, "Disconnected."),
    canResume: (link) => link === connection && !link.signal.aborted && !creating && !screen.hidden,
    show(catalog, goal) {
      machines = catalog.machines;
      screen.hidden = false;
      if (goal === "drafts") recovery();
      else choose(goal === "new");
    },
    resume() {
      screen.hidden = false;
      if (connection) list();
    },
  };
}
