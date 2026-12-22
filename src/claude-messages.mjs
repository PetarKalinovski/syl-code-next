// Claude's CLI reports a message twice: streamed in pieces, and whole. Either
// report can miss a part, come late or come first. Each block is matched by its
// message and its position there, so the page gets every text once, complete and
// in order, and every tool call is one step.
//
// `progress` receives { delta } for the text being written and { reset } once it
// is complete, when it becomes a note. { note, back } corrects an earlier note,
// counting back from the latest one, and with `insert` adds one after that point.
export const isToolUse = (part) => typeof part?.type === "string" && part.type.endsWith("tool_use");
const kindOf = (part) => isToolUse(part) ? "tool" : part?.type === "text" ? "text" : "other";
const idOf = (part) => typeof part.id === "string" && part.id ? part.id : undefined;
const nameOf = (part) => part.name ?? part.type;
const saidIn = (part) => JSON.stringify([part.thinking, part.signature, part.data]);

// Could this block, as far as it is known, be that part of a whole message?
function matches(block, part, again) {
  if (block.kind !== kindOf(part)) return false;
  if (block.kind === "text") return block.whole ? block.text === part.text : part.text.startsWith(block.text);
  if (block.name !== nameOf(part)) return false;
  if (block.kind === "other") return !block.whole || block.said === saidIn(part);
  return block.id && idOf(part) ? block.id === idOf(part) : !block.whole || Boolean(again);
}

// Could this block be the one whose stream starts like this?
function starts(block, part, text) {
  if (block.kind !== kindOf(part)) return false;
  if (block.kind === "text") return block.text.startsWith(text) || (!block.whole && text.startsWith(block.text));
  return block.name === nameOf(part) && !(block.id && idOf(part) && block.id !== idOf(part));
}

export function claudeMessages({ progress, action }) {
  const named = new Map(), calls = new Set();
  const turn = [];
  let stream, open;

  // `slots` holds the blocks this stream numbered, `seen` every block it started.
  function begin(id) {
    const message = { id, blocks: [], slots: new Map(), seen: new Set() };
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

  // A call is one step, whichever report comes first and whether or not it has an id.
  function step(part, block = {}) {
    const id = idOf(part), known = block.counted || calls.has(id);
    if (id) calls.add(id);
    block.id ??= id;
    block.counted = true;
    if (!known) return { action: action(part.name) };
  }

  // Blocks are kept in order. An index is the stream's own number, or a guess
  // that moves up when the stream shows another block in front.
  function insert({ blocks }, at, part, index) {
    const block = { kind: kindOf(part), id: idOf(part), name: nameOf(part), index, text: "" };
    blocks.splice(at, 0, block);
    return block;
  }

  function renumber({ blocks, seen }, block, before = -1) {
    const at = blocks.indexOf(block);
    for (let i = at + 1; i < blocks.length && !seen.has(blocks[i]); i++)
      blocks[i].index = Math.max(blocks[i].index, blocks[i - 1].index + 1);
    for (let i = at - 1; i >= 0 && blocks[i].index >= blocks[i + 1].index; i--)
      blocks[i].index = (before + blocks[i + 1].index) / 2;
  }

  // The blocks before and after this position that the stream already showed.
  function between({ blocks, slots, last }, slot) {
    if (slot === undefined) return { from: last ? blocks.indexOf(last) + 1 : 0, to: blocks.length };
    let before = -1, after = Infinity;
    for (const other of slots.keys()) {
      if (other < slot && other > before) before = other;
      if (other > slot && other < after) after = other;
    }
    return { before, from: blocks.indexOf(slots.get(before)) + 1, to: slots.has(after) ? blocks.indexOf(slots.get(after)) : blocks.length };
  }

  // The block already reported whole that this stream belongs to. With a number,
  // it is best the one exactly there. If the whole message left something out, it
  // comes earlier. Thinking can't be told apart, so too much of it may be known,
  // and it doesn't count for what can follow.
  function reported(message, part, slot, text) {
    const { blocks, seen } = message, { from, to, before } = between(message, slot);
    const fits = (block) => !seen.has(block) && starts(block, part, text);
    const same = idOf(part) && blocks.find((block) => fits(block) && block.id === idOf(part));
    if (same) return same;
    if (slot === undefined) return blocks.slice(from, to).find(fits) ?? (text ? blocks.find((block) => block.text && fits(block)) : undefined);
    const exact = from + slot - before - 1;
    if (exact < to && fits(blocks[exact])) return blocks[exact];
    let found, skipped = exact - from;
    for (let i = from; i < (kindOf(part) === "other" ? Math.min(to, exact) : to) && skipped >= 0; i++) {
      if (fits(blocks[i])) found = blocks[i];
      if (blocks[i].kind !== "other") skipped--;
    }
    return found;
  }

  // `slot` is the position the stream gives. Without one, blocks follow each other.
  function start(message, part, slot, text = "") {
    const { blocks, seen, slots, last } = message, { from, to, before } = between(message, slot);
    let block = reported(message, part, slot, text);
    // Only a block at exactly this number is certain. Others may turn out to say something else.
    const sure = slot !== undefined && blocks[from + slot - before - 1] === block;
    const indexes = sure ? [] : blocks.map((item) => [item, item.index]);
    if (!block) {
      // Without a number, a new text or call comes after everything known so far.
      const at = slot !== undefined ? Math.min(to, from + slot - before - 1) : kindOf(part) === "other" ? from : to;
      block = insert(message, at, part, slot ?? (blocks[at - 1]?.index ?? -1) + 1);
      block.fresh = true;
    } else if (slot !== undefined) block.index = slot;
    seen.add(block);
    if (slot !== undefined) slots.set(slot, block);
    renumber(message, block, before);
    Object.assign(message, { last: block, previous: last, read: 0, sure, indexes });
    return block;
  }

  // This text turned out to belong to another block.
  function restart(message, block, slot, text) {
    message.seen.delete(block);
    message.slots.delete(slot);
    message.last = message.previous;
    for (const [item, index] of message.indexes) item.index = index;
    if (block.fresh && !block.text && !block.whole) message.blocks.splice(message.blocks.indexOf(block), 1);
    return start(message, { type: "text" }, slot, text);
  }

  // `begun` says that the stream announced this block, so all its text is one.
  function streamed(message, text, slot) {
    if (!text) return;
    const part = { type: "text" };
    let block = slot === undefined ? message.last : message.slots.get(slot);
    if (block?.kind !== "text") {
      block = start(message, part, slot, text);
      message.begun = false;
    } else if (!block.text && reported(message, part, slot, text)) block = restart(message, block, slot, text);
    const rest = () => block.text.length > message.read ? block.text.slice(message.read) : "";
    const follows = () => rest().startsWith(text) || (!block.whole && text.startsWith(rest()));
    if (!follows()) {
      if (!message.read || (message.begun && !message.sure)) {
        text = block.text.slice(0, message.read) + text;
        block = restart(message, block, slot, text);
      } else if (slot === undefined) block = start(message, part, slot, text);
      else return;
    }
    // What the whole message already told is only repeated here.
    write(block, text.slice(rest().length));
    message.read += text.length;
  }

  // The first position after this one that nothing is known about.
  function free({ blocks }, after) {
    let index = Math.floor(after) + 1;
    for (const block of blocks) if (block.index === index) index++;
    return index;
  }

  // Where a reported part belongs that was never streamed. If the stream skipped a
  // position, it goes before the next text still waiting for its own report.
  // Thinking is never shown, so it only has to keep its place in the order.
  function place(message, part, after, waiting) {
    const { blocks } = message, index = free(message, after);
    const middle = (next) => ((blocks[next - 1]?.index ?? -1) + blocks[next].index) / 2;
    const next = blocks.findIndex((block) => block.index > after);
    if (kindOf(part) === "other") return next < 0 || index < blocks[next].index ? index : middle(next);
    return !waiting || index < waiting.index ? index : middle(blocks.indexOf(waiting));
  }

  function add(message, part, index) {
    const at = message.blocks.findIndex((block) => block.index > index);
    return insert(message, at < 0 ? message.blocks.length : at, part, index);
  }

  // The latest call that is still waiting for a report like this one.
  function unreported(part, among) {
    const id = idOf(part);
    const blocks = turn.filter(among).flatMap((message) => message.blocks).filter(({ kind }) => kind === "tool");
    return blocks.find((block) => id && block.id === id) ?? (calls.has(id) ? undefined : blocks.findLast((block) => !block.whole && matches(block, part)));
  }

  return {
    stream({ type, index, message, content_block: part, delta }) {
      const slot = Number.isSafeInteger(index) && index >= 0 ? index : undefined;
      if (type === "message_start") {
        end();
        const id = typeof message?.id === "string" ? message.id : undefined;
        stream = named.get(id) ?? begin(id);
        stream.last = undefined;
        stream.slots.clear();
        stream.seen.clear();
      }
      if (type === "content_block_start" && typeof part?.type === "string") {
        // A position that starts again belongs to a message whose own start is missing.
        if (!stream || stream.slots.has(slot)) stream = begin();
        const text = part.type === "text" && typeof part.text === "string" ? part.text : "";
        const block = start(stream, part, slot, text);
        stream.begun = true;
        if (block !== open) end(isToolUse(part) ? step(part, block) : undefined);
        streamed(stream, text, slot);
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
        for (const part of content.filter(isToolUse)) {
          const block = unreported(part, () => true);
          if (block) block.whole = true;
          end(step(part, block));
        }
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
      const again = content.length > 1 && blocks[0]?.whole && matches(blocks[0], content[0], true);
      let cursor = again ? undefined : message.cursor;
      for (const part of content) {
        const kind = kindOf(part);
        if (kind === "text" && (typeof part.text !== "string" || model === "<synthetic>")) continue;
        const after = cursor?.index ?? -1;
        let waiting = blocks.find((item) => item.index > after && item.kind === "text" && !item.whole);
        if (waiting && free(message, -1) > waiting.index) waiting = undefined;
        const fits = (item) => !used.has(item) && matches(item, part, again);
        let block = (kind === "tool" && idOf(part) && blocks.find((item) => item.id === idOf(part))) ||
          (blocks.find((item) => item.index > after && fits(item)) ??
          blocks.find((item) => item.whole && fits(item)) ?? blocks.find(fits));
        // After a skipped position, only the next text can be this one. An empty one fits anything, so the gap comes first.
        // Calls without an id look alike, so one can't be from after that text. Thinking can't pass anything unreported.
        if (waiting && block && !block.whole && (kind === "text" ? block !== waiting || (!block.text && free(message, after) < block.index) :
          block.index > waiting.index && !(block.id && block.id === idOf(part)))) block = undefined;
        if (kind === "other" && block && !block.whole &&
          blocks.some((item) => item.index > after && item.index < block.index && item.kind !== "other" && !item.whole)) block = undefined;
        // A call streamed without its message can only be told by its name or id.
        const loose = !block && kind === "tool" ? unreported(part, (item) => item.id === undefined) : undefined;
        if (loose) loose.whole = true;
        block ??= add(message, part, place(message, part, after, waiting));
        block.counted ||= loose?.counted;
        used.add(block);
        if (!cursor || block.index > cursor.index) cursor = block;
        if (!message.cursor || cursor.index > message.cursor.index) message.cursor = cursor;
        const known = block.whole;
        block.whole = true;
        if (kind === "other") block.said ??= saidIn(part);
        if (kind === "text" && !known) write(block, part.text.slice(block.text.length));
        if (kind !== "tool") continue;
        const update = step(part, block);
        if (isLast(block)) end(update);
        else if (update) progress(update);
      }
    },
  };
}
