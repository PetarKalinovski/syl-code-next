import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { runAgent } from "../src/agents.mjs";
import { profileKey } from "./agent-accounts.mjs";
import { localProviders, agentDefaults, editAccess, effortLevels, validOptions } from "../src/agent-options.mjs";
import { finished, isTaskParent, sameTask, taskLimit } from "../src/task-data.mjs";
import { checkTaskFolder, taskFolder } from "../src/task-folder.mjs";
import { createTaskStore } from "../src/workspace.mjs";

const changed = "The parent project, account or permissions changed. Start a new task from the updated chat.";
const inactive = "This task changed. Check its current status before trying again.";
const instruction = (text) => typeof text === "string" && text.trim() && Buffer.byteLength(text) <= 128 * 1024;
const canStop = ({ record, cancel, exited }) =>
  !finished(record) && !cancel && (!exited || record.stage === "redirecting");

function parentRow(snapshot, key) {
  return snapshot?.rows.find(({ chat }) => isTaskParent(chat, { parentKey: key }));
}

function delivered(snapshot, record) {
  const message = parentRow(snapshot, record.parentKey)?.chat.history.find((m) => m.task?.id === record.id);
  // The workspace save can succeed even if the pending file still says "working".
  return message && (!finished(record) || sameTask(message, record));
}

// A draft counts: its agent can start tasks during the chat's first turn.
function destination(snapshot, key) {
  const chat = parentRow(snapshot, key)?.chat;
  const project = snapshot?.projects.find((p) => p.path === chat?.project);
  if (!chat || !project || (chat.model && !localProviders.includes(chat.model))) {
    throw new Error("Choose a local chat in a Git project first.");
  }
  if (!chat.agent?.profile)
    throw new Error("Check the account in agent settings and verify the sign-in before delegating.");
  return {
    parentKey: chat.taskKey, project, editable: editAccess(chat),
    provider: chat.model || "Codex", options: chat.agent,
  };
}

// What an agent sees of a task. Delivered results live only in the parent chat.
function summary(task, answer = task.answer) {
  return {
    id: task.id, stage: task.stage, instruction: task.instruction,
    ...(task.model && { model: task.model }), ...(task.effort && { effort: task.effort }),
    ...(task.folder && { branch: task.folder.branch, folder: task.folder.path }),
    ...(answer !== undefined && { result: answer }),
  };
}

export function attachTasks({ contents, trusted, ipcMain, load, verifyGrant, profile, accounts, hosting,
  accountProfile = profileKey, run = runAgent, store = createTaskStore(profile) }) {
  const jobs = new Map();
  const changes = new EventEmitter();
  changes.setMaxListeners(0);
  let ready = false;
  let listening = true;
  let revision = 0;
  let warning = "";

  function restore() {
    if (ready) return;
    const records = store.load() ?? [];
    const snapshot = records.length ? load() : null;
    let dirty = false;
    for (const record of records) {
      if (delivered(snapshot, record)) {
        dirty = true;
        continue;
      }
      if (!finished(record)) {
        dirty = true;
        record.stage = "failed";
        record.answer = "Task interrupted by a restart. Check its folder for changes.";
      }
      jobs.set(record.id, { record });
    }
    ready = true;
    if (dirty) persist();
  }

  function view() {
    return {
      revision, warning, tasks: [...jobs.values()].map(({ record }) => record),
    };
  }

  function save(omit) {
    store.save([...jobs.values()].map((job) => job.record).filter((record) => record !== omit));
    warning = "";
  }

  function persist() {
    try {
      save();
    } catch {
      warning = "Couldn’t save tasks. Keep Syl open and check your disk before leaving.";
    }
  }

  function publish() {
    revision++;
    changes.emit("change");
    if (listening && !contents.isDestroyed()) contents.send("syl:task-state", view());
  }

  function changedState() {
    persist();
    publish();
  }

  function interrupt(job) {
    job.attempt?.abort();
  }

  function stop(job, reason) {
    if (!canStop(job)) return;
    job.cancel = reason;
    job.record.stage = "stopping";
    interrupt(job);
    changedState();
  }

  function stopAll() {
    // Only the replacement renderer should save results from interrupted work.
    listening = false;
    for (const job of jobs.values()) stop(job, "Task interrupted. Check its working folder.");
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stopAll();
  });
  contents.on("render-process-gone", stopAll);
  contents.once("destroyed", stopAll);

  function checkParent(job, snapshot = load()) {
    if (!isDeepStrictEqual(job.origin, destination(snapshot, job.record.parentKey))) throw new Error(changed);
    return parentRow(snapshot, job.record.parentKey).chat;
  }

  function sameSignIn(job, env) {
    const { provider, options } = job.origin;
    return accountProfile(provider, options.account, job.account, env) === options.profile;
  }

  async function check(job, signal) {
    signal.throwIfAborted();
    const { project, provider, options } = job.origin;
    checkParent(job);
    const grant = await verifyGrant(project.root, project.path);
    if (job.grant && !isDeepStrictEqual(grant, job.grant)) throw new Error(changed);
    job.grant = grant;
    job.account = await accounts.resolve(provider, options.account, job.account);
    signal.throwIfAborted();
    if (job.folder) job.head = await checkTaskFolder(job.folder, job.head);
    signal.throwIfAborted();
    checkParent(job);
    if (!sameSignIn(job))
      throw new Error("The account sign-in changed. Switch back to this chat’s sign-in or start a new chat.");
  }

  async function execute(job) {
    const { record, origin } = job;
    const { provider, editable, options } = origin;
    try {
      job.attempt = new AbortController();
      const signal = job.attempt.signal;
      await check(job, signal);
      job.folder = await taskFolder(profile, job.grant, record.id, signal, (folder) => {
        record.folder = folder;
        save();
        publish();
      });
      job.head = job.folder.base;
      while (!job.cancel) {
        job.attempt = new AbortController();
        const { signal } = job.attempt;
        job.exited = false;
        try {
          await check(job, signal);
          record.stage = "working";
          changedState();
          // An agent may commit its changes. Pin the next attempt's tip on redirect.
          job.head = undefined;
          const result = await run({
            provider, cwd: job.folder.path, projectGrant: job.folder,
            history: [], text: record.instruction, editable,
            model: record.model ?? options.model, effort: record.effort ?? options.effort,
            accountHome: job.account?.path, accountGrant: job.account, signal,
            beforeStart(env) {
              const parent = checkParent(job);
              if (!sameSignIn(job, env)) return false;
              job.identity = hosting?.taskStarted(parent.id, job.grant, job.account, origin, env);
              return true;
            },
            onExit() { if (job.attempt.signal === signal) job.exited = true; },
          });
          if (signal.aborted) continue;
          if (!result?.answer) throw new Error("The agent didn’t return a result.");
          accounts.recordUsage?.(options.profile, result.usage);
          record.answer = result.answer;
          record.stage = "complete";
          return;
        } catch (error) {
          if (!signal.aborted) throw error;
        }
      }
    } catch (error) {
      if (!job.cancel) {
        record.stage = "failed";
        record.answer = error.message || "The task could not finish.";
      }
    } finally {
      if (job.cancel) {
        record.stage = "canceled";
        record.answer = job.cancel;
      }
      jobs.set(record.id, { record, identity: job.identity });
      changedState();
    }
  }

  function begin({ parentKey, parent, text, model, effort, agent = false }) {
    if (!instruction(text)) throw new Error("Enter instructions up to 128 KiB.");
    if (!validOptions({ ...agentDefaults, model: model ?? "", effort: effort ?? "" }))
      throw new Error("Choose a model name and an effort of " + effortLevels.join(", ") + ".");
    const snapshot = load();
    const origin = destination(snapshot, parentKey);
    const row = parentRow(snapshot, parentKey);
    if (row.chat.id !== parent) throw new Error(changed);
    // A reply reopens a closed chat when it finishes. Its agent can start tasks before then.
    if (row.settled && !agent) throw new Error("Reopen this chat first.");
    const open = [...jobs.values()].filter(({ record }) => record.parentKey === parentKey && !finished(record));
    if (open.length >= taskLimit)
      throw new Error(`This chat already has ${taskLimit} unfinished tasks. Wait for one to finish or cancel one.`);
    const id = randomUUID();
    const record = { id, parentKey, instruction: text, provider: origin.provider,
      ...(model && { model }), ...(effort && { effort }), stage: "starting" };
    const job = { record, origin };
    jobs.set(id, job);
    try { save(); } catch (error) {
      jobs.delete(id);
      throw error;
    }
    publish();
    void execute(job);
    return record;
  }

  function change(job, action, text) {
    const { record } = job;
    if (!canStop(job)) throw new Error(inactive);
    if (action === "cancel") {
      stop(job, "Task canceled. Any changes remain in its working folder.");
    } else if (action === "redirect" && record.stage === "working" && instruction(text)) {
      record.instruction = text;
      record.stage = "redirecting";
      interrupt(job);
      changedState();
    } else throw new Error(inactive);
  }

  ipcMain.handle("syl:tasks", async (event, action, value) => {
    if (!trusted(event)) return { error: inactive };
    try {
      restore();
      if (action === "list") {
        listening = true;
        if (value?.retry && warning) changedState();
        return view();
      }
      if (!listening) return { error: inactive };
      if (action === "start") {
        const { parent, parentKey, text } = value;
        return { id: begin({ parent, parentKey, text }).id };
      }
      const job = jobs.get(value?.id);
      if (!job) return { error: inactive };
      const { record } = job;
      if (action === "ack") {
        if (!finished(record) || !delivered(load(), record))
          return { error: "Save the task result in its parent first." };
        save(record);
        jobs.delete(record.id);
        publish();
        return {};
      }
      change(job, action, value.text);
      return {};
    } catch (error) {
      return { error: error.message };
    }
  });

  // The task tools act for one chat, identified by its task key.
  const agentTasks = {
    check(parentKey, parent) {
      if (parentRow(load(), parentKey)?.chat.id !== parent) throw new Error(changed);
    },
    list(parentKey) {
      restore();
      const rows = new Map();
      for (const message of parentRow(load(), parentKey)?.chat.history ?? []) {
        if (message.task) rows.set(message.task.id, summary(message.task, message.text));
      }
      for (const { record } of jobs.values()) {
        if (record.parentKey === parentKey) rows.set(record.id, summary(record));
      }
      return [...rows.values()];
    },
    start(parentKey, parent, { instruction: text, model, effort }) {
      restore();
      if (!listening) throw new Error(inactive);
      return summary(begin({ parentKey, parent, text, model, effort, agent: true }));
    },
    find(parentKey, id) {
      const job = jobs.get(id);
      if (job?.record.parentKey === parentKey) return job;
      if (this.list(parentKey).some((task) => task.id === id)) throw new Error("This task already finished.");
      throw new Error("No task with this ID belongs to this chat.");
    },
    redirect(parentKey, id, text) {
      if (!instruction(text)) throw new Error("Enter instructions up to 128 KiB.");
      const job = this.find(parentKey, id);
      if (job.record.stage !== "working") throw new Error("Only a working task can be redirected. Check its stage.");
      change(job, "redirect", text);
      return summary(job.record);
    },
    cancel(parentKey, id) {
      const job = this.find(parentKey, id);
      change(job, "cancel");
      return summary(job.record);
    },
    // Resolves when every chosen task has finished or the time runs out.
    async wait(parentKey, ids, ms, signal) {
      const deadline = Date.now() + ms;
      // Without IDs, wait for the tasks unfinished when the wait began.
      ids ??= this.list(parentKey).filter((task) => !finished(task)).map((task) => task.id);
      while (true) {
        const rows = this.list(parentKey);
        const chosen = ids.map((id) => rows.find((task) => task.id === id) ??
          (() => { throw new Error("No task with this ID belongs to this chat: " + id); })());
        const remaining = deadline - Date.now();
        if (chosen.every(finished) || remaining <= 0) return chosen;
        try {
          await once(changes, "change", { signal: AbortSignal.any([signal, AbortSignal.timeout(remaining)]) });
        } catch (error) {
          if (signal.aborted) throw error;
        }
      }
    },
  };

  return {
    saving(snapshot) {
      for (const job of jobs.values()) {
        if (!canStop(job)) continue;
        try { checkParent(job, snapshot); } catch { stop(job, changed); }
      }
    },
    saved(snapshot) {
      if (!hosting) return;
      for (const job of jobs.values()) {
        if (finished(job.record) && !job.published && delivered(snapshot, job.record)) {
          hosting.taskSaved(parentRow(snapshot, job.record.parentKey).chat.id, job.identity);
          job.published = true;
        }
      }
    },
    stopAll,
    agentTasks,
  };
}
