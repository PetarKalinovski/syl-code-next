import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// A local ACP peer. Only fixture prompts reach this process.
export async function installAntigravity(bin) {
  const body = String.raw`
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "models") {
  console.log("garden-high\tGarden (High)\ngarden-low\tGarden (Low)\norchard\tOrchard");
  process.exit(0);
}
const sessionId = "6a83e062-0226-498e-a1b9-97e121563b4a";
const configOptions = [["mode", ["default", "auto"]], ["model", ["garden", "orchard"]],
  ["thought_level", ["high", "low"]]].map(([id, choices]) => ({
    id, currentValue: choices[0], options: choices.map(value => ({ value })),
  }));
const emit = (record) => console.log(JSON.stringify({ jsonrpc: "2.0", ...record }));
const note = (update, sid = sessionId) => emit({ method: "session/update", params: { sessionId: sid, update } });
const chunk = (text, sid) => note({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, sid);
let server, resumed;
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const { method, id, params, result } = JSON.parse(line);
  if (!method) {
    fs.appendFileSync(__dirname + "/permissions", JSON.stringify(result.outcome) + "\n");
    return;
  }
  const respond = (result) => emit({ id, result });
  if (method === "initialize")
    return respond({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, promptCapabilities: { image: true } } });
  // What Antigravity 1.6.2 answers for a session it can't read, and for a missing sign-in.
  if (method === "session/resume" && fs.existsSync(__dirname + "/lost"))
    return emit({ id, error: { code: -32603, message: "Failed to read session " + params.sessionId + "; retry, or load it with session/load" } });
  if (method === "session/resume" && fs.existsSync(__dirname + "/signed-out"))
    return emit({ id, error: { code: -32000, message: "Authentication required" } });
  if (method === "session/new" || method === "session/resume") {
    server = params.mcpServers[0];
    resumed = params.sessionId ?? "";
    if (params.cwd !== process.cwd()) process.exit(2);
    if (method === "session/resume") chunk("OLD");
    return respond({ sessionId, configOptions });
  }
  if (method === "session/set_config_option") {
    const field = configOptions.find(option => option.id === params.configId);
    if (!fs.existsSync(__dirname + "/ignore")) field.currentValue = params.value;
    return respond({ configOptions });
  }
  if (method !== "session/prompt" || params.sessionId !== sessionId) process.exit(3);
  const input = params.prompt[0].text;
  const config = Object.fromEntries(configOptions.map(field => [field.id, field.currentValue]));
  fs.appendFileSync(__dirname + "/agy-calls", JSON.stringify({
    cwd: process.cwd(), args, config, input, resumed, image: params.prompt[1]?.mimeType,
    tools: Boolean(server?.headers?.[0]?.value?.startsWith("Bearer ")),
    envToken: Boolean(process.env.SYL_TASK_TOKEN),
  }) + "\n");
  chunk("UNRELATED", "00000000-0000-4000-b000-000000000000");
  note({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "HIDDEN" } });
  note({ sessionUpdate: "tool_call", toolCallId: "edit", kind: "edit", locations: [{ path: "doc.md" }] });
  note({ sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed" });
  for (const [number, title] of ["Run mcp_syl_list_tasks", "Run a command"].entries())
    emit({ method: "session/request_permission", id: "approve" + number, params: { sessionId, toolCall: { title },
      options: [{ kind: "allow_once", optionId: "once" }] } });
  if (fs.existsSync(__dirname + "/fail")) return emit({ id, error: { code: -1, message: "PRIVATE" } });
  if (fs.existsSync(__dirname + "/hold-agy")) {
    fs.writeFileSync("in-progress.txt", "preserve\n");
    return chunk("Waiting in Antigravity");
  }
  if (server && input.includes("List tasks now")) {
    const res = await fetch(server.url, { method: "POST", headers: { authorization: server.headers[0].value,
      "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1,
      method: "tools/call", params: { name: "list_tasks", arguments: {} } }) });
    const count = JSON.parse((await res.json()).result.content[0].text).length;
    chunk("Found " + count + " tasks. ");
  }
  chunk("Ready ");
  chunk("🌱 " + config.model);
  respond({ stopReason: fs.existsSync(__dirname + "/partial") ? "cancelled" : "end_turn" });
});`;
  await writeFile(join(bin, "agy"), "#!" + process.execPath + "\n" + body, { mode: 0o700 });
}
