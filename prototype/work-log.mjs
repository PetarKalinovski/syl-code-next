import { markdown } from "./messages.mjs";
import { duration, stepCount } from "../src/turn-queue.mjs";

// What the agent said and did before its answer. It lasts as long as the reply
// it belongs to stays loaded, so a busy session never drops an earlier one.
const logs = new WeakMap();
export const rememberWork = (reply, work) => logs.set(reply, work);

export function workLog(reply, root) {
  const work = logs.get(reply);
  if (!work || (!work.notes.length && work.time < 10_000)) return "";
  const summary = ["Worked for " + duration(work.time), stepCount(work.steps)].filter(Boolean).join(" · ");
  if (!work.notes.length) return '<div class="work-summary">' + summary + "</div>";
  return '<details class="work-log"><summary>' + summary + "</summary>" +
    work.notes.map((note) => markdown(note, root)).join("") + "</details>";
}
