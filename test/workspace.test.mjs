import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeModel } from "../prototype/agent-status.mjs";
import { agentDefaults, effortLevels, promptHistory } from "../src/agent-options.mjs";
import { createWorkspaceStore } from "../src/workspace.mjs";

function fixture(t) {
  const profile = fs.mkdtempSync(join(tmpdir(), "syl-workspace-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  return { profile, file: join(profile, "workspace.json"), store: createWorkspaceStore(profile) };
}

function workspace() {
  const project = { root: "/work", path: "/work/  " };
  const chat = {
    id: "chat-1",
    machineId: "local",
    project: project.path,
    title: "Notes",
    model: "local-model",
    mode: "plan",
    history: [
      { role: "user", text: "One" },
      { role: "assistant", text: "Two" },
    ],
  };
  const draft = {
    id: "draft-2",
    machineId: "local",
    project: null,
    title: "",
    history: [],
    unsent: true,
  };
  return {
    version: 1,
    projects: [project, { root: "/other", path: "/other" }],
    grants: [{ ...project, device: "1", inode: "9007199254740993" }],
    rows: [
      { chat, settled: true, draft: " Reply\n📝 " },
      { chat: draft, settled: false, draft: "" },
    ],
    selected: draft.id,
  };
}

test("sidebar sections, computers, local folders and mission tasks collapse independently of their labels", (t) => {
  const { store, profile } = fixture(t);
  const data = workspace();
  const key = "c".repeat(64);
  data.legacyProjects = [{ key, name: "Notes" }];
  data.rows[0].chat.mission = { brief: "Plan" };
  data.rows[0].sidebar = { collapsed: true, pinned: true };
  data.folded = ["missions", "projects", "computers", "unassigned", "computer:pi", "/work/  ", "import:" + key];
  store.save(data);
  assert.deepEqual(createWorkspaceStore(profile).load(), data);
  for (const folded of [["computer:unknown"], ["projects", "projects"], ["Notes"], ["/unknown"], "missions"])
    assert.throws(() => store.save({ ...data, folded }), /invalid workspace/);
  assert.deepEqual(store.load(), data);
  delete data.folded;
  store.save({ ...data, sidebarWidth: 320 });
  assert.equal(store.load().sidebarWidth, 320);
  for (const sidebarWidth of [199, 561, 320.5, "320"])
    assert.throws(() => store.save({ ...data, sidebarWidth }), /invalid workspace/);
  delete data.rows[0].sidebar.collapsed;
  store.save(data);
  assert.deepEqual(store.load(), data);
});

test("starts empty and restores private local chat history, drafts and grants on a new store", (t) => {
  const { profile, file, store } = fixture(t);
  assert.equal(store.load(), null);
  assert.deepEqual(fs.readdirSync(profile), []);
  const first = workspace();
  store.save(first);
  const reopened = createWorkspaceStore(profile);
  const restored = reopened.load();
  assert.deepEqual(restored, first);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  restored.rows[0].settled = false;
  restored.selected = restored.rows[0].chat.id;
  restored.rows[1].draft = "Another idea";
  restored.grants = [];
  reopened.save(restored);
  assert.deepEqual(createWorkspaceStore(profile).load(), restored);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(profile), ["workspace.json"]);
});

test("only opted-in project chats can save a validated CLI session", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const { chat } = data.rows[0];
  chat.model = "Codex";
  chat.agent = { model: "agent-model", account: "Work", effort: "high", remember: true };
  chat.agentSession = { id: "0df98b90-0ee9-4882-9ba4-cc8f391ddfd9", scope: "a".repeat(64) };
  store.save(data);
  for (const patch of [
    { project: null }, { agent: { ...chat.agent, remember: false } },
    { agent: { ...chat.agent, effort: "anything" } },
    { agent: { ...chat.agent, model: "--unsafe" } },
    { agent: { ...chat.agent, token: "secret" } },
    { agentSession: { ...chat.agentSession, id: "--last" } },
    { agentSession: { ...chat.agentSession, scope: null } },
  ]) {
    const changed = structuredClone(data);
    Object.assign(changed.rows[0].chat, patch);
    assert.throws(() => store.save(changed), /invalid/);
  }
  assert.deepEqual(store.load(), data);
});

test("refuses inconsistent draft rows without dropping them from the saved file", (t) => {
  const { file, store } = fixture(t);
  for (const kind of ["closed", "unselected"]) {
    const data = workspace();
    data.rows[1].chat.mode = "plan";
    if (kind === "closed") data.rows[1].settled = true;
    else data.selected = data.rows[0].chat.id;
    const bytes = JSON.stringify(data);
    fs.writeFileSync(file, bytes);
    assert.throws(() => store.load(), /restore a valid file/, kind);
    assert.throws(() => store.save(workspace()), /restore a valid file/);
    assert.equal(fs.readFileSync(file, "utf8"), bytes);
  }
});

test("recovers running prompts, follow-ups and composer text independently without saving authorization", (t) => {
  const { store, profile } = fixture(t);
  const data = workspace();
  data.selected = data.rows[0].chat.id;
  data.rows[0].queue = ["one\ntwo", "three"];
  data.rows[0].inFlight = { source: "link" };
  data.rows[1].inFlight = "Waiting for the first answer";
  store.save(data);
  assert.deepEqual(createWorkspaceStore(profile).load(), data);
  delete data.rows[1].inFlight;
  data.rows[1].queue = ["Still here"];
  data.rows[1].ended = { status: "Failed", error: "The agent failed.", source: "link" };
  data.rows[1].sidebar = { unread: "automatic" };
  store.save(data);
  assert.deepEqual(createWorkspaceStore(profile).load(), data);
  for (const patch of [
    { queue: [] }, { queue: "text" }, { queue: [null] }, { queue: ["  "] },
    { queue: [{ text: "one", approved: true }] }, { inFlight: false }, { inFlight: "" },
    { inFlight: { source: "link" } }, { inFlight: { source: "link", text: "unsolicited" } },
    { turnId: "untrusted" }, { autoSend: true }, { ended: "Failed" }, { ended: { status: "Finished", error: "Why" } },
    { ended: { status: "Failed", error: "" } }, { ended: { status: "Failed", error: "Why", text: "Prompt" } }, { ended: { status: "Failed", error: "Why", source: "phone" } }, { inFlight: "Still working" },
    { sidebar: { unread: "seen" } },
  ]) {
    const invalid = structuredClone(data);
    Object.assign(invalid.rows[1], patch);
    assert.throws(() => store.save(invalid), /invalid/);
    assert.deepEqual(store.load(), data);
  }
});

test("never overwrites damaged or unsupported data, even when saving without loading", (t) => {
  const { profile, file, store } = fixture(t);
  store.save(workspace());
  const invalidEncoding = Buffer.from(JSON.stringify(workspace()));
  invalidEncoding[invalidEncoding.indexOf("Notes")] = 255;
  for (const bytes of [
    Buffer.from("private chat text"),
    invalidEncoding,
    Buffer.from(JSON.stringify({ ...workspace(), version: 2 })),
    Buffer.from(JSON.stringify({ ...workspace(), selected: "missing" })),
  ]) {
    fs.writeFileSync(file, bytes);
    assert.throws(() => store.save(workspace()), /restore a valid file/);
    assert.throws(
      () => store.load(),
      (error) => {
        assert.match(error.message, /workspace\.json/);
        assert.doesNotMatch(error.message, /private chat text/);
        assert.ok(!error.message.includes(profile));
        return true;
      },
    );
    assert.throws(() => createWorkspaceStore(profile).save(workspace()), /restore a valid file/);
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
});

test("rejects invalid references, chat shapes, project paths and grants before writing", (t) => {
  const { store } = fixture(t);
  store.save(workspace());
  for (const mutate of [
    (w) => w.rows.push(w.rows[0]),
    (w) => w.rows.push(null),
    (w) => (w.rows[0].draft = 1),
    (w) => (w.rows[0].settled = "yes"),
    (w) => (w.rows[0].chat.project = "/missing"),
    (w) => (w.rows[0].chat.machineId = "pi"),
    (w) => (w.rows[0].chat.history = []),
    (w) => (w.rows[0].chat.history[0].role = "system"),
    (w) => (w.rows[0].chat.mode = false),
    (w) => (w.rows[1].chat.unsent = false),
    (w) => (w.rows[1].chat.history = w.rows[0].chat.history),
    (w) => w.projects.push(w.projects[1]),
    (w) => (w.projects[1].path = "/other-sibling"),
    (w) => (w.projects[1].path = "/other/../other"),
    (w) => (w.projects[1] = { root: "a", path: "a/b" }),
    (w) => w.grants.push(w.grants[0]),
    (w) => (w.grants[0].path = "/missing"),
    (w) => (w.grants[0].root = "/"),
    (w) => (w.grants[0].device = "1e6"),
    (w) => (w.grants[0].inode = 123),
    (w) => (w.extra = true),
  ]) {
    const value = workspace();
    mutate(value);
    assert.throws(() => store.save(value), /invalid workspace/, String(mutate));
  }
  assert.deepEqual(store.load(), workspace());
});

test("refuses both valid and dangling workspace symlinks on load and save", (t) => {
  const { profile, file, store } = fixture(t);
  const target = join(profile, "target");
  fs.symlinkSync(target, file);
  for (const exists of [false, true]) {
    if (exists) fs.writeFileSync(target, JSON.stringify(workspace()));
    assert.throws(() => store.load(), /symbolic link/);
    assert.throws(() => store.save({ ...workspace(), grants: [] }), /symbolic link/);
    assert.equal(fs.readlinkSync(file), target);
    if (exists) assert.deepEqual(JSON.parse(fs.readFileSync(target)), workspace());
    else assert.equal(fs.existsSync(target), false);
  }
});

test("a failed replacement preserves the previous file and removes the private temporary file", (t) => {
  const { store, file, profile } = fixture(t);
  store.save(workspace());
  const next = { ...workspace(), grants: [] };
  let pending;
  const rename = t.mock.method(fs, "renameSync", (from, to) => {
    pending = {
      to,
      mode: fs.statSync(from).mode & 0o777,
      value: JSON.parse(fs.readFileSync(from)),
      previous: store.load(),
    };
    throw new Error("EACCES " + file);
  });
  assert.throws(() => store.save(next), /Check free space and folder permissions/);
  assert.deepEqual(pending, { to: file, mode: 0o600, value: next, previous: workspace() });
  assert.deepEqual(fs.readdirSync(profile), ["workspace.json"]);
  assert.deepEqual(store.load(), workspace());
  rename.mock.restore();
  store.save(next);
  assert.deepEqual(store.load(), next);
});

test("a draft keeps its task key while unsent, and two chats never share one", (t) => {
  const { store } = fixture(t);
  const key = "0b9a3c5e-6f1d-4a2b-8c7d-1e2f3a4b5c6d";
  const withKey = workspace();
  withKey.rows[1].chat.taskKey = key;
  withKey.selected = withKey.rows[0].chat.id;
  store.save(withKey);
  assert.deepEqual(store.load(), withKey);
  const plain = workspace();
  plain.selected = plain.rows[0].chat.id;
  assert.throws(() => store.save(plain), /invalid workspace/);
  const shared = workspace();
  shared.rows[0].chat.taskKey = key;
  shared.rows[1].chat.taskKey = key;
  assert.throws(() => store.save(shared), /invalid workspace/);
  shared.rows[1].chat.taskKey = "not-a-key";
  assert.throws(() => store.save(shared), /invalid workspace/);
});

test("a mission needs a project, write access and a brief up to 16 KiB", (t) => {
  const { store } = fixture(t);
  const valid = workspace();
  valid.rows[0].chat.mission = { brief: "Ship it." };
  valid.rows[0].chat.mode = "Auto";
  store.save(valid);
  assert.deepEqual(store.load(), valid);
  for (const mutate of [
    (chat) => (chat.project = null),
    (chat) => (chat.mode = "Read only"),
    (chat) => (chat.mission = { brief: "   " }),
    (chat) => (chat.mission = { brief: "x".repeat(16 * 1024 + 1) }),
    (chat) => (chat.mission = { brief: "Ship it.", extra: true }),
    (chat) => (chat.mission = "Ship it."),
  ]) {
    const value = structuredClone(valid);
    mutate(value.rows[0].chat);
    assert.throws(() => store.save(value), /invalid workspace/, String(mutate));
  }
});

test("a mission's draft is kept without text until it is sent or discarded", (t) => {
  const { store } = fixture(t);
  const value = workspace();
  Object.assign(value.rows[1].chat, { project: value.projects[0].path, title: "Ship it", mission: { brief: "Ship it." } });
  value.selected = value.rows[0].chat.id;
  store.save(value);
  assert.deepEqual(store.load(), value);
  delete value.rows[1].chat.mission;
  assert.throws(() => store.save(value), /invalid workspace/);
});

test("a reply from the longest model ID at any effort can be saved, and nothing longer", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const id = "m".repeat(128);
  data.rows[0].chat.agent = { ...agentDefaults, model: id, effort: "xhigh" };
  for (const effort of effortLevels) {
    data.rows[0].chat.history[1] = { role: "assistant", text: "Two", provider: "Codex", model: describeModel({ name: id, effort }) };
    store.save(data);
    assert.deepEqual(store.load(), data);
  }
  data.rows[0].chat.history[1].model = "m".repeat(161);
  assert.throws(() => store.save(data), /invalid workspace/);
});

test("a stopped or failed reply is saved with what it had, also when that is nothing", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const { history } = data.rows[0].chat;
  for (const ended of ["Stopped", "Failed"]) for (const text of ["", "The first half"]) {
    history[1] = { role: "assistant", text, provider: "Codex", ended };
    store.save(data);
    assert.deepEqual(store.load(), data);
  }
  assert.deepEqual(promptHistory(history).map(({ text }) => text).slice(0, 2),
    [history[0].text, "The first half\n\n[This reply failed before it was finished.]"]);
  assert.equal(promptHistory([{ ...history[1], text: "", ended: "Stopped" }])[0].text, "[The user stopped this reply.]");
  // What its message needs to be tried again: the quoted chats with their receiver, and that it had files.
  const quoted = { to: { provider: "Codex", account: "" }, chats: [{ key: randomUUID(), title: "Slow river", through: 2, room: 40 }] };
  Object.assign(history[0], { quoted, files: 2 });
  store.save(data);
  assert.deepEqual(store.load(), data);
  for (const [at, wrong] of [[0, { files: 0 }], [0, { files: ["garden.txt"] }], [0, { quoted: { ...quoted, to: undefined } }],
    [0, { quoted: { ...quoted, text: "Private" } }], [1, { files: 2 }], [1, { quoted }]]) {
    const bad = structuredClone(data);
    Object.assign(bad.rows[0].chat.history[at], wrong);
    assert.throws(() => store.save(bad), /invalid workspace/, JSON.stringify(wrong));
  }
  for (const wrong of [{ ended: "Finished" }, { ended: true }, { provider: undefined }, { role: "user" }]) {
    const bad = structuredClone(data);
    Object.assign(bad.rows[0].chat.history[1], wrong);
    if (wrong.provider === undefined && "provider" in wrong) delete bad.rows[0].chat.history[1].provider;
    assert.throws(() => store.save(bad), /invalid workspace/);
  }
});

test("a chat keeps its account and its session setting, with or without a project", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const { chat } = data.rows[0];
  Object.assign(chat, { owner: "a".repeat(64), project: null, agent: { ...agentDefaults, remember: true } });
  delete chat.agentSession;
  store.save(data);
  assert.deepEqual(store.load(), data);
  for (const change of [{ owner: "me@example.invalid" }, { owner: "" }, { agentSession: { id: randomUUID(), scope: "b".repeat(64) } }]) {
    const wrong = structuredClone(data);
    Object.assign(wrong.rows[0].chat, change);
    assert.throws(() => store.save(wrong), /invalid workspace/, JSON.stringify(change));
  }
  // A chat has a known owner, an unknown one, or a sign-in that needs neither.
  chat.unverified = true;
  assert.throws(() => store.save(data), /invalid workspace/);
  delete chat.owner;
  store.save(data);
  assert.deepEqual(store.load(), data);
  chat.unverified = false;
  assert.throws(() => store.save(data), /invalid workspace/);
  // A later reply can name the account, but not who wrote the ones before.
  delete chat.unverified;
  Object.assign(chat, { owner: "a".repeat(64), partly: true });
  store.save(data);
  assert.deepEqual(store.load(), data);
  chat.partly = false;
  assert.throws(() => store.save(data), /invalid workspace/);
});

test("a chat can remember when its last message was saved", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const { chat } = data.rows.find(({ chat }) => !chat.unsent);
  chat.time = 1_766_500_000_000;
  store.save(data);
  assert.deepEqual(store.load(), data);
  for (const time of [-1, 1.5, "today", null]) {
    chat.time = time;
    assert.throws(() => store.save(data), /invalid workspace/);
  }
});

test("only a draft can say that nobody chose its model", (t) => {
  const { store } = fixture(t);
  const data = workspace();
  const draft = { chat: { id: "draft-1", machineId: "local", project: null, title: "New chat", history: [], unsent: true,
    agent: { ...agentDefaults, account: "Work", profile: "a".repeat(64) } }, settled: false, draft: "Unsent words" };
  data.rows.unshift(draft);
  // One saved before this was recorded still opens.
  for (const inherited of [undefined, true]) {
    if (inherited) draft.chat.inherited = inherited;
    store.save(data);
    assert.deepEqual(store.load(), data);
  }
  for (const [row, inherited] of [[0, false], [0, "yes"], [1, true]]) {
    const wrong = structuredClone(data);
    wrong.rows[row].chat.inherited = inherited;
    assert.throws(() => store.save(wrong), /invalid workspace/);
  }
});

test("the choice last used in each project is saved once per known project", (t) => {
  const { store } = fixture(t);
  const agent = { model: "sonnet", effort: "low", account: "Work", profile: "a".repeat(64) };
  const data = { ...workspace(), choices: [{ project: "/other", model: "Claude Code", agent }, { project: null, model: "Codex", agent: { model: "", effort: "", account: "" } }] };
  store.save(data);
  assert.deepEqual(store.load(), data);
  const [choice] = data.choices;
  for (const choices of [[choice, choice], [{ ...choice, project: "/unknown" }], [{ ...choice, model: "Pi" }], [{ ...choice, agent: { ...agent, remember: true } }],
    [{ ...choice, agent: { ...agent, effort: "endless" } }], [{ ...choice, extra: 1 }], {}])
    assert.throws(() => store.save({ ...data, choices }), /invalid workspace/);
});

test("chats on other computers that work or need a look are saved by ID", (t) => {
  const { store } = fixture(t);
  const key = (...ids) => JSON.stringify(ids);
  const first = key("fedora-1", "lab", "chat-1");
  const data = { ...workspace(), elsewhere: {
    [first]: { known: ["message-1"], unseen: ["message-2", "message-3"], blank: ["message-3"], loaded: true, unread: true, surfaced: true }, [key("pi", "lab", "chat-1")]: {},
    [key("pi", "lab", "chat-2")]: { known: ["message-1", "message-2"], approval: "ask", run: "read" }, [key("pi", "lab", "chat-3")]: { unread: "automatic", run: "unread" },
  } };
  store.save(data);
  assert.deepEqual(store.load(), data);
  for (const id of [key("unknown", "lab", "chat-1"), key("pi", "lab"), key("pi", "", "chat-1"), key("pi", "lab", 1), first + " ", "pi", key("pi", "lab", "x".repeat(513))])
    assert.throws(() => store.save({ ...data, elsewhere: { [id]: {} } }), /invalid workspace/, id);
  for (const marks of [null, [], true, { unread: false }, { unread: "seen" }, { surfaced: 1 }, { loaded: false }, { known: "a" }, { blank: [null] }, { approval: true },
    { unseen: [] }, { unseen: ["a", "a"] }, { unseen: ["a", ""] }, { unseen: "a" }, { run: true }, { title: "Private" }])
    assert.throws(() => store.save({ ...data, elsewhere: { [first]: marks } }), /invalid workspace/);
  for (const elsewhere of [[], [first], null, "pi"])
    assert.throws(() => store.save({ ...data, elsewhere }), /invalid workspace/);
});

test("messages keep the chats they quote through a restart, also once the original is gone", (t) => {
  const { store, profile } = fixture(t);
  const data = workspace();
  const [{ chat }, draft] = data.rows;
  const key = randomUUID(), gone = randomUUID();
  const to = { provider: "Claude Code", account: "Work", owner: "a".repeat(64) };
  chat.linkKey = key;
  chat.history[0].references = [{ key: gone, title: "No longer here", messages: 8, total: 40, shortened: true }];
  data.rows[0].references = [{ key: gone, title: "No longer here" }];
  data.rows[0].queue = ["Plain", { text: "Compare", quoted: { to, chats: [{ key: gone, title: "No longer here", through: 40, room: 900 }] } }];
  // Picking a chat is enough to keep a draft that isn't selected.
  draft.references = [{ key, title: "Notes" }];
  data.selected = chat.id;
  store.save(data);
  assert.deepEqual(createWorkspaceStore(profile).load(), data);
  draft.inFlight = { text: "Compare", quoted: { to: { provider: "Codex", account: "" }, chats: [{ key, title: "Notes", through: 2, room: 12 }] } };
  delete draft.references;
  store.save(data);
  assert.deepEqual(createWorkspaceStore(profile).load(), data);

  for (const mutate of [
    (w) => (w.rows[0].chat.linkKey = "chat-1"),
    (w) => (w.rows[1].chat.linkKey = randomUUID()),
    (w) => w.rows.push({ chat: { ...w.rows[0].chat, id: "chat-3" }, settled: false, draft: "" }),
    (w) => (w.rows[0].chat.history[1].references = w.rows[0].chat.history[0].references),
    (w) => (w.rows[0].chat.history[0].references[0].text = "PRIVATE"),
    (w) => (w.rows[0].chat.history[0].references = []),
    (w) => (w.rows[0].references[0].through = 2),
    (w) => (w.rows[0].references = []),
    (w) => (w.rows[0].queue[1].quoted.to.email = "someone@example.invalid"),
    (w) => delete w.rows[0].queue[1].quoted,
    (w) => (w.rows[0].queue[1].text = " "),
    (w) => (w.rows[1].inFlight.approved = true),
    (w) => delete w.rows[1].inFlight.quoted.to,
  ]) {
    const invalid = structuredClone(data);
    mutate(invalid);
    assert.throws(() => store.save(invalid), /invalid workspace/, String(mutate));
  }
  assert.deepEqual(store.load(), data);
});
