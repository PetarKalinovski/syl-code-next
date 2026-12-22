import assert from "node:assert/strict";
import test from "node:test";
import { agentOutput } from "../src/agent-output.mjs";
import { duration, TurnQueue } from "../src/turn-queue.mjs";

const success = { answer: "Done", scope: "verified" };
const stopped = { error: "Stopped.", stopped: true, scope: "verified" };

test("follow-ups run in order once, keeping the pending draft and scope separate", () => {
  const work = new TurnQueue();
  const first = work.begin("Starting prompt");
  assert.equal(work.begin("Accidental second send"), undefined);
  assert.equal(work.enqueue("  "), false);
  work.enqueue("One");
  work.enqueue("Remove this");
  work.enqueue("Two");
  work.remove(1);
  assert.deepEqual(work.snapshot(), { inFlight: "Starting prompt", queue: ["One", "Two"] });
  const result = work.finish(first, success, "Keep typing…");
  assert.deepEqual(result, { advance: true, draft: "Keep typing…", scope: "verified" });
  assert.deepEqual(work.snapshot().queue, ["One", "Two"]);
  const second = work.begin(work.items.shift().text);
  assert.deepEqual(work.snapshot(), { inFlight: "One", queue: ["Two"] });
  assert.notEqual(second.turnId, first.turnId);
  assert.equal(work.finish(first, success, ""), undefined);
  assert.equal(work.stop(first), false);
  assert.equal(work.finish(second, success, "").advance, true);
  assert.deepEqual(work.snapshot().queue, ["Two"]);
  assert.deepEqual(work.finish(work.begin(work.items.shift().text), success, "new draft"), { draft: "new draft" });
  assert.equal(work.label, "Finished");
  assert.deepEqual(work.snapshot(), {});
});

test("declining an edit restores the draft and clears the decline on retry", () => {
  const work = new TurnQueue();
  const turn = work.begin("Edit the notes");
  const result = work.finish(turn, { declined: true, error: "Edits declined." }, "");
  assert.deepEqual(result, { draft: "Edit the notes" });
  assert.equal(work.label, "Declined");
  assert.equal(work.paused, false);
  assert.deepEqual(work.snapshot(), {});
  const retry = work.begin(result.draft);
  assert.equal(work.label, "Working");
  assert.equal(work.error, "");
  work.finish(retry, success, "");
  assert.equal(work.label, "Finished");
});

test("failed, declined and stopped messages stay separate from a new draft and cannot advance the queue", () => {
  for (const [response, label] of [
    [stopped, "Stopped"],
    [{ error: "Edits declined.", declined: true }, "Declined"],
    [{ error: "Edits declined." }, "Failed"],
    [{ error: "Connection failed" }, "Failed"],
  ]) {
    for (const draft of ["", "Next thought"]) {
      const work = new TurnQueue();
      const first = work.begin("First");
      work.enqueue("After");
      assert.deepEqual(work.finish(first, response, draft), { draft });
      assert.deepEqual(work.snapshot().queue, ["First", "After"]);
      assert.match(work.error, /first queued message/);
      assert.equal(work.paused, true);
      assert.equal(work.label, label);
      work.remove(0);
      assert.equal(work.label, "Paused");
      work.remove(0);
      assert.equal(work.paused, false);
      assert.deepEqual(work.finish(work.begin("Try again"), response, ""), { draft: "Try again" });
    }
  }
});

test("a replacement requires cancellation from the original turn and leaves follow-ups paused", () => {
  const work = new TurnQueue();
  const first = work.begin("Original");
  work.enqueue("Later");
  assert.ok(work.stop(first, "Replace"));
  assert.equal(work.label, "Stopping");
  assert.equal(work.stop(first, "Duplicate"), false);
  assert.equal(work.enqueue("Too late"), false);
  assert.deepEqual(work.snapshot(), { inFlight: "Original", queue: ["Replace", "Later"] });
  assert.deepEqual(work.finish(first, stopped, "draft"), { draft: "draft", advance: true, scope: "verified" });
  assert.equal(work.finish(first, stopped, ""), undefined);
  assert.deepEqual(work.snapshot().queue, ["Replace", "Later"]);
  const replacement = work.begin(work.items.shift().text);
  assert.deepEqual(work.snapshot(), { inFlight: "Replace", queue: ["Later"] });
  assert.deepEqual(work.finish(replacement, success, "draft"), { draft: "draft" });
  assert.deepEqual(work.snapshot().queue, ["Later"]);
  assert.equal(work.paused, true);
});

test("an answer winning the stop race keeps the replacement unsent", () => {
  const work = new TurnQueue();
  const first = work.begin("Original");
  work.stop(first, "New direction");
  assert.deepEqual(work.finish(first, success, ""), { draft: "New direction" });
  assert.match(work.error, /finished first/);
  const second = work.begin("Original again");
  work.stop(second, "Replacement");
  assert.deepEqual(work.finish(second, { ...stopped, scope: undefined }, "typing"), { draft: "typing" });
  assert.deepEqual(work.snapshot().queue, ["Original again", "Replacement"]);
  assert.ok(work.paused);
});

test("pause and an unfinished edit prevent dispatch when the current reply completes", () => {
  for (const edit of [true, false]) {
    const work = new TurnQueue();
    const first = work.begin("One");
    work.enqueue("Two");
    if (edit) work.editing = true;
    else work.pause();
    assert.deepEqual(work.finish(first, success, ""), { draft: "" });
    assert.equal(work.label, "Paused");
    assert.deepEqual(work.snapshot().queue, ["Two"]);
  }
});

test("reloading keeps each unsent text once, with no active send, approval or account scope", () => {
  const work = new TurnQueue();
  const first = work.begin("Never completed");
  assert.equal(work.label, "Working");
  first.action = "Waiting for approval";
  assert.equal(work.label, "Approval");
  first.partial = "Private progress";
  const single = new TurnQueue();
  assert.equal(single.restore({ ...work.snapshot(), draft: "" }), "Never completed");
  assert.equal(single.active, null);
  assert.deepEqual(single.snapshot(), {});
  work.enqueue("Queued");
  work.stop(first, "Requested replacement");
  const copy = new TurnQueue();
  assert.equal(copy.restore({ ...work.snapshot(), draft: "Typing" }), "Typing");
  assert.equal(copy.active, null);
  assert.equal(copy.paused, true);
  assert.deepEqual(copy.snapshot(), { queue: ["Never completed", "Requested replacement", "Queued"] });
  assert.equal(JSON.stringify(copy.snapshot()).includes("Private progress"), false);
});


test("an open edit follows its own message when failure prepends an identical prompt", () => {
  const work = new TurnQueue();
  const turn = work.begin("Check spacing");
  work.enqueue("Check spacing");
  work.enqueue("Check spacing");
  const item = work.items[1];
  work.editing = true;
  work.finish(turn, { error: "Declined" }, "pending draft");
  item.text = "Check the title";
  work.editing = false;
  assert.deepEqual(work.snapshot().queue, ["Check spacing", "Check spacing", "Check the title"]);
  assert.equal(work.paused, true);
});

test("earlier messages stay readable during a turn and never enter recovery data", () => {
  const work = new TurnQueue();
  const turn = work.begin("Fix the schedule");
  work.progress({ action: "Working" });
  work.progress({ reset: true, delta: "Reading " });
  work.progress({ delta: "first." });
  work.progress({ action: "Reading files" });
  work.progress({ action: "Reading files" });
  work.progress({ reset: true, delta: "The answer" });
  assert.equal(turn.partial, "The answer");
  // The last tool has finished once text arrives again.
  assert.deepEqual([turn.action, work.label], ["Writing", "Working"]);
  assert.deepEqual(work.record("The answer", turn.startedAt + 61_500), { notes: ["Reading first."], steps: 2, time: 61_500 });
  assert.equal(JSON.stringify(work.snapshot()).includes("Reading first"), false);
  assert.deepEqual([0, 59_999, 60_000, 3_720_000].map(duration), ["0s", "59s", "1m 0s", "1h 2m"]);
  work.finish(turn, {});
  assert.deepEqual(work.begin("Next").notes, []);
});

function replay(provider, events) {
  const work = new TurnQueue();
  work.begin("Fix the schedule");
  const output = agentOutput({ provider, onProgress: (update) => work.progress(update) });
  output.write(Buffer.from(events.map((event) => JSON.stringify(event) + "\n").join("")));
  const { answer } = output.finish();
  const { notes, steps } = work.record(answer);
  return { answer, notes, steps, recovery: JSON.stringify(work.snapshot()) };
}

test("a long Codex turn keeps every earlier message and leaves the answer out of them", () => {
  const message = (phase, text) => ({ type: "item.completed", item: { type: "agent_message", phase, text } });
  const notes = Array.from({ length: 120 }, (_, i) => "Note " + i);
  const result = replay("Codex", [...notes.map((text) => message("commentary", text)), message("final_answer", "Done."), { type: "turn.completed" }]);
  assert.deepEqual(result, { answer: "Done.", notes, steps: 0, recovery: '{"inFlight":"Fix the schedule"}' });
  // An earlier message can say the same as the answer.
  assert.deepEqual(replay("Codex", [message("commentary", "Done."), message("commentary", "Checking."), message("final_answer", "Done."),
    { type: "turn.completed" }]).notes, ["Done.", "Checking."]);
  // Older versions mark no phase. The last message is the answer.
  assert.deepEqual(replay("Codex", [message(null, "First."), message(null, "Last."), { type: "turn.completed" }]).notes, ["First."]);
});

test("a Claude turn keeps its last message when the answer arrives without being streamed", () => {
  const stream = (event) => ({ type: "stream_event", event });
  const say = (...parts) => [stream({ type: "message_start" }),
    ...parts.map((text) => stream({ type: "content_block_delta", delta: { type: "text_delta", text } }))];
  const end = (result) => ({ type: "result", subtype: "success", is_error: false, result });
  const notes = (...events) => replay("Claude Code", events.flat()).notes;
  assert.deepEqual(notes(say("Reading ", "first."), say("Checking now."), end("Done.")), ["Reading first.", "Checking now."]);
  assert.deepEqual(notes(say("Reading first."), say("Do", "ne."), end("Done.")), ["Reading first."]);
  // A tool call or a new block completes a message, even one that ends like the answer.
  const block = (type, value = {}) => stream({ type: "content_block_start", content_block: { type, ...value } });
  const tool = block("tool_use", { id: "1", name: "Read" });
  assert.deepEqual(notes(say("Review status: Done."), tool, end("Done.")), ["Review status: Done."]);
  assert.deepEqual(notes(say("Done."), tool, say("Checking."), tool, end("Done.")), ["Done.", "Checking."]);
  assert.deepEqual(notes(say("One more check: Done."), block("text", { text: "" }), say("Done.").slice(1), end("Done.")), ["One more check: Done."]);
  // So does the end of the message, even if the next one has no text of its own.
  const [next] = say();
  assert.deepEqual(notes(say("Done."), stream({ type: "message_stop" }), next, tool, end("Done.")), ["Done."]);
  assert.deepEqual(notes(say("Done."), next, block("thinking", { thinking: "" }), end("Done.")), ["Done."]);
  // A cut-off answer is still the answer.
  assert.deepEqual(notes(say("Reading first."), say("All do"), end("All done.")), ["Reading first."]);
});

test("every tool call is one step, whichever tool it is and whenever it is reported", () => {
  const item = (state, id, type, value) => ({ type: "item." + state, item: { id, type, ...value } });
  const both = (id, type, value) => [item("started", id, type, value), item("updated", id, type, value), item("completed", id, type, value)];
  const reply = [{ type: "item.completed", item: { id: "z", type: "agent_message", phase: "final_answer", text: "Done." } }, { type: "turn.completed" }];
  const steps = (...events) => replay("Codex", [...events.flat(), ...reply]).steps;
  assert.equal(steps(both("a", "command_execution"), both("b", "file_change"), both("c", "web_search")), 3);
  assert.equal(steps(both("a", "mcp_tool_call", { server: "notes", tool: "find" }), both("b", "mcp_tool_call", { server: "syl", tool: "start_task" }),
    both("c", "collab_tool_call", { tool: "spawn_agent" })), 3);
  assert.equal(steps(item("completed", "a", "file_change", { status: "completed", changes: [] })), 1);
  // Without an id, a finish belongs to a start that has none yet. Any other finish is a call of its own.
  const [start, , finish] = both(undefined, "file_change"), [other] = both(undefined, "command_execution");
  assert.equal(steps(finish), 1);
  assert.equal(steps(start, finish), 1);
  assert.equal(steps(start, finish, finish, start, start, finish, finish), 4);
  assert.equal(steps(start, other, finish, finish), 3);
  assert.equal(steps(start, item("completed", "a", "file_change")), 1);
  // Either report can lack the id, in either order and with other calls between.
  const [named, , ended] = both("a", "file_change"), [second, , done] = both("b", "file_change");
  assert.equal(steps(named, finish), 1);
  assert.equal(steps(named, second, finish, finish), 2);
  assert.equal(steps(named, second, finish, done), 2);
  assert.equal(steps(named, start, finish, ended), 2);
  assert.equal(steps(named, finish, ended), 1);
  assert.equal(steps(named, ended, finish), 2);
  assert.equal(steps(both("a", "reasoning"), both("b", "todo_list"), both("c", "error")), 0);

  const use = (type, name) => ({ type: "stream_event", event: { type: "content_block_start", content_block: { type, name } } });
  const end = { type: "result", subtype: "success", is_error: false, result: "Done." };
  assert.equal(replay("Claude Code", [use("tool_use", "Read"), use("tool_use", "mcp__notes__find"), use("server_tool_use", "web_search"),
    use("text"), use("thinking"), end]).steps, 3);
  const call = { type: "tool_use", id: "t1", name: "Read" };
  const live = { type: "stream_event", event: { type: "content_block_start", content_block: call } };
  const whole = (parent, ...content) => ({ type: "assistant", ...(parent && { parent_tool_use_id: parent }), message: { content } });
  const count = (...events) => replay("Claude Code", [...events, end]).steps;
  assert.equal(count(whole(null, call)), 1);
  assert.equal(count(live, whole(null, call)), 1);
  assert.equal(count(live, whole(null, call, { ...call, id: "t2" }), whole(null, { ...call, id: "t2" })), 2);
  assert.equal(count(use("tool_use", "Read"), whole(null, call)), 1);
  assert.equal(count(live, whole("t1", { ...call, id: "t3" })), 1);
});

test("a Claude message that was never streamed is kept once, and only from the agent itself", () => {
  const stream = (event) => ({ type: "stream_event", event });
  const whole = (id, text, value) => ({ type: "assistant", message: { id, content: [{ type: "text", text }] }, ...value });
  const live = (id, text) => [stream({ type: "message_start", message: { id } }),
    stream({ type: "content_block_delta", delta: { type: "text_delta", text } }), whole(id, text)];
  const end = { type: "result", subtype: "success", is_error: false, result: "Done." };
  const notes = (...events) => replay("Claude Code", [...events.flat(), end]).notes;
  assert.deepEqual(notes(whole("a", "Looking first."), whole("b", "Done.")), ["Looking first."]);
  assert.deepEqual(notes(live("a", "Looking first."), whole("b", "Checking."), live("c", "Done.")), ["Looking first.", "Checking."]);
  assert.deepEqual(notes(whole("a", "From a subagent.", { parent_tool_use_id: "t1" }), live("b", "Done.")), []);
  // The whole message fills in whatever the stream missed, without repeating the rest.
  const begin = stream({ type: "message_start", message: { id: "a" } });
  const block = (text) => stream({ type: "content_block_start", content_block: { type: "text", text } });
  const part = (text) => stream({ type: "content_block_delta", delta: { type: "text_delta", text } });
  const read = whole("b"), all = whole("a", "Looking first.");
  read.message.content = [{ type: "tool_use", id: "t1", name: "Read" }];
  for (const events of [[begin], [begin, part("Looking")], [begin, block(""), part("Looking first.")], [begin, block("Looking")], [begin, block("")], []])
    assert.deepEqual(notes(...events, all, read), ["Looking first."], JSON.stringify(events));
  assert.deepEqual(notes(begin, block(""), part("One."), whole("a", "One."), block(""), part("Tw"), whole("a", "Two."), read), ["One.", "Two."]);
  assert.deepEqual(notes(begin, all, all, read), ["Looking first."]);
  assert.deepEqual(notes(part("Looking"), all, read), ["Looking first."]);
  assert.deepEqual(notes(stream({ type: "message_start" }), part("Looking first."), all, read), ["Looking first."]);
  assert.deepEqual(notes(begin, part("Something"), all, read), ["Something", "Looking first."]);
  // A whole message can come after its tool call or during the next message.
  // It corrects the note already shown and leaves the open text alone.
  const tool = stream({ type: "content_block_start", content_block: { type: "tool_use", id: "t1", name: "Read" } });
  const next = stream({ type: "message_start", message: { id: "n" } });
  const both = whole("a", "Looking first.");
  both.message.content.push(read.message.content[0]);
  for (const start of [part("Looking"), part("Looking first."), []])
    for (const late of [[all], [both], [both, both], [all, both]]) {
      assert.deepEqual(notes(begin, start, tool, late), ["Looking first."]);
      assert.deepEqual(notes(begin, start, tool, next, part("Next"), late, part(" one."), whole("n", "Next one."), read),
        ["Looking first.", "Next one."]);
    }
  assert.deepEqual(notes(begin, part("One"), tool, next, part("Two"), tool, all, whole("n", "Two more.")), ["One", "Looking first.", "Two more."]);
  assert.deepEqual(notes(begin, block("One"), block("One"), tool, whole("a", "One."), whole("a", "One more.")), ["One.", "One more."]);
  assert.deepEqual(notes(begin, block("O"), block("One"), tool, whole("a", "One."), whole("a", "One more.")), ["One.", "One more."]);
  assert.deepEqual(notes(begin, part("Looking"), all, part(" first."), part("Then."), read), ["Looking first.", "Then."]);
  assert.deepEqual(notes(begin, tool, whole("a", "Done."), read), ["Done."]);
  assert.deepEqual(notes(whole(undefined, "Unidentified."), read), []);
  const error = whole("a", "API Error");
  error.message.model = "<synthetic>";
  assert.deepEqual(notes(error, live("b", "Done.")), []);
});

test("both reports of a Claude message make one note each, in order, whenever they arrive", () => {
  const stream = (event) => ({ type: "stream_event", event });
  const read = { type: "tool_use", id: "t1", name: "Read" };
  const begin = (id = "a") => stream({ type: "message_start", message: { id } });
  const whole = (...content) => ({ type: "assistant", message: { id: "a", content: content.map((part) => typeof part === "string" ? { type: "text", text: part } : part) } });
  const end = { type: "result", subtype: "success", is_error: false, result: "Done." };
  // The stream numbers its blocks. Older recordings may not.
  for (const numbered of [true, false]) {
    const at = (index) => numbered && { index };
    const block = (index, part) => stream({ type: "content_block_start", ...at(index), content_block: typeof part === "string" ? { type: "text", text: part } : part });
    const part = (index, text) => stream({ type: "content_block_delta", ...at(index), delta: { type: "text_delta", text } });
    const check = (events, notes, steps = 1) => {
      const result = replay("Claude Code", [...events, end]);
      assert.deepEqual(result, { answer: "Done.", notes, steps, recovery: '{"inFlight":"Fix the schedule"}' }, JSON.stringify(events));
    };
    // The whole message comes before the rest of its own stream.
    check([begin(), part(0, "Looking"), whole("Looking first.", read), part(0, " fir"), part(0, "st."), block(1, read)], ["Looking first."]);
    check([begin(), part(0, "Looking"), whole("Looking first."), block(1, read), whole(read)], ["Looking first."]);
    check([whole("Looking first.", read), begin(), block(0, ""), part(0, "Looking first."), block(1, read)], ["Looking first."]);
    // One text can be the start of another, or the same as what came next.
    const alike = [begin(), block(0, ""), part(0, "Look"), block(1, ""), part(1, "Looking"), block(2, read)];
    check([...alike, whole("Looking"), whole("Looking more")], ["Looking", "Looking more"]);
    check([...alike, whole("Looking", "Looking more", read)], ["Looking", "Looking more"]);
    check([...alike, whole("Look"), whole("Looking"), whole("Look", "Looking", read)], ["Look", "Looking"]);
    check([begin(), part(0, "One."), block(1, ""), part(1, "One."), block(2, read), whole("One."), whole("One."), whole(read)], ["One.", "One."]);
    // Thinking takes a position too, whether or not it is reported.
    for (const thinking of [[], [{ type: "thinking", thinking: "" }]])
      check([begin(), block(0, { type: "thinking", thinking: "" }), block(1, ""), part(1, "Look"), block(2, read), begin("b"), part(0, "Next."),
        whole(...thinking, "Looking first.", read)], ["Looking first.", "Next."]);
    // The whole message can come first, in one report or several, and leave out the thinking.
    const bare = { type: "tool_use", name: "Read" }, quiet = { type: "thinking", thinking: "" };
    const shown = (call) => [block(0, quiet), block(1, ""), part(1, "Look"), part(1, "ing first."), block(2, call), block(3, ""), part(3, "Then this.")];
    for (const content of [[quiet, "Looking first.", read, "Then this."], ["Looking first.", read, "Then this."]])
      for (const reports of [[whole(...content)], content.map((item) => whole(item))])
        for (let at = 0; at <= 8; at++)
          for (const call of [read, bare]) {
            const events = [begin(), ...shown(call)];
            check([...events.slice(0, at), ...reports, ...events.slice(at), block(4, { ...read, id: "t2" })], ["Looking first.", "Then this."], 2);
          }
    // One call is one step, whichever report comes first or lacks the id.
    for (const [live, told] of [[read, read], [read, bare], [bare, read], [bare, bare]])
      for (const events of [[begin(), block(0, live), whole(told)], [begin(), whole(told), block(0, live)], [whole(told), begin(), block(0, live)]]) {
        check(events, []);
        check([...events, block(1, { ...live, ...(live.id && { id: "t2" }) }), whole(told, { ...told, ...(told.id && { id: "t2" }) })], [], 2);
      }
  }
  // A position the stream skipped is filled where it belongs.
  const lost = [begin(), stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "Second" } }),
    stream({ type: "content_block_start", index: 2, content_block: read })];
  assert.deepEqual(replay("Claude Code", [...lost, whole("First."), whole("Second one."), whole(read), end]).notes, ["First.", "Second one."]);
});
