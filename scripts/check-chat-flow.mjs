import assert from "node:assert/strict";
import {resolveChatDestination} from "../src/destination.mjs";
import {createSidebar, listChats, settleChat, reopenChat} from "../src/chats.mjs";

const machines = ["mac", "fedora", "pi"].map(id => ({
  id, kind: id === "pi" ? "pi" : "computer", online: true,
}));
function choose(machineId, source, available = machines) {
  return resolveChatDestination({machines: available, selection: {machineId, source}, project: null});
}
const chats = machines.map(({id}) => {
  assert.deepEqual(choose(id, "user"), {ok: true, machineId: id});
  if (id !== "pi") assert.deepEqual(choose(id, "local"), {ok: true, machineId: id});
  const offline = machines.map(m => m.id === id ? {...m, online: false} : m);
  const failed = choose(id, "user", offline);
  assert.equal(failed.ok, false);
  assert(!("machineId" in failed));
  return {id: "one", machineId: id, history: [id]};
});
const implicit = choose("pi", "local");
assert.equal(implicit.ok, false);
assert(!("machineId" in implicit));
for (const settle of chats) {
  const closed = settleChat(createSidebar(chats), settle);
  assert.deepEqual(listChats(closed).settled, [settle]);
  for (const reopen of chats) {
    const {active, settled} = listChats(reopenChat(closed, reopen));
    const stillClosed = settle === reopen ? [] : [settle];
    assert.deepEqual(settled, stillClosed);
    assert.deepEqual(active, chats.filter(c => !stillClosed.includes(c)));
    for (const chat of [...active, ...settled]) {
      assert.equal(chat, chats.find(c => c.machineId === chat.machineId));
      assert.deepEqual(chat.history, [chat.machineId]);
    }
  }
}

if (process.argv.includes("--session")) {
  const { createSession } = await import("../src/session.mjs");
  const session = createSession({machines, chats, localMachineId: "mac"});
  const ref = chats[1];
  session.settle(ref);
  session.setDraft(ref, "test reply");
  session.setOnline("fedora", false);
  const reply = () => session.send({ref, text: session.draft(ref)});
  assert.equal(reply().ok, false);
  assert.equal(session.draft(ref), "test reply");
  assert.deepEqual(session.list().settled, [ref]);
  session.setOnline("fedora", true);
  const result = reply();
  assert.equal(result.ok, true);
  assert.equal(result.chat.machineId, "fedora");
  assert.equal(result.chat.id, ref.id);
  assert.equal(session.draft(ref), "");
  // The chat that was just written in comes first.
  assert.deepEqual(session.list(), {active: [result.chat, ...chats.filter((chat) => chat.machineId !== ref.machineId)], settled: []});
  assert.deepEqual(result.chat.history, ["fedora", {role: "user", text: "test reply"}]);
}
