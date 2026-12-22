import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import test from "node:test";
import { taskTools, toolList } from "../desktop/task-tools.mjs";

const key = randomUUID();
const taskId = randomUUID();

function fixture(t) {
  const calls = [];
  const waits = [];
  const tasks = {
    check(parentKey, chat) {
      calls.push(["check", parentKey, chat]);
      if (chat !== "chat-1") throw new Error("The parent project, account or permissions changed.");
    },
    start: (...args) => (calls.push(["start", ...args]), { id: taskId, stage: "starting", instruction: args[2].instruction }),
    list: (...args) => (calls.push(["list", ...args]), []),
    redirect: (...args) => (calls.push(["redirect", ...args]), { id: taskId, stage: "redirecting" }),
    cancel: (...args) => (calls.push(["cancel", ...args]), { id: taskId, stage: "stopping" }),
    wait(parentKey, ids, ms, signal) {
      calls.push(["wait", parentKey, ids, ms]);
      return new Promise((resolve, reject) => {
        waits.push({ signal, resolve });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
  };
  const server = taskTools(tasks);
  t.after(() => server.close());
  return { server, calls, waits };
}

async function post(url, token, body, headers = {}) {
  return fetch(url, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }), ...headers },
  });
}

const rpc = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });
const call = (name, args) => rpc("tools/call", { name, arguments: args });

test("the task server answers only on loopback and only to a running turn's key", async (t) => {
  const { server, calls } = fixture(t);
  const turn = new AbortController();
  assert.equal(await server.grant({ parentKey: "not a key", chat: "chat-1" }, turn.signal), undefined);
  const access = await server.grant({ parentKey: key, chat: "chat-1" }, turn.signal);
  assert.match(access.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.match(access.token, /^[a-f\d]{64}$/);
  assert.equal(access.timeout, 900);

  assert.equal((await post(access.url, undefined, rpc("tools/list"))).status, 401);
  assert.equal((await post(access.url, "f".repeat(64), rpc("tools/list"))).status, 401);
  assert.equal((await post(access.url, access.token, rpc("tools/list"), { origin: "https://example.com" })).status, 403);
  assert.equal((await fetch(access.url, { headers: { authorization: "Bearer " + access.token } })).status, 405);
  assert.equal((await post(access.url.replace("/mcp", "/other"), access.token, rpc("tools/list"))).status, 404);
  assert.equal((await post(access.url, access.token, "{")).status, 400);
  assert.equal((await post(access.url, access.token, [rpc("ping")])).status, 400);
  assert.equal((await post(access.url, access.token, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

  const init = await (await post(access.url, access.token, rpc("initialize", { protocolVersion: "2025-03-26" }))).json();
  assert.deepEqual(init.result, { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "syl", version: "1.0.0" } });
  const newer = await (await post(access.url, access.token, rpc("initialize", { protocolVersion: "2099-01-01" }))).json();
  assert.equal(newer.result.protocolVersion, "2025-06-18");
  const listed = await (await post(access.url, access.token, rpc("tools/list"))).json();
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), ["start_task", "list_tasks", "wait_for_tasks", "redirect_task", "cancel_task"]);
  assert.equal((await (await post(access.url, access.token, rpc("resources/list"))).json()).error.code, -32601);

  const started = await (await post(access.url, access.token, call("start_task", { instruction: "Review", effort: "low" }))).json();
  assert.deepEqual(JSON.parse(started.result.content[0].text), { id: taskId, stage: "starting", instruction: "Review" });
  assert.deepEqual(calls.slice(-2), [["check", key, "chat-1"], ["start", key, "chat-1", { instruction: "Review", effort: "low" }]]);
  await post(access.url, access.token, call("redirect_task", { id: taskId, instruction: "Again" }));
  await post(access.url, access.token, call("cancel_task", { id: taskId }));
  await post(access.url, access.token, call("list_tasks"));
  assert.deepEqual(calls.filter(([name]) => name !== "check").slice(-3),
    [["redirect", key, taskId, "Again"], ["cancel", key, taskId], ["list", key]]);

  turn.abort();
  assert.equal((await post(access.url, access.token, rpc("tools/list"))).status, 401);
});

test("tool arguments are checked before any task changes", async (t) => {
  const { server, calls } = fixture(t);
  const access = await server.grant({ parentKey: key, chat: "chat-1" }, new AbortController().signal);
  for (const [name, args] of [
    ["start_task", {}], ["start_task", { instruction: 4 }], ["start_task", { instruction: "Go", effort: "most" }],
    ["start_task", { instruction: "Go", extra: true }], ["start_task", []], ["redirect_task", { id: taskId }],
    ["cancel_task", { id: "task-1" }], ["wait_for_tasks", { seconds: 0 }], ["wait_for_tasks", { seconds: 601 }],
    ["wait_for_tasks", { ids: ["task-1"] }], ["delete_task", { id: taskId }],
  ]) {
    const { result } = await (await post(access.url, access.token, call(name, args))).json();
    assert.equal(result.isError, true, name + " " + JSON.stringify(args));
  }
  assert.deepEqual(calls, []);
  const other = await server.grant({ parentKey: key, chat: "chat-2" }, new AbortController().signal);
  const { result } = await (await post(other.url, other.token, call("list_tasks"))).json();
  assert.deepEqual(result, { content: [{ type: "text", text: "The parent project, account or permissions changed." }], isError: true });
  assert.deepEqual(calls.map(([name]) => name), ["check"]);
  for (const tool of toolList) assert.equal(tool.inputSchema.additionalProperties, false);
});

test("a wait ends with its turn or when the CLI disconnects", async (t) => {
  const { server, calls, waits } = fixture(t);
  const turn = new AbortController();
  const access = await server.grant({ parentKey: key, chat: "chat-1" }, turn.signal);
  const finished = post(access.url, access.token, call("wait_for_tasks", { ids: [taskId], seconds: 30 }));
  while (!waits.length) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ["wait", key, [taskId], 30_000]);
  waits[0].resolve([{ id: taskId, stage: "complete", result: "Done" }]);
  const { result } = await (await finished).json();
  assert.deepEqual(JSON.parse(result.content[0].text), [{ id: taskId, stage: "complete", result: "Done" }]);

  const client = new AbortController();
  const dropped = fetch(access.url, { method: "POST", signal: client.signal, body: JSON.stringify(call("wait_for_tasks", {})),
    headers: { authorization: "Bearer " + access.token } });
  while (waits.length < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.at(-1)[3], 600_000);
  client.abort();
  await assert.rejects(dropped);
  while (!waits[1].signal.aborted) await new Promise((resolve) => setImmediate(resolve));

  const held = post(access.url, access.token, call("wait_for_tasks", {}));
  while (waits.length < 3) await new Promise((resolve) => setImmediate(resolve));
  turn.abort();
  await assert.rejects(held);
  assert.equal(waits[2].signal.aborted, true);
});

test("a request whose turn ends while its body arrives does nothing", async (t) => {
  const { server, calls } = fixture(t);
  const turn = new AbortController();
  const access = await server.grant({ parentKey: key, chat: "chat-1" }, turn.signal);
  const body = JSON.stringify(call("start_task", { instruction: "Late" }));
  const status = await new Promise((resolve, reject) => {
    const req = request(access.url, { method: "POST", headers: {
      authorization: "Bearer " + access.token, "content-type": "application/json", "content-length": Buffer.byteLength(body),
    } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.write(body.slice(0, 10));
    req.flushHeaders();
    setTimeout(() => {
      turn.abort();
      req.end(body.slice(10));
    }, 50);
  });
  assert.equal(status, 401);
  assert.deepEqual(calls, []);
});

test("a turn that ends while the server starts gets no key", async (t) => {
  const { server } = fixture(t);
  const turn = new AbortController();
  const granted = server.grant({ parentKey: key, chat: "chat-1" }, turn.signal);
  turn.abort();
  assert.equal(await granted, undefined);
});
