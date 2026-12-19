import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeHandoff,
  encodeHandoff,
  makeHandoff,
  maxHandoffBytes,
  portableMessages,
} from "../src/handoff.mjs";
import { createSession } from "../src/session.mjs";

const utf8 = new TextEncoder();
const title = "Разговор 🌕";
const user = { role: "user", text: "  What changed?\n  Keep spacing.  " };
const answer = { role: "assistant", text: "<b>Пример</b>" };
const copy = { version: 1, title, messages: [user, answer] };

test("a copy keeps the chosen text in order and excludes agent prompts, events and metadata", () => {
  const history = [
    { ...user, id: "user-id", attachments: ["private"], createdBy: "user" },
    null,
    { ...user, author: "Agent" },
    { ...user, createdBy: "agent" },
    { ...user, notification: true },
    { ...answer, idleCompaction: {} },
    { ...user, workflowScript: "build" },
    { role: "system", text: "private" },
    { role: "notification", text: "private" },
    { role: "tool", text: "private" },
    { role: "assistant", text: "\t\n" },
    { role: "user", text: 42 },
    { ...answer, createdBy: "agent", provider: "Codex", id: "answer-id" },
  ];
  const source = { title, history, id: "source", project: "/private", draft: "private" };
  const original = structuredClone(source);
  assert.deepEqual(portableMessages(history), copy.messages);
  const selected = makeHandoff(source);
  assert.deepEqual(selected, copy);
  selected.messages[0].text = "Changed";
  assert.deepEqual(source, original);
  assert.deepEqual(makeHandoff({ history: history.slice(-1), title: " " }), {
    version: 1,
    title: "Untitled chat",
    messages: [answer],
  });
  assert.throws(() => makeHandoff({ title, history: history.slice(1, -1) }), /at least one/i);
});

test("UTF-8 round trips use canonical field order and fresh records", () => {
  const wire = encodeHandoff({
    messages: [{ text: user.text, role: user.role }, answer],
    title,
    version: 1,
  });
  assert.equal(wire, JSON.stringify(copy));
  const decoded = decodeHandoff(utf8.encode(wire));
  assert.deepEqual(decoded, copy);
  assert.notEqual(decoded.messages[0], user);
  assert.equal(encodeHandoff(decodeHandoff(utf8.encode(JSON.stringify(copy, null, 2)))), wire);
});

test("untrusted records must match the exact schema, including inside the session", () => {
  const session = start();
  const before = session.snapshot();
  let called = false;
  for (const bad of [
    null, [], "private", {}, { ...copy, version: "1" }, { ...copy, version: 2 },
    { version: 1, messages: [user] },
    ...["", "  ", null, 42, "a".repeat(513), "bad\0title", "\udcff"].map((title) => ({ ...copy, title })),
    ...["project", "machineId", "id", "model", "mode", "grants", "draft", "__proto__"].map(
      (key) => ({ ...copy, [key]: "private" }),
    ),
    { ...copy, messages: [] }, { ...copy, messages: {} },
    ...[
      null, {}, { role: "user" }, { role: "system", text: "private" },
      { ...user, provider: "Codex" }, { ...user, createdBy: "agent" }, { ...user, id: "private" },
      ...[" ", "", null, {}, 42, "\ud800", "a\0b"].map((text) => ({ ...answer, text })),
    ].map((message) => ({ ...copy, messages: [user, message] })),
  ]) {
    assert.throws(() => encodeHandoff(bad), /invalid/i);
    assert.throws(() => decodeHandoff(utf8.encode(JSON.stringify(bad))), /invalid/i);
    const result = session.continueHere(bad, () => { called = true; });
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.error, /private/);
  }
  assert.equal(called, false);
  assert.deepEqual(session.snapshot(), before);
});

test("malformed UTF-8 and JSON fail without revealing input", () => {
  const malformed = utf8.encode(JSON.stringify({ ...copy, title: "!" }));
  malformed[malformed.indexOf("!".charCodeAt(0))] = 0xff;
  for (const input of [
    malformed, new Uint8Array(), utf8.encode('{"private": bad}'), JSON.stringify(copy), malformed.buffer,
  ]) {
    assert.throws(() => decodeHandoff(input), (error) => {
      assert.match(error.message, /invalid/i);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
  }
});

test("the limit counts bytes, including JSON overhead, and never truncates a selection", () => {
  assert.equal(maxHandoffBytes, 2 * 1024 * 1024);
  const payload = (text) => ({ ...copy, messages: [{ role: "user", text }] });
  const size = maxHandoffBytes - utf8.encode(JSON.stringify(payload(""))).length;
  const text = "🌕" + "x".repeat(size - 4);
  const bytes = utf8.encode(encodeHandoff(payload(text)));
  assert.equal(bytes.length, maxHandoffBytes);
  assert.equal(decodeHandoff(bytes).messages[0].text, text);
  assert.throws(() => encodeHandoff(payload(text + "x")), /2 MiB/);
  assert.throws(() => makeHandoff({ title, history: payload(text + "x").messages }), /2 MiB/);
  const padded = new Uint8Array(bytes.length + 1);
  padded.set(bytes);
  padded[bytes.length] = 32;
  assert.throws(() => decodeHandoff(padded), /2 MiB/);
  const many = Array(4097).fill(user);
  assert.throws(() => makeHandoff({ title, history: many }), /4,096/);
  assert.throws(() => decodeHandoff(utf8.encode(JSON.stringify({ ...copy, messages: many }))), /4,096/);
});

const machines = [
  { id: "pi", kind: "pi", online: true },
  { id: "laptop", kind: "computer", online: true },
  { id: "desktop", kind: "computer", online: true },
];
const laptop = { id: "chat-1", machineId: "laptop", title, history: [answer], project: null };
const desktop = { ...laptop, machineId: "desktop", history: [user], project: "/project" };
const closed = { ...laptop, id: "chat-2" };
function start(localMachineId = "laptop") {
  return createSession({ machines, localMachineId, chats: [laptop, desktop, closed] });
}

test("continue here creates a clean local chat and a later reply reopens only that chat", () => {
  for (const machineId of ["laptop", "desktop"]) {
    const session = start(machineId);
    session.settle(closed);
    session.settle(desktop);
    session.setDraft(laptop, "First");
    session.setDraft(desktop, "Second");
    session.setDraft(null, "New");
    const other = { id: "chat-3", machineId };
    session.setDraft(other, "Other");
    const before = structuredClone(session.snapshot());
    const input = structuredClone(copy);
    let saved;
    let during;
    const { ok, chat } = session.continueHere(input, (chat) => {
      saved = structuredClone(chat);
      during = session.snapshot();
    });
    assert.equal(ok, true);
    assert.deepEqual(during, before);
    assert.deepEqual(chat, saved);
    assert.deepEqual(chat, { id: "chat-4", machineId, title, project: null, history: copy.messages });
    input.messages[0].text = "Edited elsewhere";
    assert.deepEqual(chat.history, copy.messages);
    assert.equal(session.draft(chat), "");
    assert.deepEqual(session.list(), { active: [chat, laptop], settled: [desktop, closed] });
    session.settle(chat);
    assert.deepEqual(session.list().settled, [chat, desktop, closed]);
    const sent = session.send({
      ref: chat, selection: { source: "user", machineId: "pi" }, text: "Next", model: "Claude Code",
    });
    assert.equal(sent.ok, true);
    assert.deepEqual(sent.chat, {
      ...chat,
      model: "Claude Code",
      history: [...copy.messages, { role: "user", text: "Next" }],
    });
    assert.deepEqual(session.list().active, [sent.chat, laptop]);
    assert.deepEqual(session.snapshot().slice(1), before);
    assert.equal(session.draft(null), "New");
    assert.equal(session.draft(other), "Other");
  }
});

test("a Pi, missing machine or offline computer never falls back or tries to save", () => {
  for (const [id, reason] of [["pi", /Pi explicitly/], ["missing", /identify/], ["desktop", /offline/]]) {
    const session = start(id);
    session.setOnline("desktop", false);
    const before = session.snapshot();
    let called = false;
    const result = session.continueHere(copy, () => { called = true; });
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
    assert.equal(called, false);
    assert.deepEqual(session.snapshot(), before);
  }
});

test("failed persistence leaves the session untouched and allows a clean retry", () => {
  const session = start();
  session.settle(closed);
  session.setDraft(laptop, "First");
  const before = structuredClone(session.snapshot());
  let attempted;
  const failed = session.continueHere(copy, (chat) => {
    attempted = chat.id;
    throw new Error("private");
  });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /save/i);
  assert.doesNotMatch(failed.error, /private/);
  assert.deepEqual(session.snapshot(), before);
  const { chat } = session.continueHere(copy);
  assert.equal(chat.id, attempted);
  const again = session.continueHere(copy);
  assert.notEqual(again.chat.id, chat.id);
  assert.notEqual(again.chat.history[0], chat.history[0]);
  assert.deepEqual(session.snapshot().slice(2), before);
});
