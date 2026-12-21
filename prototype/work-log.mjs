import { markdown } from "./messages.mjs";
import { duration, stepCount } from "../src/turn-queue.mjs";

// What the agent said and did before its answer. It lasts until the app reloads.
export function workLog(work, root) {
  if (!work || (!work.notes.length && work.time < 10_000)) return "";
  const summary = ["Worked for " + duration(work.time), stepCount(work.steps)].filter(Boolean).join(" · ");
  if (!work.notes.length) return '<div class="work-summary">' + summary + "</div>";
  return '<details class="work-log"><summary>' + summary + "</summary>" +
    work.notes.map((note) => markdown(note, root)).join("") + "</details>";
}
