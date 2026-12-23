// Claude's CLI reports a message twice: streamed in pieces, and whole. Either
// report can miss a part, come late or come first. Both are kept as they came, and
// what to show is worked out from the two again whenever one grows. So it doesn't
// depend on which came first: every text once, complete and in order, and every
// tool call one step.
//
// `progress` receives { delta } for the text being written and { reset } once it
// is complete, when it becomes a note. { from, count, notes, text } corrects what
// was shown: it replaces `count` notes from there on, and the text being written.
const isToolUse = (part) => typeof part?.type === "string" && part.type.endsWith("tool_use");
const kindOf = (part) => isToolUse(part) ? "tool" : part?.type === "text" ? "text" : "other";
const idOf = (part) => typeof part.id === "string" && part.id ? part.id : undefined;

// Does `whole` hold these characters in this order? Then the stream missed some.
function holds(whole, text) {
  let at = 0;
  for (const char of text) if (!(at = whole.indexOf(char, at) + 1)) return false;
  return true;
}

// How well a streamed block fits the one reported in place `at`, or 0 if it can't
// be the same. Numbers only decide between blocks that fit equally well, since
// both reports can leave out thinking.
function fit(live, told, at) {
  if (live.kind !== told.kind) return 0;
  const off = live.place === undefined ? 0 : Math.min(Math.abs(live.place - told.place), Math.abs(live.rank - at), 99);
  if (live.kind === "tool") return live.id && told.id ? (live.id === told.id ? 1e6 : 0) : live.name === told.name ? 1000 - off : 0;
  if (!live.text) return 1;
  if (told.text.startsWith(live.text)) return 1000 - off;
  return live.place !== undefined && !off && holds(told.text, live.text) ? 900 : 0;
}

// Pairs up as many blocks of the two reports as possible without changing the
// order of either. Of equally good ways it takes the earliest.
function pair(live, told) {
  const pairs = new Map();
  const same = (a, b) => a.kind === b.kind && (a.kind === "tool" ? a.id !== undefined && a.id === b.id : a.text !== "" && a.text === b.text);
  let first = 0;
  while (first < live.length && first < told.length && same(live[first], told[first])) pairs.set(live[first], first++);
  const rows = live.length - first, columns = told.length - first;
  if (rows * columns > 250_000) {
    // No real message is this long. Take the first that fits.
    let at = first;
    for (const block of live.slice(first)) {
      const found = told.findIndex((item, i) => i >= at && fit(block, item, i));
      if (found < 0) continue;
      pairs.set(block, found);
      at = found + 1;
    }
    return pairs;
  }
  const width = columns + 1, best = new Float64Array((rows + 1) * width), fits = new Float64Array(best.length);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--) {
      const cell = i * width + j, score = fits[cell] = fit(live[first + i], told[first + j], first + j);
      best[cell] = Math.max(best[cell + 1], best[cell + width], score && score + best[cell + width + 1]);
    }
  for (let i = 0, j = 0; i < rows && j < columns;) {
    const cell = i * width + j;
    if (fits[cell] && best[cell] === fits[cell] + best[cell + width + 1]) pairs.set(live[first + i++], first + j++);
    else if (best[cell] === best[cell + width]) i++;
    else j++;
  }
  return pairs;
}

// Both reports as one list. What only one of them holds goes where it fits: the
// numbers tell how many blocks the stream missed, or else what arrived first.
function merge({ live, told }) {
  const pairs = pair(live, told), entries = [];
  const later = live.map((block) => pairs.get(block));
  for (let i = later.length - 1; i >= 0; i--) later[i] ??= later[i + 1] ?? told.length;
  let next = 0, rank = -1;
  live.forEach((block, i) => {
    const paired = pairs.has(block);
    let room = paired ? Infinity : block.rank - rank - 1;
    while (next < later[i] && (paired || block.place !== undefined ? room-- > 0 : told[next].arrived < block.arrived)) entries.push(told[next++]);
    entries.push(paired ? { ...told[next], id: told[next].id ?? block.id, live: block } : block);
    block.told = paired ? told[next++] : undefined;
    rank = block.rank ?? rank;
  });
  return [...entries, ...told.slice(next)];
}

export function claudeMessages({ progress, action }) {
  const turn = [], named = new Map(), unnamed = [];
  let stream, clock = 0;
  // What the page shows now, and the message whose text is being written.
  let notes = [], text = "", steps = 0, writer;

  function begin(id) {
    const message = { id, live: [], told: [], entries: [], end: 0, reported: 0 };
    restart(message);
    turn.push(message);
    if (id !== undefined) named.set(id, message);
    return message;
  }

  function restart(message) {
    Object.assign(message, { started: new Set(), others: new Set(), current: undefined, next: 0 });
    for (const block of message.live) block.read = 0;
  }

  // A stream whose own start is missing can repeat the message just reported whole.
  function repeats(message, before) {
    return message.id === undefined && before?.told.length > 0 && !before.live.length && pair(message.live, before.told).size === message.live.length;
  }

  function countSteps() {
    const ids = new Set(), open = [];
    let count = 0;
    for (const { hidden, entries } of turn) {
      if (hidden) continue;
      for (const entry of entries) {
        if (entry.kind !== "tool") continue;
        if (entry.id) ids.add(entry.id);
        else count++;
        if (entry.read !== undefined) open.push(entry);
      }
    }
    for (const { id, name } of unnamed) {
      if (id && ids.has(id)) continue;
      const at = open.findLastIndex((entry) => entry.name === name && !(entry.id && id));
      if (at >= 0) open.splice(at, 1);
      else if (id) ids.add(id);
      else count++;
    }
    return count + ids.size;
  }

  // Works out what to show from this message on, and sends what changed.
  function show(message, names = []) {
    let index = turn.lastIndexOf(message);
    for (let i = index; i < turn.length; i++) turn[i].hidden = repeats(turn[i], turn[i - 1]);
    const last = turn.findLastIndex(({ hidden }) => !hidden);
    index = Math.min(index, last, writer ? turn.lastIndexOf(writer) : index);
    const from = index ? turn[index - 1].end : 0, shown = [];
    for (let i = index; i < turn.length; i++) {
      if (!turn[i].hidden) for (const { kind, text } of turn[i].entries) if (kind === "text" && text.trim()) shown.push(text);
      turn[i].end = from + shown.length;
    }
    // The latest text is still being written until something follows it.
    const latest = turn[last].entries.at(-1), open = latest?.kind === "text" && turn[last].closed !== latest;
    const written = open ? latest.text : "";
    if (written.trim()) {
      shown.pop();
      for (let i = last; i < turn.length; i++) turn[i].end--;
    }
    writer = open ? turn[last] : undefined;

    const before = notes.slice(from);
    let same = 0;
    while (same < before.length && same < shown.length && before[same] === shown[same]) same++;
    const added = shown.length - same, removed = before.length - same;
    let update;
    if (!added && !removed && written.startsWith(text)) {
      if (written !== text) update = { ...(!text && { reset: true }), delta: written.slice(text.length) };
    } else if (!removed && (text.trim() ? added === 1 && shown[same] === text : !added)) update = { reset: true, ...(written && { delta: written }) };
    else {
      let after = 0;
      while (after < added && after < removed && before[before.length - 1 - after] === shown[shown.length - 1 - after]) after++;
      update = { from: from + same, count: removed - after, notes: shown.slice(same, shown.length - after), text: written };
    }
    notes.length = from + same;
    for (const note of shown.slice(same)) notes.push(note);
    text = written;

    const total = countSteps(), calls = total - steps;
    steps = total;
    if (calls > 0 && calls <= names.length) {
      const actions = names.slice(-calls).map((name) => ({ action: action(name) }));
      for (const call of actions.slice(0, -1)) progress(call);
      update = { ...actions.at(-1), ...update };
    } else if (calls) update = { ...update, steps: total };
    if (update) progress(update);
  }

  function refresh(message, names) {
    message.entries = merge(message);
    show(message, names);
  }

  function add(message, part, slot) {
    const { live, others } = message;
    const rank = slot === undefined ? undefined : slot - [...others].filter((other) => other < slot).length;
    const block = { kind: kindOf(part), id: idOf(part), name: part.name, text: "", place: slot, rank, arrived: clock++ };
    const at = slot === undefined ? -1 : live.findIndex((other) => other.place > slot);
    live.splice(at < 0 ? live.length : at, 0, block);
    return block;
  }

  // The block that starts here. A message that started over may know it already.
  function open(message, part, slot) {
    const known = slot === undefined ? message.live[message.next] : message.live.find(({ place }) => place === slot);
    const block = known?.kind === kindOf(part) ? known : add(message, part, slot);
    block.read = 0;
    message.next = message.live.indexOf(block) + 1;
    message.current = block;
    return block;
  }

  // Text for this block. When a message starts over, it repeats what is known.
  function write(message, block, more) {
    const known = block.text.length > block.read ? block.text.slice(block.read) : "";
    block.read += more.length;
    if (known.startsWith(more)) return;
    if (known && !more.startsWith(known)) block.text = block.text.slice(0, block.read - more.length);
    else more = more.slice(known.length);
    const at = block.text.length;
    block.text += more;
    // The whole message already told this.
    if (at && !known && block.told?.text.startsWith(more, at)) return;
    if (at && !known && !block.told && message === writer && message.entries.at(-1) === block) {
      text += more;
      progress({ delta: more });
    } else refresh(message);
  }

  // Adds what a whole report tells. Reports come in order, one block or several at
  // a time, and can say again what is known.
  function tell(message, content) {
    const { told } = message, parts = content.filter((part) => kindOf(part) !== "other");
    const same = (item, part) => item.kind === kindOf(part) && (item.kind === "text" ? item.text === part.text :
      item.id && idOf(part) ? item.id === idOf(part) : item.name === part.name);
    const again = content.length > 1 && parts.length > 0 && told.length > 0 && same(told[0], parts[0]);
    let at = again ? 0 : told.length;
    // What this report could be saying again. A lone block only repeats the last one.
    const earlier = new Set(content.length > 1 ? told : told.slice(-1));
    for (const [i, part] of content.entries()) {
      const kind = kindOf(part), place = again ? i : message.reported++;
      if (kind === "other") continue;
      const known = told.findIndex((item, i) => i >= at && same(item, part));
      if (known >= 0) {
        told[known].id ??= idOf(part);
        earlier.delete(told[known]);
        at = known + 1;
        continue;
      }
      if (idOf(part) && told.some(({ id }) => id === idOf(part))) continue;
      // The same text again is new only if the stream has another one like it.
      if (kind === "text" && [...earlier].some((item) => same(item, part)) &&
        !merge(message).some((entry) => entry.kind === "text" && message.live.includes(entry) && entry.text && part.text.startsWith(entry.text))) continue;
      told.splice(at++, 0, { kind, id: idOf(part), name: part.name, text: kind === "text" ? part.text : "", place, arrived: clock++ });
    }
  }

  return {
    stream({ type, index, message, content_block: part, delta }) {
      const slot = Number.isSafeInteger(index) && index >= 0 ? index : undefined;
      if (type === "message_start") {
        const id = typeof message?.id === "string" ? message.id : undefined;
        stream = named.get(id) ?? begin(id);
        restart(stream);
        show(stream);
      }
      if (type === "content_block_start" && typeof part?.type === "string") {
        // A position that starts again belongs to a message whose own start is missing.
        if (!stream || stream.started.has(slot)) stream = begin();
        if (slot !== undefined) stream.started.add(slot);
        if (kindOf(part) === "other") {
          if (slot !== undefined) stream.others.add(slot);
          stream.current = undefined;
          return;
        }
        const block = open(stream, part, slot);
        block.id ??= idOf(part);
        block.begun = true;
        refresh(stream, isToolUse(part) ? [part.name] : []);
        if (kindOf(part) === "text" && typeof part.text === "string") write(stream, block, part.text);
      }
      if (type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string") {
        stream ??= begin();
        let block = slot === undefined ? stream.current : stream.live.findLast(({ place }) => place === slot);
        // Older recordings don't announce a text. One that can't go on like this is the next.
        const over = slot === undefined && block?.told && !block.begun && !block.told.text.startsWith(delta.text, block.text.length);
        if (block?.kind !== "text" || over) block = open(stream, { type: "text" }, slot);
        write(stream, block, delta.text);
      }
    },

    // Text without a message id can't be matched to its stream, and the CLI's own
    // errors are not the agent's words. Their tool calls still count.
    whole({ id, model, content }) {
      if (!Array.isArray(content)) return;
      content = content.filter((part) => typeof part?.type === "string" &&
        (part.type !== "text" || (typeof part.text === "string" && model !== "<synthetic>" && typeof id === "string")));
      if (!content.length) return;
      const calls = content.filter(isToolUse), names = calls.map(({ name }) => name);
      if (typeof id !== "string") {
        for (const part of calls) unnamed.push({ id: idOf(part), name: part.name });
        const last = turn.at(-1) ?? begin();
        if (countSteps() > steps) last.closed = last.entries.at(-1);
        show(last, names);
        return;
      }
      let message = named.get(id);
      // Text streamed without a message id belongs to the next one reported whole.
      if (!message && stream?.live.length && stream.id === undefined && !stream.hidden) {
        message = stream;
        message.id = id;
        named.set(id, message);
      }
      message ??= begin(id);
      tell(message, content);
      refresh(message, names);
    },
  };
}
