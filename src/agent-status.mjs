import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { environment, executable } from "./agents.mjs";
import { agentDefaults, effortLevels, validOptions } from "./agent-options.mjs";

// Ask an installed CLI about its own sign-in: which models it offers, which it
// uses by default and how much of each limit is left. No message is sent. The
// CLI makes any request itself, so its credentials are never read here.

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

// A CLI that answers numbered questions with a line of JSON each.
async function converse({ path, env, cwd, patience }, args, { ask, answer }, talk) {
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

const codexProtocol = {
  ask: (id, method, params) => ({ id, method, params }),
  answer: ({ id, result }) => ({ id, value: result }),
};
async function openCodex(call, send) {
  await call("initialize", { clientInfo: { name: "desktop", version: "1" } });
  send({ method: "initialized" });
}
const codexAccount = (call) => call("account/read", { refreshToken: false });
const codexOwner = (reply) => reply?.account?.email ? JSON.stringify([reply.account.email, reply.userId]) : "";

async function codex(cli) {
  const [list, config, account, usage] = await converse(cli, ["app-server"], codexProtocol, async (call, send) => {
    await openCodex(call, send);
    return Promise.all([call("model/list", { limit: 128 }), call("config/read", { includeLayers: false }).catch(() => null),
      codexAccount(call).catch(() => null), call("account/rateLimits/read", null).catch(() => null)]);
  });
  // An API key or another provider has no limits to report.
  const unlimited = account && (account.account ? account.account.type === "apiKey" : !account.requiresOpenaiAuth);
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
    // Read only leaves out the user's configuration. If that can't be read, the
    // model it picks is unknown.
    standard: { read: { model: usual }, edit: !config ? { model: "" } :
      { model: text(model) ?? usual, ...(effortLevels.includes(effort) && { effort }) } },
    who: codexOwner(account),
    ...(!usage && !unlimited && { refused: true }),
    ...(usage && { limits, ...(text(usage.rateLimits?.planType) && { plan: text(usage.rateLimits.planType) }) }),
    ...(spare?.availableCount > 0 && Number.isSafeInteger(spare.availableCount) &&
      { resets: { count: spare.availableCount, ...(expires.length && { expires: Math.min(...expires) }) } }),
  };
}

async function claude(cli) {
  const protocol = {
    ask: (request_id, subtype, options) => ({ type: "control_request", request_id, request: { subtype, ...options } }),
    answer: ({ type, response }) => type === "control_response" &&
      { id: response.request_id, value: response.subtype === "success" && response.response },
  };
  const talk = (sources, questions) => converse(cli, ["--print", "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--no-session-persistence", "--strict-mcp-config", "--tools", "", "--setting-sources", ...sources], protocol, questions);
  // Read only leaves out the user's settings. Auto and Full access use them, so
  // let the CLI work out what they come to. The user's hooks never start.
  const [[start, plain, usage], own, owner] = await Promise.all([
    talk([""], async (call) => {
      const start = await call("initialize");
      return [start, ...await Promise.all([call("get_settings").catch(() => null),
        call("get_usage", { skip_behaviors: true }).catch(() => null)])];
    }),
    talk(["user", "--settings", '{"disableAllHooks":true}'], async (call) => {
      await call("initialize");
      return call("get_settings");
    }).catch(() => null),
    // A message asks the same, so its reply can be matched to this account.
    owners["Claude Code"](cli).catch(() => ""),
  ]);
  const items = Array.isArray(start.models) ? start.models : [];
  const models = [];
  // "opus[1m]" is Opus with a longer context.
  const known = (name) => {
    const id = name?.replace(/\[1m\]$/i, "");
    return items.find((item) => item?.value !== "default" && (item?.value === id || item?.resolvedModel === id))?.value;
  };
  // The effort is this model's. Another one can have a setting or default of its own.
  const standard = (settings) => {
    const { model, effort } = settings?.applied ?? {};
    return { model: known(text(model)) ?? text(model) ?? "", ...(effortLevels.includes(effort) && { effort, only: true }) };
  };
  for (const item of items) {
    if (!item || item.value === "default") continue;
    addModel(models, { id: item.value, name: item.displayName, note: item.description, levels: item.supportedEffortLevels,
      older: item.overflow === true });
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
  return {
    models,
    standard: { read: standard(plain), edit: standard(own) },
    // A key has an owner too, but no account that another label could share.
    who: start.account?.email ? owner : "", owner,
    ...(!usage && { refused: true }),
    ...(report && { limits }), ...(text(usage?.subscription_type) && { plan: text(usage.subscription_type) }),
  };
}

const print = async ({ path, env, cwd, patience }, ...args) => {
  const run = promisify(execFile)(path, args, { env, cwd, timeout: patience, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
  run.child.stdin.end();
  return (await run).stdout;
};

async function antigravity(cli) {
  const [list, usage] = await Promise.all([print(cli, "models"), print(cli, "usage", "--json").then(JSON.parse).catch(() => null)]);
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
  // It doesn't say which model it uses by default or who is signed in.
  return { models, standard: { read: { model: "" }, edit: { model: "" } }, ...(groups ? { limits } : { refused: true }) };
}

// What Claude Code says for an API key, whoever it belongs to.
export const anyKey = "ANTHROPIC_API_KEY";

const owners = {
  Codex: (cli) => converse(cli, ["app-server"], codexProtocol, async (call, send) => {
    await openCodex(call, send);
    return codexOwner(await codexAccount(call));
  }),
  async "Claude Code"(cli) {
    const { loggedIn, email, orgId, apiKeySource } = JSON.parse(await print(cli, "auth", "status"));
    if (loggedIn !== true) return "";
    // A key from the environment or a settings file is already part of the profile.
    return typeof email === "string" && email ? JSON.stringify([email, orgId]) : apiKeySource === anyKey ? anyKey : "";
  },
};

const commands = { Codex: ["codex", codex], "Claude Code": ["claude", claude], Antigravity: ["agy", antigravity] };

async function withCli(provider, accountHome, patience, use) {
  const [command] = commands[provider];
  const env = environment(provider, accountHome);
  const directories = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const path = executable(command, directories);
  if (!path) throw new NotInstalled(`${provider} isn’t installed.`);
  const cwd = await mkdtemp(join(tmpdir(), "syl-status-"));
  try {
    return await use({ path, env: { ...env, PATH: directories.join(delimiter) }, cwd, patience });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export const readStatus = (provider, accountHome) => withCli(provider, accountHome, 15_000, commands[provider][1]);

// Who a CLI is signed in as right now, in its own words. Empty when it can't
// say. A message waits for this, so not for long.
export const readOwner = async (provider, accountHome) =>
  owners[provider] ? withCli(provider, accountHome, 5_000, owners[provider]) : "";
