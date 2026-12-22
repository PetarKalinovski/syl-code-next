import { validSessionId } from "./agent-options.mjs";
import { stepOnce } from "./agent-output.mjs";

// Only errors constructed here can be shown to the user. ACP errors can include
// prompts, account data, tool arguments and connection headers.
export class AntigravityError extends Error {}

function requireState(value, message) {
  if (!value) throw new AntigravityError(message);
}

const taskNames = new Set(["start_task", "list_tasks", "wait_for_tasks", "redirect_task", "cancel_task"]);

function taskRequest(call) {
  const { title, rawInput } = call ?? {};
  if (typeof title !== "string" || typeof rawInput?.CommandLine === "string") return false;
  const name = /^Run mcp_syl_(\w+)\??$/.exec(title)?.[1];
  if (name) return taskNames.has(name);
  const tool = /^MCP Tool (\w+)\??$/.exec(title)?.[1];
  return taskNames.has(tool) && rawInput?.ServerName === "syl" && rawInput.ToolName === tool;
}

// One ACP session per process. Only send the prompt after the CLI confirms
// the requested account's mode, model and effort in this exact session.
export function antigravityTurn(options, cwd, input, stdin, whenReady) {
  const { editable, model, effort, sessionId, tools, persist, signal, onFileEdit, onProgress } = options;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const config = [["mode", editable === "auto" ? "auto" : "default"], ["model", model], ["thought_level", effort]]
    .filter(([, value]) => value);
  const edits = new Map();
  const step = stepOnce();
  let pending = "";
  let session;
  let method;
  let id = 0;
  let response;
  let answer = "";
  let setting = 0;

  function send(fields) {
    if (signal?.aborted) return;
    stdin.write(JSON.stringify({ jsonrpc: "2.0", ...fields }) + "\n");
  }

  function request(name, params) {
    method = name;
    send({ id: ++id, method, params });
  }

  function configure(options) {
    const selected = (name) => options?.find((entry) => entry.id === name)?.currentValue;
    for (let i = 0; i < setting; i++) {
      const [name, value] = config[i];
      requireState(selected(name) === value, "Antigravity did not confirm your access, model or effort. Check the selection.");
    }
    while (setting < config.length) {
      const [name, value] = config[setting++];
      if (selected(name) === value) continue;
      const entries = options?.find((option) => option.id === name)?.options ?? [];
      requireState(entries.some((option) => option.value === value || option.options?.some((item) => item.value === value)),
        name === "mode" ? "This Antigravity sign-in doesn’t offer the selected access mode." :
          "This Antigravity model or effort is unavailable. Choose another or use the CLI default.");
      return request("session/set_config_option", { sessionId: session, configId: name, value });
    }
    // The final account check can yield while resolving a new coordinator.
    // No response is outstanding until it actually dispatches the prompt.
    method = undefined;
    whenReady(() => request("session/prompt", {
      sessionId: session, prompt: Array.isArray(input) ? input : [{ type: "text", text: input }],
    }));
  }

  function update(event) {
    if (!event || event._meta?.parentToolCallId || event.parentToolCallId) return;
    if (event.sessionUpdate === "agent_message_chunk" && event.content?.type === "text") {
      const delta = event.content.text;
      if (typeof delta !== "string" || !delta) return;
      onProgress?.({ ...(!answer && { reset: true }), delta });
      answer += delta;
    } else if (event.sessionUpdate === "tool_call" || event.sessionUpdate === "tool_call_update") {
      const first = event.sessionUpdate === "tool_call";
      // An update without an id can't be told from the call it belongs to. It is
      // never a call of its own, but its end completes one that has no id either.
      if (first || event.toolCallId) {
        if (step("tool", event.toolCallId, !first)) onProgress?.({ action: "Using tools" });
      } else if (event.status === "completed" || event.status === "failed") step("tool", undefined, true);
      if (event.kind === "edit" && event.toolCallId) edits.set(event.toolCallId, event.locations ?? []);
      if (event.status === "completed" && edits.has(event.toolCallId)) {
        for (const location of event.locations ?? edits.get(event.toolCallId)) onFileEdit?.(location.path);
        edits.delete(event.toolCallId);
      }
    }
  }

  function line(value) {
    if (!value.trim() || response || signal?.aborted) return;
    const message = JSON.parse(value);
    if (message.jsonrpc !== "2.0") throw new Error();
    if (message.method) {
      const current = method === "session/prompt" && session && message.params?.sessionId === session;
      if (message.id === undefined) {
        if (current && message.method === "session/update") update(message.params.update);
        return;
      }
      if (message.method !== "session/request_permission")
        return send({ id: message.id, error: { code: -32601, message: "Unsupported client request" } });
      const allowed = current && (editable === "full" || (tools && taskRequest(message.params.toolCall)));
      const choice = allowed && message.params.options?.find((item) => item.kind === "allow_once");
      return send({ id: message.id, result: { outcome: choice?.optionId
        ? { outcome: "selected", optionId: choice.optionId } : { outcome: "cancelled" } } });
    }
    if (!method || message.id !== id) throw new Error();
    const result = message.result;
    // It names the session it can't read. Nothing was sent, and the next message starts a new one.
    if (method === "session/resume" && String(message.error?.message).startsWith("Failed to read session " + sessionId))
      throw Object.assign(new AntigravityError("Antigravity couldn’t open this chat’s session. Send again to continue from its recent messages."),
        { unopened: true });
    requireState(!message.error && result, "Antigravity couldn’t complete this request. Check agy login, model and project access.");
    if (method === "initialize") {
      requireState(result.protocolVersion === 1 && (!tools || result.agentCapabilities?.mcpCapabilities?.http) &&
        (!Array.isArray(input) || result.agentCapabilities?.promptCapabilities?.image),
        "Update agy to use this project’s tools or images.");
      return request(sessionId ? "session/resume" : "session/new", {
        cwd, ...(sessionId && { sessionId }),
        mcpServers: tools ? [{ type: "http", name: "syl", url: tools.url,
          headers: [{ name: "Authorization", value: "Bearer " + tools.token }] }] : [],
      });
    }
    if (method === "session/prompt") {
      requireState(result.stopReason === "end_turn" && answer.trim(), "Antigravity stopped without a complete reply.");
      response = { answer, ...(persist && { sessionId: session }) };
      stdin.end();
      return;
    }
    if (method !== "session/set_config_option") {
      requireState(validSessionId(result.sessionId) && (!sessionId || result.sessionId === sessionId),
        "Antigravity returned a different session. Send again to continue from this chat’s recent messages.");
      session = result.sessionId;
    }
    configure(result.configOptions);
  }

  return {
    start() {
      request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "syl-code-next", version: "1" } });
    },
    done: () => Boolean(response),
    write(chunk) {
      const lines = decoder.decode(chunk, { stream: true }).split("\n");
      lines[0] = pending + lines[0];
      pending = lines.pop();
      for (const value of lines) line(value);
    },
    finish() {
      line(pending + decoder.decode());
      return response;
    },
  };
}
