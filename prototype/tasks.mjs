import { hasAgentHistory, settingsFor } from "../src/agent-options.mjs";
import { finished, isTaskParent, stages } from "../src/task-data.mjs";
import { escape, icon } from "./icons.mjs";

export function taskReceipt(task) {
  if (!task) return "";
  return `<details class="task-receipt"><summary>${icon("branch", 15)}Task · ${stages.get(task.stage)}</summary>
    <p>${escape(task.instruction)}</p>${location(task.folder)}</details>`;
}

function location(folder) {
  return folder ? `<div class="task-location"><code>${escape(folder.branch)}</code>
    <span>${escape(folder.path)}</span><small>Started from ${escape(folder.base.slice(0, 10))}</small></div>` : "";
}

export function taskList({ api, redraw, saveResult, save }) {
  let revision = -1, list = [], viewer;
  let warning = "";
  const pending = new Set();
  const failures = new Map();
  const notice = document.createElement("div");
  notice.id = "task-notice";
  notice.className = "column";
  notice.hidden = true;
  notice.innerHTML = '<span role="alert"></span><button>Retry tasks</button>';
  document.querySelector("#saving").after(notice);
  const retry = notice.querySelector("button");

  function report() {
    const problem = warning || failures.values().next().value?.message;
    notice.hidden = !problem;
    notice.querySelector("span").textContent = problem ?? "";
    viewer?.update();
  }
  function refresh(view, retryFailed = false) {
    if (view.revision < revision || (view.revision === revision && !retryFailed)) return;
    revision = view.revision;
    list = view.tasks;
    warning = view.warning;
    for (const id of failures.keys()) if (!list.some((task) => task.id === id)) failures.delete(id);
    for (const task of list) if (finished(task) && (retryFailed || !failures.has(task.id))) deliver(task);
    report();
    redraw();
  }
  async function load(retryFailed = false) {
    const prior = revision;
    retry.disabled = true;
    try {
      const view = await api.command("list", { retry: retryFailed });
      if (view.error) throw new Error(view.error);
      refresh(view, retryFailed);
    } catch (error) {
      if (revision !== prior) return;
      warning = "Couldn’t load tasks. " + error.message;
      report();
    } finally {
      retry.disabled = false;
    }
  }
  async function deliver(task) {
    if (pending.has(task.id)) return;
    pending.add(task.id);
    let saved = failures.get(task.id)?.saved;
    try {
      saved ||= saveResult(task);
      if (!saved) throw new Error("Restore saving to keep the task result in its parent chat.");
      const result = await api.command("ack", { id: task.id });
      if (result.error) throw new Error(result.error);
      failures.delete(task.id);
    } catch (error) {
      if (list.some((t) => t.id === task.id)) failures.set(task.id, { saved, message: error.message });
    } finally {
      pending.delete(task.id);
      report();
    }
  }
  retry.onclick = () => load(true);
  api.onChange(refresh);
  load();
  const tasks = (chat) => list.filter((task) => isTaskParent(chat, task));
  function rows(chat) {
    return tasks(chat).map((task) => `<button class="child-row" data-action="task" data-id="${task.id}">
      ${icon("branch", 14)}<span class="clip">${escape(task.instruction.trim().slice(0, 80))}</span>
      <small>${finished(task) ? "Save result" : stages.get(task.stage)}</small></button>`).join("");
  }

  function open({ parent, id, provider, editable }) {
    let task = id && list.find((t) => t.id === id);
    if (id && !task) return;
    // A reply can replace the parent object while the user is typing.
    if (!id) parent.taskKey ??= crypto.randomUUID();
    const dialog = document.createElement("dialog");
    dialog.className = "task-panel";
    dialog.setAttribute("aria-labelledby", "task-title");
    dialog.innerHTML = `<div class="heading"><h2 id="task-title"></h2>
      <button class="square" data-close aria-label="Close task">${icon("close", 17)}</button></div>
      <div class="task-details"></div>
      <label>${task ? "New instructions" : "Instructions"}<textarea placeholder="What should the agent do?" rows="4"></textarea></label>
      <div class="task-note" role="alert"></div>
      <div class="task-actions">
        <button data-cancel>Cancel task</button>
        <button data-decline>Decline</button>
        <button data-confirm>Review edits</button>
        <button data-retry>Save result</button>
        <button data-go>${task ? "Redirect" : "Start task"}</button>
      </div>`;
    const get = (s) => dialog.querySelector(s);
    const go = get("[data-go]");
    const field = get("textarea");
    const actionError = get(".task-note");
    let busy = false;

    function update() {
      if (id) task = list.find((t) => t.id === id) ?? task;
      const complete = task && finished(task);
      const unsaved = complete && list.some((t) => t.id === id);
      const available = task?.stage === "approval" && task.approval;
      const canChange = !task || ["working", "approval"].includes(task.stage);
      get("h2").textContent = task ? task.provider + " · " + stages.get(task.stage) : "Delegate a task";
      get(".task-details").innerHTML = task ? `
        <p>${escape(task.instruction)}</p>
        ${location(task.folder)}
        ${available ? "<small>Edits require your approval for this request. Check the folder and instructions.</small>" : ""}
        ${task.stage === "working" ? "<small>Redirect stops the current attempt and keeps its files.</small>" : ""}
        ${complete ? `<small>${unsaved ? escape(failures.get(id)?.message || warning || "Saving result…") :
          "Find the result in the parent chat."}</small>` : ""}` :
        `<p>${escape(provider)} · ${editable ? "Ask to edit" : "Read only"}</p>
        <small>${escape(parent.project)}</small>
        <p>Start a new branch and folder from the last commit. Local edits stay here. Only these instructions go to the agent. The agent uses this chat’s sign-in and access limits.</p>`;
      get("[data-cancel]").hidden = !task || complete || available || task.stage === "stopping";
      get("[data-decline]").hidden = get("[data-confirm]").hidden = !available;
      get("[data-retry]").hidden = !unsaved;
      get("label").hidden = go.hidden = !canChange;
      for (const button of dialog.querySelectorAll(".task-actions button")) button.disabled = busy;
      get("[data-retry]").disabled = busy || pending.has(id);
      go.disabled = busy || !field.value.trim();
    }

    async function act(action, value) {
      if (busy) return;
      busy = true;
      actionError.textContent = "";
      update();
      try {
        // A task can be the first local reply in a reviewed text copy.
        if (action === "start" && !parent.agent?.profile) {
          if (hasAgentHistory(parent))
            throw new Error("Choose an account in agent settings and start a new chat before delegating.");
          const previous = parent.agent;
          const options = settingsFor(parent);
          const { profile, error } = await window.sylAgents.accounts(provider, options.account);
          if (!dialog.open) return;
          if (!profile || parent.agent !== previous || hasAgentHistory(parent))
            throw new Error(error || "Check the account before starting the task.");
          parent.agent = { ...options, profile };
        }
        if (action !== "cancel" && value.allow !== false && !save())
          throw new Error("Restore saving before starting or changing this task.");
        const result = await api.command(action, value);
        if (result.error) throw new Error(result.error);
        if (dialog.open) dialog.close();
      } catch (error) {
        actionError.textContent = error.message;
        busy = false;
        update();
      }
    }
    field.oninput = () => { go.disabled = busy || !field.value.trim(); };
    go.onclick = () => task ? act("redirect", { id, text: field.value }) :
      act("start", { parent: parent.id, parentKey: parent.taskKey, text: field.value });
    get("[data-confirm]").onclick = () => act("decide", { id, approval: task.approval, allow: true });
    get("[data-decline]").onclick = () => act("decide", { id, approval: task.approval, allow: false });
    get("[data-retry]").onclick = () => deliver(task);
    get("[data-cancel]").onclick = () => act("cancel", { id });
    get("[data-close]").onclick = () => dialog.close();
    const panel = viewer = { update };
    dialog.onclose = () => {
      if (viewer === panel) viewer = null;
      dialog.remove();
    };
    document.body.append(dialog);
    update();
    dialog.showModal();
    if (!id) field.focus();
  }
  return { rows, open };
}
