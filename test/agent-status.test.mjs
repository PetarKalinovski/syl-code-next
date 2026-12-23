import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentAccounts } from "../desktop/agent-accounts.mjs";
import { agentStatus } from "../desktop/agent-status.mjs";
import { installStatusClis, sampleStatus } from "../desktop/status-fixture.mjs";
import { amountLeft, currentLimits, effective, refreshStatus, resetTime, statusOf, tightest, windowName } from "../prototype/agent-status.mjs";
import { effortLevels, fitEffort, validOptions, agentDefaults } from "../src/agent-options.mjs";
import { NotInstalled, readOwner, readStatus } from "../src/agent-status.mjs";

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
    ["account/rateLimits/read", "account/read", "config/read", "initialize", "initialized", "model/list"]);
  assert.deepEqual(await readdir(join(dir, "tmp")), [], "The private folder is removed");
});

test("Claude Code reports each account without starting the user's hooks", async (t) => {
  const { dir, questions } = await fixture(t);
  // Settings kept in a dotfiles folder are linked into place.
  await writeFile(join(dir, "dotfiles.json"), JSON.stringify({ model: "sonnet[1m]", modelSettings: { "mid-5-6": { effortLevel: "high" } },
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "true" }] }] } }));
  await symlink(join(dir, "dotfiles.json"), join(dir, ".claude/settings.json"));
  const status = await readStatus("Claude Code");
  assert.deepEqual(status.models.map(({ id, name, efforts, older }) => [id, name, efforts.length, older]),
    [["opus", "Opus 5.6", 5, undefined], ["sonnet", "Sonnet 5.6", 3, undefined], ["old-opus", "Opus 5.5", 0, true]]);
  // Each access level has its own default, and an effort belongs to one model.
  assert.deepEqual(status.standard, { read: { model: "opus", effort: "medium", only: true }, edit: { model: "sonnet", effort: "high", only: true } });
  await refreshStatus({ status: async () => ({ ...status, profile: "a" }) }, "Claude Code");
  const shown = (editable, model) => { const { name, effort } = effective("Claude Code", { model }, editable); return [name, effort]; };
  assert.deepEqual([shown(true), shown(false), shown(true, "opus")], [["Sonnet 5.6", "high"], ["Opus 5.6", "medium"], ["Opus 5.6", ""]]);
  assert.deepEqual(status.limits.map(({ scope, minutes, remaining }) => [scope, minutes, remaining]),
    [[undefined, 300, 14], [undefined, 10080, 74], ["Opus", 10080, 94]]);
  const work = await readStatus("Claude Code", join(dir, "work"));
  assert.deepEqual(work.limits.map(({ minutes, remaining }) => [minutes, remaining]), [[10080, 95]]);
  assert.equal(work.plan, "team");
  const asked = await questions();
  assert.deepEqual([...new Set(asked.map(({ question }) => question))].sort(), ["auth", "get_settings", "get_usage", "initialize"]);
  assert.deepEqual([...new Set(asked.map(({ home }) => home))], [undefined, join(dir, "work")]);
  const sources = asked.filter(({ question }) => question !== "auth").map(({ args }) => args[args.indexOf("--setting-sources") + 1]);
  assert.deepEqual([...new Set(sources)].sort(), ["", "user"]);
  await assert.rejects(access(join(dir, "bin/hook-ran")), { code: "ENOENT" });
});

test("a sign-in is named by the CLI, and stays unknown when it can't be", async (t) => {
  const { dir, report } = await fixture(t);
  const work = await readOwner("Claude Code", join(dir, "work"));
  assert.match(work, /work@example/);
  assert.notEqual(await readOwner("Claude Code"), work);
  assert.match(await readOwner("Codex"), /codex@example/);
  assert.equal(await readOwner("Antigravity"), "");
  const { codex, claude, agy } = sampleStatus();
  codex["account/read"] = { account: { type: "apiKey" }, requiresOpenaiAuth: true };
  await report({ codex, claude: { ...claude, homes: {}, auth: { loggedIn: true, authMethod: "api_key", apiKeySource: "/login managed key" } }, agy });
  assert.equal(await readOwner("Codex"), "");
  assert.equal(await readOwner("Claude Code"), "");
  await report({ codex, claude: { ...claude, homes: {}, auth: { loggedIn: false, email: "me@example.invalid" } }, agy });
  assert.equal(await readOwner("Claude Code"), "");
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
  assert.equal(partial.refused, true);
  // Without its configuration nobody knows which model it picks. One that
  // was read and sets nothing leaves the catalog's own default.
  assert.deepEqual(partial.standard, { read: { model: "test-coder" }, edit: { model: "" } });
  await report({ codex: { ...codex, "config/read": { config: {} } }, claude: { broken: true }, agy: { ...agy, usage: "nonsense" } });
  assert.deepEqual((await readStatus("Codex")).standard.edit, { model: "test-coder" });
  assert.equal((await readStatus("Antigravity")).refused, true);
  // An API key has no limits, which is an answer.
  await report({ codex: { ...codex, "account/read": { account: { type: "apiKey" } } }, claude: { broken: true }, agy });
  assert.equal((await readStatus("Codex")).refused, undefined);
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
  assert.deepEqual(first, again);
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

test("a reply's limits count at once, whichever answer arrives first", async (t) => {
  const { dir } = await fixture(t);
  let answer = { models: [], who: "me", limits: [{ minutes: 10080, remaining: 67 }, { scope: "Spark", minutes: 300, remaining: 50 }] };
  let late, time = 1_000_000;
  const status = agentStatus(agentAccounts(dir), { now: () => time, read: async () => { await late?.promise; return answer; } });
  const check = () => status.check("Codex", "", 60_000);
  const left = async () => (await check()).limits.map(({ scope, minutes, remaining }) => [scope ?? minutes, remaining]);
  const { profile } = await check();
  const least = async () => tightest(await check(), { id: "garden", name: "Garden" }, time).remaining;
  assert.equal(await least(), 67);
  // The window that runs out first can be one the CLI had left out.
  status.update(profile, [{ minutes: 300, remaining: 3 }]);
  assert.deepEqual(await left(), [[300, 3], [10080, 67], ["Spark", 50]]);
  assert.equal(await least(), 3);
  // A read that started before the reply ended knows less than the reply.
  time += 5 * 60_000;
  late = Promise.withResolvers();
  answer = { ...answer, limits: [{ minutes: 300, remaining: 40 }, { minutes: 10080, remaining: 66 }] };
  const reading = check();
  await new Promise(setImmediate);
  status.update(profile, [{ minutes: 300, remaining: 2 }]);
  late.resolve();
  await reading;
  assert.deepEqual(await left(), [[300, 2], [10080, 66]]);
  // One that started after it knows more.
  time += 5 * 60_000;
  assert.deepEqual(await left(), [[300, 40], [10080, 66]]);
  // Numbers of the account before a change say nothing about the new one.
  time += 5 * 60_000;
  late = Promise.withResolvers();
  answer = { ...answer, who: "someone else" };
  const other = check();
  await new Promise(setImmediate);
  status.update(profile, [{ minutes: 300, remaining: 1 }]);
  late.resolve();
  await other;
  assert.deepEqual(await left(), [[300, 40], [10080, 66]]);
});

test("every label of an account shows the newest limits any of them learned", async (t) => {
  const { dir } = await fixture(t);
  await writeFile(join(dir, "agent-accounts.json"), JSON.stringify({ Codex: { Personal: join(dir, "personal"), Work: join(dir, "work") } }));
  let time = 1_000_000, late;
  const answers = {
    "": { who: "me", plan: "pro", limits: [{ minutes: 300, remaining: 67 }, { minutes: 10080, remaining: 80 }] },
    personal: { who: "me", plan: "pro", limits: [{ minutes: 300, remaining: 3 }, { minutes: 10080, remaining: 79 }] },
    work: { who: "someone else", plan: "team", limits: [{ minutes: 300, remaining: 99 }] },
  };
  const status = agentStatus(agentAccounts(dir), { now: () => time, async read(provider, home) {
    const answer = answers[home?.split("/").at(-1) ?? ""];
    late?.asked.resolve();
    await late?.promise;
    if (answer instanceof Error) throw answer;
    return { models: [], ...answer };
  } });
  const look = (account, age) => refreshStatus({ status: status.check }, "Codex", account, age);
  const left = (account) => statusOf("Codex", account).limits?.map(({ minutes, remaining }) => [minutes, remaining]);
  const same = (limits, error) => {
    for (const account of ["", "Personal"]) assert.deepEqual([left(account), statusOf("Codex", account).error], [limits, error], account);
    assert.deepEqual(left("Work"), [[300, 99]], "Another account keeps its own");
  };
  await look("Work");
  await look("");
  time += 60_000;
  await look("Personal");
  same([[300, 3], [10080, 79]]);
  // A reply through the other label reports one window. The rest stays as last read.
  time += 1_000;
  status.update((await status.check("Codex", "")).profile, [{ minutes: 300, remaining: 2 }]);
  await look("");
  same([[300, 2], [10080, 79]]);
  // It also knows better than a look through this label that started before it.
  time += 60_000;
  late = { ...Promise.withResolvers(), asked: Promise.withResolvers() };
  answers.personal = { ...answers.personal, limits: [{ minutes: 300, remaining: 40 }, { minutes: 10080, remaining: 78 }] };
  const reading = look("Personal", 0);
  await late.asked.promise;
  time += 1_000;
  status.update(statusOf("Codex", "").profile, [{ minutes: 300, remaining: 1 }]);
  await look("");
  late.resolve();
  await reading;
  same([[300, 1], [10080, 78]]);
  // One label's CLI doesn't answer, but the other's just did.
  time += 60_000;
  late = undefined;
  answers[""] = new Error("PRIVATE");
  answers.personal = { ...answers.personal, limits: [{ minutes: 10080, remaining: 77 }] };
  await look("Personal", 0);
  await look("", 0);
  same([[10080, 77]]);
  // Once neither answers, the last numbers stay with the reason.
  time += 60_000;
  answers.personal = new NotInstalled("Codex isn’t installed.");
  await look("Personal", 0);
  same([[10080, 77]], "Codex isn’t installed.");
});

test("a sign-in replaced without a trace takes its numbers along", async (t) => {
  const { dir } = await fixture(t);
  await writeFile(join(dir, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Personal: join(dir, "personal") } }));
  let time = 1_000_000, reads = 0, late;
  const answers = { "": "first", personal: "first" }, amounts = { first: 67, second: 50 };
  const status = agentStatus(agentAccounts(dir), { now: () => time, async read(provider, home) {
    reads++;
    const who = answers[home?.split("/").at(-1) ?? ""];
    await late?.promise;
    return { models: [], who, limits: [{ minutes: 300, remaining: amounts[who] }] };
  } });
  const check = (account = "", age) => status.check("Claude Code", account, age);
  const left = async (account) => (await check(account)).limits.map(({ remaining }) => remaining);
  // Saved chats hold this, so its form can't change.
  const owner = (who) => createHash("sha256").update(JSON.stringify(["Claude Code", who])).digest("hex");
  const { profile } = await check(), personal = await check("Personal");
  assert.equal(personal.who, (await check()).who);
  // The account that is known reports a newer number.
  time += 1_000;
  status.update(profile, [{ minutes: 300, remaining: 60 }], owner("first"));
  assert.deepEqual((await check("Personal")).same.map(({ limits }) => limits[0].remaining), [60]);
  assert.equal(reads, 2);
  // Then another one is signed in. Its reply says nothing about the first, even
  // without numbers. What the first reported last stays with its other label.
  for (const limits of [[{ minutes: 300, remaining: 3 }], undefined]) {
    answers[""] = "second";
    status.update(profile, limits, owner("second"));
    assert.deepEqual(await left("Personal"), [60]);
    assert.deepEqual(await left(), [50], "The next look finds the new account");
    assert.notEqual((await check()).who, (await check("Personal")).who);
    answers[""] = "first";
    time += 5 * 60_000;
    assert.deepEqual([await left(), await left("Personal")], [[67], [67]]);
    status.update(profile, [{ minutes: 300, remaining: 60 }], owner("first"));
  }
  // The reply can also end while the CLI is still being asked.
  time += 1_000;
  late = Promise.withResolvers();
  const asked = reads, reading = check("", 0);
  await new Promise(setImmediate);
  answers[""] = "second";
  status.update(profile, [{ minutes: 300, remaining: 3 }], owner("second"));
  late.resolve();
  assert.deepEqual((await reading).limits.map(({ remaining }) => remaining), [50]);
  assert.equal(reads, asked + 2);
  assert.deepEqual(await left("Personal"), [67], "The first answer was still about the first account");
});

test("right after a reload every label still has the newest numbers of its account", async (t) => {
  const { dir } = await fixture(t);
  await writeFile(join(dir, "agent-accounts.json"), JSON.stringify({ Codex: { Personal: join(dir, "personal") } }));
  let time = 1_000_000;
  const amounts = { "": 67, personal: 3 }, names = { "": "me", personal: "me" };
  const status = agentStatus(agentAccounts(dir), { now: () => time, async read(provider, home) {
    const label = home?.split("/").at(-1) ?? "";
    return { models: [], who: names[label], limits: [{ minutes: 300, remaining: amounts[label] }] };
  } });
  await status.check("Codex", "");
  time += 1_000;
  await status.check("Codex", "Personal");
  // A page that just loaded asks for the account in use, and for no other.
  const page = await import("../prototype/agent-status.mjs?reloaded");
  await page.refreshStatus({ status: status.check }, "Codex", "");
  assert.deepEqual(page.statusOf("Codex", "").limits.map(({ remaining }) => remaining), [3]);
  // What it got can't go stale beside a later answer.
  time += 60_000;
  amounts[""] = 90;
  await page.refreshStatus({ status: status.check }, "Codex", "", 0);
  assert.deepEqual(page.statusOf("Codex", "Personal").limits.map(({ remaining }) => remaining), [90]);
  // Nor can what a label reported before its sign-in changed.
  await mkdir(join(dir, ".codex"));
  names[""] = "someone else";
  amounts[""] = 20;
  for (const account of ["", "Personal"]) await page.refreshStatus({ status: status.check }, "Codex", account);
  assert.deepEqual(["", "Personal"].map((account) => page.statusOf("Codex", account).limits[0].remaining), [20, 90]);
  assert.notEqual(page.statusOf("Codex", "").who, page.statusOf("Codex", "Personal").who);
});

test("an effort for Default stays unchecked while the CLI lists no model", async () => {
  const { uncheckedEffort } = await import("../prototype/agent-status.mjs");
  const agent = { model: "", effort: "ultra", account: "Empty" };
  const report = (models) => refreshStatus({ status: async () => ({ profile: "a", models }) }, "Codex", "Empty");
  assert.equal(uncheckedEffort("Codex", agent), true);
  await report([]);
  assert.equal(uncheckedEffort("Codex", agent), true);
  assert.equal(effective("Codex", agent, true).effort, "");
  await report([{ id: "test-small", name: "Test Small", efforts: ["low", "high"] }]);
  assert.equal(uncheckedEffort("Codex", agent), false);
  assert.equal(uncheckedEffort("Codex", { ...agent, model: "test-small" }), false);
});

test("a refused usage question keeps the last numbers of the same account only", async (t) => {
  const { dir, report } = await fixture(t);
  let time = 1_000_000;
  const status = agentStatus(agentAccounts(dir), { now: () => time });
  const names = [["Codex", "codex", "account/rateLimits/read"], ["Claude Code", "claude", "get_usage"]];
  for (const [provider, name, question] of names) {
    const all = sampleStatus();
    await report(all);
    const first = structuredClone(await status.check(provider, ""));
    assert.ok(first.limits.length && first.plan);
    const { [question]: usage, ...rest } = all[name];
    time += 6 * 60_000;
    await report({ ...all, [name]: rest });
    const refused = structuredClone(await status.check(provider, ""));
    assert.deepEqual([refused.limits, refused.plan, refused.time], [first.limits, first.plan, first.time]);
    assert.equal(refused.error, provider + " didn’t share its limits.");
    assert.equal(refused.models.length, first.models.length, "The rest of the answer counts");
    // Answering without a number is different from not answering.
    time += 6 * 60_000;
    await report({ ...all, [name]: { ...rest, [question]: {} } });
    const blank = await status.check(provider, "");
    assert.deepEqual([blank.limits?.length ?? 0, blank.error], [0, undefined]);
    // Another account's numbers must not stay under this sign-in.
    time += 6 * 60_000;
    await report(all);
    await status.check(provider, "");
    time += 6 * 60_000;
    const other = JSON.parse(JSON.stringify(rest).replaceAll("@example", "-other@example"));
    await report({ ...all, [name]: other });
    const switched = await status.check(provider, "");
    assert.deepEqual([switched.limits, switched.plan], [undefined, undefined]);
  }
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
  const least = (name) => tightest({ limits }, { id: name && "id", name }, now)?.remaining;
  assert.equal(least("Opus 5.6"), 40);
  assert.equal(least("Fable 5.2"), 3.7);
  assert.equal(least("Claude Opus 5.5"), 9);
  assert.equal(least(""), 40, "Nothing is said about an unknown default but what holds for every model");
  assert.equal(tightest(undefined, { id: "opus", name: "Opus" }), undefined);
  // A limit for one model is not about another whose name shares words with it.
  const models = ["GPT-5.3-Codex", "GPT-5.3-Codex-Spark", "GPT-5.3"].map((name) => ({ id: name.toLowerCase(), name }));
  const shared = (scope, model, list = models) => tightest({ models: list, limits: [{ minutes: 10080, remaining: 67 }, { scope, minutes: 300, remaining: 2 }] },
    { id: model.toLowerCase(), name: model }, now).remaining;
  assert.equal(shared("GPT-5.3-Codex-Spark", "GPT-5.3-Codex"), 67);
  assert.equal(shared("GPT-5.3-Codex-Spark", "GPT-5.3-Codex", []), 67);
  assert.equal(shared("GPT-5.3-Codex-Spark", "GPT-5.3-Codex-Spark"), 2);
  assert.equal(shared("GPT-5.3-Codex", "GPT-5.3-Codex-Spark"), 67);
  assert.equal(shared("GPT-5.3", "GPT-5.3-Codex"), 67);
  assert.equal(shared("GPT", "GPT-5.3-Codex"), 2);
  assert.equal(shared("Opus 5", "Opus 5.6"), 67);
  assert.equal(currentLimits({ limits }, now).length, 4, "A window that has reset says nothing");
  assert.equal(windowName(limits[2]), "Week · Fable");
  assert.equal(windowName(limits[0]), "5 hours");
  assert.equal(amountLeft({ remaining: 0.4 }), "<1%");
  assert.equal(amountLeft({ remaining: 99.9 }), "99%");
  assert.equal(resetTime({ reset: now + hour / 2 }, now), "resets in 30 min");
  // The computer's language decides how a day and an hour are written.
  const written = (ms, options) => new Intl.DateTimeFormat(undefined, options).format(ms);
  const clock = (ms) => written(ms, { hour: "numeric", minute: "2-digit" });
  assert.equal(resetTime({ reset: now + 2 * hour }, now), "resets at " + clock(new Date(2026, 11, 22, 18, 0)));
  assert.equal(resetTime({ reset: now + 48 * hour }, now),
    `resets ${written(new Date(2026, 11, 24), { weekday: "short" })} ${clock(new Date(2026, 11, 24, 16, 0))}`);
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
