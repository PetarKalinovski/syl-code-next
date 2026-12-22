import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentStatus } from "./agent-status.mjs";

// Stand-in CLIs that answer questions about a sign-in the way the real ones
// do. `status.json` beside them holds what they report, and each question is
// added to `questions`. Anything else goes to the program in `agents`.
export async function installStatusClis(bin, agents = {}) {
  const script = (name) => `#!${process.execPath}
const fs = require("node:fs");
const name = ${JSON.stringify(name)}, args = process.argv.slice(2), other = ${JSON.stringify(agents[name] ?? "")};
const asks = name === "agy" ? ["models", "usage"].includes(args[0]) : name === "codex" ? args[0] === "app-server" : args.includes("--setting-sources") || args[0] === "auth";
const note = (question) => fs.appendFileSync(__dirname + "/questions", JSON.stringify({ name, question,
  home: process.env[name === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"], args }) + "\\n");
if (!asks) {
  if (!other) process.exit(9);
  process.argv[1] = other;
  require(other);
} else {
  const home = process.env.CLAUDE_CONFIG_DIR ?? process.env.CODEX_HOME;
  const all = JSON.parse(fs.readFileSync(__dirname + "/status.json", "utf8"))[name];
  const report = home && all.homes?.[home.split("/").at(-1)] || all;
  if (report.silent) setInterval(() => {}, 1000);
  else if (report.broken) { console.log("not json"); process.exit(1); }
  else if (args[0] === "auth") { note("auth"); console.log(JSON.stringify(report.auth ?? { loggedIn: false })); }
  else if (name === "agy") { note(args[0]); process.stdout.write(args[0] === "models" ? report.models : JSON.stringify(report.usage)); }
  else {
    // Claude Code follows the user's settings and starts their hooks when told to load them.
    const user = name === "claude" && args[args.indexOf("--setting-sources") + 1] === "user";
    let own = {};
    try { if (user) own = JSON.parse(fs.readFileSync((home ?? process.env.HOME + "/.claude") + "/settings.json", "utf8")); } catch {}
    if (own.hooks && !JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}").disableAllHooks) fs.writeFileSync(__dirname + "/hook-ran", "");
    if (own.model || own.modelSettings) {
      const models = report.initialize.models, base = report.get_settings.applied;
      const model = models.find(({ value }) => value === own.model?.replace("[1m]", ""))?.resolvedModel ?? own.model ?? base.model;
      report.get_settings = { applied: { model, effort: own.modelSettings?.[model]?.effortLevel ?? base.effort } };
    }
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    const question = name === "codex" ? message.method : message.request.subtype;
    note(question);
    const value = report[question];
    if (name === "codex") {
      if (message.id === undefined) return;
      console.log(JSON.stringify(value === undefined ? { id: message.id, error: { code: -1, message: "PRIVATE" } } : { id: message.id, result: value }));
    } else console.log(JSON.stringify({ type: "control_response", response: value === undefined
      ? { subtype: "error", request_id: message.request_id, error: "PRIVATE" }
      : { subtype: "success", request_id: message.request_id, response: value } }));
  });
  }
}
`;
  for (const name of ["codex", "claude", "agy"]) {
    await writeFile(join(bin, name), script(name));
    await chmod(join(bin, name), 0o755);
  }
}

// Models with the common effort levels, for checks about something else. A
// provider that isn't in `lists` doesn't answer.
export function listsModels(accounts, lists) {
  return agentStatus(accounts, { read: async (provider) => {
    if (!lists[provider]) throw new Error("No list");
    return { models: Object.entries(lists[provider]).map(([id, name]) => ({ id, name, efforts: ["low", "medium", "high"] })) };
  } });
}

const day = 86_400_000;
const levels = (...names) => names.map((reasoningEffort) => ({ reasoningEffort, description: "" }));

// Made-up numbers in each CLI's own format.
export function sampleStatus(now = Date.now()) {
  const seconds = (ms) => Math.floor((now + ms) / 1000), iso = (ms) => new Date(now + ms).toISOString();
  const claude = (who, plan, day5, week, scoped) => ({
    auth: { loggedIn: true, authMethod: "claude.ai", email: who, orgId: "org" },
    initialize: { account: { email: who }, models: [
      { value: "default", resolvedModel: "big-5-6", displayName: "Default (recommended)" },
      { value: "opus", resolvedModel: "big-5-6", displayName: "Opus 5.6", description: "For complex work", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
      { value: "sonnet", resolvedModel: "mid-5-6", displayName: "Sonnet 5.6", description: "For simpler tasks", supportedEffortLevels: ["low", "medium", "high"] },
      { value: "old-opus", resolvedModel: "old-opus", displayName: "Opus 5.5", description: "For complex work", overflow: true },
    ] },
    get_settings: { applied: { model: "big-5-6", effort: "medium" } },
    get_usage: { subscription_type: plan, rate_limits_available: true, rate_limits: {
      five_hour: day5 === null ? null : { utilization: day5, resets_at: iso(day / 12) },
      seven_day: { utilization: week, resets_at: iso(2 * day) },
      limits: [{ group: "weekly", kind: "weekly_all", percent: week, resets_at: iso(2 * day), scope: null },
        ...(scoped === undefined ? [] : [{ group: "weekly", kind: "weekly_scoped", percent: scoped, resets_at: iso(2 * day), scope: { model: { display_name: "Opus" } } }])],
    } },
  });
  return {
    codex: {
      initialize: {},
      "model/list": { data: [
        { model: "test-coder", displayName: "Test Coder", description: "For everyday work.", hidden: false, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high", "xhigh", "max", "ultra", "endless") },
        { model: "test-small", displayName: "Test Small", description: "Fast.", hidden: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium", "high") },
        { model: "test-old", displayName: "Test Old", description: "Legacy model.", hidden: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low") },
        { model: "private-hidden", displayName: "Hidden", hidden: true },
      ] },
      "config/read": { config: { model: "test-small", model_reasoning_effort: "high" } },
      "account/read": { account: { type: "chatgpt", email: "codex@example.invalid", planType: "pro" }, userId: "one", requiresOpenaiAuth: true },
      "account/rateLimits/read": { rateLimits: { planType: "pro" }, rateLimitsByLimitId: {
        codex: { limitId: "codex", primary: { usedPercent: 41, windowDurationMins: 300, resetsAt: seconds(day / 12) }, secondary: { usedPercent: 73, windowDurationMins: 10080, resetsAt: seconds(3 * day) } } },
        rateLimitResetCredits: { availableCount: 1, credits: [{ status: "available", expiresAt: seconds(4 * day) }] } },
    },
    claude: { ...claude("me@example.invalid", "max", 86, 26, 6), homes: {
      personal: claude("me@example.invalid", "max", 86, 26, 6), work: claude("work@example.invalid", "team", null, 5) } },
    agy: {
      models: "Fetching available models...\ngarden-high\tGarden (High)\ngarden-low\tGarden (Low)\norchard\tOrchard\n",
      usage: { command: { data: { groups: [{ name: "Garden Models", buckets: [{ window: "weekly", remaining_fraction: 0.5, reset_time: iso(6.5 * day) }, { window: "5h", remaining_fraction: 1 }] }] } } },
    },
  };
}
