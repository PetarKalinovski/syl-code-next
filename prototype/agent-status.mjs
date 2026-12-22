import { effortName, fitEffort } from "../src/agent-options.mjs";

// What each sign-in last reported about its models and limits. The composer,
// the model picker and the usage window all read from here.
const known = new Map();
const running = new Map();
const key = (provider, account) => provider + "\n" + (account || "");
export const statuses = new EventTarget();

export const statusOf = (provider, account) => known.get(key(provider, account));

// `age` is how old, in milliseconds, an answer may be. The app keeps one for
// five minutes unless a caller asks for less.
export function refreshStatus(agents, provider, account = "", age) {
  if (!agents?.status) return Promise.resolve();
  const id = key(provider, account);
  if (running.has(id)) return running.get(id);
  const request = agents.status(provider, account, age).catch(() => ({})).then((status) => {
    running.delete(id);
    if (!status.profile && !status.error) return;
    known.set(id, status);
    statuses.dispatchEvent(new CustomEvent("changed", { detail: { provider, account, status } }));
    return status;
  });
  running.set(id, request);
  return request;
}

// The model and effort a message really goes to, with defaults filled in.
export function effective(provider, { model, effort, account } = {}, editable) {
  const status = statusOf(provider, account);
  const standard = status?.standard?.[editable ? "edit" : "read"];
  const id = model || standard?.model || "";
  const entry = status?.models?.find((item) => item.id === id);
  return { id, name: entry?.name ?? id, effort: effort || (standard?.effort && fitEffort(standard.effort, entry)) || entry?.effort || "" };
}

export const describeModel = ({ name, effort }) => [name, effortName(effort)].filter(Boolean).join(" · ");

export function windowName({ scope, minutes }) {
  const name = minutes === 10_080 ? "Week" : minutes % 1440 === 0 ? minutes / 1440 + " days" :
    minutes % 60 === 0 ? minutes / 60 + " hours" : minutes + " minutes";
  return scope ? name + " · " + scope : name;
}

export function amountLeft({ remaining }) {
  return (remaining > 0 && remaining < 1 ? "<1" : Math.floor(remaining)) + "%";
}

export function resetTime({ reset }, now = Date.now()) {
  if (!reset) return "";
  const minutes = Math.max(1, Math.round((reset - now) / 60_000));
  if (minutes < 60) return "resets in " + minutes + " min";
  const at = new Date(reset);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === new Date(now).toDateString()) return "resets at " + time;
  return "resets " + (minutes < 6 * 1440 ? at.toLocaleDateString(undefined, { weekday: "short" }) + " " + time
    : at.toLocaleDateString(undefined, { day: "numeric", month: "short" }));
}

// A window whose reset has passed says nothing about what is left now.
export const currentLimits = (status, now = Date.now()) =>
  (status?.limits ?? []).filter(({ reset }) => !reset || reset > now);

// The limit that runs out first. One for other models doesn't hold this one back.
export function tightest(status, model = "", now) {
  const name = model.toLowerCase();
  return currentLimits(status, now)
    .filter(({ scope }) => !scope || !name || scope.toLowerCase().split(/ and |\W+/).some((word) => word && name.includes(word)))
    .reduce((least, limit) => !least || limit.remaining < least.remaining ? limit : least, undefined);
}

export const level = ({ remaining }) => remaining < 5 ? "out" : remaining < 20 ? "low" : "fine";
