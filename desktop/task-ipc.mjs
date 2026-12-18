import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { runAgent } from "../src/agents.mjs";
import { profileKey } from "./agent-accounts.mjs";
import { hasAgentHistory, settingsFor, validSessionId } from "../src/agent-options.mjs";
import { finished, isTaskParent } from "../src/task-data.mjs";
import { checkTaskFolder, taskFolder } from "../src/task-folder.mjs";
import { createTaskStore } from "../src/workspace.mjs";

const changed = "The parent project, account or permissions changed. Start a new task from the updated chat.";
const inactive = "This task changed. Check its current status before trying again.";
const instruction = (text) => typeof text === "string" && text.trim() && Buffer.byteLength(text) <= 128 * 1024;
const canStop = ({ record, cancel, exited }) =>
  !finished(record) && !cancel && (!exited || record.stage === "redirecting");

function delivered(snapshot, record) {
  const parent = snapshot?.rows.find(({ chat }) => isTaskParent(chat, record));
  const message = parent?.chat.history.find((m) => m.task?.id === record.id);
  // The workspace save can succeed even if the pending file still says "working".
  return message && (!finished(record) || isDeepStrictEqual({ ...message.task, answer: message.text }, record));
}

function destination(snapshot, id) {
  const chat = snapshot?.rows.find((row) => row.chat.id === id)?.chat;
  const project = snapshot?.projects.find((p) => p.path === chat?.project);
  if (!chat || chat.machineId !== "local" || chat.unsent || !project ||
      (chat.model && !["Codex", "Claude Code"].includes(chat.model))) {
    throw new Error("Choose a saved local chat in a Git project first.");
  }
  const options = settingsFor(chat);
  if (!options.profile && hasAgentHistory(chat))
    throw new Error("Choose an account in agent settings and start a new chat before delegating.");
  return {
    parentKey: chat.taskKey, project, editable: chat.mode === "Ask to edit",
    provider: chat.model || "Codex", options,
  };
}

export function attachTasks({ contents, trusted, ipcMain, load, verifyGrant, profile, accounts, hosting,
  confirm, accountProfile = profileKey, run = runAgent, store = createTaskStore(profile) }) {
  const jobs = new Map();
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
      revision, warning, tasks: [...jobs.values()].map(({ record, approval }) =>
        approval ? { ...record, approval } : record),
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
    if (listening && !contents.isDestroyed()) contents.send("syl:task-state", view());
  }

  function changedState() {
    persist();
    publish();
  }

  function interrupt(job) {
    job.attempt?.abort();
    job.release?.(false);
    delete job.release;
    delete job.approval;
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
    if (!isDeepStrictEqual(job.origin, destination(snapshot, job.record.parent))) throw new Error(changed);
  }

  function sameSignIn(job, env) {
    const { provider, options } = job.origin;
    return accountProfile(provider, options.account, job.account, env) === job.signIn;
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
    if (!sameSignIn(job)) throw new Error(changed);
  }

  async function allowOnce(job, signal) {
    const { promise, resolve } = Promise.withResolvers();
    job.approval = randomUUID();
    job.release = resolve;
    job.record.stage = "approval";
    changedState();
    const review = await promise;
    delete job.approval;
    delete job.release;
    signal.throwIfAborted();
    if (!review) return false;
    job.record.stage = "confirming";
    changedState();
    await check(job, signal);
    const { provider, options } = job.origin;
    const allowed = await Promise.race([
      once(signal, "abort"),
      confirm({ provider, account: options.account, path: job.folder.path,
        instruction: job.record.instruction, signal }),
    ]);
    signal.throwIfAborted();
    return allowed;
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
          if (editable) {
            await check(job, signal);
            if (!await allowOnce(job, signal)) {
              signal.throwIfAborted();
              job.cancel = "Edit access declined.";
              break;
            }
          }
          await check(job, signal);
          record.stage = "working";
          changedState();
          // An agent may commit its changes. Pin the next attempt's tip on redirect.
          job.head = undefined;
          const result = await run({
            provider, cwd: job.folder.path, projectGrant: job.folder,
            history: [], text: record.instruction, editable, model: options.model, effort: options.effort,
            accountHome: job.account?.path, accountGrant: job.account, signal,
            beforeStart(env) {
              checkParent(job);
              if (!sameSignIn(job, env)) return false;
              job.identity = hosting?.taskStarted(record.parent, job.grant, job.account, origin, env);
              return true;
            },
            onExit() { if (job.attempt.signal === signal) job.exited = true; },
          });
          if (signal.aborted) continue;
          if (!result?.answer) throw new Error("The agent didn’t return a result.");
          accounts.recordUsage?.(job.signIn, result.usage);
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
      delete job.approval;
      delete job.release;
      jobs.set(record.id, { record, identity: job.identity });
      changedState();
    }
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
        if (!instruction(text)) throw new Error("Enter instructions up to 128 KiB.");
        const snapshot = load();
        const origin = destination(snapshot, parent);
        if (!validSessionId(parentKey) || parentKey !== origin.parentKey) throw new Error(changed);
        if (snapshot.rows.find((r) => r.chat.id === parent).settled) throw new Error("Reopen this chat first.");
        const id = randomUUID();
        const record = { id, parent, parentKey, instruction: text, provider: origin.provider, stage: "starting" };
        // A text-only copy can use the current CLI. Pin it before any asynchronous preparation.
        const signIn = origin.options.profile ?? accountProfile(origin.provider, origin.options.account);
        const job = { record, origin, signIn };
        jobs.set(id, job);
        try { save(); } catch (error) {
          jobs.delete(id);
          throw error;
        }
        publish();
        void execute(job);
        return { id };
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
      if (!canStop(job)) return { error: inactive };
      if (action === "cancel") {
        stop(job, "Task canceled. Any changes remain in its working folder.");
      } else if (action === "decide") {
        if (!validSessionId(value.approval) || value.approval !== job.approval ||
            !job.release || typeof value.allow !== "boolean") return { error: inactive };
        job.release(value.allow);
        delete job.approval;
        delete job.release;
      } else if (action === "redirect" && ["working", "approval"].includes(record.stage) && instruction(value.text)) {
        record.instruction = value.text;
        record.stage = "redirecting";
        interrupt(job);
        changedState();
      } else return { error: inactive };
      return {};
    } catch (error) {
      return { error: error.message };
    }
  });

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
          hosting.taskSaved(job.record.parent, job.identity);
          job.published = true;
        }
      }
    },
    stopAll,
  };
}
