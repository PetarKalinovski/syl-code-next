import assert from "node:assert/strict";
import test from "node:test";
import { createSidebar, listChats, reopenChat, settleChat } from "../src/chats.mjs";

const laptop = Object.freeze({
  machineId: "laptop",
  id: "one",
  project: { id: "notes" },
  history: [{ text: "First draft" }, { text: "Revision" }],
  activity: "running",
  title: "Draft",
});
const desktop = Object.freeze({
  machineId: "desktop",
  id: "one",
  project: null,
  history: [{ text: "Sketch" }],
  activity: "idle",
});
const other = Object.freeze({ machineId: "laptop", id: "two", history: [] });
const chats = Object.freeze([laptop, desktop, other]);

test("settling and reopening preserve the exact chat, history and sidebar order", () => {
  const original = createSidebar(chats);
  const before = structuredClone(chats);
  const ref = { machineId: "laptop", id: "one" };
  const after = settleChat(original, ref);
  const lists = listChats(after);

  assert.deepEqual(lists, { active: [desktop, other], settled: [laptop] });
  assert.equal(lists.settled[0], laptop);
  assert.equal(lists.settled[0].history, laptop.history);
  assert.deepEqual(listChats(original), { active: chats, settled: [] });

  const reopened = listChats(reopenChat(after, ref));
  assert.deepEqual(reopened, { active: before, settled: [] });
  assert.equal(reopened.active[0], laptop);
  assert.deepEqual(listChats(after), lists);
});

test("a projectless chat with a matching id on another machine settles independently", () => {
  const first = settleChat(createSidebar(chats), desktop);
  assert.deepEqual(listChats(first), { active: [laptop, other], settled: [desktop] });

  const all = settleChat(settleChat(first, other), laptop);
  assert.deepEqual(listChats(all), { active: [], settled: chats });

  const reopened = reopenChat(all, { machineId: "desktop", id: "one" });
  const lists = listChats(reopened);
  assert.deepEqual(lists, { active: [desktop], settled: [laptop, other] });
  assert.equal(lists.active[0], desktop);
  assert.deepEqual(listChats(reopenChat(reopenChat(reopened, other), laptop)), {
    active: chats,
    settled: [],
  });
});

test("a new message reopens only the addressed chat and both lists remain discoverable", () => {
  const sidebar = settleChat(settleChat(createSidebar(chats), desktop), laptop);
  const message = { chat: { machineId: "laptop", id: "one" }, text: "Another revision" };
  const { active, settled } = listChats(reopenChat(sidebar, message.chat));

  assert.deepEqual(active, [laptop, other]);
  assert.deepEqual(settled, [desktop]);
  const matches = [...active, ...settled].filter((chat) => chat.id === "one");
  assert.deepEqual(matches, [laptop, desktop]);
});

test("repeating a transition is a no-op", () => {
  const original = createSidebar(chats);
  assert.equal(reopenChat(original, laptop), original);
  const settled = settleChat(original, laptop);
  assert.equal(settleChat(settled, laptop), settled);
  const reopened = reopenChat(settled, laptop);
  assert.equal(reopenChat(reopened, laptop), reopened);
});

test("missing, malformed and unknown references never change either list", () => {
  const sidebar = settleChat(createSidebar(chats), laptop);
  for (const ref of [
    undefined,
    null,
    { machineId: "laptop" },
    { id: "one" },
    { machineId: " ", id: "one" },
    { machineId: "laptop", id: 1 },
    { machineId: "missing", id: "one" },
    { machineId: "desktop", id: "two" },
  ]) {
    assert.equal(settleChat(sidebar, ref), sidebar);
    assert.equal(reopenChat(sidebar, ref), sidebar);
  }
  assert.deepEqual(listChats(sidebar), { active: [desktop, other], settled: [laptop] });
});

test("blank or non-string ids cannot identify even a malformed chat", () => {
  for (const chat of [{ machineId: " ", id: "one" }, { machineId: "laptop", id: 1 }]) {
    const sidebar = createSidebar([chat]);
    assert.equal(settleChat(sidebar, chat), sidebar);
  }
});

test("duplicate identities on one machine cannot move either chat", () => {
  const duplicate = { ...laptop, title: "Other draft" };
  const sidebar = createSidebar([laptop, duplicate, desktop]);
  assert.equal(settleChat(sidebar, laptop), sidebar);
  assert.deepEqual(listChats(settleChat(sidebar, desktop)), {
    active: [laptop, duplicate],
    settled: [desktop],
  });
});
