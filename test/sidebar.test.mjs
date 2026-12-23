import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chatToHost } from "../src/hosted-chat.mjs";
import { remoteCatalog } from "../src/remote-catalog.mjs";
import {
  cameBack, hasUnread, hideHere, includesChat, markRead, markUnread, observeRemote, observeTranscript, pinnedFirst, readVisible,
  rememberRemote, restoreRemote, topState,
} from "../src/sidebar.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";

test("the top of the sidebar keeps a chat until it was opened and left", () => {
  const running = { activities: ["running", null] };
  const state = {};
  assert.equal(topState(state, {}), null);
  assert.equal(topState(state, { open: true }), null, "Opening a quiet chat doesn't move it");
  assert.equal(topState(state, running), "working");
  assert.equal(topState(state, { activities: ["running", "approval"] }), "attention");
  // It finishes while another chat is open, is read, then left.
  markUnread(state);
  assert.equal(topState(state, {}), "attention");
  markRead(state);
  assert.equal(topState(state, { open: true }), "open");
  assert.equal(topState(state, { open: true }), "open");
  assert.equal(topState(state, {}), null);
  assert.equal(topState(state, { open: true }), null);
});

test("a chat elsewhere that stops out of sight needs a look until it was seen", () => {
  const top = (state, chat, open = false) => topState(state, { activities: [chat.activity], open });
  const idle = { messageId: "a", messageRevision: "Hello", snapshotSequence: 10 }, running = { ...idle, activity: "running" };
  const stopped = (between = () => {}, visible = false) => {
    const state = {};
    observeRemote(state, idle, false);
    assert.equal(top(state, idle), null, "It never worked while Syl was connected");
    observeRemote(state, running, false);
    assert.equal(top(state, running), "working");
    between(state);
    observeRemote(state, idle, visible);
    return state;
  };
  const state = stopped();
  assert.equal(top(state, idle), "attention");
  // Selecting it isn't seeing it. Its transcript can fail to load.
  assert.equal(top(state, idle, true), "attention");
  assert.equal(top(state, idle), "attention");
  observeTranscript(state, [{ id: "a", text: "Hello", sequence: 10 }], { visible: true, inView: () => true, opening: true, unreadVersion: state.unreadVersion });
  assert.equal(top(state, idle, true), "open");
  assert.equal(top(state, idle), null);
  assert.equal(top(stopped(undefined, true), idle), null, "The user saw it stop");
  // Mark read is enough, before and after it stops. A mark on an idle chat goes with it too.
  assert.equal(top(stopped(markRead), idle), null);
  const read = stopped();
  markRead(read);
  assert.equal(top(read, idle), null);
  markUnread(read);
  assert.equal(top(read, idle), "attention");
  markRead(read);
  assert.equal(top(read, idle), null);
  // A closed chat stays out of the way.
  const closed = {};
  for (const chat of [idle, running, idle]) observeRemote(closed, { ...chat, closed: true }, false);
  assert.equal(hasUnread(closed), false);
});

test("a stop while a chat elsewhere is opening was seen once it loads", () => {
  const view = [{ id: "a", text: "Hello", sequence: 10 }];
  const idle = { messageId: "a", messageRevision: "Hello", snapshotSequence: 10 };
  for (const [name, change, unread] of [
    ["nothing", () => {}, false],
    ["marked before", null, false],
    ["marked since", (state) => markUnread(state), true],
    ["marked since, then read", (state) => { markUnread(state); markRead(state); }, false],
  ]) {
    const state = {};
    observeRemote(state, idle, false);
    observeRemote(state, { ...idle, activity: "running" }, false);
    if (!change) markUnread(state);
    const { unreadVersion } = state;
    change?.(state);
    observeRemote(state, idle, false);
    assert.equal(hasUnread(state), name !== "marked since, then read", name);
    // It can load behind another app. Then coming back opens it.
    const hidden = structuredClone({ opening: true, unreadVersion });
    observeTranscript(state, view, { ...hidden, visible: false });
    assert.equal(hasUnread(state), name !== "marked since, then read", name);
    observeTranscript(state, view, { ...hidden, visible: true });
    assert.equal(hasUnread(state), unread, name);
  }
});

// Another launch knows only what was saved.
function restart(state, before, after) {
  const saved = rememberRemote(state, before);
  const next = {};
  if (saved) restoreRemote(next, JSON.parse(JSON.stringify(saved)));
  observeRemote(next, after, false);
  return next;
}

test("a restart keeps what a chat elsewhere was doing apart from what the user has seen", () => {
  const message = (id, activity, closed = false) => ({ messageId: id, messageRevision: id, snapshotSequence: 10, closed, ...(activity && { activity }) });
  const start = (activity, closed) => {
    const state = {};
    observeRemote(state, message("a", activity, closed), false);
    return state;
  };
  const running = message("a", "running"), idle = message("a");
  assert.equal(rememberRemote(start(), idle), undefined, "A quiet chat isn't saved");

  // It works. A stop needs a look, whether Syl was open for it or not.
  let state = restart(start("running"), running, running);
  assert.equal(hasUnread(state), false);
  observeRemote(state, idle, false);
  assert.ok(hasUnread(state));
  assert.ok(hasUnread(restart(start("running"), running, idle)));

  // It works and needs a look already.
  const unread = start("running");
  markUnread(unread);
  assert.ok(includesChat("unread", restart(unread, running, running), "running"));
  assert.ok(hasUnread(restart(unread, running, idle)));

  // It was marked read. The end of that run is covered, a new message isn't.
  const read = start("running");
  markRead(read);
  assert.equal(hasUnread(restart(read, running, idle)), false);
  state = restart(read, running, running);
  observeRemote(state, idle, false);
  assert.equal(hasUnread(state), false);
  assert.ok(hasUnread(restart(read, running, message("b"))));
  assert.ok(hasUnread(restart(read, running, message("b", "running"))));
  // Each launch names the same text differently, so that alone isn't new. An edit after it is.
  state = restart(read, running, { ...running, messageRevision: "same text" });
  assert.equal(hasUnread(state), false);
  observeRemote(state, { ...running, messageRevision: "edited", snapshotSequence: 11 }, false);
  assert.ok(hasUnread(state));
  observeRemote(read, { ...message("b", "running"), snapshotSequence: 11 }, false);
  assert.ok(hasUnread(read));
  assert.deepEqual(rememberRemote(read, message("b", "running")), { known: ["a"], unseen: ["b"], run: "unread" });

  // A request ends that too, so the stop after it needs a look again.
  const asked = start("running");
  markRead(asked);
  observeRemote(asked, { ...message("a", "approval"), pending: { id: "ask" } }, false);
  assert.ok(cameBack(asked));
  observeRemote(asked, idle, false);
  assert.ok(hasUnread(asked));

  // Closed on its computer, brought back by a new message.
  const closed = start(null, true);
  assert.equal(rememberRemote(closed, message("a", null, true)), undefined);
  const reply = { ...message("b", null, true), snapshotSequence: 11 };
  observeRemote(closed, reply, false);
  state = restart(closed, reply, reply);
  assert.ok(hasUnread(state) && state.surfaced);
  hideHere(state);
  assert.equal(rememberRemote(state, reply), undefined, "Hide here lasts");
  // One that was closed there while Syl was closed stays closed, also with a last reply.
  for (const id of ["a", "b"]) {
    state = restart(unread, running, message(id, null, true));
    assert.ok(!state.surfaced);
    assert.equal(rememberRemote(state, message(id, null, true)), undefined);
  }
});

test("a restart keeps which replies elsewhere are unseen", () => {
  const list = (id, snapshotSequence) => ({ messageId: id, messageRevision: id, snapshotSequence });
  const rows = (...ids) => ids.map((id, i) => ({ id, text: id, snapshotSequence: 20 + i }));
  const open = (state, view, hidden = []) => {
    observeTranscript(state, view, { visible: true, opening: true, unreadVersion: state.unreadVersion, inView: (index) => !hidden.includes(view[index].id) });
    return hasUnread(state);
  };
  const state = {};
  observeRemote(state, list("a", 10), false);
  observeRemote(state, { ...list("c", 12), earlierMessages: [{ messageId: "b", messageRevision: "b", messageSequence: 11 }] }, false);
  // Opening it shows the last reply. The one before stays out of view.
  assert.ok(open(state, rows("a", "b", "c"), ["b"]));
  assert.deepEqual(rememberRemote(state, list("c", 12)), { known: ["a", "b", "c"], unseen: ["b"], loaded: true });
  let next = restart(state, list("c", 12), list("c", 30));
  assert.ok(open(next, rows("a", "b", "c"), ["b"]), "Opening isn't seeing it");
  next = restart(next, list("c", 30), list("c", 40));
  assert.ok(hasUnread(next), "Nor is another restart");
  assert.equal(open(next, rows("a", "b", "c")), false);
  assert.equal(rememberRemote(next, list("c", 40)), undefined);
  markRead(state);
  assert.equal(hasUnread(restart(state, list("c", 12), list("c", 30))), false);

  // The list names only the last reply. One before it that came while Syl was closed is new as well.
  const late = {};
  observeRemote(late, { ...list("a", 10), activity: "running" }, false);
  observeRemote(late, { ...list("b", 11), activity: "running" }, false);
  next = restart(late, { ...list("b", 11), activity: "running" }, list("d", 30));
  assert.ok(open(next, rows("before", "a", "b", "c", "d"), ["c"]));
  readVisible(next, () => true);
  assert.equal(hasUnread(next), false);
  // A gap before a reply that was announced already is found later too.
  next = restart(late, { ...list("b", 11), activity: "running" }, { ...list("b", 30), activity: "running" });
  assert.ok(open(next, rows("before", "a", "skipped", "b"), ["skipped"]));

  // An ID that can't be saved doesn't take the others with it.
  const odd = "x".repeat(513);
  assert.ok(open(next, rows("a", "skipped", "b", odd), ["skipped", odd]));
  assert.deepEqual(rememberRemote(next, list("b", 30)), { known: ["before", "a", "skipped", "b"], unseen: ["skipped"], loaded: true, run: "unread" });
  open(next, rows("a", "skipped", "b", odd), ["skipped"]);

  // The user's own mark goes with opening. A reply out of view doesn't.
  markUnread(next);
  assert.equal(rememberRemote(next, list("b", 30)).unread, true);
  next = restart(next, list("b", 30), list("b", 40));
  assert.ok(open(next, rows("a", "skipped", "b"), ["skipped"]));
  assert.equal(next.unread, undefined);
});

test("what a chat elsewhere asks or says while Syl is closed needs a look", () => {
  const chat = (id, activity, request) => ({ messageId: id, messageRevision: id, snapshotSequence: 10, activity, ...(request && { pending: { id: request } }) });
  const running = chat("a", "running"), idle = chat("a");
  const start = (before, read) => {
    const state = {};
    observeRemote(state, idle, false);
    observeRemote(state, before, false);
    if (read) markRead(state);
    return state;
  };
  for (const read of [false, true]) {
    // The request is new although the last message is the same. The stop after it doesn't hide it.
    let state = restart(start(running, read), running, chat("a", "approval", "ask"));
    assert.ok(includesChat("unread", state, "approval"));
    observeRemote(state, idle, false);
    assert.ok(hasUnread(state));
    // So is a message in a run that goes on.
    state = restart(start(running, read), running, chat("b", "running"));
    assert.ok(includesChat("unread", state, "running"));
    observeRemote(state, chat("b"), false);
    assert.ok(hasUnread(state));
  }
  // The request it already had isn't new. Another one is.
  const asked = chat("a", "approval", "ask");
  assert.equal(hasUnread(restart(start(asked, true), asked, asked)), false);
  assert.ok(hasUnread(restart(start(asked, true), asked, chat("a", "approval", "again"))));
  assert.equal(hasUnread(restart(start(asked, true), asked, idle)), false);
  // A chat without a message, and one that gets its first.
  const empty = chat(undefined, "running");
  assert.equal(hasUnread(restart(start(empty, true), empty, empty)), false);
  assert.ok(hasUnread(restart({ known: true, run: { read: true } }, empty, running)));
});

test("a restart starts after the last message that was read or was history", () => {
  const list = (messageId, snapshotSequence, activity = "running") => ({ messageId, messageRevision: messageId, snapshotSequence, activity });
  const rows = (...ids) => ids.map((id) => ({ id, text: id.startsWith("blank") ? "" : id, snapshotSequence: 40 }));
  const unseen = (state, view, inView = () => false) => {
    observeTranscript(state, view, { visible: true, opening: true, inView });
    return [...state.unseenMessages ?? []].sort();
  };
  // Its computer names no message, but the transcript was open. An empty one is known too.
  for (const history of [rows("a", "b"), []]) {
    const state = {}, unnamed = { snapshotSequence: 10, activity: "running" };
    observeRemote(state, unnamed, true);
    observeTranscript(state, history, { visible: true, opening: true });
    const next = restart(state, unnamed, list("d", 30));
    assert.deepEqual(unseen(next, [...history, ...rows("c", "d")]), ["c", "d"]);
  }
  // Without either, only the reply that was named is new.
  const unknown = {}, unnamed = { snapshotSequence: 10, activity: "running" };
  observeRemote(unknown, unnamed, false);
  assert.deepEqual(unseen(restart(unknown, unnamed, list("d", 30)), rows("c", "d")), ["d"]);

  // Mark read covers what was announced by then, also once something else follows.
  const read = {};
  observeRemote(read, list("a", 10), false);
  observeRemote(read, { ...list("b"), messageSequence: 11 }, false);
  markRead(read);
  observeRemote(read, { ...list("c"), messageSequence: 12 }, false);
  assert.deepEqual(rememberRemote(read, list("c")), { known: ["a", "b"], unseen: ["c"], run: "unread" });
  assert.deepEqual(unseen(restart(read, list("c"), list("c", 30)), rows("a", "b", "c")), ["c"]);

  // The list is behind the transcript, or the last reply was removed.
  const behind = {};
  observeRemote(behind, list("a", 10), true);
  observeTranscript(behind, rows("a", "b"), { visible: true, opening: true });
  assert.equal(hasUnread(restart(behind, list("a"), list("a", 30))), false);
  assert.deepEqual(unseen(restart(behind, list("a"), list("c", 30)), rows("a", "b", "c")), ["c"]);
  assert.deepEqual(unseen(restart(behind, list("a"), list("c", 30)), rows("a", "c")), ["c"]);

  // A reply that had no text yet is new once it has some.
  for (const named of [true, false]) {
    const blank = {}, start = { ...list(named ? "blank" : "a", 10), ...(named && { messageRevision: undefined }) };
    observeRemote(blank, start, true);
    if (!named) observeTranscript(blank, rows("a", "blank"), { visible: true, opening: true });
    assert.equal(hasUnread(restart(blank, start, { ...start, snapshotSequence: 30 })), false);
    assert.ok(hasUnread(restart(blank, start, { ...start, messageId: "blank", messageRevision: "Hello", snapshotSequence: 30 })));
  }
});

test("what was read stays read after several restarts and when messages are removed", () => {
  const list = (messageId, snapshotSequence) => ({ messageId, messageRevision: messageId, snapshotSequence, activity: "running" });
  const open = (state, ids, seen) => {
    const rows = ids.map((id) => ({ id, text: id, snapshotSequence: 90 }));
    observeTranscript(state, rows, { visible: true, opening: true, inView: (index) => seen.includes(ids[index]) });
    return [...state.unseenMessages ?? []];
  };
  // Of two replies only the last was seen. Then the chat is marked read, and another reply comes.
  const again = (state, chat) => restart(state, chat, chat), reconnect = (state, chat) => { observeRemote(state, chat, false); return state; };
  for (const first of [again, reconnect]) for (const second of [again, reconnect]) {
    let state = {};
    for (const [index, id] of ["a", "b", "c"].entries()) observeRemote(state, list(id, 10 + index), false);
    assert.deepEqual(open(state, ["a", "b", "c"], ["c"]), ["b"]);
    state = first(state, list("c", 91));
    assert.deepEqual([...state.unseenMessages], ["b"]);
    markRead(state);
    observeRemote(state, list("d", 92), false);
    state = second(state, list("d", 93));
    assert.deepEqual(open(state, ["a", "b", "c", "d"], ["d"]), []);
  }

  // The list names a reply without its text, and not the one before it. Mark read covers both, however often Syl restarted.
  for (const second of [again, reconnect]) {
    const state = {}, late = (snapshotSequence) => ({ messageId: "late", snapshotSequence, activity: "running" });
    observeRemote(state, list("a", 10), false);
    const next = second(restart(state, list("a", 10), late(20)), late(30));
    assert.ok(hasUnread(next));
    markRead(next);
    observeTranscript(next, ["a", "skipped", "late"].map((id) => ({ id, text: id === "late" ? "" : id, snapshotSequence: 90 })),
      { visible: true, opening: true, inView: () => false });
    assert.equal(hasUnread(next), false);
  }

  // Its computer removes the last reply while Syl is closed and writes others.
  for (const removed of [1, 3]) {
    const ids = ["a", "b", "c", "d"], left = ids.slice(0, -removed), state = {};
    observeRemote(state, list("d", 10), false);
    assert.deepEqual(open(state, ids, ids), []);
    const next = restart(state, list("d", 91), list("f", 92));
    assert.deepEqual(open(next, [...left, "e", "f"], ["f"]), ["e"]);
  }

  // A long chat keeps the last ones, in the order of the transcript.
  const long = {}, ids = Array.from({ length: 1200 }, (_, index) => "m" + index);
  observeRemote(long, list(ids.at(-1), 10), false);
  open(long, ids, ids);
  assert.deepEqual(rememberRemote(long, list(ids.at(-1), 10)).known, ids.slice(-500));
});

test("a restart leaves the same marks as a lost connection", () => {
  // Each history is made up from its number. One launch keeps its memory, the other only what was saved.
  let compared = 0;
  for (let n = 1; n <= 3000; n++) {
    let seed = n * 7919, sequence = 10, count = 0, activity, pending, closed = false, open = false, named = n % 4 > 0;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const pick = (names) => names[Math.floor(random() * names.length)];
    // The replies nobody has seen yet, whatever either launch says.
    const messages = [], hidden = new Set(), missed = new Set(), steps = [];
    let states = [{}];
    const add = (text) => messages.push({ id: "m" + count++, text }) && messages.at(-1);
    const chat = (timing) => {
      const last = named ? messages.at(-1) : undefined;
      return { ...(last && { messageId: last.id, ...(last.text && { messageRevision: last.text }) }), activity, pending, closed, ...timing };
    };
    const list = (timing) => { for (const state of states) observeRemote(state, chat(timing), open); };
    const inView = (index) => !hidden.has(messages[index].id);
    const looked = () => { if (open) for (const { id } of messages) if (!hidden.has(id)) missed.delete(id); };
    const transcript = (opening) => {
      for (const state of states) observeTranscript(state, messages.map(({ id, text, at }) => ({ id, text, ...at })),
        { visible: open, inView, through: sequence, opening, unreadVersion: state.unreadVersion });
    };
    const arrived = (message) => {
      message.at = { sequence };
      named = true;
      if (message.text) missed.add(message.id);
      const feeds = [() => message === messages.at(-1) && list({ messageSequence: sequence }), () => open && transcript(false)];
      if (random() < 0.5) feeds.reverse();
      for (const feed of feeds) feed();
      looked();
    };
    const change = {
      reply() { arrived(add("Text")); },
      blank() { arrived(add("")); },
      fill() { const message = messages.find(({ text }) => !text); if (message) { message.text = "Text"; arrived(message); } },
      remove() {
        // A closed chat can come back into the list for the message before it, which is no news.
        if (closed || !messages.length) return;
        missed.delete(messages.pop().id);
        if (open) transcript(false);
      },
      run() { activity = activity ? undefined : "running"; pending = undefined; },
      ask() { activity = "approval"; pending = { id: "ask" + sequence }; },
      close() { closed = !closed; },
    };
    const look = {
      open() {
        open = true;
        hidden.clear();
        for (const message of messages) {
          if (random() < 0.4) hidden.add(message.id);
          message.at = { snapshotSequence: sequence };
        }
        transcript(true);
        looked();
      },
      leave() { open = false; for (const state of states) state.pendingRows?.clear(); },
      scroll() {
        for (const id of [...hidden]) if (random() < 0.5) hidden.delete(id);
        if (open) for (const state of states) readVisible(state, inView);
        looked();
      },
      read() { states.forEach(markRead); missed.clear(); },
      mark() { for (const state of states) markUnread(state); },
      hide() { for (const state of states) if (state.surfaced) hideHere(state); },
    };
    const step = (names) => {
      const name = pick(names);
      steps.push(name);
      sequence++;
      if (look[name]) return look[name]();
      change[name]();
      if (["run", "ask", "close", "remove"].includes(name)) list(messages.at(-1)?.at);
    };
    const all = [...Object.keys(change), ...Object.keys(look), "reply", "run"];
    const same = () => {
      const [kept, restored] = states.map((state) => ({
        unread: Boolean(state.unread), listed: !closed || Boolean(state.surfaced), unseen: [...state.unseenMessages ?? []].sort(),
      }));
      // Neither launch sees everything. Where they differ, the restart has to be the one that is right.
      const differ = [...kept.unseen.filter((id) => !restored.unseen.includes(id) && !missed.has(id)),
        ...restored.unseen.filter((id) => !kept.unseen.includes(id) && missed.has(id))];
      if (differ.length) kept.unseen = kept.unseen.filter((id) => !differ.includes(id)).concat(restored.unseen.filter((id) => differ.includes(id))).sort();
      assert.deepEqual(restored, kept, n + ": " + steps.join(" "));
      return !differ.length;
    };

    for (let i = random() * 4; i > 1; i--) add("Text");
    list({ snapshotSequence: sequence });
    // Without a named message only the transcript tells what is known.
    if (!named) look.open();
    for (let i = random() * 9; i > 0; i--) step(all);
    let going = true;
    for (let restarts = random() * 3; restarts > 0 && going; restarts--) {
      look.leave();
      const saved = rememberRemote(states.at(-1), chat());
      if (!saved) break;
      compared++;
      const [kept] = states;
      steps.push("restart");
      states = [];
      for (let i = random() * 5; i > 0; i--) step(Object.keys(change));
      states = [kept, {}];
      restoreRemote(states[1], JSON.parse(JSON.stringify(saved)));
      list({ snapshotSequence: ++sequence });
      going = same();
      // Text for an earlier blank reply can come before or after Mark read and Hide here. Neither launch can tell.
      const next = ["open", "scroll", ...all].filter((name) => !steps.includes("fill") || !["fill", "read", "hide"].includes(name));
      for (let i = 0; i < 4 && going; i++) {
        step(next);
        going = same();
      }
    }
  }
  assert.ok(compared > 3000, "Enough restarts were compared: " + compared);
});

test("coming back clears only a mark made because nobody was looking, also after a restart", () => {
  const state = {};
  markUnread(state, true);
  assert.equal(cameBack(state), true);
  assert.equal(hasUnread(state), false);
  assert.equal(cameBack(state), false);
  // The user's own mark stays, also when a reply arrives after it or before it.
  markUnread(state);
  markUnread(state, true);
  assert.equal(cameBack(state), false);
  markRead(state);
  markUnread(state, true);
  markUnread(state);
  assert.equal(cameBack(state), false);
  assert.equal(hasUnread(state), true);
  // The sidebar state is saved as it is.
  for (const unseen of [true, false]) {
    const saved = {};
    markUnread(saved, unseen);
    assert.equal(cameBack(JSON.parse(JSON.stringify(saved))), unseen);
  }
});

test("sidebar choices survive restart without changing the original chat, history or shared title", (t) => {
  const profile = mkdtempSync(join(tmpdir(), "syl-sidebar-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const store = createWorkspaceStore(profile);
  const chat = { id: "chat-1", machineId: "local", project: null, title: "Original",
    history: [{ role: "user", text: "Original" }] };
  const row = { chat, draft: "Keep", settled: false, sidebar: { alias: "Local only", pinned: true, unread: true } };
  const data = { version: 1, projects: [], grants: [], selected: chat.id, quiet: true, rows: [row] };
  store.save(data);
  const restored = createWorkspaceStore(profile).load();
  assert.deepEqual(restored, data);
  const shared = chatToHost(restored, chat.id);
  assert.equal(shared.title, chat.title);
  assert.doesNotMatch(JSON.stringify(shared), /Local only|pinned|unread|quiet/);
  for (const sidebar of [
    null, { alias: "  " }, { alias: "x\ny" }, { alias: "\u202Etest" }, { alias: "a".repeat(101) },
    { unread: "yes" }, { pinned: 1 }, { machineId: "pi" }, { approved: true },
  ]) assert.throws(() => store.save({ ...data, rows: [{ ...row, sidebar }] }), /invalid/);
  assert.throws(() => store.save({ ...data, quiet: "yes" }), /invalid/);
  assert.deepEqual(store.load(), data);
});

test("pinning is stable within a group and filters distinguish working from blocked", () => {
  const all = [{}, { pinned: true }, { unread: true }, { pinned: true, unread: true }];
  assert.deepEqual(pinnedFirst(all, (row) => row), [all[1], all[3], all[0], all[2]]);
  assert.deepEqual(all.filter((row) => includesChat("unread", row)), [all[2], all[3]]);
  assert.deepEqual(all.filter((row) => includesChat("pinned", row)), [all[1], all[3]]);
  for (const activity of ["approval", "running"]) {
    assert.ok(includesChat(activity, null, activity));
    assert.equal(includesChat(activity, null, null), false);
  }
  assert.equal(includesChat("running", {}, "approval"), false);
  assert.equal(includesChat("approval", {}, "running"), false);
  assert.equal(includesChat("approval", {}, "waiting"), false);
  assert.equal(includesChat("running", {}, "waiting"), false);
  assert.ok(includesChat("waiting", {}, "waiting"));
  assert.ok(includesChat("waiting", {}, "approval"));
  assert.equal(includesChat("waiting", {}, "running"), false);
  assert.equal(includesChat("waiting", {}, null), false);
});

test("live metadata carries activity and message identity without previews or command text", () => {
  const session = { machineId: "fedora-1", environmentId: "test" };
  const config = { environment: { ...session, orchestrationProtocolVersion: 2, platform: { os: "linux" } },
    providers: [], settings: { providerInstances: {}, projectSettingsOverrides: {} } };
  const thread = {
    id: "chat-1", title: "Project", projectId: "work", providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "test" }, updatedAt: "2026-12-17T00:00:00Z",
    settledOverride: "settled", archivedAt: null, deletedAt: null, worktreePath: null,
    latestVisibleMessage: { role: "assistant", id: "m1", text: "private draft" }, status: "running",
  };
  const get = () => remoteCatalog(session, { schemaVersion: 1, snapshotSequence: 1, archivedThreads: [],
    projects: [{ id: "work", title: "Work", workspaceRoot: "/work" }], threads: [thread] }, config).chats[0];
  const state = {};
  const receive = () => {
    const item = get();
    assert.doesNotMatch(JSON.stringify(item), /private/);
    observeRemote(state, item, false);
    return item;
  };
  assert.equal(receive().activity, "running");
  thread.activityRunStatus = "waiting";
  assert.equal(receive().activity, "waiting");
  delete thread.activityRunStatus;
  thread.status = "waiting";
  assert.equal(receive().activity, "waiting");
  thread.title = "Only the title changed";
  thread.status = "idle";
  assert.equal(receive().activity, undefined);
  assert.ok(!hasUnread(state) && !state.surfaced);
  thread.latestVisibleMessage.id = "m2";
  assert.equal(receive().messageId, "m2");
  assert.ok(state.surfaced && hasUnread(state));
  markRead(state);
  hideHere(state);
  receive();
  assert.ok(!hasUnread(state) && !state.surfaced);
  thread.activityRunStatus = "waiting";
  thread.pendingRuntimeRequest = { id: "pending", kind: "command", command: "private command" };
  assert.equal(receive().activity, "approval");
  assert.ok(state.surfaced && hasUnread(state));
  markRead(state);
  hideHere(state);
  receive();
  assert.ok(!hasUnread(state) && !state.surfaced);
  thread.pendingRuntimeRequest.id = "next-request";
  receive();
  assert.ok(state.surfaced && hasUnread(state), "A new request can replace the old one without an idle update");
  thread.settledOverride = "active";
  receive();
  assert.ok(!state.surfaced);
});

test("a delayed message already seen here cannot undo Mark read or Hide here", () => {
  const state = {};
  const receive = (messageId) => observeRemote(state, { closed: true, messageId }, false);
  receive("original");
  receive("first");
  receive("second");
  assert.ok(hasUnread(state) && state.surfaced);
  markRead(state);
  hideHere(state);
  receive("first");
  receive("second");
  assert.ok(!hasUnread(state) && !state.surfaced);
  const other = {};
  observeRemote(other, { closed: true, messageId: "original" }, false);
  observeRemote(other, { closed: true, messageId: "first" }, false);
  assert.ok(hasUnread(other) && other.surfaced, "Message IDs are local to each source and chat");
  receive("third");
  assert.ok(hasUnread(state) && state.surfaced);
});

test("a catalog announcement stays unread until its text is delivered or explicitly marked read", () => {
  for (const visible of [true, false]) {
    const state = {};
    const catalog = (messageId) => observeRemote(state, { messageId, closed: true }, visible);
    const receive = (ids, opening = false) => observeTranscript(state, ids.map((id) => ({ id, text: id })),
      { visible: true, opening, unreadVersion: state.unreadVersion });
    catalog("start");
    receive(["start"], true);
    catalog("first");
    catalog("second");
    assert.ok(includesChat("unread", state));
    receive(["start", "first"], true);
    assert.ok(includesChat("unread", state), "a stale snapshot missed the second message");
    receive(["start", "first", "second"]);
    assert.equal(includesChat("unread", state), false);
    catalog("third");
    markRead(state);
    hideHere(state);
    observeTranscript(state, [{ id: "third", text: "third" }], { visible: false });
    assert.ok(!includesChat("unread", state) && !state.surfaced);
    catalog("fourth");
    markUnread(state);
    receive(["third", "fourth"]);
    assert.ok(includesChat("unread", state), "an explicit mark survives delivery and batch repeats");
  }
});

test("the initial restored transcript preserves decisions and genuine activity without reclassifying history", () => {
  for (const activity of ["none", "manual", "message"]) {
    const state = {};
    observeRemote(state, { messageId: "last", closed: true }, false);
    if (activity === "manual") markUnread(state);
    if (activity === "message") observeRemote(state, { messageId: "new", closed: true }, false);
    const view = [{ id: "old", text: "old" }, { id: "last", text: "last" }];
    if (activity === "message") view.push({ id: "new", text: "new" });
    observeTranscript(state, view, { visible: false });
    assert.equal(includesChat("unread", state), activity !== "none");
    assert.equal(Boolean(state.surfaced), activity === "message");
    markRead(state);
    hideHere(state);
    observeTranscript(state, [...view, { id: "offline", text: "offline" }], { visible: false });
    assert.ok(hasUnread(state) && state.surfaced);
  }
});

test("a slow first read or reopen distinguishes history from new or edited text in either delivery order", () => {
  for (const visible of [false, true]) for (const catalogFirst of [false, true]) {
    for (const first of [true, false]) for (const change of ["history", "edit", "append"]) {
      const state = {};
      const original = { id: "a", text: "North", sequence: 10 };
      const next = { id: change === "append" ? "b" : "a", text: change === "history" ? "North" : "South", sequence: 11 };
      const catalog = ({ id, text, sequence }) => observeRemote(state,
        { closed: true, messageId: id, messageRevision: text, messageSequence: sequence }, false);
      catalog(original);
      if (!first) observeTranscript(state, [original], { opening: true, visible: true });
      const unreadVersion = state.unreadVersion;
      if (catalogFirst) catalog(next);
      const view = change === "append" ? [original, next] : [next];
      view.unshift({ id: "old", text: "Earlier page", sequence: 11 });
      observeTranscript(state, view, { opening: true, visible, unreadVersion });
      const unread = !visible && change !== "history";
      assert.equal(hasUnread(state), unread, change + " at reopen");
      assert.equal(Boolean(state.surfaced), change !== "history");
      markRead(state);
      hideHere(state);
      if (!catalogFirst) catalog(next);
      observeTranscript(state, view, { visible: false });
      assert.ok(!hasUnread(state) && !state.surfaced, "echoes cannot undo Mark read or Hide here");
    }
  }
});

test("hidden reopens leave existing marks until a visible open succeeds", () => {
  const state = {};
  observeRemote(state, { messageId: "old" }, false);
  const view = [{ id: "old", text: "Old history" }];
  observeTranscript(state, view, { opening: true, visible: true });
  markUnread(state);
  const unreadVersion = state.unreadVersion;
  observeTranscript(state, view, { opening: true, visible: false, unreadVersion });
  assert.ok(hasUnread(state));
  observeTranscript(state, view, { opening: true, visible: true, unreadVersion });
  assert.ok(!hasUnread(state));
});

test("Mark read and Hide here cover the whole announced batch and expire independently", () => {
  for (const snapshot of [false, true]) for (const split of [true, false]) {
    for (const choice of ["both", "read", "hide"]) {
      const state = {};
      const initial = { id: "start", text: "Original", sequence: 10 };
      observeRemote(state, { closed: true, messageId: initial.id, messageRevision: initial.text, messageSequence: 10 }, true);
      observeTranscript(state, [initial], { visible: true });
      const older = { id: "a", text: "First", sequence: 11 };
      const latest = { id: "b", text: "Second", sequence: 12 };
      observeRemote(state, { closed: true, messageId: latest.id, messageRevision: latest.text,
        ...(snapshot ? { snapshotSequence: 13 } : { messageSequence: 12 }) }, false);
      assert.ok(state.surfaced && hasUnread(state));
      if (choice !== "hide") markRead(state);
      if (choice !== "read") hideHere(state);
      const check = (view) => {
        observeTranscript(state, view, { visible: false });
        assert.equal(hasUnread(state), choice === "hide", choice);
        assert.equal(Boolean(state.surfaced), choice === "read", choice);
      };
      if (split) check([initial, older]);
      check([initial, older, latest]);
      markRead(state);
      hideHere(state);
      observeTranscript(state, [initial, older, latest, { id: "c", text: "Third", sequence: 14 }], { visible: false });
      assert.ok(state.surfaced && hasUnread(state), "later activity is still new");
    }
  }
});

test("a later transcript snapshot cannot re-date a covered edit before the last announced reply", () => {
  for (const batch of [true, false]) for (const visible of [false, true]) {
    const state = {};
    observeRemote(state, { closed: true, messageId: "a", messageRevision: "Draft", snapshotSequence: 10 }, true);
    observeTranscript(state, [{ id: "a", text: "Draft", snapshotSequence: 10 }], { visible: true });
    const edit = { messageId: "a", messageRevision: "Edited", messageSequence: 15 };
    const latest = { closed: true, messageId: "b", messageRevision: "Added" };
    observeRemote(state, { ...latest, ...(batch ? { earlierMessages: [edit], messageSequence: 16 }
      : { snapshotSequence: 16 }) }, false);
    assert.ok(hasUnread(state) && state.surfaced);
    markRead(state);
    hideHere(state);
    observeRemote(state, { ...latest, activity: "running", snapshotSequence: 17 }, false);
    const snapshot = [{ id: "a", text: "Edited", snapshotSequence: 17 },
      { id: "b", text: "Added", snapshotSequence: 17 }];
    observeTranscript(state, snapshot, { visible, opening: true, unreadVersion: state.unreadVersion });
    assert.ok(!hasUnread(state) && !state.surfaced, "the status update does not make the edit new");
    observeTranscript(state, [{ id: "a", text: "Later edit", sequence: 18 }, snapshot[1]], { visible: false });
    assert.ok(hasUnread(state) && state.surfaced, "a genuinely newer edit to the earlier row still counts");
  }
});

test("a new edit to a known earlier reply is not history just because the last row matches", () => {
  for (const at of [15, 12]) for (const order of ["catalog", "thread", "thread only", "unchanged"]) {
    const state = {};
    const announce = (messageRevision, messageSequence) => observeRemote(state,
      { closed: true, messageId: "a", messageRevision, messageSequence }, false);
    announce("Draft", 10);
    observeTranscript(state, [{ id: "a", text: "Draft", snapshotSequence: 10 }], { visible: true });
    announce("First edit", at);
    const last = { closed: true, messageId: "b", messageRevision: "Next", snapshotSequence: 16 };
    observeRemote(state, last, false);
    markRead(state);
    hideHere(state);
    observeRemote(state, { ...last, activity: "running" }, false);
    const changed = order !== "unchanged";
    if (order === "catalog") announce("Later edit", 18);
    const messages = [{ id: "a", text: changed ? "Later edit" : "First edit", snapshotSequence: 18 },
      { id: "b", text: "Next", snapshotSequence: 18 }];
    observeTranscript(state, messages, { visible: false, opening: true });
    assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [changed, changed], order);
    if (order === "thread") announce("Later edit", 18);
    assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [changed, changed], order);
    markRead(state);
    hideHere(state);
    observeTranscript(state, messages, { visible: false });
    assert.ok(!hasUnread(state) && !state.surfaced);
  }
});

test("a later transcript confirms unchanged text through intervening replies and run updates", () => {
  for (const run of [false, true]) for (const order of ["unchanged", "catalog", "thread", "thread only"]) {
    const state = {};
    const announce = (messageRevision, messageSequence) =>
      observeRemote(state, { closed: true, messageId: "a", messageRevision, messageSequence }, false);
    announce("Original", 10);
    observeTranscript(state, [{ id: "a", text: "Original", sequence: 10 }], { visible: true });
    const first = { id: "a", text: "Edited", sequence: 15 };
    announce(first.text, first.sequence);
    const earlier = run ? [first] : [first, { id: "c", text: "Intervening reply", sequence: 18 }];
    observeTranscript(state, earlier, { visible: false, through: run ? 18 : undefined });
    observeRemote(state, { closed: true, messageId: "b", messageRevision: "Latest", snapshotSequence: 19 }, false);
    markRead(state);
    hideHere(state);
    const changed = order !== "unchanged";
    if (order === "catalog") announce("Newer", 21);
    const rows = [...earlier, { id: "b", text: "Latest" }].map(({ id, text }) => ({
      id, text: changed && id === "a" ? "Newer" : text, snapshotSequence: 21,
    }));
    observeTranscript(state, rows, { visible: false, opening: true });
    assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [changed, changed], order);
    if (order === "thread") announce("Newer", 21);
    assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [changed, changed], order);
  }
});

test("exact list events leave no slot for an earlier edit, but a real gap still can", () => {
  for (const gap of [null, 16, 17, 18]) for (const batch of [false, true]) {
    for (const changed of [false, true]) {
      const state = {};
      const update = (messageId, messageSequence) => ({ messageId, messageRevision: messageId, messageSequence });
      observeRemote(state, { closed: true, ...update("a", 15) }, false);
      observeTranscript(state, [{ id: "a", text: "a", sequence: 15 }], { visible: true });
      const others = [16, 17, 18].filter((n) => n !== gap).map((n) => update(String(n), n));
      const last = { closed: true, messageId: "b", messageRevision: "b", snapshotSequence: 19 };
      if (!batch) for (const item of others) observeRemote(state, { closed: true, ...item }, false);
      observeRemote(state, batch ? { ...last, earlierMessages: others } : last, false);
      markRead(state);
      hideHere(state);
      observeRemote(state, { ...last, activity: "running" }, false);
      const rows = ["a", ...others.map((item) => item.messageId), "b"].map((id) => ({
        id, text: id === "a" && changed ? "Edited" : id, snapshotSequence: 21,
      }));
      observeTranscript(state, rows, { visible: false, opening: true });
      const later = changed && gap === null;
      assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [later, later], "gap " + gap);
      if (changed) {
        observeRemote(state, { closed: true, messageId: "a", messageRevision: "Edited", messageSequence: gap ?? 21 }, false);
        assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [later, later]);
      }
    }
  }
});

test("an ID-only list event leaves room for its own text, unless the transcript already covered it", () => {
  for (const text of ["", "Partial"]) for (const messageId of ["a", "c"]) {
    for (const delivery of ["before", "after", "through"]) {
      const state = {};
      const first = { id: "a", text, sequence: 15 };
      const row = (chat) => observeRemote(state, { closed: true, ...chat }, false);
      row({});
      if (delivery !== "before") observeTranscript(state, [first], { visible: false, through: 15 });
      row({ messageId, messageSequence: 16 });
      row({ messageId: "d", messageSequence: 17, messageRevision: "d" });
      if (delivery !== "after") observeTranscript(state, [first],
        { visible: false, through: delivery === "through" ? 17 : 15 });
      const last = { messageId: "b", messageRevision: "b", snapshotSequence: 18 };
      row(last);
      markRead(state);
      hideHere(state);
      row({ ...last, activity: "running" });
      const messages = ["a", "d", "b"].map((id) => ({ id, text: id === "a" ? "Final" : id, snapshotSequence: 20 }));
      observeTranscript(state, messages, { visible: false, opening: true });
      const later = messageId === "c" || delivery === "through";
      assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [later, later], messageId + " " + delivery);
      row({ messageId: "a", messageRevision: "Final", messageSequence: 20 });
      assert.ok(hasUnread(state) && state.surfaced, "a later confirmation still counts");
    }
  }
});

test("adjacent events in other chats count only within the same environment after reconnecting", () => {
  for (const same of [true, false]) for (const gap of [true, false]) {
    const list = {};
    const state = { list };
    const other = { list: same ? list : {} };
    observeRemote(state, { closed: true, messageId: "a", messageRevision: "Initial", messageSequence: 15 }, false);
    observeTranscript(state, [{ id: "a", text: "Initial", sequence: 15 }], { visible: true });
    observeRemote(other, { messageId: "a", messageSequence: 17, firstMessageSequence: gap ? 17 : 16 }, false);
    observeRemote(state, { closed: true, messageId: "b", messageRevision: "B", snapshotSequence: 18 }, false);
    markRead(state);
    hideHere(state);
    observeTranscript(state, [{ id: "a", text: "Edited", snapshotSequence: 20 },
      { id: "b", text: "B", snapshotSequence: 20 }], { visible: false, opening: true });
    const later = same && !gap;
    assert.deepEqual([hasUnread(state), Boolean(state.surfaced)], [later, later]);
  }
});

test("a list naming only the last new reply does not make other appended rows history", () => {
  for (const catalogFirst of [true, false]) for (const snapshot of [true, false]) {
    for (const choice of ["none", "read", "hide", "both"]) {
      const state = {};
      const initial = { id: "start", text: "Old", snapshotSequence: 10 };
      observeRemote(state, { closed: true, messageId: "start", messageRevision: "Old", snapshotSequence: 10 }, true);
      observeTranscript(state, [initial], { visible: true });
      const announce = () => observeRemote(state, { closed: true, messageId: "b", messageRevision: "Last",
        ...(snapshot ? { snapshotSequence: 13 } : { messageSequence: 12 }) }, false);
      const choose = () => {
        if (choice === "read" || choice === "both") markRead(state);
        if (choice === "hide" || choice === "both") hideHere(state);
      };
      if (catalogFirst) { announce(); choose(); }
      const view = [{ id: "earlier", text: "Earlier page" }, initial, { id: "a", text: "First" },
        { id: "b", text: "Last" }].map(({ id, text }, i) =>
        ({ id, text, ...(snapshot ? { snapshotSequence: 14 } : { sequence: i + 9 }) }));
      observeTranscript(state, view, { visible: true, inView: (i) => i === 3 });
      if (!catalogFirst) { choose(); announce(); }
      assert.equal(hasUnread(state), choice === "none" || choice === "hide", choice);
      assert.equal(Boolean(state.surfaced), choice === "none" || choice === "read", choice);
      readVisible(state, (i) => i === 2);
      assert.ok(!hasUnread(state), "the prepended history does not need to be read");
    }
  }
});

test("an edit event or refreshed list can date an earlier row without undoing a later choice", () => {
  for (const known of [false, true]) for (const seen of ["hidden", "visible", "scrolled"]) {
    for (const choice of ["none", "read", "hide", "both"]) for (const timing of [
      { messageSequence: 18 }, { snapshotSequence: 20 }, { snapshotSequence: 22 },
    ]) {
      const state = {};
      const first = { id: known ? "a" : "start", text: "Draft", snapshotSequence: 10 };
      observeRemote(state, { closed: true, messageId: first.id, messageRevision: first.text, snapshotSequence: 10 }, true);
      observeTranscript(state, [first], { visible: true });
      observeRemote(state, { closed: true, messageId: "b", messageRevision: "Next", snapshotSequence: 16 }, false);
      markRead(state);
      hideHere(state);
      const rows = [{ id: "a", text: "Edited", snapshotSequence: 20 }, { id: "b", text: "Next", snapshotSequence: 20 }];
      if (!known) rows.unshift({ ...first, snapshotSequence: 20 });
      observeTranscript(state, rows, { visible: seen === "visible", opening: true });
      assert.ok(!hasUnread(state) && !state.surfaced, "a full snapshot alone cannot date this edit");
      if (seen === "scrolled") readVisible(state, (index) => rows[index].id === "a");
      if (choice === "read" || choice === "both") markRead(state);
      if (choice === "hide" || choice === "both") hideHere(state);
      const edit = { closed: true, messageId: "a", messageRevision: "Edited", ...timing };
      observeRemote(state, edit, false);
      assert.equal(Boolean(state.surfaced), choice === "none" || choice === "read", choice);
      assert.equal(hasUnread(state), seen === "hidden" && (choice === "none" || choice === "hide"), choice);
      readVisible(state, (index) => rows[index].id === "a");
      assert.ok(!hasUnread(state), "a later confirmation still refers to the rendered row");
      markRead(state);
      hideHere(state);
      observeRemote(state, edit, false);
      assert.ok(!hasUnread(state) && !state.surfaced);
    }
  }
});

test("unread edits clear individually when their matching rows are visible", () => {
  for (const other of ["none", "manual", "approval"]) {
    const state = {};
    const messages = ["a", "b", "c"].map((id) => ({ id, text: id, snapshotSequence: 10 }));
    observeRemote(state, { messageId: "c", messageRevision: "c", snapshotSequence: 10 }, true);
    observeTranscript(state, messages, { visible: true, opening: true });
    const rows = new Set([2]);
    const options = { visible: true, inView: (index) => rows.has(index) };
    const edited = [{ id: "a", text: "One", sequence: 11 }, { id: "b", text: "Two", sequence: 12 }, messages[2]];
    observeRemote(state, { messageId: "a", messageRevision: "One", snapshotSequence: 13 }, false);
    observeTranscript(state, edited, { ...options, opening: true });
    assert.ok(hasUnread(state), "the visible last row did not change");
    if (other === "manual") markUnread(state);
    if (other === "approval") observeRemote(state, { activity: "approval", pending: { id: "ask" } }, false);
    rows.clear();
    rows.add(1);
    readVisible(state, options.inView);
    assert.ok(hasUnread(state), "the first edit is still above the viewport");
    rows.clear();
    rows.add(0);
    readVisible(state, options.inView);
    assert.equal(hasUnread(state), other !== "none", other);
    markRead(state);
    observeTranscript(state, edited, { visible: false });
    assert.ok(!hasUnread(state), "an unchanged, now hidden edit stays read");
  }
});

test("scrolling over an old row cannot read a newer announcement or a replacement transcript", () => {
  const state = {};
  const catalog = (messageRevision, messageSequence) =>
    observeRemote(state, { messageId: "a", messageRevision, messageSequence }, false);
  catalog("Draft", 10);
  observeTranscript(state, [{ id: "a", text: "Draft", sequence: 10 }], { visible: true });
  observeTranscript(state, [{ id: "a", text: "Partial", sequence: 11 }], { visible: false });
  catalog("Finished", 12);
  readVisible(state, () => true);
  assert.ok(hasUnread(state), "the scrolled row has the wrong text");
  observeTranscript(state, [{ id: "a", text: "Finished", sequence: 12 }], { visible: false });
  observeTranscript(state, [{ id: "b", text: "Unrelated", sequence: 13 }], { visible: true });
  readVisible(state, () => true);
  assert.ok(hasUnread(state), "another reply occupies the old position");
  observeTranscript(state, [{ id: "a", text: "Finished", sequence: 12 }], { visible: true });
  assert.ok(!hasUnread(state));
});

test("late cross-ID announcements cannot override an explicit choice after a transcript batch", () => {
  const state = {};
  observeRemote(state, { closed: true, messageId: "original" }, false);
  observeTranscript(state, [], { visible: true });
  observeTranscript(state, [{ id: "latest", text: "Final", sequence: 15 }], { visible: false });
  assert.ok(state.surfaced && hasUnread(state));
  markRead(state);
  hideHere(state);
  const announce = (messageId, messageSequence) =>
    observeRemote(state, { closed: true, messageId, messageRevision: messageId, messageSequence }, false);
  announce("older", 14);
  assert.ok(!hasUnread(state) && !state.surfaced);
  announce("newer", 16);
  assert.ok(hasUnread(state) && state.surfaced);
});

test("a wider history window on reopen can prepend older messages without surfacing the chat", () => {
  const state = {};
  observeRemote(state, { closed: true, messageId: "last" }, false);
  const last = { id: "last", text: "Known" };
  observeTranscript(state, [last], { opening: true, visible: true });
  const earlier = { id: "earlier", text: "Older history" };
  observeTranscript(state, [earlier, last], { opening: true, visible: false });
  assert.ok(!hasUnread(state) && !state.surfaced);
  observeTranscript(state, [earlier, { ...last, text: "Changed" }], { opening: true, visible: false });
  assert.ok(hasUnread(state) && state.surfaced);
});

test("a bounded first read does not turn known text into new activity on a wider reopen", () => {
  for (const visible of [false, true]) for (const changed of [false, true]) {
    const state = {};
    observeRemote(state, { messageId: "a", messageRevision: "Original", snapshotSequence: 10 }, false);
    const last = { messageId: "b", messageRevision: "Next", messageSequence: 11 };
    observeRemote(state, last, false);
    observeTranscript(state, [{ id: "b", text: "Next", snapshotSequence: 11 }], { visible: true });
    observeRemote(state, { ...last, closed: true }, false);
    const rows = [{ id: "a", text: changed ? "Edited" : "Original", snapshotSequence: 14 },
      { id: "b", text: "Next", snapshotSequence: 14 }];
    observeTranscript(state, rows, { visible, opening: true });
    assert.equal(Boolean(state.surfaced), changed);
    assert.equal(hasUnread(state), changed && !visible);
  }
});

test("a previously omitted row needs its own later confirmation to count as edited history", () => {
  for (const idOnly of [false, true]) for (const visible of [false, true]) {
    for (const order of ["unchanged", "list first", "text first", "read again"]) {
      const state = {};
      observeRemote(state, { closed: true, messageId: idOnly ? "a" : undefined, snapshotSequence: 10 }, false);
      observeRemote(state, { closed: true, messageId: "b", messageRevision: "Last", messageSequence: 11 }, false);
      const last = { id: "b", text: "Last", snapshotSequence: 12 };
      observeTranscript(state, [last], { visible: true });
      markRead(state);
      hideHere(state);
      const first = { id: "a", text: "First", snapshotSequence: 16 };
      const confirm = () => observeRemote(state,
        { closed: true, messageId: first.id, messageRevision: first.text, messageSequence: 15 }, false);
      if (order === "list first") confirm();
      observeTranscript(state, [first, { ...last, snapshotSequence: 16 }], { visible, opening: true });
      if (order !== "list first") assert.ok(!hasUnread(state) && !state.surfaced, "history alone is not a new reply");
      if (order === "read again") { markRead(state); hideHere(state); }
      if (order === "text first" || order === "read again") confirm();
      const edited = order === "list first" || order === "text first";
      assert.equal(Boolean(state.surfaced), edited, order);
      assert.equal(hasUnread(state), edited && !visible, order);
    }
  }
});

test("a hidden continuation counts once, even with an unchanged message ID", () => {
  for (const start of ["", "   ", "Here", "There"]) {
    const state = {};
    const catalog = (messageId) => observeRemote(state, { messageId, closed: true }, true);
    const deliver = (text, visible) => observeTranscript(state, [{ id: "reply", text }], { visible });
    catalog("old");
    observeTranscript(state, [], { visible: true, opening: true });
    catalog("reply");
    deliver(start, true);
    assert.equal(hasUnread(state), !start.trim(), "an empty placeholder leaves the announcement pending");
    hideHere(state);
    deliver("Here!", false);
    assert.ok(hasUnread(state), "new text behind a dialog must be unread");
    if (start.trim()) assert.ok(state.surfaced, "new text can bring the chat back");
    markRead(state);
    hideHere(state);
    deliver("Here!", false);
    catalog("reply");
    assert.ok(!hasUnread(state) && !state.surfaced, "replays respect Mark read and Hide here");
    markUnread(state);
    deliver("Here!!", true);
    assert.ok(hasUnread(state), "a visible update respects Mark unread");
  }
});

test("an empty first snapshot does not hide the first real text under its catalog ID", () => {
  const state = {};
  const id = "reply";
  observeRemote(state, { messageId: id }, false);
  observeTranscript(state, [{ id, text: "" }], { visible: true, opening: true });
  assert.equal(hasUnread(state), false);
  observeTranscript(state, [{ id, text: "Finished" }], { visible: false });
  assert.ok(hasUnread(state));
});

test("first text on an earlier blank row is new, even behind a later reply", () => {
  for (const blank of ["", "  \n"]) for (const snapshot of [false, true]) {
    for (const order of ["thread", "catalog", "id only", "no list"]) {
      const state = {};
      const initial = { id: "start", text: "Old", snapshotSequence: 10 };
      observeRemote(state, { closed: true, messageId: initial.id, messageRevision: initial.text, snapshotSequence: 10 }, false);
      observeTranscript(state, [initial], { visible: true });
      if (order === "id only") observeRemote(state, { closed: true, messageId: "a", messageSequence: 15 }, false);
      const last = { id: "b", text: "Last", sequence: 16 };
      const pending = [initial, { id: "a", text: blank }, last];
      observeTranscript(state, pending, { visible: false, through: 16 });
      observeRemote(state, { closed: true, messageId: "b", messageRevision: last.text, snapshotSequence: 16 }, false);
      markRead(state);
      hideHere(state);
      observeTranscript(state, pending, { visible: false, through: 16 });
      assert.ok(!hasUnread(state) && !state.surfaced);
      const confirm = () => observeRemote(state,
        { closed: true, messageId: "a", messageRevision: "First", messageSequence: 17 }, false);
      if (order === "catalog") confirm();
      const view = [initial, { id: "a", text: "First", sequence: 17 }, last];
      observeTranscript(state, snapshot ? view.map(({ id, text }) => ({ id, text, snapshotSequence: 18 })) : view,
        { visible: true, opening: snapshot, inView: (index) => index === 2 });
      assert.ok(hasUnread(state) && state.surfaced, "unseen first text must bring the chat back");
      if (order === "thread") confirm();
      assert.ok(hasUnread(state));
      readVisible(state, (index) => index === 1);
      assert.ok(!hasUnread(state));
      hideHere(state);
      confirm();
      assert.ok(!hasUnread(state) && !state.surfaced);
    }
  }
});

test("remote revisions survive switching readers and resolve only on new delivery", () => {
  const state = {};
  const catalog = (messageRevision) => observeRemote(state, { messageId: "a", messageRevision, closed: true }, false);
  const receive = (revision, visible, opening = false) => observeTranscript(state,
    [{ id: "a", text: "Reply " + revision, revision }], { visible, opening, unreadVersion: state.unreadVersion });
  catalog("one");
  receive("one", true, true);
  catalog("one");
  assert.ok(!hasUnread(state) && !state.surfaced);
  catalog("two");
  assert.ok(hasUnread(state) && state.surfaced);
  receive("one", true, true);
  assert.ok(hasUnread(state), "an older snapshot cannot read a newer announcement");
  receive("two", true);
  assert.ok(!hasUnread(state));
  hideHere(state);
  catalog("three");
  assert.ok(hasUnread(state) && state.surfaced);
  markRead(state);
  hideHere(state);
  receive("three", false);
  catalog("three");
  assert.ok(!hasUnread(state) && !state.surfaced);
  receive("four", true);
  hideHere(state);
  catalog("four");
  assert.ok(!hasUnread(state) && !state.surfaced);
  markUnread(state);
  catalog("five");
  receive("five", true);
  assert.ok(hasUnread(state), "a visible revision cannot clear a manual mark");
});

test("edits delivered before a delayed matching catalog echo stay read and hidden", () => {
  const state = {};
  const catalog = (messageRevision) => observeRemote(state, { closed: true, messageId: "m", messageRevision }, false);
  const receive = (revision) => observeTranscript(state, [{ id: "m", text: revision, revision }], { visible: true });
  catalog("old");
  receive("old");
  receive("first");
  receive("second");
  markRead(state);
  hideHere(state);
  catalog("first");
  catalog("second");
  assert.ok(!hasUnread(state) && !state.surfaced);
  catalog("third");
  assert.ok(hasUnread(state) && state.surfaced);
});

test("a real edit back to earlier text is new after both feeds have caught up", () => {
  const state = {};
  const catalog = (messageRevision) => observeRemote(state, { messageId: "reply", messageRevision }, false);
  const receive = (revision, visible) => observeTranscript(state, [{ id: "reply", text: revision, revision }], { visible });
  catalog("A");
  receive("A", true);
  for (const revision of ["B", "A", "B"]) {
    catalog(revision);
    assert.ok(hasUnread(state), "catalog changed to " + revision);
    receive(revision, true);
    assert.ok(!hasUnread(state));
  }
  receive("A", false);
  assert.ok(hasUnread(state));
});

test("a partial delivery cannot consume a later revision or undo a newer choice", () => {
  for (const read of [false, true]) {
    const state = {};
    const catalog = (messageSequence, messageRevision) =>
      observeRemote(state, { closed: true, messageId: "a", messageSequence, messageRevision }, false);
    const receive = (sequence, revision, visible) => observeTranscript(state,
      [{ id: "a", text: revision, revision, sequence }], { visible });
    catalog(17, "North");
    receive(17, "North", true);
    catalog(19, "North trail");
    assert.ok(hasUnread(state) && state.surfaced);
    if (read) {
      markRead(state);
      hideHere(state);
    }
    receive(18, "North tr", !read);
    assert.equal(hasUnread(state), !read);
    assert.equal(Boolean(state.surfaced), !read);
    receive(19, "North trail", false);
    assert.equal(hasUnread(state), !read);
    assert.equal(Boolean(state.surfaced), !read);
    receive(20, "North trail ahead", false);
    assert.ok(hasUnread(state) && state.surfaced);
  }
});

test("a refreshed catalog cannot move an unchanged announcement past its matching text", () => {
  const state = {};
  observeRemote(state, { messageId: "old" }, true);
  observeTranscript(state, [], { visible: true, opening: true });
  for (const messageSequence of [19, 22]) {
    observeRemote(state, { messageId: "m", messageRevision: "final", messageSequence }, true);
    assert.ok(hasUnread(state));
  }
  const deliver = (sequence, revision) => observeTranscript(state,
    [{ id: "m", sequence, text: revision, revision }], { visible: true });
  deliver(18, "part");
  assert.ok(hasUnread(state));
  deliver(19, "final");
  assert.ok(!hasUnread(state));
});

test("a catalog snapshot covers later status events without moving the matching reply", () => {
  for (const other of ["none", "manual", "approval", "read", "hidden"]) {
    const state = {};
    const deliver = (sequence, text, visible = true) =>
      observeTranscript(state, [{ id: "m", text, sequence }], { visible });
    observeRemote(state, { closed: true, messageId: "m", messageRevision: "Earlier", messageSequence: 10 }, true);
    deliver(10, "Earlier");
    if (other === "manual") markUnread(state);
    for (const snapshotSequence of [15, 17]) {
      observeRemote(state, {
        closed: true, messageId: "m", messageRevision: "Complete", snapshotSequence,
        ...(other === "approval" && { activity: "approval", pending: { id: "request" } }),
      }, false);
    }
    assert.ok(hasUnread(state) && state.surfaced);
    if (other === "read") markRead(state);
    hideHere(state);
    deliver(9, "Complete");
    deliver(11, "Part");
    assert.equal(hasUnread(state), other !== "read", "older or partial text cannot satisfy the snapshot");
    deliver(12, "Complete", other !== "hidden" && other !== "read");
    assert.equal(hasUnread(state), !["none", "read"].includes(other), other);
    assert.ok(!state.surfaced);
    markRead(state);
    deliver(12, "Complete", false);
    assert.ok(!hasUnread(state) && !state.surfaced);
    deliver(18, "New text", false);
    assert.ok(hasUnread(state) && state.surfaced);
  }
});

test("an exact announcement cannot be read by a past version with identical text", () => {
  const state = {};
  observeRemote(state, { messageId: "old" }, false);
  const latest = { messageId: "m", messageRevision: "Final" };
  observeRemote(state, { ...latest, messageSequence: 15 }, false);
  observeRemote(state, { ...latest, snapshotSequence: 17 }, false);
  const deliver = (sequence) => observeTranscript(state, [{ id: "m", text: "Final", sequence }], { visible: true });
  deliver(12);
  assert.ok(hasUnread(state));
  deliver(15);
  assert.ok(!hasUnread(state));
});

test("a visible batch covers intervening announcements and does not clear other activity", () => {
  for (const other of ["none", "manual", "approval"]) {
    const state = {};
    const catalog = (messageSequence, messageRevision) => observeRemote(state, {
      closed: true, messageId: "same", messageRevision, messageSequence,
      ...(other === "approval" && messageSequence >= 18 && { activity: "approval", pending: { id: "new" } }),
    }, false);
    observeRemote(state, { closed: true, messageId: "older" }, true);
    observeTranscript(state, [], { visible: true, opening: true });
    if (other === "manual") markUnread(state);
    const deliver = (sequence, text) => observeTranscript(state, [{ id: "same", text, revision: text, sequence }], { visible: true });
    deliver(19, "North trail");
    hideHere(state);
    catalog(18, "North");
    assert.equal(hasUnread(state), other !== "none");
    assert.equal(Boolean(state.surfaced), other === "approval");
    catalog(19, "North trail");
    assert.equal(hasUnread(state), other !== "none");
    markRead(state);
    catalog(20, "South");
    assert.ok(hasUnread(state));
    deliver(21, "South trail");
    assert.ok(!hasUnread(state), "a newer delivery supersedes the pending announcement");
    catalog(21, "South trail");
    assert.ok(!hasUnread(state));
  }
});

test("a long stream keeps only bounded revision state when the catalog has IDs alone", () => {
  const state = {};
  observeRemote(state, { messageId: "m" }, true);
  for (let sequence = 1; sequence <= 5000; sequence++) {
    observeTranscript(state, [{ id: "m", text: "Line " + sequence, revision: String(sequence), sequence }], { visible: true });
  }
  markRead(state);
  observeRemote(state, { messageId: "next" }, true);
  assert.ok(hasUnread(state));
  assert.equal(state.messages.size, 2);
  const last = state.messages.get("m");
  assert.equal(last.sequence, 5000);
  assert.equal(last.revision, "5000");
  assert.ok(Object.values(last).every((value) => typeof value !== "object"));
});

test("a visible delivery resolves only the matching pending announcement", () => {
  for (const other of ["none", "mark", "approval", "another"]) {
    const state = {};
    const catalog = (messageId, pending) => observeRemote(state, {
      messageId, closed: false, activity: pending && "approval", pending,
    }, false);
    catalog("old");
    observeTranscript(state, [], { visible: true, opening: true });
    if (other === "mark") markUnread(state);
    catalog("reply", other === "approval" ? { id: "request" } : undefined);
    if (other === "another") catalog("next");
    assert.ok(hasUnread(state));
    observeTranscript(state, [{ id: "reply", text: "Visible now" }], { visible: true });
    assert.equal(hasUnread(state), other !== "none", other);
    if (other === "another") {
      observeTranscript(state, [{ id: "next", text: "Also visible" }], { visible: true });
      assert.ok(!hasUnread(state));
    }
  }
});
