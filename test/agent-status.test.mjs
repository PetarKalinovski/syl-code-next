import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentAccounts } from "../desktop/agent-accounts.mjs";
import { agentStatus } from "../desktop/agent-status.mjs";
import { installStatusClis, sampleStatus } from "../desktop/status-fixture.mjs";
import { amountLeft, currentLimits, resetTime, tightest, windowName } from "../prototype/agent-status.mjs";
import { effortLevels, fitEffort, validOptions, agentDefaults } from "../src/agent-options.mjs";
import { NotInstalled, readStatus } from "../src/agent-status.mjs";

async function fixture(t, change = (status) => status) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-cli-status-")));
  const bin = join(dir, "bin");
  const env = process.env;
  t.after(async () => {
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  for (const name of ["bin", "work", "personal", "tmp", ".claude"]) await mkdir(join(dir, name));
  await installStatusClis(bin);
  const report = (value) => writeFile(join(bin, "status.json"), JSON.stringify(value));
  await report(change(sampleStatus()));
  process.env = { HOME: dir, PATH: bin, TMPDIR: join(dir, "tmp") };
  const questions = async () => (await readFile(join(bin, "questions"), "utf8")).trim().split("\n").map(JSON.parse);
  return { dir, bin, report, questions };
}

test("Codex reports its models, defaults and limits without a prompt", async (t) => {
  const { dir, questions } = await fixture(t);
  const status = await readStatus("Codex");
  assert.deepEqual(status.models.map(({ id, name, efforts, effort, older }) => [id, name, efforts.join(), effort, older]), [
    ["test-coder", "Test Coder", "low,medium,high,xhigh,max,ultra", "medium", undefined],
    ["test-small", "Test Small", "low,medium,high", "low", undefined],
    ["test-old", "Test Old", "low", "low", true],
  ]);
  assert.equal(status.models[0].note, "For everyday work.");
  // Read only leaves out the user's configuration, so its default differs.
  assert.deepEqual(status.standard, { read: { model: "test-coder" }, edit: { model: "test-small", effort: "high" } });
  assert.deepEqual(status.limits.map(({ minutes, remaining }) => [minutes, remaining]), [[300, 59], [10080, 27]]);
  assert.equal(status.plan, "pro");
  assert.equal(status.resets.count, 1);
  assert.ok(status.resets.expires > Date.now());
  assert.deepEqual((await questions()).map(({ question }) => question).sort(),
    ["account/rateLimits/read", "config/read", "initialize", "initialized", "model/list"]);
  assert.deepEqual(await readdir(join(dir, "tmp")), [], "The private folder is removed");
});

test("Claude Code reports each account without starting the user's hooks", async (t) => {
  const { dir, questions } = await fixture(t);
  // Settings kept in a dotfiles folder are linked into place.
  await writeFile(join(dir, "dotfiles.json"), JSON.stringify({ model: "sonnet[1m]" }));
  await symlink(join(dir, "dotfiles.json"), join(dir, ".claude/settings.json"));
  const status = await readStatus("Claude Code");
  assert.deepEqual(status.models.map(({ id, name, efforts, older }) => [id, name, efforts.length, older]),
    [["opus", "Opus 5.6", 5, undefined], ["sonnet", "Sonnet 5.6", 3, undefined], ["old-opus", "Opus 5.5", 0, true]]);
  assert.deepEqual(status.standard, { read: { model: "opus" }, edit: { model: "sonnet" } });
  assert.equal(status.models[0].effort, "medium");
  assert.deepEqual(status.limits.map(({ scope, minutes, remaining }) => [scope, minutes, remaining]),
    [[undefined, 300, 14], [undefined, 10080, 74], ["Opus", 10080, 94]]);
  const work = await readStatus("Claude Code", join(dir, "work"));
  assert.deepEqual(work.limits.map(({ minutes, remaining }) => [minutes, remaining]), [[10080, 95]]);
  assert.equal(work.plan, "team");
  const asked = await questions();
  assert.deepEqual([...new Set(asked.map(({ question }) => question))].sort(), ["get_settings", "get_usage", "initialize"]);
  assert.deepEqual([...new Set(asked.map(({ home }) => home))], [undefined, join(dir, "work")]);
  for (const { args } of asked) assert.equal(args[args.indexOf("--setting-sources") + 1], "");
});

test("Antigravity groups thought levels under one model and keeps shared limits apart", async (t) => {
  await fixture(t);
  const status = await readStatus("Antigravity");
  assert.deepEqual(status.models, [{ id: "garden", name: "Garden", efforts: ["low", "high"] }, { id: "orchard", name: "Orchard", efforts: [] }]);
  assert.deepEqual(status.limits.map(({ scope, minutes, remaining, reset }) => [scope, minutes, remaining, Boolean(reset)]),
    [["Garden", 10080, 50, true], ["Garden", 300, 100, false]]);
});

test("a refused, broken or missing CLI keeps the rest and never repeats its error text", async (t) => {
  const { bin, report } = await fixture(t);
  const { "account/rateLimits/read": usage, "config/read": config, ...codex } = sampleStatus().codex;
  const { claude, agy } = sampleStatus();
  assert.ok(usage && config);
  await report({ codex, claude: { broken: true }, agy: { ...agy, usage: "nonsense" } });
  const partial = await readStatus("Codex");
  assert.equal(partial.models.length, 3);
  assert.equal(partial.limits, undefined, "Unknown limits must not look like empty or full ones");
  assert.deepEqual(partial.standard.edit, { model: "test-coder" });
  assert.equal((await readStatus("Antigravity")).limits, undefined);
  await assert.rejects(readStatus("Claude Code"), (error) => !/PRIVATE|json/.test(error.message));
  const odd = structuredClone(claude);
  odd.get_usage.rate_limits = { five_hour: { utilization: "12", resets_at: "soon" }, seven_day: { utilization: 130, resets_at: "soon" } };
  odd.initialize.models.push({ value: "<other>", displayName: "Bad" }, { value: "safe", displayName: "Name\nSpoof" });
  const blank = structuredClone(agy);
  blank.usage.command.data.groups[0].buckets[0].remaining_fraction = null;
  await report({ codex: { ...codex, "account/rateLimits/read": { rateLimits: { primary: { usedPercent: null, windowDurationMins: 300 } } } }, claude: odd, agy: blank });
  assert.deepEqual((await readStatus("Codex")).limits, [], "A blank number is unknown, not full");
  assert.deepEqual((await readStatus("Antigravity")).limits.map(({ minutes }) => minutes), [300]);
  const strange = await readStatus("Claude Code");
  assert.deepEqual(strange.limits, [{ minutes: 10080, remaining: 0 }]);
  assert.deepEqual(strange.models.slice(3).map(({ id, name }) => [id, name]), [["safe", "safe"]]);
  await rm(join(bin, "agy"));
  await assert.rejects(readStatus("Antigravity"), NotInstalled);
});

test("answers are shared, kept for a while and dropped when the sign-in changes", async (t) => {
  const { dir } = await fixture(t);
  await writeFile(join(dir, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: join(dir, "work"), Personal: join(dir, "personal") } }));
  const accounts = agentAccounts(dir);
  let time = 1_000_000, reads = [], together = 0, most = 0, answer = () => ({ who: "me", limits: [{ minutes: 300, remaining: 50 }], models: [] });
  const status = agentStatus(accounts, { now: () => time, async read(provider, home) {
    reads.push([provider, home?.split("/").at(-1)]);
    most = Math.max(most, ++together);
    await new Promise((resolve) => setTimeout(resolve, 5));
    together--;
    return answer(home);
  } });
  const [first, again, work] = await Promise.all([status.check("Claude Code", ""), status.check("Claude Code", ""), status.check("Claude Code", "Work")]);
  assert.equal(first, again);
  assert.deepEqual(reads, [["Claude Code", undefined], ["Claude Code", "work"]]);
  assert.equal(most, 1, "One CLI of a kind runs at a time");
  assert.equal(first.who, work.who);
  assert.doesNotMatch(first.who, /me/);
  time += 4 * 60_000;
  await status.check("Claude Code", "");
  assert.equal(reads.length, 2);
  status.update(first.profile, [{ minutes: 300, remaining: 20 }]);
  assert.equal((await status.check("Claude Code", "")).limits[0].remaining, 20);
  answer = () => { throw new Error("PRIVATE"); };
  const failed = await status.check("Claude Code", "", 60_000);
  assert.equal(failed.error, "Claude Code didn’t answer.");
  assert.equal(failed.limits[0].remaining, 20, "The last known numbers stay");
  await status.check("Claude Code", "", 60_000);
  assert.equal(reads.length, 3, "A failure isn’t retried at once");
  time += 2 * 60_000;
  answer = () => ({ models: [] });
  const recovered = await status.check("Claude Code", "");
  assert.equal(recovered.error, undefined);
  assert.equal(recovered.limits, undefined, "Old numbers go once a new answer has none");
  await writeFile(join(dir, "work/settings.json"), "{}");
  assert.notEqual((await status.check("Claude Code", "Work")).profile, work.profile);
  assert.equal(reads.length, 5);
});

test("a CLI that hangs doesn't hold up the model list", async (t) => {
  const { dir } = await fixture(t);
  const slow = Promise.withResolvers();
  const status = agentStatus(agentAccounts(dir), { read: () => slow.promise, patience: 5 });
  assert.equal(await status.models("Codex", ""), undefined);
  slow.resolve({ models: [{ id: "late", name: "Late" }] });
  await status.check("Codex", "");
  assert.deepEqual(await status.models("Codex", ""), [{ id: "late", name: "Late" }]);
  const failing = agentStatus(agentAccounts(dir), { read: () => Promise.reject(new Error("PRIVATE")), patience: 1000 });
  assert.equal(await failing.models("Codex", ""), undefined);
});

test("the limit shown is the one the chosen model reaches first", () => {
  const now = new Date(2026, 11, 22, 16, 0).getTime(), hour = 3_600_000;
  const limits = [{ minutes: 300, remaining: 60, reset: now + 2 * hour }, { minutes: 10080, remaining: 40, reset: now + 48 * hour },
    { scope: "Fable", minutes: 10080, remaining: 3.7, reset: now + 48 * hour }, { scope: "Claude and GPT", minutes: 300, remaining: 9 },
    { minutes: 300, remaining: 1, reset: now - 1 }];
  const least = (name) => tightest({ limits }, name, now)?.remaining;
  assert.equal(least("Opus 5.6"), 40);
  assert.equal(least("Fable 5.2"), 3.7);
  assert.equal(least("Claude Opus 5.5"), 9);
  assert.equal(least(""), 3.7);
  assert.equal(tightest(undefined, "Opus"), undefined);
  assert.equal(currentLimits({ limits }, now).length, 4, "A window that has reset says nothing");
  assert.equal(windowName(limits[2]), "Week · Fable");
  assert.equal(windowName(limits[0]), "5 hours");
  assert.equal(amountLeft({ remaining: 0.4 }), "<1%");
  assert.equal(amountLeft({ remaining: 99.9 }), "99%");
  assert.equal(resetTime({ reset: now + hour / 2 }, now), "resets in 30 min");
  assert.match(resetTime({ reset: now + 2 * hour }, now), /^resets at 0?6:00/);
  assert.match(resetTime({ reset: now + 48 * hour }, now), /^resets Thu 0?4:00/);
  assert.doesNotMatch(resetTime({ reset: now + 240 * hour }, now), /:/);
  assert.equal(resetTime({}, now), "");
});

test("an effort a model lacks becomes the closest lower one", () => {
  const model = { efforts: ["low", "medium", "max"] };
  assert.equal(fitEffort("ultra", model), "max");
  assert.equal(fitEffort("xhigh", model), "medium");
  assert.equal(fitEffort("medium", model), "medium");
  assert.equal(fitEffort("low", { efforts: ["high"] }), "");
  assert.equal(fitEffort("ultra", undefined), "ultra");
  for (const effort of effortLevels) assert.ok(validOptions({ ...agentDefaults, effort }));
  assert.ok(!validOptions({ ...agentDefaults, effort: "endless" }));
});
