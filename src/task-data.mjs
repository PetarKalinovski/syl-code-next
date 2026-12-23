import { localProviders, agentDefaults, effortLevels, validOptions, validSessionId } from "./agent-options.mjs";

export const stages = new Map([
  ["starting", "Preparing"], ["approval", "Needs approval"], ["confirming", "Confirming access"],
  ["working", "Working"], ["redirecting", "Redirecting"], ["stopping", "Stopping"],
  ["complete", "Completed"], ["failed", "Stopped"], ["canceled", "Canceled"],
]);

export const finished = ({ stage }) => ["complete", "failed", "canceled"].includes(stage);

// Unfinished tasks one chat can have.
export const taskLimit = 8;

// Review and the access confirmation both wait for the user.
export function taskActivity(task) {
  if (task.stage === "approval" || task.stage === "confirming") return "approval";
  return finished(task) ? null : "running";
}

// A task belongs to the chat holding its key. That chat can still be a draft
// when its agent starts the task, so the chat ID is recorded only on delivery.
// Records saved before that carry the ID as parent.
export function validTask(task) {
  return task && typeof task === "object" &&
    Object.keys(task).every((key) => ["id", "parent", "parentKey", "provider", "model", "effort", "instruction", "stage", "folder", "answer"].includes(key)) &&
    validSessionId(task.id) && (task.parent === undefined || (typeof task.parent === "string" && /^chat-[1-9]\d*$/.test(task.parent))) &&
    validSessionId(task.parentKey) && localProviders.includes(task.provider) &&
    (task.model === undefined || validOptions({ ...agentDefaults, model: task.model }) && task.model !== "") &&
    (task.effort === undefined || effortLevels.includes(task.effort)) &&
    typeof task.instruction === "string" && task.instruction.trim().length > 0 && stages.has(task.stage) &&
    (task.folder === undefined || (task.folder?.branch === "syl/task-" + task.id &&
      typeof task.folder.path === "string" && task.folder.path.endsWith("/" + task.id) &&
      typeof task.folder.base === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(task.folder.base) &&
      Object.keys(task.folder).length === 3)) &&
    (finished(task) ? typeof task.answer === "string" && task.answer.length > 0 : task.answer === undefined);
}

export function isTaskParent(chat, task) {
  return chat.machineId === "local" && validSessionId(chat.taskKey) && chat.taskKey === task?.parentKey;
}

const canonical = (value) => JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort()) : item);

// The record as delivered, without the chat ID added on delivery.
export function sameTask(message, record) {
  const { parent, ...task } = message.task;
  const { parent: recorded, ...expected } = record;
  return canonical({ ...task, answer: message.text }) === canonical(expected);
}

export function validTaskMessage(message, parent) {
  const task = message?.task;
  return message?.role === "assistant" && isTaskParent(parent, task) && task.parent === parent.id &&
    task.provider === message.provider && finished(task) && !Object.hasOwn(task, "answer") &&
    validTask({ ...task, answer: message.text });
}

export function deliverTask(parent, task) {
  if (parent.unsent || !isTaskParent(parent, task) || !validTask(task) || !finished(task)) return false;
  if (parent.history.some((m) => m.task?.id === task.id)) return false;
  const { answer, ...details } = task;
  parent.history.push({ role: "assistant", text: answer, provider: task.provider, task: { ...details, parent: parent.id } });
  return true;
}
