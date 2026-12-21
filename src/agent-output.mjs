import { toolOutput } from "./tools.mjs";
import { readUsage, readLimit } from "./agent-usage.mjs";
import { validSessionId } from "./agent-options.mjs";

const claudeActions = {
  Read: "Reading files", Glob: "Reading files", Grep: "Reading files",
  Edit: "Editing files", Write: "Editing files", NotebookEdit: "Editing files",
  Bash: "Running a command", WebSearch: "Searching the web", WebFetch: "Reading a web page",
};
// Next's own task tools, served as the MCP server "syl".
const taskActions = {
  start_task: "Starting a task", wait_for_tasks: "Waiting for tasks", list_tasks: "Checking tasks",
  redirect_task: "Redirecting a task", cancel_task: "Canceling a task",
};
for (const [tool, action] of Object.entries(taskActions)) claudeActions["mcp__syl__" + tool] = action;

// Keep provider tool arguments, raw commands, stderr and thinking out of progress.
export function agentOutput({ provider, persist, sessionId, onProgress, onFileEdit, onTool, signal }) {
  const edits = new Map();
  const tools = new Map();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let id;
  let answer;
  let complete = false;
  let limit;
  let usage;
  let reset = true;

  function identify(value) {
    if (!persist) return;
    if (!validSessionId(value) || (id && id !== value) || (sessionId && sessionId !== value)) {
      throw new Error("Unverified session.");
    }
    id = value;
  }

  function progress(update) {
    if (!signal?.aborted && (!sessionId || id)) onProgress?.(update);
  }

  function text(delta) {
    if (typeof delta !== "string" || !delta) return;
    progress(reset ? { reset: true, delta } : { delta });
    reset = false;
  }

  function codex(event) {
    const { type, item } = event;
    if (event.thread_id !== undefined) identify(event.thread_id);
    if (type === "turn.failed") throw new Error("Failed turn.");
    if (type === "turn.completed") complete = true;
    if (type === "item.started") {
      if (item?.type === "command_execution") progress({ action: "Running a command" });
      if (item?.type === "file_change") progress({ action: "Editing files" });
      if (item?.type === "web_search") progress({ action: "Searching the web" });
      if (item?.type === "mcp_tool_call" && item.server === "syl" && Object.hasOwn(taskActions, item.tool))
        progress({ action: taskActions[item.tool] });
    }
    if (type === "item.completed" && item?.type === "command_execution" && typeof item.id === "string") {
      const status = Number.isSafeInteger(item.exit_code) ? " · exit " + item.exit_code : "";
      const output = toolOutput("Command output" + status, item.aggregated_output);
      if (output) onTool?.(output);
    }
    if (type === "item.completed" && item?.type === "file_change" && item.status === "completed") {
      if (Array.isArray(item.changes)) {
        for (const change of item.changes) onFileEdit?.(change?.path, change?.kind === "delete");
      }
    }
    if (type !== "item.completed" || item?.type !== "agent_message") return;
    if (item.phase === "final_answer" || item.phase == null) answer = item.text;
    else if (item.phase !== "commentary") return;
    reset = true;
    text(item.text);
  }

  function claude(event) {
    // A subagent's events name its parent tool. Only its file edits count here.
    const nested = event.parent_tool_use_id != null;
    if (!nested && event.session_id !== undefined) identify(event.session_id);
    // Match a completed tool result to its original path. Stream previews can
    // be partial, fail or be cancelled before any write.
    if ((onTool || onFileEdit) && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (event.type === "assistant" && block?.type === "tool_use" && typeof block.id === "string" && block.id) {
          if (!nested && ["Read", "Glob", "Grep", "Write", "Edit"].includes(block.name)) tools.set(block.id, block.name);
          if (onFileEdit && ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(block.name))
            edits.set(block.id, block.input?.file_path ?? block.input?.notebook_path);
        }
        if (event.type === "user" && block?.type === "tool_result" && tools.has(block.tool_use_id)) {
          const output = toolOutput(tools.get(block.tool_use_id) + " output", block.content);
          if (output) onTool?.(output);
          tools.delete(block.tool_use_id);
        }
        if (event.type === "user" && block?.type === "tool_result" && edits.has(block.tool_use_id)) {
          if (!block.is_error) onFileEdit(edits.get(block.tool_use_id));
          edits.delete(block.tool_use_id);
        }
      }
    }
    if (nested) return;
    if (event.type === "result") {
      complete = true;
      if (event.subtype === "success" && event.is_error === false) answer = event.result;
      return;
    }
    if (event.type !== "stream_event") return;
    const { type, content_block: block, delta } = event.event;
    if (type === "message_start") reset = true;
    if (type === "content_block_delta" && delta?.type === "text_delta") text(delta.text);
    if (type === "content_block_start") {
      // A new block or a tool call completes the text before it.
      if (block?.type === "text") {
        reset = true;
        text(block.text);
      }
      if (block?.type === "tool_use") {
        const action = Object.hasOwn(claudeActions, block.name) ? claudeActions[block.name] : "Using tools";
        progress({ action, ...(!reset && { reset: true }) });
        reset = true;
      }
    }
  }

  function line(value) {
    if (!value.trim()) return;
    const event = JSON.parse(value);
    if (complete) return;
    if (provider === "Claude Code" && event.type === "rate_limit_event" && event.parent_tool_use_id == null)
      limit = readLimit(provider, event.rate_limit_info);
    if (provider === "Codex") codex(event);
    else claude(event);
    if (complete) usage = readUsage(provider, event, limit);
  }

  return {
    // The CLI has reported the end of its turn.
    done: () => complete,
    write(chunk) {
      const lines = decoder.decode(chunk, { stream: true }).split("\n");
      lines[0] = pending + lines[0];
      pending = lines.pop();
      for (const value of lines) line(value);
    },
    finish() {
      line(pending + decoder.decode());
      if (complete && typeof answer === "string" && answer.trim() && (!persist || id)) {
        return { answer, ...(persist && { sessionId: id }), ...(usage && { usage }) };
      }
    },
  };
}
