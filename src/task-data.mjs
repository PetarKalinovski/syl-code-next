import { validSessionId } from "./agent-options.mjs";

export const stages = new Map([
  ["starting", "Preparing"], ["approval", "Needs approval"], ["confirming", "Confirming access"],
  ["working", "Working"], ["redirecting", "Redirecting"], ["stopping", "Stopping"],
  ["complete", "Completed"], ["failed", "Stopped"], ["canceled", "Canceled"],
]);

export const finished = ({ stage }) => ["complete", "failed", "canceled"].includes(stage);

// Review and the access confirmation both wait for the user.
export function taskActivity(task) {
  if (task.stage === "approval" || task.stage === "confirming") return "approval";
  return finished(task) ? null : "running";
}

export function newlyWaiting(previous, next) {
  const waiting = new Set(previous.filter((task) => taskActivity(task) === "approval").map((task) => task.id));
  return next.filter((task) => taskActivity(task) === "approval" && !waiting.has(task.id));
}

export function validTask(task) {
  return task && typeof task === "object" &&
    Object.keys(task).every((key) => ["id", "parent", "parentKey", "provider", "instruction", "stage", "folder", "answer"].includes(key)) &&
    validSessionId(task.id) && typeof task.parent === "string" && /^chat-[1-9]\d*$/.test(task.parent) &&
    validSessionId(task.parentKey) && ["Codex", "Claude Code"].includes(task.provider) &&
    typeof task.instruction === "string" && task.instruction.trim().length > 0 && stages.has(task.stage) &&
    (task.folder === undefined || (task.folder?.branch === "syl/task-" + task.id &&
      typeof task.folder.path === "string" && task.folder.path.endsWith("/" + task.id) &&
      typeof task.folder.base === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(task.folder.base) &&
      Object.keys(task.folder).length === 3)) &&
    (finished(task) ? typeof task.answer === "string" && task.answer.length > 0 : task.answer === undefined);
}

export function isTaskParent(chat, task) {
  return chat.machineId === "local" && chat.id === task?.parent &&
    validSessionId(chat.taskKey) && chat.taskKey === task.parentKey;
}

export function validTaskMessage(message, parent) {
  const task = message?.task;
  return message?.role === "assistant" && isTaskParent(parent, task) &&
    task.provider === message.provider && finished(task) && !Object.hasOwn(task, "answer") &&
    validTask({ ...task, answer: message.text });
}

export function deliverTask(parent, task) {
  if (!isTaskParent(parent, task) || !validTask(task) || !finished(task)) return false;
  if (parent.history.some((m) => m.task?.id === task.id)) return false;
  const { answer, ...details } = task;
  parent.history.push({ role: "assistant", text: answer, provider: task.provider, task: details });
  return true;
}
