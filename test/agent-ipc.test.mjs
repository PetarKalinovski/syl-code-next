import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { access, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts } from "../desktop/agent-accounts.mjs";
import { attachAgents } from "../desktop/agent-ipc.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { agentDefaults } from "../src/agent-options.mjs";

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-grants-")));
  const originalPath = process.env.PATH;
  process.env.PATH = root;
  t.after(() => {
    process.env.PATH = originalPath;
    return rm(root, { recursive: true, force: true });
  });
  const path = join(root, "project");
  await mkdir(path);
  const access = projectAccess();
  await access.choose(root);
  await access.perform("open", root, path);
  const contents = new EventEmitter();
  const events = [];
  contents.send = (name, data) => events.push([name, data]);
  const handlers = {};
  const accounts = agentAccounts(root);
  const trusted = {};
  const approvals = [];
  let resolve;
  const waiting = new Promise((ready) => { resolve = ready; });
  let decide;
  attachAgents({
    contents, accounts,
    trusted: (event) => event === trusted,
    ipcMain: { handle: (name, method) => { handlers[name] = method; } },
    verifyGrant: access.verifyGrant,
    previous: () => { throw new Error("Unexpected resume"); },
    approve(info) {
      approvals.push(info);
      resolve();
      return new Promise((callback) => { decide = callback; });
    },
  });
  const request = {
    id: "chat-1", machineId: "local", provider: "Codex", project: { root, path },
    editable: true, history: [], text: "Edit the page",
  };
  const send = (patch, sender = trusted) => handlers["syl:agent"](sender, { ...request, ...patch });
  return { root, path, accounts, handlers, trusted, approvals, events, waiting, send,
    decide: (value) => decide(value), contents };
}

test("untrusted, remote, ungranted and projectless edit requests cannot reach approval", async (t) => {
  const { send, approvals, handlers, root, events } = await fixture(t);
  assert.match((await send({}, {})).error, /computer/);
  assert.match((await handlers["syl:accounts"]({}, "Claude Code")).error, /local/);
  for (const patch of [
    { machineId: "pi" }, { machineId: "fedora" }, { project: null }, { editable: "true" },
    { provider: "other" }, { project: { root, path: root } },
    { options: { ...agentDefaults, model: "--override" } },
    { options: { ...agentDefaults, account: "unknown" } },
    { options: { ...agentDefaults, accountHome: "/etc" } },
    { editable: false, project: null, options: { ...agentDefaults, remember: true } },
  ]) assert.ok((await send(patch)).error);
  assert.deepEqual(approvals, []);
  assert.deepEqual(events, []);
});

test("a pending approval authorizes one unchanged directory and refuses a second run", async (t) => {
  const { send, events, approvals, waiting, path, decide } = await fixture(t);
  const pending = send();
  await waiting;
  assert.match((await send()).error, /Wait/);
  assert.deepEqual(approvals, [{ cwd: path, account: "", provider: "Codex" }]);
  await rename(path, path + "-old");
  await mkdir(path);
  decide(true);
  assert.match((await pending).error, /changed/);
  assert.deepEqual(events, [["syl:progress", { id: "chat-1", action: "Waiting for approval" }]]);
});

for (const change of ["symlink", "replacement", "remapped"]) {
  test("changing the selected account during approval blocks launch — " + change, async (t) => {
    const { root, send, waiting, decide } = await fixture(t);
    const profile = join(root, "profile");
    const other = join(root, "other");
    const config = join(root, "agent-accounts.json");
    const called = join(root, "called");
    await mkdir(profile);
    await mkdir(other);
    await writeFile(config, JSON.stringify({ Codex: { Work: profile } }));
    await writeFile(join(root, "codex"), '#!/bin/sh\n: > "$PATH/called"\nexit 1\n', { mode: 0o700 });
    const run = send({ options: { ...agentDefaults, account: "Work" } });
    await waiting;
    if (change === "remapped") {
      await writeFile(config, JSON.stringify({ Codex: { Work: other } }));
    } else {
      await rename(profile, profile + "-old");
      if (change === "symlink") await symlink(other, profile);
      else await mkdir(profile);
    }
    decide(true);
    const result = await run;
    await assert.rejects(access(called), { code: "ENOENT" });
    assert.match(result.error, /account profile/);
  });
}

for (const change of ["project", "account", "neither"]) {
  test("launch after the final account lookup when the replaced directory is " + change, async (t) => {
    const { root, path, send, waiting, decide, accounts } = await fixture(t);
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
    const pending = send({ options: { ...agentDefaults, account: "Work" } });
    await waiting;
    decide(true);
    const { error } = await pending;
    assert.equal(lookups, 2);
    if (change === "neither") {
      await access(called);
    } else {
      await assert.rejects(access(called), { code: "ENOENT" });
      assert.match(error, /changed/);
    }
  });
}

test("stop or navigation invalidates pending consent before the CLI can run", async (t) => {
  for (const action of ["stop", "navigate"]) {
    const { handlers, send, decide, contents, waiting, trusted, events } = await fixture(t);
    const pending = send();
    await waiting;
    if (action === "stop") handlers["syl:stop"](trusted, "chat-1");
    else contents.emit("did-start-navigation", { isMainFrame: true });
    decide(true);
    assert.match((await pending).error, /Stopped/);
    assert.equal(events.length, 1);
  }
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
