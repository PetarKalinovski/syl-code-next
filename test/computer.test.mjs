import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { attachComputer } from "../desktop/computer-ipc.mjs";
import { computerFixture } from "../desktop/computer-fixture.mjs";
import { screenTraffic } from "../src/computer.mjs";

function setup(t, options = {}) {
  const pi = computerFixture();
  const contents = new EventEmitter();
  const events = [], source = {};
  contents.send = (name, update) => {
    assert.equal(name, "syl:computer-event");
    events.push(update);
  };
  contents.isDestroyed = () => false;
  let invoke;
  attachComputer({
    ...pi, ...options, contents, trusted: (event) => event === source,
    ipcMain: { handle(name, callback) {
      assert.equal(name, "syl:computer");
      invoke = callback;
    } },
  });
  t.after(() => contents.emit("destroyed"));
  const call = (action, key, data, id = "screen") => invoke(source, action, id, key, data);
  const send = (bytes, key) => call("send", key, Uint8Array.from(bytes));
  async function signIn() {
    assert.deepEqual(await call("open"), {});
    await turn();
    assert.equal(events[0].open, true);
    assert.deepEqual(await send(Buffer.from("RFB 003.008\n")), {});
    assert.deepEqual(await send([2]), {});
    assert.deepEqual(await send(Buffer.from("f35af7d084395d2d628b50d1a94b55f7", "hex")), {});
    assert.deepEqual(await send([1]), {});
    assert.deepEqual(await send([3, 0, 0, 0, 0, 0, 4, 0, 2, 64]), {});
  }
  return { pi, invoke, events, contents, call, send, signIn };
}

test("only the trusted page can open the exact configured Pi screen, without following redirects", async (t) => {
  const { pi, invoke, call } = setup(t, { hostname: "pi.example.ts.net:9000" });
  assert.ok((await invoke({}, "open", "screen")).error);
  assert.match((await call("open")).error, /Configure/);
  assert.equal(pi.checks, 0);
  for (const computer of [
    { online: true, ws_url: "wss://other.example.ts.net/screen" },
    { online: true, ws_url: "ws://pi.example.ts.net/screen" },
    { online: true, ws_url: "wss://pi.example.ts.net/screen?bad" },
    { online: false, ws_url: "wss://pi.example.ts.net/screen" },
  ]) {
    const view = setup(t, {
      request: async (url, options) => {
        assert.equal(options.redirect, "error");
        return Response.json({ computer });
      },
    });
    assert.match((await view.call("open")).error, /verify/);
    assert.equal(view.pi.sockets.length, 0);
  }
});

test("navigation cancels a pending gateway check before a screen socket can open", async (t) => {
  const response = Promise.withResolvers();
  const { pi, contents, call } = setup(t, { request: () => response.promise });
  const pending = call("open");
  contents.emit("did-start-navigation", { isMainFrame: true });
  response.resolve(Response.json({ computer: { online: true, ws_url: "wss://pi.example.ts.net/screen" } }));
  assert.ok((await pending).error);
  assert.equal(pi.sockets.length, 0);
});

test("anonymous, incomplete and failed VNC sign-ins never get control or clipboard access", async (t) => {
  const { pi, call, send } = setup(t);
  await call("open");
  await turn();
  assert.ok((await call("take", "lease")).error);
  await send(Buffer.from("RFB 003.008\n"));
  assert.ok((await send([1])).error);
  assert.equal(pi.socket.readyState, 3);
  await call("open");
  await turn();
  await send(Buffer.from("RFB 003.008\n"));
  await send([2]);
  await send(new Uint8Array(16));
  assert.equal(pi.socket.readyState, 3);
  assert.ok((await call("take", "lease")).error);
  assert.ok((await call("paste", "lease")).error);
  assert.deepEqual(pi.holders, []);
  assert.equal(pi.reads, 0);
});

test("view-only traffic rejects client input, clipboard writes and bytes smuggled after a view frame", () => {
  const traffic = screenTraffic();
  const accept = (bytes) => traffic.accept(Uint8Array.from(bytes), false);
  assert.ok(accept(Buffer.from("RFB 003.008\n")));
  assert.ok(accept([2]));
  assert.ok(accept(new Uint8Array(16)));
  traffic.receive([0, 0]);
  assert.ok(!accept([1]));
  traffic.receive([0, 0]);
  assert.ok(!accept([0]));
  assert.ok(accept([1]));
  assert.ok(accept([3, 0, 0, 0, 0, 0, 4, 0, 2, 64]));
  for (const bytes of [
    [4, 1, 0, 0, 0, 0, 0, 65], [5, 1, 0, 0, 0, 0], [6, 0, 0, 0, 0, 0, 0, 1, 65],
    [2, 0, 0, 0, 4, 1, 0, 0, 0, 0, 0, 65], [3, 0, 0, 0, 0, 0, 4, 0, 2, 64, 5, 1, 0, 0, 0, 0],
    [255, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 11],
  ]) assert.equal(accept(bytes), false);
});

test("takeover needs positive confirmation and release revokes the old control token", async (t) => {
  const { signIn, call, send, invoke, pi } = setup(t);
  await signIn();
  assert.deepEqual(pi.holders, []);
  const key = [4, 1, 0, 0, 0, 0, 0, 65];
  assert.ok((await send(key, "a")).error);
  assert.ok((await call("paste", "a")).error);
  pi.deny = true;
  assert.ok((await call("take", "a")).error);
  assert.ok((await call("copy", "a", "wrong")).error);
  pi.deny = false;
  assert.deepEqual(await call("take", "b"), {});
  assert.ok((await invoke({}, "paste", "screen", "b")).error);
  assert.ok((await call("paste", "b", undefined, "elsewhere")).error);
  assert.ok((await call("paste", "a")).error);
  assert.deepEqual(await send(key, "b"), {});
  assert.deepEqual(await call("release", "b"), {});
  assert.deepEqual(await call("take", "c"), {});
  assert.ok((await send(key, "b")).error);
  assert.ok((await call("copy", "b", "stale")).error);
  assert.equal(pi.reads, 0);
  assert.deepEqual(await call("paste", "c"), { text: pi.local });
  assert.deepEqual(await call("copy", "c", "new"), {});
  assert.equal(pi.reads, 1);
  assert.deepEqual(pi.writes, ["new"]);
  assert.deepEqual(pi.inputs, [[65, 1], [65, 0]]);
});

test("an expired controller releases only held keys and buttons at the last sent position", async (t) => {
  const { signIn, call, send, pi } = setup(t);
  await signIn();
  await call("take", "a");
  const frames = [];
  const write = pi.socket.send.bind(pi.socket);
  pi.socket.send = (frame) => { frames.push([...frame]); write(frame); };
  const shift = [4, 1, 0, 0, 0, 0, 255, 225];
  const scan = [255, 0, 0, 1, 0, 0, 0, 65, 0, 0, 0, 30];
  const released = [4, 0, 0, 0, 0, 0, 0, 66];
  for (const frame of [shift, shift, scan, [4, 1, ...released.slice(2)], released,
    [5, 1, 0, 1, 0, 2], [5, 128, 1, 2, 3, 4, 1]]) {
    assert.deepEqual(await send(frame, "a"), {});
  }
  const expected = [
    [5, 0, 1, 2, 3, 4], [255, 0, 0, 0, ...scan.slice(4)], [4, 0, ...shift.slice(2)],
  ];
  frames.length = 0;
  let beforeHandoff;
  pi.onHold = () => { beforeHandoff = frames.slice(); };
  const later = Date.now() + 130000;
  t.mock.method(Date, "now", () => later);
  assert.ok((await send([5, 1, 3, 4, 5, 6], "a")).error);
  await turn();
  assert.deepEqual(beforeHandoff, expected);
  assert.deepEqual(pi.holders, ["petar", "syl"]);
  assert.ok((await send(shift, "a")).error);
  assert.equal(pi.socket.readyState, 1);
  assert.deepEqual(await call("take", "b"), {});
  assert.deepEqual(await call("release", "b"), {});
  assert.deepEqual(frames, expected);
});

test("a failed input release closes the screen before handing it back", async (t) => {
  const { signIn, call, send, pi } = setup(t);
  await signIn();
  await call("take", "a");
  await send([5, 1, 0, 1, 0, 2], "a");
  pi.socket.send = () => { throw new Error("outgoing socket failed"); };
  let state;
  pi.onHold = () => { state = pi.socket.readyState; };
  await call("release", "a");
  assert.equal(state, 3);
  assert.deepEqual(pi.holders, ["petar", "syl"]);
  assert.ok((await call("take", "b")).error);
});

test("a late takeover cannot revive released control or race the next takeover", async (t) => {
  const { signIn, call, pi } = setup(t);
  await signIn();
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  pi.onHold = () => { started.resolve(); return finish.promise; };
  const taking = call("take", "a");
  await started.promise;
  const release = call("release", "a");
  const again = call("take", "b");
  assert.ok((await call("paste", "a")).error);
  assert.ok((await call("paste", "b")).error);
  assert.deepEqual(pi.holders, ["petar"]);
  finish.resolve();
  assert.ok((await taking).error);
  assert.deepEqual(await release, {});
  assert.deepEqual(await again, {});
  assert.deepEqual(pi.holders, ["petar", "syl", "petar"]);
  assert.equal(pi.reads, 0);
});

for (const end of ["release", "disconnect", "navigation", "renderer loss", "expiry"]) {
  test(end + " cancels pending reads immediately, without waiting for a clipboard reply", { timeout: 2000 }, async (t) => {
    const { signIn, call, pi, contents } = setup(t);
    await signIn();
    await call("take", "a");
    const read = Promise.withResolvers();
    pi.local = read.promise;
    const pending = call("paste", "a");
    assert.equal(pi.reads, 1);
    assert.ok((await call("paste", "a")).error);
    if (end === "release") await call("release", "a");
    if (end === "disconnect") pi.socket.close();
    if (end === "navigation") contents.emit("did-start-navigation", { isMainFrame: true });
    if (end === "renderer loss") contents.emit("render-process-gone");
    if (end === "expiry") {
      const next = Date.now() + 160000;
      t.mock.method(Date, "now", () => next);
    }
    assert.ok((await call("copy", "a", "stale")).error);
    assert.ok((await pending).error);
    read.resolve("late clipboard");
    await turn();
    assert.deepEqual(pi.holders, ["petar", "syl"]);
    assert.deepEqual(pi.writes, []);
    assert.equal(pi.reads, 1);
  });
}

test("empty, oversized and denied clipboard operations do not issue a remote key", async (t) => {
  const { signIn, call, pi } = setup(t);
  await signIn();
  await call("take", "a");
  for (const value of ["", "☀".repeat(1500), "a\0b"]) {
    pi.local = value;
    assert.ok((await call("paste", "a")).error);
  }
  for (const value of ["", "☀".repeat(23000), "a\0b"])
    assert.ok((await call("copy", "a", value)).error);
  pi.clipboard.readText = pi.clipboard.writeText = () => { throw new Error("sensitive"); };
  assert.match((await call("paste", "a")).error, /permissions/);
  assert.match((await call("copy", "a", "x")).error, /permissions/);
  assert.deepEqual(pi.inputs, []);
  assert.deepEqual(pi.writes, []);
});

test("copy stays busy until the clipboard write completes", async (t) => {
  const { signIn, call, pi } = setup(t);
  await signIn();
  await call("take", "a");
  const write = Promise.withResolvers();
  pi.clipboard.writeText = (text) => { pi.writes.push(text); return write.promise; };
  const pending = call("copy", "a", "first");
  await turn();
  assert.ok((await call("paste", "a")).error);
  assert.ok((await call("copy", "a", "second")).error);
  assert.deepEqual(pi.writes, ["first"]);
  assert.equal(pi.reads, 0);
  write.resolve();
  assert.deepEqual(await pending, {});
  assert.deepEqual(await call("paste", "a"), { text: pi.local });
});

test("a delayed clipboard denial reports a safe error and permits retry", async (t) => {
  const { signIn, call, pi } = setup(t);
  await signIn();
  await call("take", "a");
  const write = Promise.withResolvers();
  const original = pi.clipboard.writeText;
  pi.clipboard.writeText = () => write.promise;
  const pending = call("copy", "a", "first");
  await turn();
  write.reject(new Error("sensitive"));
  const { error } = await pending;
  assert.match(error, /permissions/);
  assert.doesNotMatch(error, /sensitive/);
  pi.clipboard.writeText = original;
  assert.deepEqual(await call("copy", "a", "retry"), {});
  assert.deepEqual(pi.writes, ["retry"]);
});

for (const exit of ["release", "disconnect", "expiry"]) {
  test(exit + " withdraws control while a submitted clipboard write finishes", async (t) => {
    const { signIn, call, send, pi } = setup(t);
    await signIn();
    await call("take", "a");
    for (const outcome of ["resolve", "reject"]) {
      const done = Promise.withResolvers();
      let clipboard = "Initial";
      const writes = [];
      pi.clipboard.writeText = async (text) => {
        if (text === "Old") await done.promise;
        clipboard = text;
        writes.push(text);
      };
      const pending = call("copy", "a", "Old");
      if (exit === "release") await call("release", "a");
      if (exit === "disconnect") {
        pi.socket.close();
        await signIn();
      }
      if (exit === "expiry") {
        const later = Date.now() + 130000;
        t.mock.method(Date, "now", () => later);
        assert.ok((await call("paste", "a")).error);
      }
      const canceled = await Promise.race([pending, turn().then(() => ({ error: "Still writing" }))]);
      assert.match(canceled.error, /Take over/);
      assert.deepEqual(await call("take", "a"), {});
      assert.deepEqual(await send([5, 0, 0, 7, 0, 3], "a"), {});
      assert.match((await call("copy", "a", "New")).error ?? "", /try again/i);
      assert.match((await call("paste", "a")).error ?? "", /try again/i);
      assert.equal(clipboard, "Initial");
      assert.equal(pi.reads, 0);
      done[outcome]();
      await turn();
      assert.deepEqual(writes, outcome === "resolve" ? ["Old"] : []);
      assert.deepEqual(await call("copy", "a", "New"), {});
      assert.equal(clipboard, "New");
    }
  });
}
