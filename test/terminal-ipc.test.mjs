import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { projectAccess } from "../desktop/projects.mjs";
import { attachTerminals } from "../desktop/terminal-ipc.mjs";

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-terminal-ipc-")));
  const path = join(root, "Sample");
  await mkdir(path);
  const original = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: root, PATH: "/bin:/usr/bin", ENV: "/dev/null",
    SHELL: "/bin/sh", HISTFILE: "/dev/null", TMPDIR: root });
  const contents = new EventEmitter();
  const events = [];
  contents.send = (name, data) => {
    assert.equal(name, "syl:terminal-event");
    events.push(data);
  };
  t.after(async () => {
    contents.emit("destroyed");
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, original);
    await rm(root, { recursive: true, force: true });
  });
  const access = projectAccess();
  await access.choose(root);
  await access.perform("open", root, path);
  let invoke;
  const source = {};
  attachTerminals({
    contents, trusted: (sender) => sender === source,
    verifyGrant: (...args) => access.verifyGrant(...args),
    ipcMain: { handle(name, handler) {
      assert.equal(name, "syl:terminal");
      invoke = handler;
    } },
  });
  const project = { root, path };
  const request = { project, machineId: "local", id: "first", cols: 80, rows: 24 };
  const call = (action, input, from = source) => invoke(from, action, { ...request, ...input });
  return { call, events, contents, project, access };
}

test("a terminal requires a trusted local page and an unchanged approved project", async (t) => {
  const { call, events, project } = await fixture(t);
  assert.match((await call("start", {}, {})).error, /unavailable/);
  for (const patch of [
    { machineId: "fedora" }, { machineId: "pi" }, { project: null }, { cols: 1 },
    { rows: 2.5 }, { rows: 99999 }, { id: "" }, { project: { ...project, path: project.root } },
  ]) assert.ok((await call("start", patch)).error);
  await rename(project.path, project.path + "-old");
  await mkdir(project.path);
  assert.match((await call("start")).error, /changed/);
  assert.deepEqual(events, []);
});

test("a chat without a project gets one shell, in the home folder", async (t) => {
  const { call, events } = await fixture(t);
  const home = { root: "~", path: "~" };
  assert.deepEqual(await call("start", { project: home }), {});
  assert.match((await call("start", { project: home, id: "second" })).error, /already/);
  assert.deepEqual(await call("attach", { project: home }), {});
  assert.deepEqual(await call("write", { project: home, text: "pwd -P\n" }), {});
  const output = () => events.map(({ text }) => text ?? "").join("");
  for (let i = 0; i < 100 && !output().includes(process.env.HOME); i++) await setTimeout(20);
  assert.ok(output().includes(process.env.HOME));
  assert.deepEqual(await call("end", { project: home }), {});
});

test("one project owns one shell and a new folder grant cannot adopt its predecessor", async (t) => {
  const { call, access, project } = await fixture(t);
  assert.deepEqual(await call("start"), {});
  assert.match((await call("start", { id: "second" })).error, /already/);
  assert.match((await call("write", { text: "echo example" }, {})).error, /unavailable/);
  assert.ok((await call("write", { text: 17 })).error);
  assert.ok((await call("write", { text: "x".repeat(65537) })).error);
  assert.ok((await call("resize", { cols: -1 })).error);
  assert.deepEqual(await call("attach"), {});
  await rename(project.path, project.path + "-old");
  await mkdir(project.path);
  await access.perform("open", project.root, project.path);
  assert.match((await call("attach")).error, /changed/);
  assert.ok((await call("write", { text: "echo old" })).error);
  assert.deepEqual(await call("end"), {});
});

test("a late folder check cannot unblock a more recent failed attachment", async (t) => {
  const { call, access, project } = await fixture(t);
  assert.deepEqual(await call("start"), {});
  const original = await access.verifyGrant(project.root, project.path);
  const first = Promise.withResolvers();
  const verify = access.verifyGrant;
  access.verifyGrant = () => first.promise;
  const delayed = call("attach");
  access.verifyGrant = verify;
  await rename(project.path, project.path + "-old");
  await mkdir(project.path);
  assert.match((await call("attach")).error, /changed/);
  first.resolve(original);
  await delayed;
  assert.ok((await call("write", { text: "echo old" })).error);
  assert.deepEqual(await call("end"), {});
});

test("leaving the trusted page invalidates both pending opens and running sessions", async (t) => {
  const { call, contents } = await fixture(t);
  const opening = call("start");
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.match((await opening).error, /closed/);
  assert.deepEqual(await call("start"), {});
  contents.emit("did-start-navigation", { isMainFrame: false });
  contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  assert.deepEqual(await call("resize", { rows: 30 }), {});
  contents.emit("render-process-gone");
  assert.match((await call("write", { text: "echo done" })).error, /ended/);
});
