import { finished, isTaskParent, stages, taskActivity } from "../src/task-data.mjs";
import { editAccess, effortName, settingsFor, taskAgent, validTaskAgent } from "../src/agent-options.mjs";
import { optionalAgent, bindAgentFields, modelLabel } from "./agent-choice.mjs";
import { escape, icon } from "./icons.mjs";
import { quietMode } from "./sidebar.mjs";

export function taskReceipt(task) {
  if (!task) return "";
  return `<details class="task-receipt"><summary>${icon("branch", 15)}Task · ${stages.get(task.stage)}</summary>
    <small>${escape(agentName(task))}</small><p>${escape(task.instruction)}</p>${location(task.folder)}</details>`;
}

const agentName = (task) => [task.provider, task.account, modelLabel(task), effortName(task.effort)].filter(Boolean).join(" · ");

function location(folder) {
  return folder ? `<div class="task-location"><code>${escape(folder.branch)}</code>
    <span>${escape(folder.path)}</span><small>Started from ${escape(folder.base.slice(0, 10))}</small></div>` : "";
}

// ready(task) is false while the result has to wait, such as for a draft parent.
export function taskList({ api, redraw, saveResult, save, parentFor, ready = () => true }) {
  let revision = -1, list = [], viewer;
  let selections = {};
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
    selections = view.selections ?? {};
    warning = view.warning;
    for (const id of failures.keys()) if (!list.some((task) => task.id === id)) failures.delete(id);
    deliverReady(retryFailed);
    report();
    redraw();
  }
  function deliverReady(retryFailed = false) {
    for (const task of list) if (finished(task) && ready(task) && (retryFailed || !failures.has(task.id))) deliver(task);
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
    if (pending.has(task.id) || !ready(task)) return;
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
    return tasks(chat).map((task, i) => `<button class="child-row" data-action="task" data-id="${task.id}">
      ${icon("branch", 14)}<span class="clip">${escape(quietMode() ? "Task " + (i + 1) : task.instruction.trim().slice(0, 80))}</span>
      <small>${!finished(task) ? stages.get(task.stage) : ready(task) ? "Save result" : "Waiting for first reply"}</small></button>`).join("");
  }

  function open({ parent, id }) {
    let task = id && list.find((t) => t.id === id);
    if (id && !task) return;
    if (task) parent = parentFor(task);
    // A reply can replace the parent object while the user is typing.
    const parentKey = task?.parentKey ?? (parent.taskKey ??= crypto.randomUUID());
    const project = parent?.project;
    const editable = parent && editAccess(parent);
    const parentAgent = (chat) => taskAgent(chat.model ?? "Codex", settingsFor(chat));
    let inherited = parent && parentAgent(parent);
    const original = task && selections[id]?.choice;
    const generation = task && selections[id]?.generation;
    const dialog = document.createElement("dialog");
    dialog.className = "task-panel";
    dialog.setAttribute("aria-labelledby", "task-title");
    dialog.innerHTML = `<div class="heading"><h2 id="task-title"></h2>
      <button class="square" data-close aria-label="Close task">${icon("close", 17)}</button></div>
      <div class="task-details"></div>
      <div class="task-input">
        <label>${task ? "New instructions (optional)" : "Instructions"}<textarea
          placeholder="${task ? "Keep the same instructions" : "What should the agent do?"}" rows="3"></textarea></label>
        ${optionalAgent("Task agent", editable)}
        <button data-inherit>Use parent settings</button>
      </div>
      <div class="task-note" role="alert"></div>
      <div class="task-actions">
        <button data-cancel>Cancel task</button>
        <button data-retry>Save result</button>
        <button data-go>${task ? "Redirect" : "Start task"}</button>
      </div>`;
    const get = (s) => dialog.querySelector(s);
    const go = get("[data-go]");
    const field = get("textarea");
    const actionError = get(".task-note");
    let busy = false;
    let choice;
    let picker;
    let lookupError;
    let followsParent = !task;
    let reviewRequired = false;
    let notice = "";

    function different(from) {
      return choice && from && ["provider", "account", "model", "effort"].some((key) => choice[key] !== from[key]);
    }

    function syncParent(inherit = false) {
      if (!picker || !dialog.open || busy) return false;
      const latest = parentFor({ parentKey });
      if (!latest?.agent?.profile || latest.project !== project || editAccess(latest) !== editable) {
        actionError.textContent = "The parent chat changed. Reopen the task to check its project and sign-in.";
        return false;
      }
      parent = latest;
      const next = parentAgent(parent);
      const changed = Object.keys(next).some((key) => next[key] !== inherited[key]);
      if (changed) {
        followsParent = followsParent && !different(inherited);
        inherited = next;
        reviewRequired = true;
        notice = "The coordinator changed. Check the task agent before continuing.";
        actionError.textContent = lookupError ?? notice;
      }
      if (inherit) {
        followsParent = true;
        reviewRequired = false;
      }
      if (inherit || (changed && followsParent)) picker.reset(inherited);
      else if (changed) update();
      return true;
    }

    function update() {
      if (id) task = list.find((t) => t.id === id) ?? task;
      const complete = task && finished(task);
      const unsaved = complete && list.some((t) => t.id === id);
      const stale = task && !complete && generation !== selections[id]?.generation;
      const canChange = !task || (task.stage === "working" && !stale && original && parent);
      const switching = task && different(original);
      get("h2").textContent = task ? agentName(selections[id]?.choice ?? task) + " · " + stages.get(task.stage) : "Delegate a task";
      const expanded = get(".task-details details")?.open;
      get(".task-details").innerHTML = task ? `
        <p>${escape(task.instruction)}</p>
        ${task.folder ? `<details ${expanded ? "open" : ""}><summary>Branch and working folder</summary>${location(task.folder)}</details>` : ""}
        ${stale ? "<small>This task changed. Reopen it before switching agents.</small>" :
          task.stage === "working" ? switching ?
            "<small>Switching agents stops the current attempt. The new agent gets the instructions and the same working folder, including edits.</small>" :
            "<small>Redirect stops the current attempt and restarts it with your new instructions. Edits stay in the working folder.</small>" : ""}
        ${complete ? `<small>${!unsaved ? "Find the result in the parent chat." : !ready(task) ?
          "The result is saved once the chat has its first reply." :
          escape(failures.get(id)?.message || warning || "Saving result…")}</small>` : ""}` :
        `<p>Access · ${{ auto: "Auto", full: "Full access" }[editable] ?? "Read only"}</p>
        <small>${escape(parent.project)}</small>
        <p>The task starts from the last commit in its own folder. It gets your instructions and this chat’s access limits. Local edits and chat history stay here.</p>`;
      get("[data-cancel]").hidden = !task || complete || task.stage === "stopping";
      get("[data-retry]").hidden = !unsaved || !ready(task);
      get(".task-input").hidden = go.hidden = !canChange;
      get("[data-inherit]").hidden = !different(inherited);
      go.textContent = reviewRequired ? "Review agent" : !task ? "Start task" : switching ? "Switch & restart" : "Redirect";
      for (const button of dialog.querySelectorAll(".task-actions button")) button.disabled = busy;
      get("[data-retry]").disabled = busy || pending.has(id);
      go.disabled = busy || !choice?.profile || Boolean(lookupError) || (!field.value.trim() && !switching && !reviewRequired);
    }

    async function act(action, value) {
      if (busy) return;
      busy = true;
      actionError.textContent = "";
      update();
      try {
        if (action !== "cancel" && !save())
          throw new Error("Restore saving before starting or changing this task.");
        const result = await api.command(action, action === "cancel" ? value : { ...value, expectedParent: inherited });
        if (result.error) throw new Error(result.error);
        if (dialog.open) dialog.close();
      } catch (error) {
        actionError.textContent = error.message;
        busy = false;
        update();
      }
    }
    field.oninput = update;
    go.onclick = () => {
      if (!syncParent()) return;
      if (reviewRequired) {
        reviewRequired = false;
        get(".agent-options").open = true;
        update();
        get("[name=provider]").focus();
        return;
      }
      if (!validTaskAgent(choice)) {
        actionError.textContent = "Check the model ID, or leave it blank for the CLI default.";
        return;
      }
      if (task) act("redirect", { id, generation, choice, text: field.value.trim() ? field.value : task.instruction });
      else act("start", { parent: parent.id, parentKey, text: field.value, choice });
    };
    get("[data-retry]").onclick = () => deliver(task);
    get("[data-cancel]").onclick = () => act("cancel", { id });
    get("[data-close]").onclick = () => dialog.close();
    const panel = viewer = { update, parentKey, syncParent };
    dialog.onclose = () => {
      if (viewer === panel) viewer = null;
      dialog.remove();
    };
    document.body.append(dialog);
    update();
    dialog.showModal();
    if (inherited && (!task || original)) {
      picker = bindAgentFields(dialog, original ?? inherited, (selected, state) => {
        choice = selected;
        const replaced = choice.profile && [original, inherited].some((prior) =>
          choice.provider === prior?.provider && choice.account === prior.account && choice.profile !== prior.profile);
        lookupError = replaced ? "The account sign-in changed. Check the original sign-in." : state?.error;
        actionError.textContent = lookupError ?? notice;
        update();
      });
      get("[data-inherit]").onclick = () => syncParent(true);
    }
    if (!id) field.focus();
  }
  return {
    rows, open, deliverReady, has: (chat) => tasks(chat).length > 0, loaded: () => revision >= 0,
    running: (chat) => tasks(chat).filter((task) => !finished(task)).length,
    // Its chat was deleted. The main process stops the tasks and drops their results.
    async forget(parentKey) {
      list = list.filter((task) => task.parentKey !== parentKey);
      const { error } = await api.command("forget", { parentKey }).catch((failure) => ({ error: failure.message }));
      if (!error) return;
      warning = "Couldn’t stop the tasks of the deleted chat. " + error;
      report();
    },
    parentChanged(key) { if (viewer && viewer.parentKey === key) viewer.syncParent(); },
    activities: (chat) => tasks(chat).map(taskActivity).filter(Boolean),
  };
}
