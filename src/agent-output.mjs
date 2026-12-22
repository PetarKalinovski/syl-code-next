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
const isToolUse = (block) => typeof block?.type === "string" && block.type.endsWith("tool_use");
const codexActions = { command_execution: "Running a command", file_change: "Editing files", web_search: "Searching the web" };

// Every tool call is a step. One without its own wording, such as a tool the
// user configured, still counts, and its name stays out of progress.
function codexAction(item) {
  if (typeof item?.type !== "string") return;
  if (Object.hasOwn(codexActions, item.type)) return codexActions[item.type];
  if (item.server === "syl" && Object.hasOwn(taskActions, item.tool)) return taskActions[item.tool];
  if (item.type.endsWith("tool_call")) return "Using tools";
}

// A tool call can be reported when it starts, when it finishes or both, and
// either report can lack the id. Whatever arrives, it is one step.
export function stepOnce() {
  const ids = new Set(), open = new Map();
  return (kind, value, finished) => {
    const id = typeof value === "string" && value ? value : undefined;
    const waiting = open.get(kind) ?? [];
    open.set(kind, waiting);
    const known = id !== undefined && ids.has(id);
    if (id !== undefined) ids.add(id);
    if (!finished) {
      if (!known) waiting.push(id);
      return !known;
    }
    // Its own start, else one without an id. A finish without an id can end any of them.
    let start = waiting.indexOf(id);
    if (start < 0 && !known) start = id === undefined ? waiting.length - 1 : waiting.indexOf(undefined);
    if (start >= 0) waiting.splice(start, 1);
    return !known && start < 0;
  };
}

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
  let writing = false;
  // The text of each Claude message so far, block by block, and the block still
  // open. A closed one is a note on the page, numbered in the order they closed.
  const messages = new Map();
  let blocks = [];
  let block;
  let unnamed = true;
  let notes = 0;
  const step = stepOnce();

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
    progress(writing ? { delta } : { reset: true, delta });
    writing = true;
  }

  // Whatever follows, the text so far is a complete message.
  function endMessage(update) {
    if (writing || update) progress({ ...update, ...(writing && { reset: true }) });
    if (writing && block?.text.trim()) block.note = ++notes;
    writing = false;
    block = undefined;
  }

  function openMessage(id) {
    blocks = messages.get(id) ?? [];
    unnamed = typeof id !== "string";
    if (!unnamed) messages.set(id, blocks);
  }

  function claudeText(delta, fresh) {
    if (fresh) endMessage();
    if (typeof delta !== "string") return;
    if (block?.whole && delta) {
      // The whole message came first, so the rest of its stream repeats it.
      if (block.ahead.startsWith(delta)) {
        block.ahead = block.ahead.slice(delta.length);
        return;
      }
      endMessage();
    }
    if (!block) blocks.push(block = { text: "" });
    block.text += delta;
    text(delta);
  }

  function codex(event) {
    const { type, item } = event;
    if (event.thread_id !== undefined) identify(event.thread_id);
    if (type === "turn.failed") throw new Error("Failed turn.");
    if (type === "turn.completed") complete = true;
    if (type === "item.started" || type === "item.completed") {
      const action = codexAction(item);
      if (action && step(item.type, item.id, type === "item.completed")) progress({ action });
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
    writing = false;
    text(item.text);
  }

  // A tool call completes the text before it, unless it is reported late.
  function claudeTool({ id, name }, finished, late) {
    const update = step(name, id, finished) &&
      { action: Object.hasOwn(claudeActions, name) ? claudeActions[name] : "Using tools" };
    if (update && late) progress(update);
    else if (update || (finished && block?.whole && !late)) endMessage(update || undefined);
  }

  // The CLI also reports each message whole. It repeats what was streamed, fills
  // in what wasn't, or is the only report. It can come after a tool call or a later
  // message, so a closed note is corrected in place and open text is left alone.
  // Text without a message id can't be matched to one, and the CLI's own errors
  // are not the agent's words.
  function claudeMessage({ id, model, content }) {
    if (!Array.isArray(content)) return;
    const named = typeof id === "string";
    const late = named && messages.has(id) && messages.get(id) !== blocks;
    // Text streamed without a message id belongs to the next one reported whole.
    if (named && !late && !(unnamed && blocks.length)) openMessage(id);
    else if (named && !late) {
      messages.set(id, blocks);
      unnamed = false;
    }
    const own = messages.get(id), matched = new Set();
    for (const part of content) {
      if (isToolUse(part)) claudeTool(part, true, late);
      if (part?.type !== "text" || typeof part.text !== "string" || !named || model === "<synthetic>") continue;
      const shown = own.filter((item) => !matched.has(item) && (item === block || item.note));
      const same = shown.filter((item) => item.text === part.text);
      let sent = same.find((item) => !item.whole) ?? same[0];
      // Reports come in order, so the first block this one continues is its own.
      sent ??= shown.find((item) => !item.whole && part.text.startsWith(item.text));
      const rest = part.text.slice(sent?.text.length);
      if (sent && sent === block) claudeText(rest);
      else if (sent && rest) progress({ note: part.text, back: notes - sent.note + 1 });
      else if (!sent && late) {
        if (!part.text.trim()) continue;
        progress({ note: part.text, back: 0 });
        own.push(sent = { note: ++notes });
      } else if (!sent) {
        claudeText(part.text, true);
        sent = block;
      }
      if (!sent.whole) Object.assign(sent, { text: part.text, whole: true, ahead: sent === block ? rest : "" });
      matched.add(sent);
    }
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
    if (event.type === "assistant" && event.message) claudeMessage(event.message);
    if (event.type !== "stream_event") return;
    const { type, message, content_block: part, delta } = event.event;
    if (type === "message_start") {
      endMessage();
      openMessage(message?.id);
    }
    if (type === "content_block_delta" && delta?.type === "text_delta") claudeText(delta.text);
    if (type === "content_block_start") {
      // A new block or a tool call completes the text before it.
      if (part?.type === "text") claudeText(part.text ?? "", true);
      if (isToolUse(part)) claudeTool(part, false);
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
