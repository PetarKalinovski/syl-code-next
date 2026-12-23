import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  describeQuote, quotable, quoteChats, quoteSummary, referenceLimits, referenceTo, sameReceiver, unsentReferences,
  validQuoted, validQuotes, validReferences, validSentReferences, writersOf,
} from "../src/chat-references.mjs";

const say = (text, role = "user", provider) => ({ role, text, ...(provider && { provider }) });
const chat = (history, title = "Notes") => ({ id: "chat-1", machineId: "local", project: null, title, history });
const quote = (...chats) => quoteChats(chats.map((item) => ({ title: item.title, chat: item, through: item.history.length })));
const size = (quotes) => quotes.flatMap(({ messages }) => messages).reduce((sum, { text }) => sum + text.length, 0);

test("a quote has the text and roles of a chat, and says which agents answered", () => {
  const source = chat([say("Which colour?"), say("Blue", "assistant", "Codex"), say("And now?"), say("Green", "assistant", "Claude Code")]);
  Object.assign(source, { owner: "a".repeat(64), agent: { account: "Work" }, agentSession: { id: "private" } });
  assert.deepEqual(quote(source), [{
    title: "Notes", writers: ["Codex", "Claude Code"], total: 4, shortened: false,
    messages: [say("Which colour?"), say("Blue", "assistant"), say("And now?"), say("Green", "assistant")],
  }]);
  assert.ok(validQuotes(quote(source)));
  assert.deepEqual(writersOf(chat([say("Copied"), say("Reply", "assistant")])), []);
});

test("only chats with saved messages can be quoted, by a key that outlives their reusable ID", () => {
  const source = chat([say("Hello")], "  Two\n words " + "x".repeat(200));
  assert.ok(quotable(source));
  assert.equal(quotable({ ...source, unsent: true }), false);
  assert.equal(quotable(chat([say("  ")])), false);
  const reference = referenceTo(source);
  assert.equal(reference.key, source.linkKey);
  assert.equal(reference.title.length, 100);
  assert.ok(reference.title.startsWith("Two words x"));
  assert.deepEqual(referenceTo(source), reference);
  assert.ok(validReferences([reference]));
  // Cutting a title must not leave half an emoji, which can't be saved.
  assert.ok(validReferences([referenceTo(chat([say("Hello")], "x".repeat(99) + "🌌"))]));
  assert.equal(referenceTo(chat([say("Hello")], " ")).title, "Untitled chat");
});

test("the newest messages go first, and the oldest included one loses its beginning", () => {
  const { characters } = referenceLimits;
  const source = chat([say("Oldest"), say("a".repeat(characters)), say("b".repeat(1000), "assistant"), say("Newest")]);
  const [only] = quote(source);
  assert.deepEqual(only.messages.map(({ text }) => text.at(-1)), ["a", "b", "t"]);
  assert.match(only.messages[0].text, /^…a+$/);
  assert.equal(size([only]), characters);
  assert.deepEqual([only.total, only.shortened], [4, true]);
  assert.equal(describeQuote(quoteSummary(only)), "Newest 3 of 4 messages, the oldest shortened");
  // Too little room for a useful piece leaves the message out.
  const [tight] = quote(chat([say("a".repeat(1000)), say("b".repeat(characters - 499))]));
  assert.deepEqual([tight.messages.length, tight.total, tight.shortened], [1, 2, false]);
  assert.equal(describeQuote(quoteSummary(tight)), "Newest 1 of 2 messages");
  const [long] = quote(chat([say("x" + "🌌".repeat(characters))]));
  assert.ok(long.messages[0].text.isWellFormed());
  assert.equal(describeQuote(quoteSummary(long)), "1 message, shortened");
  assert.ok(validQuotes([long]));
});

test("quoted chats share one limit, and what a short one leaves goes to the longer ones", () => {
  const { characters, chats } = referenceLimits;
  const short = chat([say("Short")]);
  const long = () => chat(Array.from({ length: 200 }, (_, i) => say(String(i).padEnd(1000, "."))));
  const quotes = quote(long(), short, long());
  assert.deepEqual(quotes[1].messages, [say("Short")]);
  assert.equal(describeQuote(quoteSummary(quotes[1])), "1 message");
  assert.ok(size(quotes) <= characters && size(quotes) > characters - 1000);
  assert.ok(Math.abs(size([quotes[0]]) - size([quotes[2]])) <= 1);
  assert.ok(quotes[0].messages.at(-1).text.startsWith("199."));
  const full = quote(...Array.from({ length: chats }, long));
  assert.ok(size(full) <= characters && full.every(({ messages }) => messages.length > 10));
  assert.ok(validQuotes(full));
});

test("a message quotes a chat as it stood at Send, not what was written there later", () => {
  const source = chat([say("Before"), say("Answer", "assistant", "Codex")]);
  const through = source.history.length;
  source.history = [...source.history, say("Later and private")];
  const [frozen] = quoteChats([{ title: "Notes", chat: source, through }]);
  assert.deepEqual([frozen.messages.length, frozen.total], [2, 2]);
  assert.equal(describeQuote(quoteSummary(frozen)), "All 2 messages");
  assert.doesNotMatch(JSON.stringify(frozen), /Later/);
});

test("a message that quotes chats stays with the account shown when it was sent", () => {
  const owner = "a".repeat(64);
  const meant = { provider: "Claude Code", account: "Work", owner };
  assert.ok(sameReceiver(meant, { ...meant }));
  assert.equal(sameReceiver(meant, { ...meant, provider: "Codex" }), false);
  assert.equal(sameReceiver(meant, { ...meant, account: "" }), false);
  assert.equal(sameReceiver(meant, { ...meant, owner: "b".repeat(64) }), false);
  assert.equal(sameReceiver(meant, { provider: "Claude Code", account: "Work" }), false);
  // A new chat has no account on record until its first reply.
  assert.ok(sameReceiver({ provider: "Claude Code", account: "Work" }, meant));
});

test("saved references are checked field by field and never hold quoted text", () => {
  const key = randomUUID(), other = randomUUID();
  const reference = { key, title: "Notes" };
  const to = { provider: "Codex", account: "" };
  const quoted = { to, chats: [{ ...reference, through: 2 }] };
  const sent = { ...reference, messages: 2, total: 5, shortened: true };
  assert.ok(validReferences([reference, { key: other, title: "Notes" }]));
  assert.ok(validQuoted(quoted));
  assert.ok(validQuoted({ ...quoted, to: { ...to, owner: "a".repeat(64) } }));
  assert.ok(validSentReferences([sent, { key: other, title: "Notes", messages: 1, total: 1 }]));
  assert.deepEqual(unsentReferences(quoted), [reference]);
  assert.deepEqual(unsentReferences(undefined), []);

  const bad = [{ ...reference, key: "chat-1" }, { ...reference, title: " " }, { ...reference, title: "x".repeat(101) },
    { ...reference, title: "\ud83c" }, { ...reference, text: "PRIVATE" }, { key }, null];
  for (const item of bad) {
    assert.equal(validReferences([item]), false, JSON.stringify(item));
    assert.equal(validQuoted({ to, chats: [{ ...item, through: 2 }] }), false, JSON.stringify(item));
    assert.equal(validSentReferences([{ ...item, messages: 1, total: 1 }]), false, JSON.stringify(item));
  }
  const many = Array.from({ length: referenceLimits.chats + 1 }, () => ({ key: randomUUID(), title: "Notes" }));
  assert.ok(validReferences(many.slice(1)));
  for (const value of [[], many, [reference, reference], reference, null, "Notes"]) assert.equal(validReferences(value), false);
  for (const value of [{ chats: quoted.chats }, { to }, { ...quoted, text: "PRIVATE" }, { ...quoted, to: { ...to, provider: "Other" } },
    { ...quoted, to: { ...to, account: 1 } }, { ...quoted, to: { ...to, owner: "someone@example.invalid" } },
    { to, chats: [{ ...reference, through: 0 }] }, { to, chats: [reference] }]) assert.equal(validQuoted(value), false, JSON.stringify(value));
  for (const patch of [{ messages: 0 }, { messages: 6 }, { total: 1.5 }, { shortened: false }, { quoted: "PRIVATE" }])
    assert.equal(validSentReferences([{ ...sent, ...patch }]), false, JSON.stringify(patch));
});
