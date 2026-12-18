// Only result text is for display. Commands, inputs, reasoning, credentials
// used for attachments and arbitrary nested tool objects stay off this path.
export function toolOutput(label, text) {
  if (typeof text !== "string" || !text.trim()) return;
  const output = text.slice(0, 8192).replace(/\x1b\[[0-9;]*[a-z]/gi, "")
    .replace(/\/api\/(?:attachments\/upload|assets)\/[^\s'"<>]+/g, "[private link]");
  return { label, output: output + (text.length > 8192 ? "\n… Output shortened" : "") };
}

export function remoteTool(item, threadId) {
  if (item?.threadId !== threadId || typeof item.id !== "string" || !item.id || item.id.length > 256 ||
      item.parentItemId != null || !["command_execution", "dynamic_tool"].includes(item.type)) return;
  const label = item.type === "command_execution"
    ? "Command output" + (Number.isSafeInteger(item.exitCode) ? " · exit " + item.exitCode : "")
    : "Tool output";
  const result = toolOutput(label, item.output);
  if (result || item.outputOmitted === true) return { id: item.id, label, ...result };
}
