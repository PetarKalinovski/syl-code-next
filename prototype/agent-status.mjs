import { effortName, fitEffort } from "../src/agent-options.mjs";
import { mergeLimits } from "../src/agent-usage.mjs";

// What each sign-in last reported about its models and limits. The composer,
// the model picker and the usage window all read from here.
const known = new Map();
const running = new Map();
const key = (provider, account) => provider + "\n" + (account || "");
export const statuses = new EventTarget();

// Several labels can lead to one account. Its limits are the newest that any of
// them learned, so every place shows the same ones.
export function statusOf(provider, account) {
  const own = known.get(key(provider, account));
  if (!own?.who) return own;
  const same = [...known].filter(([id, { who }]) => who === own.who && id.startsWith(key(provider))).map(([, status]) => status);
  // A CLI that failed without any numbers says nothing about them.
  const answers = same.filter(({ limits, error }) => limits || !error);
  if (!answers.length) return own;
  const last = answers.reduce((a, b) => b.time > a.time ? b : a);
  const { plan, resets, time, error, missing } = last;
  // A reply can have reported a window since.
  const since = same.flatMap(({ limits = [] }) => limits.filter((limit) => limit.time > time)).sort((a, b) => a.time - b.time);
  const limits = since.reduce((all, limit) => mergeLimits(all, [limit]), last.limits);
  return { ...own, limits, plan, resets, time, error, missing };
}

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

// Which levels Default has depends on the model the CLI picks. Before the CLI
// has listed its models, nobody can say whether the chosen one is among them.
export const uncheckedEffort = (provider, { model, effort, account } = {}) =>
  Boolean(effort) && !model && !statusOf(provider, account)?.models;

// The model and effort a message really goes to, with defaults filled in.
export function effective(provider, { model, effort, account } = {}, editable) {
  const status = statusOf(provider, account);
  const standard = status?.standard?.[editable ? "edit" : "read"];
  const id = model || standard?.model || "";
  const entry = status?.models?.find((item) => item.id === id);
  // Codex has one configured effort for every model, Claude Code one for each.
  const set = standard?.effort && (!standard.only || id === standard.model) ? standard.effort : "";
  const chosen = uncheckedEffort(provider, { model, effort, account }) ? "" : effort;
  return { id, name: entry?.name ?? id, effort: fitEffort(chosen || set, entry) || entry?.effort || "" };
}

// The chosen effort, or the closest one the model has. The model behind
// Default can differ with the chat's access.
export function usableEffort(provider, agent, editable) {
  const { id } = effective(provider, agent, editable);
  return agent.effort && fitEffort(agent.effort, statusOf(provider, agent.account)?.models?.find((item) => item.id === id));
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

const words = (text) => " " + (text.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)*/g) ?? []).join(" ") + " ";

// A limit can be for one model, named in full, or for families such as
// "Opus" or "Claude and GPT", whose name is part of the model's.
function covers(scope, { id, name }, models = []) {
  return scope.split(/ and |,/i).map(words).some((part) => {
    const is = (model) => [model.id, model.name].some((text) => words(text) === part);
    return models.some(is) ? is({ id, name }) : part.trim() && [id, name].some((text) => words(text).includes(part));
  });
}

// The limit that runs out first. One for other models doesn't hold this one
// back, and while the model is unknown only those for every model count.
export function tightest(status, model, now) {
  return currentLimits(status, now)
    .filter(({ scope }) => !scope || (model?.id && covers(scope, model, status.models)))
    .reduce((least, limit) => !least || limit.remaining < least.remaining ? limit : least, undefined);
}

export const level = ({ remaining }) => remaining < 5 ? "out" : remaining < 20 ? "low" : "fine";
