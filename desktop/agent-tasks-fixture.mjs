import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { signInAnswer } from "./sign-in-fixture.mjs";

// Stand-ins for both CLIs. Given Next's task tools, the agent talks to them over
// HTTP like the real CLIs: "Split: a | b" starts a task per part and waits,
// "Start: x" starts one and keeps running, "Peek" lists the chat's tasks.
// Without tools, "Write x" writes x.txt. A "fail" file next to the stand-ins
// makes them exit with an error, and a "hold" file pauses them until removed. A
// "hold-task" file pauses only tasks. With a "lost" file no session can be resumed.
export async function installTaskAgents(dir) {
  const bin = join(dir, "agent-fixture");
  await mkdir(bin);
  const script = `#!${process.execPath}
${signInAnswer}const fs = require("node:fs");
const args = process.argv.slice(2);
const claude = process.argv[1].endsWith("/claude");
const input = fs.readFileSync(0, "utf8");
// A mission's brief comes before the conversation.
const brief = /<brief>\\n([\\s\\S]*?)\\n<\\/brief>/.exec(input)?.[1];
const conversation = input.slice(input.indexOf("Answer the last user message"));
const text = JSON.parse(conversation.split("\\n")[1]).at(-1).text;
const flag = (key) => args[args.indexOf(key) + 1];
let url, authorization;
if (claude && args.includes("--mcp-config")) {
  const server = JSON.parse(flag("--mcp-config")).mcpServers.syl;
  url = server.url;
  authorization = server.headers.Authorization.replace(/\\$\\{(\\w+)\\}/, (_, name) => process.env[name] ?? "");
} else if (!claude) {
  const setting = (key) => args.find((arg) => arg.startsWith("mcp_servers.syl." + key + "="))?.slice(key.length + 17);
  if (setting("url")) {
    url = JSON.parse(setting("url"));
    authorization = "Bearer " + process.env[JSON.parse(setting("bearer_token_env_var"))];
  }
}
const token = authorization?.slice(7);
fs.appendFileSync(__dirname + "/calls", JSON.stringify({
  cwd: process.cwd(), text, args, input, url, tools: Boolean(url), brief, coordinator: input.startsWith("You coordinate a mission"),
  claudeHome: claude ? process.env.CLAUDE_CONFIG_DIR : undefined,
  tokenInArgs: Boolean(token) && args.some((arg) => arg.includes(token)),
}) + "\\n");
if (url) fs.writeFileSync(__dirname + "/last-key", JSON.stringify({ url, authorization }));
const emit = (value) => console.log(JSON.stringify(value));
const session = claude ? "3e547b76-6c60-45ad-90bc-61198c636001" : "1657dc53-2040-489a-9d79-e66dcd6bc002";
if (claude) emit({ type: "system", subtype: "init", session_id: session });
else emit({ type: "thread.started", thread_id: session });
function finish(reply) {
  if (claude) emit({ type: "result", subtype: "success", is_error: false, result: reply, session_id: session });
  else {
    emit({ type: "item.completed", item: { type: "agent_message", text: reply, phase: "final_answer" } });
    emit({ type: "turn.completed", usage: {} });
  }
}
let next = 1;
async function rpc(method, params) {
  const response = await fetch(url, { method: "POST", headers: {
    authorization, "content-type": "application/json", accept: "application/json, text/event-stream",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}
async function tool(name, args) {
  if (claude) emit({ type: "stream_event", event: { type: "content_block_start", index: 0,
    content_block: { type: "tool_use", id: "t" + next, name: "mcp__syl__" + name } } });
  else emit({ type: "item.started", item: { id: "t" + next, type: "mcp_tool_call", server: "syl", tool: name } });
  const result = await rpc("tools/call", { name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
function released() {
  const gate = ["/hold", ...(url ? [] : ["/hold-task"])].map((name) => __dirname + name).find((file) => fs.existsSync(file));
  if (!gate) return Promise.resolve();
  return new Promise((resolve) => fs.watchFile(gate, { interval: 25 }, (stat) => {
    if (stat.nlink) return;
    fs.unwatchFile(gate);
    resolve();
  }));
}
if (fs.existsSync(__dirname + "/fail")) {
  console.error("Private failure detail");
  process.exit(3);
}
(async () => {
  await released();
  if (args.includes("resume") && fs.existsSync(__dirname + "/lost")) {
    console.error("no rollout found for thread id " + session);
    process.exit(1);
  }
  if (!url) {
    const name = /^Write (\\w+)$/.exec(text)?.[1];
    if (name) fs.writeFileSync(name + ".txt", name + "\\n");
    return finish(name ? "Wrote " + name + ".txt" : "No tools");
  }
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
  await fetch(url, { method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  const names = (await rpc("tools/list")).tools.map((tool) => tool.name).join(",");
  // A mission's kickoff follows the first line of its brief.
  const order = text === "Start the mission." && brief ? brief.split("\\n")[0] : text;
  if (order.startsWith("Split: ")) {
    const parts = order.slice(7).split(" | ");
    const started = [];
    for (const part of parts) started.push(await tool("start_task", { instruction: "Write " + part, effort: "low" }));
    const done = await tool("wait_for_tasks", { ids: started.map((task) => task.id), seconds: 60 });
    return finish("Merged " + done.map((task) => task.stage + ": " + task.result).join("; ") + " via " + names);
  }
  if (text.startsWith("Start: ")) {
    await tool("start_task", { instruction: "Write " + text.slice(7) });
    fs.writeFileSync(__dirname + "/started", "");
    // Runs until the user stops it.
    return setInterval(() => {}, 1000);
  }
  if (order === "Peek") {
    const tasks = await tool("list_tasks", {});
    return finish("Listed " + tasks.map((task) => task.stage + " " + task.branch).join(", "));
  }
  finish("Tools ready: " + names);
})().catch((error) => {
  console.error(error.message);
  process.exit(6);
});
`;
  for (const name of ["claude", "codex"]) await writeFile(join(bin, name), script, { mode: 0o700 });
  return bin;
}
