// Claude's CLI reports a message twice: streamed in pieces, and whole. Either
// report can miss a part or come late. Each block is matched by its message and
// its position there, so the page gets every text once, complete and in order.
//
// `progress` receives { delta } for the text being written and { reset } once it
// is complete, when it becomes a note. { note, back } corrects an earlier note,
// counting back from the latest one, and with `insert` adds one after that point.
export const isToolUse = (part) => typeof part?.type === "string" && part.type.endsWith("tool_use");
const kindOf = (part) => isToolUse(part) ? "tool" : part?.type === "text" ? "text" : "other";

// Could this block, as far as it was streamed or reported, be that part of a whole message?
function matches(block, part) {
  if (block.kind !== kindOf(part)) return false;
  if (block.kind === "text") return block.whole ? block.text === part.text : part.text.startsWith(block.text);
  if (block.kind === "tool" && block.id && part.id) return block.id === part.id;
  return !block.whole && block.name === part.name;
}

export function claudeMessages({ progress, toolUpdate }) {
  const named = new Map();
  const turn = [];
  let stream, open;

  function begin(id) {
    const message = { id, blocks: [], slots: new Map(), reported: -1 };
    turn.push(message);
    if (id !== undefined) named.set(id, message);
    return message;
  }

  // The text being written is complete, whatever follows.
  function end(update) {
    if (open || update) progress({ ...update, ...(open && { reset: true }) });
    if (open?.text.trim()) open.noted = true;
    open = undefined;
  }

  const isLast = (block) => turn.at(-1).blocks.at(-1) === block;

  function notesAfter(block) {
    let count = 0;
    for (let m = turn.length - 1; m >= 0; m--)
      for (let b = turn[m].blocks.length - 1; b >= 0; b--) {
        if (turn[m].blocks[b] === block) return count;
        if (turn[m].blocks[b].noted) count++;
      }
  }

  function write(block, text) {
    if (!text) return;
    block.text += text;
    if (block === open) progress({ delta: text });
    else if (block.noted) progress({ note: block.text, back: notesAfter(block) + 1 });
    else if (isLast(block)) {
      end();
      open = block;
      progress({ reset: true, delta: block.text });
    } else if (block.text.trim()) {
      progress({ note: block.text, back: notesAfter(block), insert: true });
      block.noted = true;
    }
  }

  function add({ blocks }, part, index) {
    const block = { kind: kindOf(part), id: part.id, name: part.name, index, text: "", ahead: "" };
    let at = blocks.length;
    while (at && blocks[at - 1].index > index) at--;
    blocks.splice(at, 0, block);
    return block;
  }

  // The first position after this one that nothing is known about.
  function free({ blocks }, after) {
    let index = Math.floor(after) + 1;
    for (const block of blocks) if (block.index === index) index++;
    return index;
  }

  // Where a reported part belongs that was never streamed. If the stream skipped a
  // position, it goes before the next text still waiting for its own report.
  function place(message, after, waiting) {
    const index = free(message, after);
    if (!waiting || index < waiting.index) return index;
    const before = message.blocks[message.blocks.indexOf(waiting) - 1]?.index ?? -1;
    return (before + waiting.index) / 2;
  }

  // `slot` is the position the stream gives. Without one, blocks follow each other.
  function start(message, part, slot) {
    const { blocks, slots, last } = message, kind = kindOf(part);
    const same = (block) => block.kind === kind && (kind !== "tool" || block.id === part.id);
    let block = blocks.find((item) => same(item) && (slot === undefined ? item.index > (last?.index ?? -1) : item.index === slot));
    if (!block) {
      const next = (blocks.at(-1)?.index ?? -1) + 1;
      block = add(message, part, slot === undefined || blocks.some(({ index }) => index === slot) ? next : slot);
    }
    if (slot !== undefined) slots.set(slot, block);
    return message.last = block;
  }

  function streamed(message, text, slot) {
    const part = { type: "text" };
    let block = slot === undefined ? message.last : message.slots.get(slot);
    if (block?.kind !== "text") block = start(message, part, slot);
    while (slot === undefined && block.whole && !block.ahead.startsWith(text)) block = start(message, part);
    if (!block.whole) write(block, text);
    // The whole message came first, so the rest of its stream only repeats it.
    else if (block.ahead.startsWith(text)) block.ahead = block.ahead.slice(text.length);
  }

  return {
    stream({ type, index, message, content_block: part, delta }) {
      const slot = Number.isSafeInteger(index) ? index : undefined;
      if (type === "message_start") {
        end();
        const id = typeof message?.id === "string" ? message.id : undefined;
        stream = named.get(id) ?? begin(id);
        stream.last = undefined;
        stream.slots.clear();
      }
      if (type === "content_block_start" && part) {
        const block = start(stream ??= begin(), part, slot);
        if (block !== open) end(isToolUse(part) ? toolUpdate(part, false) : undefined);
        if (block.kind === "text" && typeof part.text === "string") streamed(stream, part.text, slot);
      }
      if (type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string")
        streamed(stream ??= begin(), delta.text, slot);
    },

    // Text without a message id can't be matched to its stream, and the CLI's own
    // errors are not the agent's words. Their tool calls still count.
    whole({ id, model, content }) {
      if (!Array.isArray(content)) return;
      content = content.filter((part) => typeof part?.type === "string");
      if (typeof id !== "string") {
        for (const part of content) if (isToolUse(part)) end(toolUpdate(part, true));
        return;
      }
      let message = named.get(id);
      // Text streamed without a message id belongs to the next one reported whole.
      if (!message && stream && stream.id === undefined && stream.blocks.length) {
        message = stream;
        message.id = id;
        named.set(id, message);
      }
      message ??= begin(id);
      const { blocks } = message, used = new Set();
      // Reports come in order, one block or several at a time, or start over.
      const again = content.length > 1 && blocks[0]?.whole && matches(blocks[0], content[0]);
      let after = again ? -1 : message.reported;
      for (const part of content) {
        const kind = kindOf(part);
        if (kind === "text" && (typeof part.text !== "string" || model === "<synthetic>")) continue;
        let waiting = blocks.find((item) => item.index > after && item.kind === "text" && !item.whole);
        if (waiting && free(message, -1) > waiting.index) waiting = undefined;
        let block = blocks.find((item) => item.index > after && matches(item, part)) ??
          blocks.find((item) => item.whole && !used.has(item) && matches(item, part)) ??
          blocks.find((item) => !used.has(item) && matches(item, part));
        // After a skipped position, only the next text can be this one. An empty one fits anything, so the gap comes first.
        if (waiting && kind === "text" && block && !block.whole &&
          (block !== waiting || (!block.text && free(message, after) < block.index))) block = undefined;
        if (!block && kind === "other" && !waiting) continue;
        block ??= add(message, part, place(message, after, waiting));
        used.add(block);
        after = Math.max(after, block.index);
        message.reported = Math.max(message.reported, after);
        const known = block.whole;
        block.whole = true;
        if (kind === "text" && !known) {
          block.ahead = part.text.slice(block.text.length);
          write(block, block.ahead);
        }
        if (kind !== "tool") continue;
        const update = toolUpdate(part, true);
        if (isLast(block)) end(update);
        else if (update) progress(update);
      }
    },
  };
}
