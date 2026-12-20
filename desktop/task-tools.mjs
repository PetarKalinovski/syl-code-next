import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { effortLevels, validSessionId } from "../src/agent-options.mjs";
import { taskLimit } from "../src/task-data.mjs";

// Both CLIs stop a silent tool call after a few minutes unless the server
// entry allows more. A wait returns before that.
export const toolTimeout = 900;
const longestWait = 600;
const protocols = ["2025-06-18", "2025-03-26", "2024-11-05"];

const text = (description) => ({ type: "string", description });
const id = text("A task ID from start_task or list_tasks.");
export const toolList = [{
  name: "start_task",
  description: "Start a task: a separate agent that works in the background in its own copy of this project, " +
    "on a new branch (syl/task-<id>) made from the last commit. It uses this chat's CLI, account and access mode, " +
    "and this chat's model and effort unless you choose others. Use tasks for work that can run while you do " +
    "something else or alongside other tasks, such as independent changes, broad investigations or long test runs. " +
    "Do small, quick or tightly coupled work yourself. A task sees nothing of this conversation and none of your " +
    "uncommitted changes, so commit what it needs first and give it complete instructions, including what to " +
    "report back. Its changes stay on its branch and in its folder until you merge, cherry-pick or copy them. " +
    `Its final answer comes back from wait_for_tasks and also appears in this chat. A chat can have ${taskLimit} ` +
    "unfinished tasks.",
  inputSchema: {
    type: "object",
    properties: {
      instruction: text("Everything the task needs: the goal, relevant files, constraints and what its final answer should contain."),
      model: text("A model for this task, for example a cheaper one for simple work. Leave it out to use this chat's model."),
      effort: { type: "string", enum: effortLevels, description: "Reasoning effort for this task. Leave it out to use this chat's effort." },
    },
    required: ["instruction"],
    additionalProperties: false,
  },
}, {
  name: "list_tasks",
  description: "List this chat's tasks with their stage (starting, working, redirecting, stopping, complete, " +
    "failed or canceled), instructions, branch, folder and, once finished, their final answer.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
}, {
  name: "wait_for_tasks",
  description: "Wait for tasks to finish and get their results. Returns when every chosen task has finished or " +
    "after the given seconds, whichever comes first. You can't do anything else while waiting, so start all the " +
    "tasks that can run in parallel first. If some are still working, wait again or do other work.",
  inputSchema: {
    type: "object",
    properties: {
      ids: { type: "array", items: id, description: "Tasks to wait for. Leave it out to wait for all unfinished tasks. An empty list returns at once." },
      seconds: { type: "integer", minimum: 1, maximum: longestWait, description: `How long to wait, up to ${longestWait}. Defaults to ${longestWait}.` },
    },
    additionalProperties: false,
  },
}, {
  name: "redirect_task",
  description: "Give a working task new instructions. Its current attempt stops, its folder keeps any changes, " +
    "and it starts over with only the new instructions.",
  inputSchema: {
    type: "object",
    properties: { id, instruction: text("The complete new instructions.") },
    required: ["id", "instruction"],
    additionalProperties: false,
  },
}, {
  name: "cancel_task",
  description: "Stop a task. Its folder and branch keep any changes it made.",
  inputSchema: { type: "object", properties: { id }, required: ["id"], additionalProperties: false },
}];

function argumentsFor(name, input) {
  const args = input ?? {};
  const fields = toolList.find((tool) => tool.name === name)?.inputSchema.properties;
  if (!fields || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((key) => !fields[key]))
    throw new Error("Check the tool name and arguments.");
  const optional = (key, valid) => {
    if (args[key] !== undefined && !valid(args[key])) throw new Error(`Check ${key}.`);
  };
  optional("instruction", (value) => typeof value === "string");
  optional("model", (value) => typeof value === "string");
  optional("effort", (value) => effortLevels.includes(value));
  optional("id", validSessionId);
  optional("ids", (value) => Array.isArray(value) && value.length <= 64 && value.every(validSessionId));
  optional("seconds", (value) => Number.isInteger(value) && value >= 1 && value <= longestWait);
  for (const key of toolList.find((tool) => tool.name === name).inputSchema.required ?? [])
    if (args[key] === undefined) throw new Error(`Add ${key}.`);
  return args;
}

async function callTool(tasks, grant, name, input, signal) {
  const args = argumentsFor(name, input);
  tasks.check(grant.parentKey, grant.chat);
  if (name === "start_task") return tasks.start(grant.parentKey, grant.chat, args);
  if (name === "list_tasks") return tasks.list(grant.parentKey);
  if (name === "redirect_task") return tasks.redirect(grant.parentKey, args.id, args.instruction);
  if (name === "cancel_task") return tasks.cancel(grant.parentKey, args.id);
  return tasks.wait(grant.parentKey, args.ids, (args.seconds ?? longestWait) * 1000, signal);
}

async function answer(tasks, grant, message, signal) {
  const { method, params } = message;
  if (method === "initialize") {
    const requested = params?.protocolVersion;
    return {
      protocolVersion: protocols.includes(requested) ? requested : protocols[0],
      capabilities: { tools: {} }, serverInfo: { name: "syl", version: "1.0.0" },
    };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: toolList };
  if (method === "tools/call") {
    try {
      const result = await callTool(tasks, grant, params?.name, params?.arguments, signal);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      if (signal.aborted) throw error;
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  }
  throw Object.assign(new Error("Method not found"), { code: -32601 });
}

function reply(res, status, body) {
  res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

// Serves the task tools over MCP's HTTP transport on loopback. Each agent turn
// gets its own key, which ends with the turn and reaches only its chat's tasks.
export function taskTools(tasks) {
  const grants = new Map();
  let listening;

  async function handle(req, res) {
    const grant = grants.get(/^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1]);
    if (req.url !== "/mcp") return reply(res, 404);
    if (!grant || grant.signal.aborted) return reply(res, 401);
    // Browsers send Origin. The CLIs don't.
    if (req.headers.origin !== undefined) return reply(res, 403);
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return reply(res, 405);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) return reply(res, 413);
      chunks.push(chunk);
    }
    let message;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string")
      return reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
    // The turn can end while the body arrives.
    if (grant.signal.aborted) return reply(res, 401);
    if (message.id === undefined) return reply(res, 202);
    const closed = new AbortController();
    res.once("close", () => closed.abort());
    const signal = AbortSignal.any([closed.signal, grant.signal]);
    try {
      const result = await answer(tasks, grant, message, signal);
      reply(res, 200, { jsonrpc: "2.0", id: message.id, result });
    } catch (error) {
      if (signal.aborted) return res.destroy();
      reply(res, 200, { jsonrpc: "2.0", id: message.id, error: { code: error.code ?? -32603, message: error.message } });
    }
  }

  function start() {
    listening ??= (async () => {
      const server = createServer((req, res) => handle(req, res).catch(() => res.destroy()));
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return server;
    })();
    listening.catch(() => { listening = undefined; });
    return listening;
  }

  return {
    // The key lasts until the signal aborts.
    async grant({ parentKey, chat }, signal) {
      if (!validSessionId(parentKey) || signal.aborted) return;
      const server = await start();
      if (signal.aborted) return;
      const token = randomBytes(32).toString("hex");
      grants.set(token, { parentKey, chat, signal });
      signal.addEventListener("abort", () => grants.delete(token), { once: true });
      return { url: `http://127.0.0.1:${server.address().port}/mcp`, token, timeout: toolTimeout };
    },
    async close() {
      grants.clear();
      const server = await listening?.catch(() => undefined);
      server?.closeAllConnections();
      server?.close();
    },
  };
}
