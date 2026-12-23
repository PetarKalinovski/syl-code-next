import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { attachRemotes } from "../desktop/remote-ipc.mjs";
import { savedCatalog } from "../src/catalog.mjs";
import { phoneSource } from "../src/phone.mjs";
import {
  batchSize, displayTitles, excerpt, forgetRemoved, listSync, matchesChat, rememberLiveText,
  savedCoverage, savedFields, searchBatch, terms,
} from "../src/saved-search.mjs";

const machines = [
  { id: "fedora-1", label: "Fedora", connected: false, snapshotAt: 1600000000,
    apiKey: "never", origin: "https://not-a-route",
    chats: [{ id: "same", title: "Work chat", project: "Gallery", text: "private", parent: "main", work: true },
      { id: "main", title: "Frame pacing", project: "Gallery" }] },
  { id: "pi", label: "Pi", connected: true, chats: [{ id: "same", title: "Frame pacing", project: "Gallery" }] },
];

test("work labels use a listed parent or an unambiguous ID without revealing message text", async () => {
  const source = phoneSource(async () => Response.json({ machines }));
  const result = await source.list();
  const [fedora, pi] = result.machines;
  assert.doesNotMatch(JSON.stringify(result), /private|never|not-a-route/);
  assert.equal(fedora.snapshotAt, 1600000000000);
  assert.match(listSync(fedora), /Stale/);
  assert.match(listSync(pi), /unknown/);
  assert.equal(displayTitles(fedora.chats)[0].label, "Work chat · Frame pacing");
  const row = machines[0].chats[0];
  const chats = savedCatalog([
    { ...row, id: "first-000000" }, { ...row, id: "second-000000" },
    { id: "main", title: "Hidden" }, { id: "main", title: "Conflict" },
  ]).chats;
  assert.deepEqual(displayTitles(chats).map((c) => c.label), ["first-000000 · Work chat", "second-000000 · Work chat"]);
  const long = ["b", "a"].map((letter) => ({ ...row, id: "x".repeat(490) + letter + "-000000" }));
  const labels = (chats) => displayTitles(chats).map((c) => c.label);
  const marked = labels(long);
  assert.notEqual(marked[0].slice(0, 10), marked[1].slice(0, 10));
  assert.deepEqual(labels(long.toReversed()), marked.toReversed());
  assert.match(savedCoverage([]), /No saved text.*may be missing.*Attachments unavailable/);
});

test("work chats stay distinct when the visible parent or project prefix is the same", () => {
  const shared = "Campaign planning ".repeat(12);
  const work = { title: "Work chat", project: "Gallery" };
  const rows = [
    { ...work, id: "work-a12345", parentTitle: shared + "one" },
    { ...work, id: "work-b67890", parentTitle: shared + "two" },
    { ...work, id: "work-c33333", project: shared + "one" },
    { ...work, id: "work-d44444", project: shared + "two" },
    { ...work, id: "solo", project: "Studio", parentTitle: "Distinct" },
  ];
  const labeled = displayTitles(rows);
  assert.deepEqual(labeled.map((chat) => chat.label), [
    "a12345 · Work chat · " + shared + "one", "b67890 · Work chat · " + shared + "two",
    "c33333 · Work chat", "d44444 · Work chat", "solo · Work chat · Distinct",
  ]);
  assert.deepEqual(labeled.map(({ label, ...chat }) => chat), rows);
});

test("machine, project, title and a single readable message can be combined", () => {
  const [m, pi] = machines;
  const words = terms("  FEDORA  gallery   Ｐacing   pacing ");
  const messages = [{ text: "Adjust frame PACING" }];
  assert.deepEqual(words, ["fedora", "gallery", "pacing"]);
  assert.equal(matchesChat(words, savedFields(m, m.chats[0]), messages), true);
  assert.equal(matchesChat(words, savedFields(pi, pi.chats[0]), messages), false);
  assert.equal(matchesChat(terms("one two"), [], [{ text: "one" }, { text: "two" }]), false);
});

test("a result shows where its newest matching message has the words", () => {
  const history = [{ text: "The tide was low" }, { text: "Before anything else, check\n when the TIDE turns" }, { text: "Done" }];
  assert.deepEqual(excerpt(terms("tide"), ["Harbor"], history), ["…when the ", "TIDE", " turns"]);
  assert.deepEqual(excerpt(terms("harbor low"), ["Harbor"], history), ["…tide was ", "low", ""]);
  assert.equal(excerpt(terms("harbor"), ["Harbor"], history), null);
  assert.equal(excerpt(terms("storm"), ["Harbor"], history), null);
});

test("text reads are bounded, cancelable, scoped by computer and retain no message bodies", async () => {
  const rows = machines.map((m) => ({ m, chat: m.chats[0] }));
  const controller = new AbortController();
  const busy = Promise.withResolvers();
  let inFlight = 0;
  const batch = [...rows, { ...rows[0], chat: { id: "error" } }];
  const result = searchBatch(batch, ["tide"], async (m, id) => {
    if (id === "error") throw new Error("Offline");
    assert.equal(id, "same");
    inFlight++;
    await busy.promise;
    return [{ text: m === "pi" ? "tide" : "inland" }];
  }, controller.signal);
  assert.equal(inFlight, 2);
  busy.resolve();
  const { hits, failed } = await result;
  assert.deepEqual([...hits], [rows[1].chat]);
  assert.deepEqual(failed, [batch.at(-1)]);
  await assert.rejects(searchBatch(Array(batchSize + 1).fill(rows[0]), ["x"], assert.fail, controller.signal));
  const late = Promise.withResolvers();
  const waiting = searchBatch(rows, ["tide"], () => late.promise, controller.signal);
  controller.abort();
  late.resolve([{ text: "tide" }]);
  await assert.rejects(waiting, { name: "AbortError" });
});

test("live search keeps at most 12 recently opened chats, bounded text only, and drops removed chats", () => {
  const index = new Map();
  const text = "A".repeat(65533);
  rememberLiveText(index, "first", [{ text: "omit this" }, { text: "prefix.end" }, { text, token: "private" }]);
  assert.deepEqual(index.get("first"), [{ text }, { text: "end" }]);
  for (let i = 1; i < 12; i++) rememberLiveText(index, String(i), [{ text: "chat " + i }]);
  rememberLiveText(index, "first", [{ text: "latest" }]);
  rememberLiveText(index, "last", [{ text: "last" }]);
  assert.equal(index.size, 12);
  assert.equal(index.has("1"), false);
  assert.deepEqual(index.get("first"), [{ text: "latest" }]);
  forgetRemoved(index, { chats: [{ id: "last" }] });
  assert.deepEqual([...index.keys()], ["last"]);
});

test("search tokens and reads end on refresh, cancel, navigation or device denial", async () => {
  const contents = new EventEmitter();
  const owner = {};
  let invoke, signal, deny = false;
  const late = Promise.withResolvers();
  let calls = 0;
  attachRemotes({
    contents, trusted: (event) => event === owner, hostname: "gateway.studio-tail.ts.net",
    ipcMain: { handle(name, fn) { assert.equal(name, "syl:remote"); invoke = fn; } },
    request: async (url, options) => {
      calls++;
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      if (deny) return new Response("", { status: 403 });
      if (url.endsWith("/machines")) return Response.json({ machines });
      signal = options.signal;
      await late.promise;
      return Response.json({ messages: [{ role: "user", text: "Should be suppressed" }] });
    },
  });
  const list = () => ({ searchId: crypto.randomUUID() });
  const read = (session) => ({ ...session, machineId: "pi", chatId: "same", requestId: crypto.randomUUID() });
  const a = list();
  assert.ok((await invoke({}, "savedList", a)).error);
  assert.equal(calls, 0);
  const result = await invoke(owner, "savedList", a);
  assert.doesNotMatch(JSON.stringify(result), /private|never|not-a-route/);
  assert.ok((await invoke(owner, "savedRead", { ...read(a), chatId: "main" })).error);
  assert.equal(calls, 1);
  const first = read(a);
  const canceled = invoke(owner, "savedRead", first);
  assert.equal(signal.aborted, false);
  await invoke(owner, "stopSaved", first);
  assert.equal(signal.aborted, true);
  const replaced = invoke(owner, "savedRead", read(a));
  const b = list();
  await invoke(owner, "savedList", b);
  assert.equal(signal.aborted, true);
  assert.ok((await invoke(owner, "savedRead", read(a))).error);
  const leaving = invoke(owner, "savedRead", read(b));
  contents.emit("did-start-navigation", { isMainFrame: true });
  assert.equal(signal.aborted, true);
  const c = list();
  await invoke(owner, "savedList", c);
  const slow = invoke(owner, "savedRead", read(c));
  const outstanding = signal;
  deny = true;
  const denied = await invoke(owner, "savedRead", read(c));
  assert.match(denied.error, /authorized/);
  assert.equal(outstanding.aborted, true);
  deny = false;
  late.resolve();
  const before = calls;
  assert.ok((await invoke(owner, "savedRead", read(c))).error);
  assert.equal(calls, before);
  for (const pending of [canceled, replaced, leaving, slow]) assert.ok((await pending).error);
  const fresh = list();
  await invoke(owner, "savedList", fresh);
  assert.ok((await invoke(owner, "savedRead", read(fresh))).messages);
  deny = true;
  assert.match((await invoke(owner, "savedList", list())).error, /authorized/);
  assert.ok((await invoke(owner, "savedRead", read(b))).error);
});
