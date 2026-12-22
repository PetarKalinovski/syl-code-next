import { execFile, spawn } from "node:child_process";
import { mkdtemp, open, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { environment, executable } from "./agents.mjs";
import { agentDefaults, effortLevels, validOptions } from "./agent-options.mjs";

// Ask an installed CLI about its own sign-in: which models it offers, which it
// uses by default and how much of each limit is left. No message is sent. The
// CLI makes any request itself, so its credentials are never read here.

const patience = 15_000;
const largest = 8 * 1024 * 1024;
const week = 7 * 24 * 60;

export class NotInstalled extends Error {}

const text = (value, most = 100) => typeof value === "string" && value.trim() && value.length <= most &&
  !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) ? value.trim() : undefined;
// A number the CLI leaves out is unknown, not zero.
const unused = (used) => typeof used === "number" ? 100 - used : NaN;
const efforts = (values) => effortLevels.filter((level) => values?.includes(level));

function addModel(models, { id, name, note, levels, effort, older }) {
  if (!id || !validOptions({ ...agentDefaults, model: id }) || models.length >= 128 ||
      models.some((model) => model.id === id)) return;
  models.push({ id, name: text(name) ?? id, ...(text(note, 200) && { note: text(note, 200) }),
    efforts: efforts(levels), ...(effortLevels.includes(effort) && { effort }), ...(older && { older }) });
}

// `left` is a percentage. A window without a reset time hasn't started.
function addLimit(limits, { scope, minutes, left, reset }) {
  if (!Number.isFinite(left) || !Number.isSafeInteger(minutes) || minutes <= 0 || limits.length >= 16) return;
  limits.push({ ...(text(scope) && { scope: text(scope) }), minutes, remaining: Math.min(100, Math.max(0, left)),
    ...(Number.isSafeInteger(reset) && reset > 0 && { reset }) });
}

async function json(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!file) return;
  try {
    const info = await file.stat();
    return info.isFile() && info.size <= largest ? JSON.parse(await file.readFile("utf8")) : undefined;
  } catch {
    return;
  } finally {
    await file.close();
  }
}

// A CLI that answers numbered questions with a line of JSON each.
async function converse({ path, env, cwd }, args, { ask, answer }, talk) {
  const group = process.platform !== "win32";
  const child = spawn(path, args, { cwd, env: { ...env, PWD: cwd }, detached: group, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let failure, buffer = "", size = 0, count = 0;
  function fail() {
    failure ??= new Error("The CLI gave no answer.");
    for (const { reject } of waiting.values()) reject(failure);
    waiting.clear();
  }
  const closed = new Promise((resolve) => {
    child.once("error", () => { fail(); resolve(); });
    child.once("close", () => { fail(); resolve(); });
  });
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    size += chunk.length;
    if (size > largest) return fail();
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      let reply;
      try {
        reply = answer(JSON.parse(line));
      } catch {
        continue;
      }
      const question = reply && waiting.get(reply.id);
      if (!question) continue;
      waiting.delete(reply.id);
      if (reply.value && typeof reply.value === "object") question.resolve(reply.value);
      else question.reject(new Error("The CLI refused the question."));
    }
  });
  const timer = setTimeout(fail, patience);
  const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
  try {
    return await talk((...question) => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = "syl-" + ++count;
      waiting.set(id, { resolve, reject });
      send(ask(id, ...question));
    }), send);
  } finally {
    clearTimeout(timer);
    try {
      if (group && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // It already ended.
    }
    child.stdout.destroy();
    await closed;
  }
}

async function codex(cli) {
  const protocol = {
    ask: (id, method, params) => ({ id, method, params }),
    answer: ({ id, result }) => ({ id, value: result }),
  };
  const [list, config, usage] = await converse(cli, ["app-server"], protocol, async (call, send) => {
    await call("initialize", { clientInfo: { name: "desktop", version: "1" } });
    send({ method: "initialized" });
    return Promise.all([call("model/list", { limit: 128 }), call("config/read", { includeLayers: false }).catch(() => null),
      call("account/rateLimits/read", null).catch(() => null)]);
  });
  const models = [];
  for (const item of Array.isArray(list.data) ? list.data : []) {
    if (item?.hidden !== false) continue;
    addModel(models, { id: item.model, name: item.displayName, note: item.description, effort: item.defaultReasoningEffort,
      levels: item.supportedReasoningEfforts?.map?.((level) => level?.reasoningEffort),
      older: /^(?:legacy|previous generation)\b/i.test(item.description ?? "") });
  }
  const usual = models.find(({ id }) => id === list.data.find((item) => item?.isDefault)?.model)?.id ?? "";
  const { model, model_reasoning_effort: effort } = config?.config ?? {};
  const limits = [];
  const limitsById = usage?.rateLimitsByLimitId ?? { codex: usage?.rateLimits };
  for (const [id, entry] of Object.entries(limitsById)) {
    for (const window of [entry?.primary, entry?.secondary])
      addLimit(limits, { scope: id === "codex" ? undefined : entry.limitName ?? id,
        minutes: window?.windowDurationMins, left: unused(window?.usedPercent), reset: window?.resetsAt * 1000 });
  }
  const spare = usage?.rateLimitResetCredits;
  const expires = spare?.credits?.map?.((credit) => credit?.status === "available" ? credit.expiresAt * 1000 : NaN)
    .filter(Number.isSafeInteger) ?? [];
  return {
    models,
    // Read only leaves out the user's configuration.
    standard: { read: { model: usual }, edit: { model: text(model) ?? usual, ...(effortLevels.includes(effort) && { effort }) } },
    who: usage?.accountId ?? "",
    ...(usage && { limits, ...(text(usage.rateLimits?.planType) && { plan: text(usage.rateLimits.planType) }) }),
    ...(spare?.availableCount > 0 && Number.isSafeInteger(spare.availableCount) &&
      { resets: { count: spare.availableCount, ...(expires.length && { expires: Math.min(...expires) }) } }),
  };
}

async function claude(cli, home) {
  const protocol = {
    ask: (request_id, subtype, options) => ({ type: "control_request", request_id, request: { subtype, ...options } }),
    answer: ({ type, response }) => type === "control_response" &&
      { id: response.request_id, value: response.subtype === "success" && response.response },
  };
  // Without setting sources the user's hooks and plugins don't start.
  const args = ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "", "--tools", ""];
  const [[start, current, usage], settings] = await Promise.all([
    converse(cli, args, protocol, async (call) => {
      const start = await call("initialize");
      return [start, ...await Promise.all([call("get_settings").catch(() => null),
        call("get_usage", { skip_behaviors: true }).catch(() => null)])];
    }),
    json(join(home, "settings.json")),
  ]);
  const items = Array.isArray(start.models) ? start.models : [];
  const models = [];
  const usual = items.find((item) => item?.value === "default")?.resolvedModel;
  // "opus[1m]" is Opus with a longer context.
  const known = (name) => {
    const id = name?.replace(/\[1m\]$/i, "");
    return items.find((item) => item?.value !== "default" && (item?.value === id || item?.resolvedModel === id))?.value;
  };
  for (const item of items) {
    if (!item || item.value === "default") continue;
    addModel(models, { id: item.value, name: item.displayName, note: item.description, levels: item.supportedEffortLevels,
      effort: item.resolvedModel === usual && !settings?.effortLevel ? current?.applied?.effort : undefined, older: item.overflow === true });
  }
  const limits = [];
  const report = usage?.rate_limits_available ? usage.rate_limits : undefined;
  for (const [key, minutes] of [["five_hour", 300], ["seven_day", week]])
    addLimit(limits, { minutes, left: unused(report?.[key]?.utilization), reset: Date.parse(report?.[key]?.resets_at) });
  for (const entry of Array.isArray(report?.limits) ? report.limits : []) {
    const scope = entry?.scope?.model?.display_name;
    if (scope && entry.group === "weekly")
      addLimit(limits, { scope, minutes: week, left: unused(entry.percent), reset: Date.parse(entry.resets_at) });
  }
  const standard = known(usual) ?? "";
  const chosen = text(settings?.model);
  return {
    models,
    standard: { read: { model: standard }, edit: { model: chosen && chosen !== "default" ? known(chosen) ?? chosen : standard } },
    who: [start.account?.email, start.account?.organization].filter(Boolean).join("\n"),
    ...(report && { limits }), ...(text(usage?.subscription_type) && { plan: text(usage.subscription_type) }),
  };
}

async function antigravity({ path, env, cwd }) {
  const run = async (...args) => (await promisify(execFile)(path, args, { env, cwd, timeout: patience, maxBuffer: 1024 * 1024 })).stdout;
  const [list, usage] = await Promise.all([run("models"), run("usage", "--json").then(JSON.parse).catch(() => null)]);
  // `agy models` lists a model once for each thought level.
  const levels = new Map();
  for (const line of list.split(/\r?\n/)) {
    const [slug, label] = line.split("\t");
    if (!label) continue;
    const [, id, level] = /^(.*?)(?:-(low|medium|high|xhigh|max))?$/.exec(slug);
    const entry = levels.get(id) ?? { name: label.replace(/ \((?:low|medium|high|xhigh|max)\)$/i, ""), levels: [] };
    if (level) entry.levels.push(level);
    levels.set(id, entry);
  }
  const models = [];
  for (const [id, entry] of levels) addModel(models, { id, ...entry });
  const limits = [];
  const groups = usage?.command?.data?.groups;
  for (const group of Array.isArray(groups) ? groups : [])
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : [])
      addLimit(limits, { scope: group.name?.replace(/ models$/i, ""), minutes: { "5h": 300, weekly: week }[bucket?.window],
        left: typeof bucket?.remaining_fraction === "number" ? bucket.remaining_fraction * 100 : NaN, reset: Date.parse(bucket?.reset_time) });
  return { models, standard: { read: { model: "" }, edit: { model: "" } }, ...(groups && { limits }) };
}

const commands = { Codex: ["codex", codex], "Claude Code": ["claude", claude], Antigravity: ["agy", antigravity] };

export async function readStatus(provider, accountHome) {
  const [command, read] = commands[provider];
  const env = environment(provider, accountHome);
  const directories = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const path = executable(command, directories);
  if (!path) throw new NotInstalled(`${provider} isn’t installed.`);
  const home = accountHome ?? (env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude"));
  const cwd = await mkdtemp(join(tmpdir(), "syl-status-"));
  try {
    return await read({ path, env: { ...env, PATH: directories.join(delimiter) }, cwd }, home);
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
