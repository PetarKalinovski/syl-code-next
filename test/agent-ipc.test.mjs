import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { agentAccounts } from "../desktop/agent-accounts.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { installEditFixture } from "../desktop/edit-fixture.mjs";
import { TurnQueue } from "../src/turn-queue.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { accountField } from "../prototype/agent-choice.mjs";
import { agentDefaults } from "../src/agent-options.mjs";

async function fixture(t, previous = () => { throw new Error("Unexpected resume"); }, taskTools, owner = async () => "", status) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-grants-")));
  const environment = process.env;
  process.env = { HOME: root, PATH: root, TMPDIR: root };
  t.after(() => {
    process.env = environment;
    return rm(root, { recursive: true, force: true });
  });
  const path = join(root, "project");
  await mkdir(path);
  const access = projectAccess();
  await access.choose(root);
  await access.perform("open", root, path);
  const contents = new EventEmitter();
  const events = [];
  contents.send = (name, data) => {
    events.push([name, data]);
    contents.emit(name, data);
  };
  const handlers = {};
  const accounts = agentAccounts(root);
  const trusted = {};
  const approvals = [];
  let checks = 0;
  let pause;
  attachAgents({
    contents, accounts, taskTools, owner, status,
    trusted: (event) => event === trusted,
    ipcMain: { handle: (name, method) => { handlers[name] = method; } },
    async verifyGrant(...args) {
      if (++checks === pause?.check) {
        pause.reached.resolve();
        await pause.released.promise;
      }
      return access.verifyGrant(...args);
    },
    previous,
    confirmUndo: () => true,
    // Local turns never ask. A recorded request fails the test's approvals check.
    approve(info) {
      approvals.push(info);
      return false;
    },
  });
  const request = {
    id: "chat-1", machineId: "local", provider: "Codex", project: { root, path },
    editable: "auto", history: [], text: "Edit the page",
  };
  // Holds an edit turn before its second project check, the last step
  // before its account is resolved again and the CLI launches.
  function hold() {
    checks = 0;
    pause = { check: 2, reached: Promise.withResolvers(), released: Promise.withResolvers() };
    return { reached: pause.reached.promise, release: pause.released.resolve };
  }
  const send = (patch, sender = trusted) =>
    handlers["syl:agent"](sender, { ...request, turnId: randomUUID(), ...patch });
  const select = (patch, sender = trusted) => handlers["syl:file-scope"](sender, { ...request, ...patch });
  const stop = (turnId, id = request.id, sender = trusted) => handlers["syl:stop"](sender, id, turnId);
  return { root, path, accounts, handlers, trusted, approvals, events, send, select, stop, contents, hold,
    reopen: () => access.perform("open", root, path), grant: () => access.verifyGrant(root, path) };
}

// A sign-in kept in a file. Its metadata is part of every scope, so the CLI isn't asked.
async function signInCodex(root) {
  await mkdir(join(root, ".codex"), { recursive: true });
  await writeFile(join(root, ".codex/auth.json"), "synthetic");
}

async function installCodex(root, sessionId = randomUUID()) {
  const record = join(root, "calls");
  await writeFile(join(root, "codex"), `#!/bin/sh
while IFS= read -r line; do :; done
printf '%s\\n' "$*" >> "$PATH/calls"
printf '%s\\n' '{"type":"thread.started","thread_id":"${sessionId}"}' \
  '{"type":"item.completed","item":{"type":"agent_message","text":"Ready"}}' '{"type":"turn.completed"}'
`, { mode: 0o700 });
  return async () => (await readFile(record, "utf8")).trim().split("\n");
}

async function installClaude(root, id) {
  await writeFile(join(root, "claude"), `#!/bin/sh
while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line" >> "$PATH/inputs"; done
printf '%s\\n' "$*" >> "$PATH/calls"
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${id}"}' '{"type":"result","subtype":"success","is_error":false,"result":"Ready","session_id":"${id}"}'
`, { mode: 0o700 });
  return async (name) => (await readFile(join(root, name), "utf8")).trim().split("\n");
}

const files = [{ name: "note.txt", type: "file", mimeType: "text/plain", sizeBytes: 3, bytes: Buffer.from("abc") }];

test("model names belong to the saved profile even if a named sign-in moves during lookup", async (t) => {
  const { root, handlers, trusted, accounts } = await fixture(t);
  const work = join(root, "work");
  await mkdir(work);
  await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: work } }));
  await writeFile(join(work, "models_cache.json"), JSON.stringify({
    models: [{ slug: "coder", display_name: "Work Coder", visibility: "list" }],
  }));
  const { profile } = await handlers["syl:accounts"](trusted, "Codex", "Work");
  const models = (key, sender = trusted) => handlers["syl:models"](sender, "Codex", "Work", key);
  assert.deepEqual(await models(profile, {}), []);
  assert.deepEqual(await models(undefined), []);
  assert.deepEqual(await models(profile), [{ id: "coder", name: "Work Coder" }]);
  const resolve = accounts.resolve;
  accounts.resolve = async (provider, label, previous) => {
    if (previous) await writeFile(join(work, "config.toml"), "# changed");
    return resolve(provider, label, previous);
  };
  assert.deepEqual(await models(profile), []);
  accounts.resolve = resolve;
  assert.deepEqual(await models(profile), []);
  const updated = await handlers["syl:accounts"](trusted, "Codex", "Work");
  assert.deepEqual(await models(updated.profile), [{ id: "coder", name: "Work Coder" }]);
});

test("staged files require a trusted local chat or draft and its own selection scope", async (t) => {
  const { select, send, root, approvals } = await fixture(t);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  const target = { editable: false, id: "draft-2" };
  const { scope } = await select(target);
  assert.match(scope, /^[a-f0-9]{64}$/);
  for (const patch of [
    { id: "chat-2" }, { id: "draft-1" }, { machineId: "pi" }, { project: null },
    { provider: "Claude Code" }, { editable: "auto" }, { options: { ...agentDefaults, model: "other" } },
    { options: { ...agentDefaults, effort: "medium" } }, { options: { ...agentDefaults, remember: true } },
    { expectedScope: undefined }, { expectedScope: "" }, { linkTicket: "unrelated" },
  ]) assert.ok((await send({ ...target, files, expectedScope: scope, ...patch })).error, JSON.stringify(patch));
  assert.deepEqual(approvals, []);
  await assert.rejects(access(join(bin, "calls")), { code: "ENOENT" });
  assert.deepEqual(await select(target, {}), {});
  for (const patch of [{ id: undefined }, { id: "other" }, { machineId: "pi" }])
    assert.deepEqual(await select({ ...target, ...patch }), {});
  const result = await send({ ...target, files, expectedScope: scope });
  assert.equal(result.answer, "Read only");
  assert.match(JSON.parse(await readFile(join(bin, "calls"), "utf8")).input, /"contents":"abc"/);
});

test("staged files cannot use or replace the normal saved session scope", async (t) => {
  let prior;
  const { select, send, root } = await fixture(t, () => prior);
  await signInCodex(root);
  process.env.PATH = await installEditFixture(root);
  const target = { editable: false, options: { ...agentDefaults, remember: true } };
  const first = await send(target);
  prior = first.session;
  assert.ok(prior);
  const { scope } = await select(target);
  assert.ok((await send({ ...target, files, expectedScope: first.scope })).error);
  assert.ok((await send({ ...target, expectedScope: scope })).error);
  const result = await send({ ...target, files, expectedScope: scope });
  assert.equal(result.answer, "Read only");
  assert.deepEqual(result.session, first.session);
  assert.equal(result.scope, first.scope);
});

test("read-only staged files recheck the account, reopened folder and profile settings before launch", async (t) => {
  const { select, send, root, path, reopen, accounts } = await fixture(t);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  const profile = join(root, "profile"), other = join(root, "other");
  await mkdir(profile);
  await mkdir(other);
  await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: profile, Other: other } }));
  const target = { editable: false, options: { ...agentDefaults, account: "Work" } };
  const { scope } = await select(target);
  const request = { ...target, files, expectedScope: scope };
  assert.ok((await send({ ...request, options: { ...target.options, account: "Other" } })).error);
  await rename(path, path + "-old");
  await mkdir(path);
  await reopen();
  assert.ok((await send(request)).error);
  const next = await select(target);
  const resolve = accounts.resolve;
  accounts.resolve = async (provider, label, expected) => {
    const result = await resolve(provider, label, expected);
    if (expected) await writeFile(join(profile, "config.toml"), "fixture");
    return result;
  };
  assert.match((await send({ ...request, expectedScope: next.scope })).error, /select the files again/i);
  await assert.rejects(access(join(bin, "calls")), { code: "ENOENT" });
  accounts.resolve = resolve;
  const fresh = await select(target);
  assert.equal((await send({ ...request, expectedScope: fresh.scope })).answer, "Read only");
  assert.equal(JSON.parse(await readFile(join(bin, "calls"), "utf8")).account, profile);
});

for (const [provider, account, directory, cache] of [
  ["Codex", "", ".codex", "auth.json"], ["Claude Code", "Work", "profile", ".credentials.json"],
]) {
  for (const timing of ["after selection", "before launch"]) {
    for (const change of ["changed", "removed"]) {
      test(provider + " blocks staged files when the login is " + change + " " + timing, async (t) => {
        const { root, path, select, send, approvals, hold } = await fixture(t);
        const bin = await installEditFixture(root);
        process.env.PATH = bin;
        await writeFile(join(path, ".fixture"), bin);
        const profile = join(root, directory);
        const login = join(profile, cache);
        await mkdir(profile);
        if (account) await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ [provider]: { [account]: profile } }));
        await writeFile(login, "fixture");
        const target = { provider, options: { ...agentDefaults, account } };
        const selection = await select(target);
        assert.deepEqual(Object.keys(selection), ["scope"]);
        assert.match(selection.scope, /^[a-f0-9]{64}$/);
        const update = () => change === "removed" ? rm(login) : writeFile(login, "different fixture");
        if (timing === "after selection") await update();
        const paused = timing === "before launch" && hold();
        const pending = send({ ...target, files, expectedScope: selection.scope });
        if (paused) {
          await paused.reached;
          await update();
          paused.release();
        }
        const result = await pending;
        await assert.rejects(access(join(bin, "calls")), { code: "ENOENT" });
        assert.equal(approvals.length, 0);
        assert.match(result.error, /select the files again/i);
        assert.equal(result.interrupted, false);
      });
    }
  }
}

test("untrusted, remote, ungranted and projectless edit requests never launch", async (t) => {
  const { send, approvals, handlers, root, events } = await fixture(t);
  assert.match((await send({}, {})).error, /computer/);
  assert.match((await handlers["syl:accounts"]({}, "Claude Code")).error, /local/);
  for (const patch of [
    { machineId: "pi" }, { machineId: "fedora" }, { project: null }, { editable: "true" }, { editable: true },
    { editable: "Full access" }, { project: null, editable: "full" },
    { provider: "other" }, { project: { root, path: root } },
    { options: { ...agentDefaults, model: "--override" } },
    { options: { ...agentDefaults, account: "unknown" } },
    { options: { ...agentDefaults, accountHome: "/etc" } },
    { editable: false, project: null, options: { ...agentDefaults, remember: true } },
  ]) assert.ok((await send(patch)).error);
  assert.deepEqual(approvals, []);
  assert.deepEqual(events, []);
});

test("an edit starts without approval, refuses a second run and stops if its directory is replaced first", async (t) => {
  const { send, events, approvals, path, hold, root, handlers } = await fixture(t);
  assert.equal(handlers["syl:review-turn"], undefined);
  const calls = await installCodex(root);
  for (const editable of ["auto", "full"]) {
    assert.equal((await send({ editable })).answer, "Ready");
  }
  assert.deepEqual((await calls()).map((line) => line.split(" ").slice(0, 3).join(" ")),
    ["exec --ephemeral --approve-for-me", "exec --ephemeral --dangerously-bypass-approvals-and-sandbox"]);
  events.length = 0;
  const paused = hold();
  const pending = send();
  await paused.reached;
  assert.match((await send()).error, /Wait/);
  await rename(path, path + "-old");
  await mkdir(path);
  paused.release();
  assert.match((await pending).error, /changed/);
  assert.deepEqual(approvals, []);
  assert.deepEqual(events, []);
  assert.equal((await calls()).length, 2);
});

for (const change of ["symlink", "replacement", "remapped"]) {
  test("changing the selected account before launch blocks it — " + change, async (t) => {
    const { root, send, hold } = await fixture(t);
    const profile = join(root, "profile");
    const other = join(root, "other");
    const config = join(root, "agent-accounts.json");
    const called = join(root, "called");
    await mkdir(profile);
    await mkdir(other);
    await writeFile(config, JSON.stringify({ Codex: { Work: profile } }));
    await writeFile(join(root, "codex"), '#!/bin/sh\n: > "$PATH/called"\nexit 1\n', { mode: 0o700 });
    const paused = hold();
    const run = send({ options: { ...agentDefaults, account: "Work" } });
    await paused.reached;
    if (change === "remapped") {
      await writeFile(config, JSON.stringify({ Codex: { Work: other } }));
    } else {
      await rename(profile, profile + "-old");
      if (change === "symlink") await symlink(other, profile);
      else await mkdir(profile);
    }
    paused.release();
    const result = await run;
    await assert.rejects(access(called), { code: "ENOENT" });
    assert.match(result.error, /account profile/);
  });
}

for (const change of ["project", "account", "neither"]) {
  test("launch after the final account lookup when the replaced directory is " + change, async (t) => {
    const { root, path, send, accounts } = await fixture(t);
    const profile = join(root, "profile");
    const called = join(root, "called");
    await mkdir(profile);
    await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ Codex: { Work: profile } }));
    await writeFile(join(root, "codex"), '#!/bin/sh\n: > "$PATH/called"\nexit 1\n', { mode: 0o700 });
    const resolve = accounts.resolve;
    let lookups = 0;
    accounts.resolve = async (...args) => {
      const result = await resolve(...args);
      if (++lookups === 2 && change !== "neither") {
        const target = change === "project" ? path : profile;
        await rename(target, target + "-before");
        await mkdir(target);
      }
      return result;
    };
    const { error } = await send({ options: { ...agentDefaults, account: "Work" } });
    assert.equal(lookups, 2);
    if (change === "neither") {
      await access(called);
    } else {
      await assert.rejects(access(called), { code: "ENOENT" });
      assert.match(error, /changed/);
    }
  });
}

test("a Claude notebook edit and a subagent's edit appear in change review and can be undone", async (t) => {
  const { root, path, send, handlers, trusted } = await fixture(t);
  const notebook = join(path, "notes.ipynb");
  const plan = join(path, "plan.txt");
  await writeFile(notebook, '{"cells": []}\n');
  await writeFile(plan, "Original plan\n");
  const use = (id, name, input, parent) => ({ type: "assistant", ...(parent && { parent_tool_use_id: parent }),
    message: { content: [{ type: "tool_use", id, name, input }] } });
  const done = (id, parent) => ({ type: "user", ...(parent && { parent_tool_use_id: parent }),
    message: { content: [{ type: "tool_result", tool_use_id: id }] } });
  const lines = [
    [use("book", "NotebookEdit", { notebook_path: notebook }), done("book")],
    [use("agent", "Agent", {}), use("sub", "Edit", { file_path: plan }, "agent"), done("sub", "agent"),
      { type: "result", subtype: "success", is_error: false, result: "Done" }],
  ].map((events) => events.map((event) => JSON.stringify(event)));
  // Each file changes before the tool result that reports it.
  await writeFile(join(root, "claude"), `#!${process.execPath}
const fs = require("node:fs");
fs.readFileSync(0);
const [first, second] = ${JSON.stringify(lines)};
fs.writeFileSync(${JSON.stringify(notebook)}, '{"cells": ["new"]}\\n');
for (const line of first) console.log(line);
fs.writeFileSync(${JSON.stringify(plan)}, "Subagent plan\\n");
for (const line of second) console.log(line);
`, { mode: 0o700 });
  const reply = await send({ provider: "Claude Code", editable: "auto" });
  assert.equal(reply.answer, "Done");
  assert.deepEqual(reply.review.files, [{ path: "notes.ipynb", kind: "Modified" }, { path: "plan.txt", kind: "Modified" }]);
  for (const index of [0, 1]) {
    assert.deepEqual(await handlers["syl:review"](trusted, "undo", reply.review.token, index, { root, path }), { undone: true });
  }
  assert.equal(await readFile(notebook, "utf8"), '{"cells": []}\n');
  assert.equal(await readFile(plan, "utf8"), "Original plan\n");
});

test("a valid turn ID is required and every progress update identifies the turn", async (t) => {
  const { send, events, root } = await fixture(t);
  const calls = await installCodex(root);
  const request = { editable: false, project: null };
  for (const turnId of [undefined, null, "turn-1", 42]) {
    assert.ok((await send({ ...request, turnId })).error);
  }
  const turnId = randomUUID();
  const first = await send({ ...request, turnId });
  assert.equal(first.answer, "Ready");
  assert.match(first.scope, /^[a-f0-9]{64}$/);
  assert.equal(first.session, undefined);
  assert.deepEqual(events, [
    ["syl:progress", { id: "chat-1", turnId, action: "Working" }],
    ["syl:progress", { id: "chat-1", turnId, reset: true, delta: "Ready" }],
  ]);
  const second = await send({ ...request, expectedScope: first.scope });
  assert.equal(second.answer, "Ready");
  assert.equal(second.scope, first.scope);
  assert.equal((await calls()).length, 2);
});

for (const provider of ["Codex", "Claude Code"]) {
  for (const failure of [false, true]) {
    test(provider + " preserves a projectless " + (failure ? "failure" : "reply") + " when stopped during cleanup", async (t) => {
      const { root, send, stop } = await fixture(t);
      const bin = await installEditFixture(root);
      process.env.PATH = bin;
      if (failure) await writeFile(join(bin, "fail"), "");
      const work = new TurnQueue();
      const turn = work.begin("Check the page");
      const spawn = ChildProcess.prototype.spawn;
      let accepted;
      t.mock.method(ChildProcess.prototype, "spawn", function (options) {
        const result = spawn.call(this, options);
        this.once("spawn", () => this.once("close", () => {
          work.stop(turn, { text: "Replacement" });
          accepted = stop(turn.turnId);
        }));
        return result;
      });
      const response = await send({ turnId: turn.turnId, text: turn.text, provider, project: null, editable: false });
      assert.equal(accepted, false);
      assert.equal(response.stopped, undefined);
      if (failure) assert.match(response.error, /couldn’t reply/);
      else assert.equal(response.answer, "Read only");
      // It follows the answer. After a failure it waits for the user.
      assert.deepEqual(work.finish(turn, response, ""), failure ? { draft: "Replacement" } : { draft: "", advance: true, scope: response.scope });
      assert.deepEqual(work.snapshot(), failure ? { ended: { status: "Failed", error: work.error }, queue: [turn.text] } : { queue: ["Replacement"] });
    });
  }
}

for (const provider of ["Codex", "Claude Code"]) {
  for (const outcome of ["success", "failure", "cancellation"]) {
    test(provider + " releases a replacement once the reply has ended — " + outcome, async (t) => {
      const { root, send, stop } = await fixture(t);
      const bin = await installEditFixture(root);
      process.env.PATH = bin;
      const cancelled = outcome === "cancellation";
      if (cancelled) await writeFile(join(bin, "hold"), "");
      if (outcome === "failure") await writeFile(join(bin, "fail"), "");
      const work = new TurnQueue();
      const turn = work.begin("Original");
      let accepted, exit;
      const spawn = ChildProcess.prototype.spawn;
      t.mock.method(ChildProcess.prototype, "spawn", function (options) {
        const result = spawn.call(this, options);
        const replace = () => {
          if (!work.stop(turn, { text: "Replacement" })) return;
          accepted = stop(turn.turnId);
        };
        if (!cancelled) {
          // Model a successful signal request that loses to a natural exit.
          // Keep the real CLI's output and exit status, even if exit precedes data.
          const kill = process.kill;
          t.mock.method(process, "kill", (pid, signal) =>
            pid === -this.pid && signal === "SIGKILL" ? true : kill(pid, signal));
          this.once("exit", replace);
        }
        this.stdout.once("data", replace);
        this.once("exit", (code, signal) => { exit = [code, signal]; });
        return result;
      });
      const response = await send({ turnId: turn.turnId, text: turn.text, provider, project: null, editable: false });
      assert.equal(accepted, true);
      const result = work.finish(turn, response, "");
      if (cancelled) {
        assert.deepEqual(exit, [null, "SIGKILL"]);
        assert.equal(response.stopped, true);
        assert.deepEqual(result, { draft: "", advance: true, scope: response.scope });
        assert.deepEqual(work.snapshot().queue, ["Replacement"]);
        assert.equal(work.finish(turn, response, ""), undefined);
      } else {
        assert.deepEqual(exit, [outcome === "success" ? 0 : 3, null]);
        assert.deepEqual(result, { draft: "", advance: true, scope: response.scope });
        assert.deepEqual(work.snapshot().queue, ["Replacement"]);
        assert.equal(response.answer, outcome === "success" ? "Read only" : undefined);
        // Without an answer it counts as stopped, however the CLI ended.
        assert.equal(response.stopped, outcome === "success" ? undefined : true);
      }
    });
  }
}

// CLI launchers can exit before a worker closes its inherited stdout.
async function holdOutput(bin, provider, failure) {
  const file = join(bin, provider === "Codex" ? "codex" : "claude");
  const release = join(bin, "release");
  const worker = `
    const fs = require("node:fs");
    const gate = process.argv[1];
    const watcher = fs.watch(require("node:path").dirname(gate), check);
    function check() { if (fs.existsSync(gate)) watcher.close(); }
    check();
    setTimeout(() => process.exit(1), 5000).unref();
  `;
  const cli = await readFile(file, "utf8");
  await writeFile(file, cli + `
    require("node:child_process").spawn(process.execPath,
      ["-e", ${JSON.stringify(worker)}, ${JSON.stringify(release)}],
      { stdio: ["ignore", "inherit", "ignore"] }).unref();
    process.exitCode = ${failure ? 1 : 0};
  `);
  return () => writeFile(release, "");
}

for (const provider of ["Codex", "Claude Code"]) {
  for (const failure of [false, true]) {
    test(provider + " keeps the chat busy after exit " + Number(failure) + " while stdout is held", async (t) => {
      const { root, send, stop } = await fixture(t);
      const bin = await installEditFixture(root);
      process.env.PATH = bin;
      const release = await holdOutput(bin, provider, failure);
      const work = new TurnQueue();
      const turn = work.begin("Check the page");
      const exited = Promise.withResolvers();
      let closed = false;
      const spawn = ChildProcess.prototype.spawn;
      t.mock.method(ChildProcess.prototype, "spawn", function (options) {
        const result = spawn.call(this, options);
        this.once("exit", exited.resolve);
        this.once("close", () => { closed = true; });
        return result;
      });
      const request = { provider, project: null, editable: false };
      const run = send({ ...request, turnId: turn.turnId, text: turn.text });
      try {
        assert.equal(await Promise.race([exited.promise, run]), Number(failure));
        await setImmediate();
        assert.equal(closed, false);
        assert.match((await send(request)).error, /Wait/);
        work.stop(turn, { text: "Replacement" });
        assert.equal(stop(turn.turnId), false);
      } finally {
        await release();
        await run;
      }
      const response = await run;
      assert.equal(closed, true);
      assert.equal(response.stopped, undefined);
      if (failure) assert.match(response.error, /couldn’t reply/);
      else assert.equal(response.answer, "Read only");
      // It follows the answer. After a failure it waits for the user.
      assert.deepEqual(work.finish(turn, response, ""), failure ? { draft: "Replacement" } : { draft: "", advance: true, scope: response.scope });
      assert.deepEqual(work.snapshot(), failure ? { ended: { status: "Failed", error: work.error }, queue: [turn.text] } : { queue: ["Replacement"] });
    });
  }
}

test("a stopped reply keeps its session, and a failed one only if the agent got somewhere", async (t) => {
  let saved;
  const { root, send, stop, contents } = await fixture(t, () => saved);
  await signInCodex(root);
  const id = randomUUID();
  // It says who it is, works if there's a "work" file, and then fails or waits to be stopped.
  await writeFile(join(root, "codex"), `#!/bin/sh
while IFS= read -r line; do :; done
printf '%s\\n' "$*" >> "$PATH/calls"
echo '{"type":"thread.started","thread_id":"${id}"}'
if [ -e "$PATH/work" ]; then echo '{"type":"item.started","item":{"type":"command_execution","id":"1"}}'; fi
if [ -e "$PATH/fail" ]; then exit 3; fi
/bin/sleep 30
`, { mode: 0o700 });
  const request = { options: { ...agentDefaults, remember: true } };
  await writeFile(join(root, "work"), "");
  const turnId = randomUUID();
  const running = send({ ...request, turnId });
  while ((await once(contents, "syl:progress"))[0].action !== "Running a command");
  assert.equal(stop(turnId), true);
  const stopped = await running;
  assert.deepEqual([stopped.stopped, stopped.interrupted, stopped.session.id], [true, true, id]);

  // The next message goes on in it.
  saved = stopped.session;
  await writeFile(join(root, "fail"), "");
  const failed = await send(request);
  assert.match(failed.error, /couldn’t reply/);
  assert.deepEqual([failed.stopped, failed.session], [undefined, saved]);
  const calls = (await readFile(join(root, "calls"), "utf8")).trim().split("\n");
  assert.ok(!calls[0].includes("resume") && calls[1].includes("resume " + id));

  // One that fails without doing anything may be broken, so the message after it starts anew.
  await rm(join(root, "work"));
  const broken = await send(request);
  assert.deepEqual([broken.interrupted, broken.session], [true, undefined]);
});

for (const timing of ["before exit notification", "during file comparison"]) {
  test("a stop " + timing + " keeps the completed edit and its review", async (t) => {
    const { send, stop, root } = await fixture(t);
    await writeFile(join(root, "codex"), `#!/bin/sh
while IFS= read -r line; do :; done
echo "done" > note.txt
echo '{"type":"item.completed","item":{"type":"file_change","status":"completed","changes":[{"path":"note.txt","kind":"add"}]}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Changed"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o700 });
    const turnId = randomUUID();
    let accepted;
    const spawn = ChildProcess.prototype.spawn;
    t.mock.method(ChildProcess.prototype, "spawn", function (options) {
      const result = spawn.call(this, options);
      if (timing === "before exit notification" && this.spawnfile === join(root, "codex"))
        this.once("exit", () => { accepted = stop(turnId); });
      if (timing === "during file comparison" && this.spawnargs.at(-1) === "changes")
        this.once("spawn", () => { accepted = stop(turnId); });
      return result;
    });
    const response = await send({ turnId });
    assert.equal(accepted, timing === "before exit notification");
    assert.equal(response.answer, "Changed");
    assert.equal(response.stopped, undefined);
    assert.deepEqual(response.review.files, [{ path: "note.txt", kind: "Added" }]);
  });
}

test("only the trusted, matching turn can stop it before launch, and its successor runs normally", async (t) => {
  const { send, stop, hold, root, events } = await fixture(t);
  const calls = await installCodex(root);
  const turnId = randomUUID();
  const paused = hold();
  const pending = send({ turnId });
  await paused.reached;
  assert.equal(stop(turnId, "chat-1", {}), false);
  assert.equal(stop(turnId, "chat-2"), false);
  assert.equal(stop(undefined), false);
  assert.equal(stop(randomUUID()), false);
  assert.equal(stop(turnId), true);
  assert.equal(stop(turnId), false);
  paused.release();
  const result = await pending;
  assert.equal(result.stopped, true);
  assert.equal(result.interrupted, false);
  assert.match(result.scope, /^[a-f0-9]{64}$/);
  assert.match(result.error, /Stopped/);
  assert.doesNotMatch(result.error, /edits before retrying/);
  await assert.rejects(access(join(root, "calls")), { code: "ENOENT" });

  const second = await send({ expectedScope: result.scope, text: "Edit something else" });
  assert.equal(second.answer, "Ready");
  assert.equal(stop(turnId), false);
  assert.deepEqual(events.map(([, update]) => update.action).filter(Boolean), ["Working"]);
  assert.equal((await calls()).length, 1);
});

test("stopping a running edit warns about possible changes and holds the chat until exit", async (t) => {
  const { send, stop, contents, root, path, events } = await fixture(t);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  await writeFile(join(path, ".fixture"), bin);
  await writeFile(join(bin, "hold"), "");
  const turnId = randomUUID();
  const working = once(contents, "syl:progress");
  const running = send({ turnId });
  assert.deepEqual(await working, [{ id: "chat-1", turnId, action: "Working" }]);
  assert.equal(stop(turnId), true);
  assert.equal(stop(turnId), false);
  assert.match((await send()).error, /Wait/);
  const result = await running;
  assert.equal(result.interrupted, true);
  assert.equal(result.stopped, true);
  assert.match(result.error, /Stopped.*edits before retrying/);
  // The chat keeps the stopped message, so it also has to know whose account got it.
  assert.equal(result.unverified, true);
  assert.equal(events.length, 1);
  await rm(join(bin, "hold"));
  const reply = await send({ expectedScope: result.scope });
  assert.equal(stop(turnId), false);
  assert.equal(reply.answer, "Updated sample.txt");
  assert.equal(await readFile(join(path, "sample.txt"), "utf8"), "Codex edit");
  assert.equal(reply.scope, result.scope);
  assert.equal(reply.stopped, undefined);
});

for (const reason of ["did-start-navigation", "destroyed", "render-process-gone"]) {
  test(reason + " abandons a turn before launch without reporting an explicit stop", async (t) => {
    const { send, stop, contents, hold, events, root } = await fixture(t);
    await installCodex(root);
    const turnId = randomUUID();
    const paused = hold();
    const pending = send({ turnId });
    await paused.reached;
    contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    contents.emit("did-start-navigation", { isMainFrame: false });
    assert.equal(stop(randomUUID()), false);
    contents.emit(reason, { isMainFrame: true });
    assert.equal(stop(turnId), false);
    assert.match((await send()).error, /Wait/);
    paused.release();
    const result = await pending;
    assert.match(result.error, /Stopped/);
    assert.equal(result.stopped, undefined);
    assert.equal(result.abandoned, true);
    assert.equal(events.length, 0);
    await assert.rejects(access(join(root, "calls")), { code: "ENOENT" });
  });
}

for (const change of ["reopened replacement project", "remapped account"]) {
  test("queued edits stop before launch after a " + change, async (t) => {
    const { send, root, path, approvals, reopen } = await fixture(t);
    const calls = await installCodex(root);
    const profile = join(root, "profile");
    const config = join(root, "agent-accounts.json");
    await mkdir(profile);
    await writeFile(config, JSON.stringify({ Codex: { Work: profile } }));
    const options = { ...agentDefaults, account: "Work" };
    const first = await send({ options });
    assert.equal(first.answer, "Ready");
    if (change === "remapped account") {
      const other = join(root, "other");
      await mkdir(other);
      await writeFile(config, JSON.stringify({ Codex: { Work: other } }));
    } else {
      await rename(path, path + "-old");
      await mkdir(path);
      await reopen();
    }
    const result = await send({ options, expectedScope: first.scope });
    assert.match(result.error, /changed/);
    assert.equal(result.scope, undefined);
    assert.equal(approvals.length, 0);
    assert.equal((await calls()).length, 1);
  });
}

test("queued requests must keep the same provider, project, permissions and agent options", async (t) => {
  const { root, send, approvals } = await fixture(t);
  const calls = await installCodex(root);
  const { scope } = await send({ editable: false });
  for (const change of [
    { project: null }, { provider: "Claude Code" }, { editable: "auto" }, { editable: "full" },
    { options: { ...agentDefaults, model: "other" } },
    { options: { ...agentDefaults, effort: "medium" } },
    { options: { ...agentDefaults, remember: true } },
    { expectedScope: null }, { expectedScope: "" },
  ]) {
    const result = await send({ editable: false, expectedScope: scope, ...change });
    assert.match(result.error, /changed/);
  }
  assert.equal(approvals.length, 0);
  assert.equal((await calls()).length, 1);
  // Syl can correct an effort in between. Everything else still has to be the same.
  const corrected = { editable: false, expectedScope: scope, expectedEffort: "", options: { ...agentDefaults, effort: "high" } };
  for (const change of [
    { project: null }, { editable: "auto" }, { expectedEffort: "low" }, { expectedEffort: undefined },
    { options: { ...agentDefaults, effort: "high", model: "other" } },
  ]) assert.match((await send({ ...corrected, ...change })).error, /changed/, JSON.stringify(change));
  assert.equal((await calls()).length, 1);
  const next = await send(corrected);
  assert.equal(next.answer, "Ready");
  assert.notEqual(next.scope, scope);
});

test("saved sessions require the same sign-in and verified project, including on upgrade", async (t) => {
  const id = randomUUID();
  const { root, path, send, grant } = await fixture(t, () => ({ scope, id }));
  await signInCodex(root);
  const { device, inode } = await grant();
  const fields = [path, device, inode, "Codex", null, "", "", "", false];
  let scope = createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  const calls = await installCodex(root, id);
  const request = { editable: false, options: { ...agentDefaults, remember: true } };
  assert.match((await send(request)).error, /fresh session/);
  await assert.rejects(calls(), { code: "ENOENT" });
  const { sessionScope } = await import("../desktop/agent-ipc.mjs");
  scope = sessionScope({ path, device, inode }, "Codex", undefined, request.options, false);
  const reply = await send(request);
  assert.equal(reply.answer, "Ready");
  assert.deepEqual(reply.session, { scope, id });
  assert.equal(reply.scope, scope);
  assert.ok((await calls())[0].includes("resume " + id));
  // A session the CLI deleted ran nothing, so the page can send the message once more without it.
  await writeFile(join(root, "codex"), `#!/bin/sh
while IFS= read -r line; do :; done
printf '%s\\n' 'no rollout found for thread id ${id}' >&2
exit 1
`, { mode: 0o700 });
  assert.equal((await send(request)).unopened, true);
  await writeFile(join(root, "codex"), "#!/bin/sh\nwhile IFS= read -r line; do :; done\nexit 1\n", { mode: 0o700 });
  assert.equal((await send(request)).unopened, undefined);
});

for (const [label, legacy] of [["Ask to edit", true], ["the read-only default", false]]) {
  test("an Auto chat starts over a session saved under " + label + " and refuses any other identity", async (t) => {
    let saved;
    const { root, send, grant } = await fixture(t, () => saved);
    const id = randomUUID();
    await signInCodex(root);
    const calls = await installCodex(root, id);
    const { sessionScope } = await import("../desktop/agent-ipc.mjs");
    const project = await grant();
    const options = { ...agentDefaults, remember: true };
    saved = { id: randomUUID(), scope: sessionScope(project, "Codex", undefined, options, legacy) };
    for (const changed of [{ options: { ...options, model: "other" } }, { editable: "full", options }]) {
      assert.match((await send(changed)).error, /fresh session/);
    }
    await assert.rejects(calls(), { code: "ENOENT" });
    const reply = await send({ options, history: [{ role: "user", text: "Earlier question" }] });
    assert.equal(reply.answer, "Ready");
    assert.deepEqual(reply.session, { id, scope: sessionScope(project, "Codex", undefined, options, "auto") });
    assert.doesNotMatch((await calls())[0], /resume/);
  });
}

test("a session never continues under a replaced sign-in that leaves no trace in the profile", async (t) => {
  let saved, who = "first@example.invalid", asked = 0;
  const { root, send } = await fixture(t, () => saved, undefined, async (provider, home) => {
    assert.deepEqual([provider, home], ["Claude Code", undefined]);
    asked++;
    if (who instanceof Error) throw who;
    return who;
  });
  const id = randomUUID();
  const lines = await installClaude(root, id);
  const request = { provider: "Claude Code", options: { ...agentDefaults, remember: true }, history: [{ role: "user", text: "Earlier question" }] };
  const first = await send(request);
  assert.deepEqual([first.answer, first.unverified], ["Ready", undefined]);
  assert.doesNotMatch((await lines("calls"))[0], /--no-session-persistence/);
  assert.notEqual(first.session.scope, first.scope);
  assert.doesNotMatch(JSON.stringify(first), /example/);
  saved = first.session;
  assert.equal((await send(request)).answer, "Ready");
  assert.match((await lines("calls"))[1], new RegExp("--resume " + id));
  // Same folder, same settings file, another account in the keychain.
  who = "second@example.invalid";
  const replaced = await send(request);
  assert.match(replaced.error, /sign-in changed.*fresh session/);
  assert.equal((await lines("calls")).length, 2, "Nothing is sent");
  // The conversation is as private as its session. A new model, effort or
  // access starts a new session but not a new conversation.
  assert.match(first.owner, /^[a-f0-9]{64}$/);
  for (const change of [{ options: { ...request.options, model: "sonnet" } }, { options: { ...request.options, effort: "low" } },
    { editable: "full" }, { options: agentDefaults }, { project: null, editable: false, options: agentDefaults }]) {
    const reply = await send({ ...request, ...change, owner: first.owner });
    assert.deepEqual([reply.moved, /another account now, so nothing was sent/.test(reply.error)], [true, true], JSON.stringify(change));
  }
  who = "";
  const unsure = await send({ ...request, owner: first.owner });
  assert.deepEqual([unsure.moved, /couldn’t check who is signed in.*nothing was sent/.test(unsure.error)], [undefined, true]);
  assert.equal((await lines("calls")).length, 2, "Nothing is sent");
  who = "first@example.invalid";
  assert.equal((await send({ ...request, options: { ...request.options, model: "sonnet" }, previous: undefined, owner: first.owner })).error,
    "The project or sign-in changed. Start a fresh session in agent settings.");
  // Nobody can say whose it is: carry on without it and don't save another.
  for (const unknown of ["", new Error("PRIVATE")]) {
    who = unknown;
    const reply = await send(request);
    assert.deepEqual([reply.answer, reply.session], ["Ready", undefined]);
    assert.doesNotMatch((await lines("calls")).at(-1), /--resume/);
    // The CLI stores no session nobody will use, and the chat can tell it has no known owner.
    assert.match((await lines("calls")).at(-1), /--no-session-persistence/);
    assert.deepEqual([reply.owner, reply.unverified], [undefined, true]);
    assert.match((await lines("inputs")).at(-1), /Earlier question/);
  }
  // A session saved before accounts were checked starts over once.
  who = "first@example.invalid";
  saved = { id, scope: first.scope };
  const renewed = await send(request);
  assert.deepEqual([renewed.answer, renewed.session], ["Ready", first.session]);
  assert.doesNotMatch((await lines("calls")).at(-1), /--resume/);
  // Without a session too, the answer names the account the next message may go to.
  asked = 0;
  const plain = await send({ ...request, options: agentDefaults, owner: first.owner });
  assert.deepEqual([plain.answer, plain.owner, asked], ["Ready", first.owner, 1]);
  assert.deepEqual([(await send({ ...request, provider: "Antigravity" })).error, asked], ["Antigravity can’t keep a session.", 1]);
});

test("an account signed in while a message is being prepared gets neither the conversation nor its session", async (t) => {
  let saved, who = "first@example.invalid", granting;
  const taskTools = { async grant() { granting?.(); } };
  const { root, send, hold } = await fixture(t, () => saved, taskTools, async () => who);
  const id = randomUUID();
  const lines = await installClaude(root, id);
  const request = { provider: "Claude Code", options: { ...agentDefaults, remember: true }, taskKey: randomUUID(),
    history: [{ role: "user", text: "Earlier question" }] };
  const { session, owner } = await send(request);
  saved = session;
  // The other account is signed in during the last project check, or even later.
  const during = async (patch, change) => {
    const held = hold();
    const reply = send({ ...request, ...patch });
    await held.reached;
    change();
    held.release();
    return reply;
  };
  const replaced = () => { who = "second@example.invalid"; };
  for (const change of [replaced, () => { granting = replaced; }]) {
    for (const [patch, error] of [[{ owner }, /another account now, so nothing was sent/], [{}, /sign-in changed.*fresh session/]]) {
      who = "first@example.invalid";
      granting = undefined;
      const reply = await during(patch, change);
      assert.equal(who, "second@example.invalid");
      assert.equal(reply.answer, undefined, "Nothing may reach the other account");
      assert.match(reply.error, error);
      assert.ok(!reply.interrupted);
    }
  }
  assert.equal((await lines("calls")).length, 1, "Nothing is sent");
  // The same account goes on with its session.
  who = "first@example.invalid";
  granting = undefined;
  assert.equal((await during({ owner }, () => {})).answer, "Ready");
  assert.match((await lines("calls"))[1], new RegExp("--resume " + id));
});

test("an account signed in while files are copied gets nothing, and a refused message leaves no copy", async (t) => {
  let saved, who = "first@example.invalid", temporary;
  const actual = process.env, { TMPDIR } = actual;
  const { root, send, select } = await fixture(t, () => saved, undefined, async () => {
    temporary = (await readdir(root)).filter((name) => name.startsWith("syl-"));
    return who;
  });
  actual.TMPDIR = root;
  t.after(() => TMPDIR === undefined ? delete actual.TMPDIR : actual.TMPDIR = TMPDIR);
  const calls = await installCodex(root);
  const request = { options: { ...agentDefaults, remember: true } };
  const { session, owner } = await send(request);
  saved = session;
  const { scope } = await select(request);
  const attached = (change) => ({ ...request, expectedScope: scope, files: [{ name: "data.bin", type: "file",
    mimeType: "application/octet-stream", sizeBytes: 3, get bytes() { change(); return Buffer.from([0, 1, 2]); } }] });
  for (const [patch, error] of [[{ owner }, /another account now, so nothing was sent/], [{}, /sign-in changed.*fresh session/]]) {
    who = "first@example.invalid";
    const reply = await send({ ...attached(() => { who = "second@example.invalid"; }), ...patch });
    assert.equal(who, "second@example.invalid");
    assert.equal(reply.answer, undefined, "Nothing may reach the other account");
    assert.match(reply.error, error);
    assert.ok(!reply.interrupted);
  }
  assert.equal((await calls()).length, 1);
  who = "first@example.invalid";
  assert.equal((await send({ ...attached(() => {}), owner })).answer, "Ready");
  assert.match((await calls())[1], new RegExp("resume.*" + session.id));
  // The question comes once everything is in place, also for a chat's own folder.
  assert.match(temporary.join(), /^syl-attachments-/);
  assert.equal((await send({ project: null, editable: false })).answer, "Ready");
  assert.match(temporary.join(), /^syl-chat-/);
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith("syl-")), []);
});

test("a reply's limits come with the account that wrote it", async (t) => {
  const updates = [];
  let who = "first@example.invalid";
  const { root, send } = await fixture(t, undefined, undefined, async () => who, { update: (...args) => updates.push(args) });
  await installClaude(root, randomUUID());
  const first = await send({ provider: "Claude Code" });
  who = "second@example.invalid";
  const second = await send({ provider: "Claude Code" });
  assert.deepEqual(updates.map(([, , owner]) => owner), [first.owner, second.owner]);
  assert.notEqual(first.owner, second.owner);
  // A sign-in kept in a file has a profile of its own.
  await signInCodex(root);
  await installCodex(root);
  await send({});
  assert.equal(updates[2][2], undefined);
  assert.notEqual(updates[2][0], updates[1][0]);
});

test("an effort nobody could check is left out, and the chat's scope and session stay", async (t) => {
  let saved;
  const { root, send } = await fixture(t, () => saved);
  await signInCodex(root);
  const id = randomUUID();
  const calls = await installCodex(root, id);
  const request = { options: { ...agentDefaults, effort: "ultra", remember: true } };
  const first = await send({ ...request, leaveEffort: true });
  assert.equal(first.answer, "Ready");
  assert.doesNotMatch((await calls())[0], /model_reasoning_effort/);
  // Once it is known to fit, the next message in the queue sends it in the same session.
  saved = first.session;
  const next = await send({ ...request, expectedScope: first.scope });
  assert.deepEqual([next.answer, next.scope], ["Ready", first.scope]);
  const call = (await calls())[1];
  assert.match(call, /model_reasoning_effort="ultra"/);
  assert.match(call, new RegExp("resume.*" + id));
});

test("a message can be stopped while the CLI is asked who is signed in", async (t) => {
  const asking = Promise.withResolvers(), answer = Promise.withResolvers();
  const { root, send, stop } = await fixture(t, () => undefined, undefined, () => {
    asking.resolve();
    return answer.promise;
  });
  const lines = await installClaude(root, randomUUID());
  const turnId = randomUUID();
  const reply = send({ provider: "Claude Code", turnId });
  await asking.promise;
  assert.equal(await stop(turnId), true);
  answer.resolve("first@example.invalid");
  const { error, stopped, interrupted } = await reply;
  assert.deepEqual([error, stopped, interrupted], ["Stopped.", true, false]);
  await assert.rejects(lines("calls"), { code: "ENOENT" });
});

test("local profiles stay provider-specific and unavailable paths never become default sign-ins", async (t) => {
  const { accounts, root, path, handlers, trusted } = await fixture(t);
  const file = join(root, "agent-accounts.json");
  assert.deepEqual(await accounts.list("Codex"), []);
  await writeFile(file, JSON.stringify({ Codex: { Team: path } }));
  assert.deepEqual(await handlers["syl:accounts"](trusted, "Codex"), { accounts: ["Team"] });
  assert.equal((await accounts.resolve("Codex", "Team")).path, path);
  await assert.rejects(accounts.resolve("Claude Code", "Team"), /unavailable/);
  await rename(path, path + "-old");
  await symlink(path + "-old", path);
  await assert.rejects(accounts.resolve("Codex", "Team"), /unavailable/);
  await writeFile(file, JSON.stringify({ Codex: { secret: "../escape" } }));
  await assert.rejects(accounts.list("Codex"), /absolute/);
  await writeFile(file, "private invalid config");
  await assert.rejects(accounts.list("Codex"), (error) => !error.message.includes("private"));
});

test("no configured account can have the name of the CLI's own sign-in", async (t) => {
  const { accounts, root, path } = await fixture(t);
  const file = join(root, "agent-accounts.json");
  const [, name] = /<option value="">([^<]+)</.exec(accountField);
  for (const label of [name, name.toLowerCase()]) {
    await writeFile(file, JSON.stringify({ Codex: { [label]: path } }));
    await assert.rejects(accounts.list("Codex"), /distinct name/);
  }
  // Those that were accepted before keep working, also beside a name that looks the same.
  const before = ["Current sign-in", "Work", "My work", "My  work"];
  const homes = Object.fromEntries(before.map((label, index) => [label, index ? path + "-" + index : path]));
  for (const home of Object.values(homes).slice(1)) await mkdir(home);
  await writeFile(file, JSON.stringify({ Codex: homes }));
  assert.deepEqual(await accounts.list("Codex"), before);
  for (const label of before) assert.equal((await accounts.resolve("Codex", label)).path, homes[label]);
});

test("an Auto or Full access turn gets task tools for its own chat until the turn ends", async (t) => {
  const grants = [];
  const taskTools = {
    async grant(owner, signal) {
      grants.push({ owner, signal });
      return { url: "http://127.0.0.1:4567/mcp", token: "cd".repeat(32), timeout: 900 };
    },
  };
  const { send, root, path } = await fixture(t, undefined, taskTools);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  await writeFile(join(path, ".fixture"), bin);
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  const taskKey = randomUUID();
  const result = await send({ taskKey });
  assert.equal(result.answer, "Updated sample.txt");
  assert.deepEqual(grants.map(({ owner }) => owner), [{ parentKey: taskKey, chat: "chat-1" }]);
  assert.equal(grants[0].signal.aborted, true);
  assert.ok((await calls()).at(-1).args.includes('mcp_servers.syl.url="http://127.0.0.1:4567/mcp"'));
  assert.equal((await send({ editable: "full", taskKey })).answer, "Updated sample.txt");
  assert.deepEqual(grants.map(({ owner }) => owner.parentKey), [taskKey, taskKey]);
  assert.ok((await calls()).at(-1).args.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.ok((await calls()).at(-1).args.includes('mcp_servers.syl.url="http://127.0.0.1:4567/mcp"'));
  for (const patch of [{ editable: "full" }, { editable: false, taskKey }, { taskKey: "chat-1" }]) {
    assert.ok((await send(patch)).answer, JSON.stringify(patch));
    assert.ok(!(await calls()).at(-1).args.some((arg) => arg.includes("mcp_servers")), JSON.stringify(patch));
  }
  assert.equal(grants.length, 2);
});

test("task access ends when the CLI exits, even while its output is still held", async (t) => {
  const grants = [];
  const taskTools = {
    async grant(owner, signal) {
      grants.push(signal);
      return { url: "http://127.0.0.1:4567/mcp", token: "cd".repeat(32), timeout: 900 };
    },
  };
  const { root, path, send } = await fixture(t, undefined, taskTools);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  await writeFile(join(path, ".fixture"), bin);
  const release = await holdOutput(bin, "Codex", false);
  const exited = Promise.withResolvers();
  let closed = false;
  const spawn = ChildProcess.prototype.spawn;
  // An edit turn also runs the change review helper. Watch only the CLI.
  t.mock.method(ChildProcess.prototype, "spawn", function (options) {
    const result = spawn.call(this, options);
    if (options.file.endsWith("/codex")) {
      this.once("exit", exited.resolve);
      this.once("close", () => { closed = true; });
    }
    return result;
  });
  const run = send({ taskKey: randomUUID() });
  try {
    await exited.promise;
    await setImmediate();
    assert.equal(closed, false);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].aborted, true);
  } finally {
    await release();
  }
  assert.equal((await run).answer, "Updated sample.txt");
});

test("a mission's brief reaches its CLI, and an invalid one launches nothing", async (t) => {
  const { send, root, path } = await fixture(t);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  await writeFile(join(path, ".fixture"), bin);
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  const brief = "Ship the notes.";
  assert.equal((await send({ brief })).answer, "Updated sample.txt");
  assert.ok((await calls()).at(-1).input.includes("<brief>\n" + brief + "\n</brief>"));
  for (const patch of [{ brief, editable: false }, { brief: "" }, { brief: "x".repeat(16 * 1024 + 1) }]) {
    assert.match((await send(patch)).error, /A mission needs Auto or Full access/, JSON.stringify(patch).slice(0, 60));
  }
  assert.equal((await calls()).length, 1);
});

test("quoted chats reach the CLI with their own message only, and an invalid quote launches nothing", async (t) => {
  const { send, root, path } = await fixture(t);
  const bin = await installEditFixture(root);
  process.env.PATH = bin;
  await writeFile(join(path, ".fixture"), bin);
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n").map(JSON.parse);
  const quote = { title: "Colours", writers: ["Claude Code"], total: 1, shortened: false, messages: [{ role: "user", text: "Pick blue" }] };
  assert.equal((await send({ quotes: [quote] })).answer, "Updated sample.txt");
  assert.match((await calls()).at(-1).input, /"quotedChat":"Colours".*Pick blue/);
  assert.equal((await send({})).answer, "Updated sample.txt");
  assert.doesNotMatch((await calls()).at(-1).input, /Pick blue/);
  assert.match((await send({ quotes: [{ ...quote, title: "" }] })).error, /Remove the quoted chats/);
  assert.equal((await calls()).length, 2);
});

test("the page can compare a sign-in with a chat's account without learning who it is", async (t) => {
  let who = "first@example.invalid";
  const { root, handlers, trusted, send } = await fixture(t, undefined, undefined, async (provider, home) => {
    if (who instanceof Error) throw who;
    return home ? "work@example.invalid" : who;
  });
  await mkdir(join(root, "work"));
  await writeFile(join(root, "agent-accounts.json"), JSON.stringify({ "Claude Code": { Work: join(root, "work") } }));
  await writeFile(join(root, "claude"), `#!/bin/sh
while IFS= read -r line; do :; done
printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"result":"Ready"}'
`, { mode: 0o700 });
  const owner = (label, provider = "Claude Code", sender = trusted) => handlers["syl:owner"](sender, provider, label);
  const reply = await send({ provider: "Claude Code", editable: false });
  assert.match(reply.owner, /^[a-f0-9]{64}$/);
  assert.deepEqual(await owner(""), { owner: reply.owner });
  const work = await owner("Work");
  assert.match(work.owner, /^[a-f0-9]{64}$/);
  assert.notEqual(work.owner, reply.owner);
  who = "second@example.invalid";
  assert.notEqual((await owner("")).owner, reply.owner);
  assert.deepEqual(await owner("", "Claude Code", {}), {}, "Another window learns nothing");
  assert.deepEqual([await owner("", "Other"), await owner("Missing"), await owner(1)], [{}, {}, {}]);
  for (who of ["", new Error("PRIVATE")]) assert.deepEqual(await owner(""), { owner: undefined });
  // Claude Code says the same about every API key, so the profile counts as well.
  who = "ANTHROPIC_API_KEY";
  const keyed = await send({ provider: "Claude Code", editable: false });
  assert.notEqual(keyed.owner, reply.owner);
  assert.deepEqual([await owner(""), await owner("Work")],
    [{ owner: keyed.owner, profile: (await handlers["syl:accounts"](trusted, "Claude Code", "")).profile }, work]);
  // Antigravity never says who it is. Codex keeps its sign-in in a file, which tells accounts apart.
  who = "";
  assert.deepEqual(await owner("", "Antigravity"), { owner: undefined });
  const home = join(root, ".codex");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "auth.json"), "First");
  const { profile, ...rest } = await owner("", "Codex");
  assert.deepEqual([profile === (await handlers["syl:accounts"](trusted, "Codex", "")).profile, rest], [true, {}]);
  await rm(join(home, "auth.json"));
  await writeFile(join(home, "auth.json"), "Second");
  assert.notEqual((await owner("", "Codex")).profile, profile);
});
