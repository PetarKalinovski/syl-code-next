import assert from "node:assert/strict";
import test from "node:test";
import { createSession } from "../src/session.mjs";

const machines = [
  { id: "studio", kind: "pi", name: "Studio Pi", online: true },
  { id: "laptop", kind: "computer", name: "Laptop", online: true },
  { id: "desktop", kind: "computer", name: "Desktop", online: true },
];
const laptop = {
  machineId: "laptop",
  id: "chat-1",
  project: "Notes",
  title: "Review",
  history: [{ role: "assistant", text: "Ready" }],
  model: "small",
  pinned: true,
};
const desktop = { ...laptop, machineId: "desktop", project: null, history: [] };

function start(localMachineId = "laptop", chats = [laptop, desktop]) {
  return createSession({ machines, chats, localMachineId });
}

function choose(machineId) {
  return { machineId, source: "user" };
}

function failure(result, reason) {
  assert.equal(result.ok, false);
  assert.match(result.error, reason);
}

test("a new draft sends once to the local computer or the explicitly selected host", () => {
  for (const local of ["laptop", "desktop"]) {
    const session = start(local);
    for (const selection of [undefined, choose("desktop"), choose("laptop"), choose("studio")]) {
      const text = "Review the changes\nInclude tests.";
      session.setDraft(null, text);
      const { ok, chat } = session.send({ ref: null, selection, text, model: "large" });
      assert.equal(ok, true);
      assert.equal(session.list().active[0], chat);
      assert.equal(session.list().active.filter((item) => item.id === chat.id).length, 1);
      assert.equal(chat.machineId, selection?.machineId ?? local);
      assert.equal(chat.project, null);
      assert.equal(chat.title, "Review the changes");
      assert.equal(chat.model, "large");
      assert.deepEqual(chat.history, [{ role: "user", text }]);
      assert.equal(session.draft(null), "");
    }
  }
});

test("an implicit Pi, conflicting project or offline target never consumes a draft", () => {
  const session = start("studio");
  const text = "Check the notes";
  const project = { machineId: "desktop", name: "Notes" };
  session.setDraft(null, text);
  failure(session.send({ text }), /Pi explicitly/i);
  failure(session.send({ text, selection: { machineId: "studio" } }), /choose a machine/i);
  failure(session.send({ text, selection: choose("laptop"), project }), /another machine/i);
  const selection = choose("desktop");
  session.setOnline("desktop", false);
  assert.equal(session.machines().find((item) => item.id === "desktop").online, false);
  failure(session.send({ selection, text, project: null, model: "large" }), /offline/i);
  assert.equal(session.draft(null), text);
  assert.deepEqual(session.list(), { active: [laptop, desktop], settled: [] });

  session.setOnline("desktop", true);
  const { chat } = session.send({ selection, text, project });
  assert.equal(chat.machineId, "desktop");
  assert.equal(chat.project, "Notes");
  assert.equal(session.draft(null), "");
});

test("settling and reopening keep drafts separate for matching IDs on different hosts", () => {
  const session = start();
  const ref = { machineId: "laptop", id: laptop.id };
  session.setDraft(null, "New");
  session.setDraft(laptop, "First");
  session.setDraft(desktop, "Second");
  session.settle(ref);
  assert.deepEqual(session.list(), { active: [desktop], settled: [laptop] });
  assert.equal(session.draft(ref), "First");
  session.reopen(ref);
  assert.equal(session.list().active[0], laptop);
  assert.deepEqual(session.list(), { active: [laptop, desktop], settled: [] });
  assert.equal(session.draft(desktop), "Second");
  assert.equal(session.draft(null), "New");
});

test("removing a chat leaves the others alone and never gives its ID to a new one", () => {
  const session = start();
  session.setDraft(laptop, "First");
  session.setDraft(desktop, "Second");
  session.settle(laptop);
  assert.equal(session.remove(laptop), true);
  assert.equal(session.remove(laptop), false);
  assert.deepEqual(session.list(), { active: [desktop], settled: [] });
  assert.equal(session.draft(laptop), "");
  assert.equal(session.draft(desktop), "Second");
  const { chat } = session.send({ text: "Another" });
  assert.equal(chat.machineId, "laptop");
  assert.notEqual(chat.id, laptop.id);
});

test("a message moves its chat to the front", () => {
  const session = start();
  const { chat } = session.send({ ref: desktop, text: "Later" });
  assert.deepEqual(session.list().active, [chat, laptop]);
});

test("failed replies preserve settlement and history, retry reopens only the original chat", () => {
  const session = start();
  const before = structuredClone([laptop, desktop]);
  const text = "Proceed";
  const reply = {
    ref: laptop,
    selection: choose("studio"),
    project: { machineId: "studio", name: "Other" },
    model: "large",
    text,
  };
  session.setDraft(laptop, text);
  session.setDraft(desktop, "Later");
  session.setDraft(null, "New");
  session.settle(laptop);
  session.settle(desktop);
  failure(session.send({ ...reply, text: " \n" }), /write a message/i);
  session.setOnline("laptop", false);
  failure(session.send(reply), /offline.*reconnect.*reply/i);
  assert.deepEqual(session.list(), { active: [], settled: before });
  assert.equal(session.draft(laptop), text);

  session.setOnline("laptop", true);
  const { ok, chat } = session.send(reply);
  assert.equal(ok, true);
  assert.deepEqual(chat, {
    ...before[0],
    history: [...before[0].history, { role: "user", text }],
    model: "large",
  });
  assert.deepEqual(session.list(), { active: [chat], settled: [desktop] });
  assert.equal(session.draft(chat), "");
  assert.equal(session.draft(desktop), "Later");
  assert.equal(session.draft(null), "New");
  assert.deepEqual([laptop, desktop], before);
});

test("an unknown or ambiguous chat never turns a reply into a new chat", () => {
  for (const chats of [[desktop], [laptop, { ...laptop }]]) {
    const session = start("desktop", chats);
    failure(session.send({ ref: laptop, text: "Hello" }), /identify this chat/i);
    assert.deepEqual(session.list(), { active: chats, settled: [] });
  }
});
