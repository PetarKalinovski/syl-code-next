import assert from "node:assert/strict";
import test from "node:test";
import { createSession } from "../src/session.mjs";

test("attach and detach on the original computer without reopening, losing drafts or moving chats", () => {
  const mac = { id: "same", machineId: "mac", project: null, history: [{ text: "hello" }] };
  const other = { ...mac, machineId: "fedora" };
  const session = createSession({
    machines: ["mac", "fedora"].map((id) => ({ id, kind: "computer", online: true })),
    chats: [mac, other],
    localMachineId: "mac",
  });
  const project = { machineId: "mac", name: "Studio" };
  session.setDraft(mac, "follow up");
  session.settle(mac);
  const result = session.changeProject(mac, project);
  assert.deepEqual(result.chat, { ...mac, project: "Studio" });
  assert.deepEqual(session.list(), { active: [other], settled: [result.chat] });
  assert.equal(session.draft(result.chat), "follow up");
  for (const invalid of [undefined, {}, { machineId: "mac" }, { ...project, machineId: "fedora" }]) {
    assert.equal(session.changeProject(mac, invalid).ok, false);
  }
  session.setOnline("mac", false);
  assert.equal(session.changeProject(mac, null).ok, false);
  assert.equal(session.list().settled[0].project, "Studio");
  session.setOnline("mac", true);
  assert.deepEqual(session.changeProject(mac, null).chat, mac);
  assert.equal(session.changeProject({ ...mac, id: "missing" }, project).ok, false);
  session.reopen(mac);
  assert.deepEqual(session.list().active, [mac, other]);
  assert.equal(session.draft(mac), "follow up");
});
