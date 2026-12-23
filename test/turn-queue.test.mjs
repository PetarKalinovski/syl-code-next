import assert from "node:assert/strict";
import test from "node:test";
import { rememberWork, workLog } from "../prototype/work-log.mjs";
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
  assert.deepEqual(work.snapshot(), { ended: { status: "Declined", error: "Edits declined." } });
  const retry = work.begin(result.draft);
  assert.equal(work.label, "Working");
  assert.equal(work.error, "");
  work.finish(retry, success, "");
  assert.equal(work.label, "Finished");
});

test("what the agent wrote until it was stopped stays readable, and its message isn't returned as well", () => {
  const work = new TurnQueue();
  const turn = work.begin("Read the notes");
  assert.equal(work.written(), "");
  work.progress({ delta: "I’ll look first." });
  work.progress({ reset: true });
  work.progress({ delta: " \n" });
  assert.equal(work.written(), "I’ll look first.");
  work.progress({ delta: "The first note" });
  assert.equal(work.written(), "I’ll look first.\n\n \nThe first note");
  work.enqueue("Then sum them up");
  work.pause();
  assert.equal(work.stop(turn), true);
  assert.deepEqual(work.finish(turn, { ...stopped, kept: true }, "Typed meanwhile"), { draft: "Typed meanwhile" });
  assert.equal(work.label, "Stopped");
  assert.ok(work.paused);
  assert.deepEqual(work.snapshot(), { ended: { status: "Stopped", error: "Stopped." }, queue: ["Then sum them up"] });

  // Nothing comes back to an empty message field either. Without the agent's hands on it, it does.
  for (const [kept, draft] of [[true, ""], [false, "Try this"]]) {
    const failed = new TurnQueue();
    assert.deepEqual(failed.finish(failed.begin("Try this"), { error: "Offline", kept }, ""), { draft });
    assert.equal(failed.label, "Failed");
  }

});

test("a message that waits goes out when the user stops the reply, and by itself in no other case", () => {
  const start = () => {
    const work = new TurnQueue();
    const turn = work.begin("A long answer");
    work.enqueue("Only the summary");
    work.enqueue("Then the title");
    return [work, turn];
  };
  const [work, turn] = start();
  assert.equal(work.steers, false);
  assert.ok(work.stop(turn));
  assert.ok(work.steers);
  assert.deepEqual(work.finish(turn, { ...stopped, kept: true }, "Typing"), { draft: "Typing", advance: true, scope: "verified" });
  assert.deepEqual([work.snapshot().queue, work.paused], [["Only the summary", "Then the title"], false]);
  // Stopped again, the one after it is next.
  const next = work.begin(work.items.shift().text);
  work.stop(next);
  assert.equal(work.finish(next, { ...stopped, kept: true }, "").advance, true);
  assert.deepEqual(work.snapshot().queue, ["Then the title"]);

  // Paused, being edited, ended by something else or failed: it waits.
  for (const [act, response] of [
    [(work, turn) => { work.pause(); work.stop(turn); }, { ...stopped, kept: true }],
    [(work, turn) => { work.stop(turn); work.editing = true; }, { ...stopped, kept: true }],
    [() => {}, { ...stopped, kept: true }],
    [(work, turn) => work.stop(turn), { error: "Offline", kept: true }],
  ]) {
    const [work, turn] = start();
    act(work, turn);
    assert.equal(work.finish(turn, response, "").advance, undefined);
    assert.deepEqual([work.snapshot().queue, work.paused], [["Only the summary", "Then the title"], true]);
  }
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

test("a replacement goes out once the original turn has ended, before the queue, which goes on as it was", () => {
  for (const paused of [false, true]) {
    const work = new TurnQueue();
    const first = work.begin("Original");
    work.enqueue("Later");
    if (paused) work.pause();
    assert.equal(work.stop(first, { text: " " }), false);
    assert.ok(work.stop(first, { text: "Replace" }));
    assert.equal(work.label, "Stopping");
    assert.equal(work.stop(first, { text: "Duplicate" }), false);
    assert.equal(work.enqueue("Too late"), false);
    assert.deepEqual(work.snapshot(), { inFlight: "Original", queue: ["Replace", "Later"] });
    assert.deepEqual(work.finish(first, { ...stopped, kept: true }, "draft"), { draft: "draft", advance: true, scope: "verified" });
    assert.equal(work.finish(first, stopped, ""), undefined);
    assert.deepEqual(work.snapshot().queue, ["Replace", "Later"]);
    const replacement = work.begin(work.items.shift().text);
    assert.deepEqual(work.snapshot(), { inFlight: "Replace", queue: ["Later"] });
    assert.deepEqual(work.finish(replacement, success, "draft"), paused ? { draft: "draft" } : { draft: "draft", advance: true, scope: "verified" });
    assert.deepEqual(work.snapshot().queue, ["Later"]);
    assert.equal(work.paused, paused);
  }
});

test("a replacement also follows an answer that came first, and waits after a failure", () => {
  const work = new TurnQueue();
  const first = work.begin("Original");
  work.stop(first, { text: "New direction" });
  assert.deepEqual(work.finish(first, success, ""), { draft: "", advance: true, scope: "verified" });
  assert.deepEqual([work.snapshot(), work.label], [{ queue: ["New direction"] }, "Finished"]);
  work.items.shift();
  const second = work.begin("Original again");
  work.stop(second, { text: "Replacement" });
  assert.deepEqual(work.finish(second, { error: "Offline" }, "typing"), { draft: "typing" });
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

test("reloading keeps why a reply ended without an answer until the next one", () => {
  const work = new TurnQueue();
  const draft = work.finish(work.begin("Try this"), { error: "The agent failed." }, "").draft;
  assert.deepEqual(work.snapshot(), { ended: { status: "Failed", error: "The agent failed." } });
  const copy = new TurnQueue();
  assert.equal(copy.restore({ ...work.snapshot(), draft }), "Try this");
  assert.deepEqual([copy.label, copy.error, copy.paused], ["Failed", "The agent failed.", false]);
  assert.deepEqual(copy.snapshot(), work.snapshot());
  copy.begin("Try this");
  assert.deepEqual(copy.snapshot(), { inFlight: "Try this" });
  copy.finish(copy.active, { error: " " }, "");
  assert.deepEqual(copy.snapshot(), {}, "A blank reason isn't saved");
  // Text typed meanwhile sends the failed one to the front of the queue.
  const typing = new TurnQueue();
  typing.finish(typing.begin("Try this"), {}, "Something else");
  const queued = new TurnQueue();
  assert.equal(queued.restore({ ...typing.snapshot(), draft: "Something else" }), "Something else");
  assert.deepEqual([queued.label, queued.error, queued.paused], ["Failed", typing.error, true]);
  queued.remove(0);
  assert.deepEqual(queued.snapshot(), {});
});

test("changing the failed message answers its reason, and changing another one doesn't", () => {
  const failed = () => {
    const work = new TurnQueue();
    const turn = work.begin("Try this");
    work.enqueue("Then this");
    work.finish(turn, { error: "Offline" }, "");
    assert.deepEqual([work.label, work.items.length], ["Failed", 2]);
    const reopened = new TurnQueue();
    reopened.restore({ ...work.snapshot(), draft: "" });
    return [work, reopened];
  };
  for (const work of failed()) {
    work.changed(1);
    assert.equal(work.label, "Failed");
    work.changed(0);
    assert.deepEqual([work.label, work.error, work.paused], ["Paused", "", true]);
    assert.deepEqual(work.snapshot(), { queue: ["Try this", "Then this"] });
  }
  // The sender keeps a failed linked message, so none of the waiting ones is it.
  const linked = new TurnQueue();
  const turn = linked.begin("From a phone", true);
  linked.enqueue("Mine");
  linked.finish(turn, { error: "Offline" }, "");
  const reopened = new TurnQueue();
  reopened.restore({ ...linked.snapshot(), draft: "" });
  for (const work of [linked, reopened]) {
    work.changed(0);
    assert.deepEqual([work.label, work.error], ["Failed", "Offline"]);
    work.finish(work.begin("Mine"), { error: "Again" }, "");
    assert.equal(work.linked, false);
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
  assert.deepEqual(single.snapshot(), { ended: { status: "Stopped", error: single.error } }, "Also after a second reload");
  work.enqueue("Queued");
  work.stop(first, { text: "Requested replacement" });
  const copy = new TurnQueue();
  assert.equal(copy.restore({ ...work.snapshot(), draft: "Typing" }), "Typing");
  assert.equal(copy.active, null);
  assert.equal(copy.paused, true);
  assert.deepEqual(copy.snapshot(), { ended: { status: "Stopped", error: copy.error }, queue: ["Never completed", "Requested replacement", "Queued"] });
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

test("a whole Claude message settles which texts its stream has begun or missed", () => {
  const stream = (event) => ({ type: "stream_event", event });
  const begin = (id = "a") => stream({ type: "message_start", message: { id } });
  const block = (index, part) => stream({ type: "content_block_start", index, content_block: typeof part === "string" ? { type: "text", text: part } : part });
  const part = (index, text) => stream({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
  const whole = (id, ...content) => ({ type: "assistant", message: { id, content: content.map((item) => typeof item === "string" ? { type: "text", text: item } : item) } });
  const end = { type: "result", subtype: "success", is_error: false, result: "Done." };
  const read = { type: "tool_use", id: "t1", name: "Read" }, bare = { type: "tool_use", name: "Read" };
  const check = (events, notes, steps) => {
    const result = replay("Claude Code", [...events, end]);
    assert.deepEqual([result.notes, result.steps], [notes, steps], JSON.stringify(events));
  };
  // The stream missed the first text. The second begins like both of them.
  const texts = ["Checking files.", "Checking tests."];
  check([begin(), block(1, ""), part(1, "Checking"), whole("a", ...texts, "Next.", read), part(1, " tests."), block(2, "Next."), block(3, read)],
    [...texts, "Next."], 1);
  for (const call of [read, bare])
    check([begin(), block(1, ""), part(1, "Checking"), whole("a", ...texts, read), part(1, " tests."), block(2, call)], texts, 1);
  check([begin(), block(1, ""), part(1, "Checking"), ...[...texts, read].map((item) => whole("a", item)), part(1, " tests."), block(2, bare)], texts, 1);

  // The answer stays out of the notes, whichever report of it comes first.
  const said = whole("b", "Done."), live = [begin("b"), block(0, ""), part(0, "Do"), part(0, "ne.")], stop = stream({ type: "message_stop" });
  const earlier = [begin(), block(0, "Looking first."), block(1, read), whole("a", "Looking first.", read)];
  for (let at = 0; at <= live.length; at++)
    for (const last of [[], [stop]]) {
      const answer = [...live.slice(0, at), said, ...live.slice(at), ...last];
      check(answer, [], 0);
      check([...earlier, ...answer], ["Looking first."], 1);
      const reply = {}, work = new TurnQueue();
      const { startedAt } = work.begin("Fix the schedule");
      const output = agentOutput({ provider: "Claude Code", onProgress: (update) => work.progress(update) });
      output.write(Buffer.from([...earlier, ...answer, end].map((event) => JSON.stringify(event) + "\n").join("")));
      rememberWork(reply, work.record(output.finish().answer, startedAt + 11_000));
      assert.match(workLog(reply), /Worked for 11s · 1 step<\/summary>.*Looking first\./);
      assert.doesNotMatch(workLog(reply), /Done/);
    }
  // A message that started over goes on where it was, until another one follows.
  check([...live, ...live], [], 0);
  check([said, ...live, begin("c")], ["Done."], 0);
});

test("unusual Claude events never lose, repeat or reorder what the agent wrote", () => {
  const stream = (event) => ({ type: "stream_event", event });
  const begin = (id = "a") => stream({ type: "message_start", ...(id && { message: { id } }) });
  const block = (index, part) => stream({ type: "content_block_start", ...(index !== null && { index }), content_block: typeof part === "string" ? { type: "text", text: part } : part });
  const part = (text, index) => stream({ type: "content_block_delta", ...(index !== undefined && { index }), delta: { type: "text_delta", text } });
  const whole = (id, ...content) => ({ type: "assistant", message: { ...(id && { id }), content: content.map((item) => typeof item === "string" ? { type: "text", text: item } : item) } });
  const read = { type: "tool_use", id: "t1", name: "Read" }, thinking = { type: "thinking", thinking: "" };
  const check = (events, notes, steps = 1, result = "Done.") => {
    const got = replay("Claude Code", [...events, { type: "result", subtype: "success", is_error: false, result }]);
    assert.deepEqual([got.notes, got.steps], [notes, steps], JSON.stringify(events).slice(0, 2000));
  };
  // Without numbers, the whole message still tells where a missed text belongs.
  check([begin(), block(null, "Second one."), block(null, read), whole("a", "First.", "Second one.", read)], ["First.", "Second one."]);
  check([begin(), block(null, "One."), block(null, thinking), part("Two."), block(null, read)], ["One.", "Two."]);
  // Numbered blocks keep their order, whenever they come, and any other number is ignored.
  check([begin(), block(1, "Second."), block(0, "First."), block(2, read)], ["First.", "Second."]);
  check([begin(), block(-1, "First."), block(-1, "Second."), block("2", read)], ["First.", "Second."]);
  // A stream without its message's id can repeat what was just reported whole.
  check([whole("a", "Looking first."), begin(null), block(0, "Looking first."), block(1, read), whole("a", read)], ["Looking first."]);
  check([whole("a", "Looking first.", read), begin(null), block(0, "Looking first."), block(1, read), begin("b"), block(0, "Done.")], ["Looking first."]);
  check([whole("a", "Looking first."), begin(null), block(0, "Looking again."), block(1, read)], ["Looking first.", "Looking again."]);
  // A call reported without its message completes the text before it, once.
  check([begin(), block(0, "Done."), whole(null, read)], ["Done."]);
  check([begin(), block(0, "Done."), whole(null, read), whole(null, read)], ["Done."]);
  check([begin(), block(0, read), whole("a", read), whole(null, read), whole("a", read)], []);
  check([begin(), block(0, read), whole(null, read), block(1, "Done.")], []);
  // A message that starts over can say something else.
  check([begin(), block(0, "Checking"), begin(), block(0, ""), part("Check", 0), part("ed.", 0), block(1, read)], ["Checked."]);
  check([begin(), block(0, "Looking"), begin(), block(0, ""), part("Look", 0), part("ing first.", 0), block(1, read)], ["Looking first."]);
  for (const index of [undefined, 0]) {
    check([begin(), part("Look", index), begin(), part("Look", index), part("ing first.", index), block(1, read)], ["Looking first."]);
    check([whole("a", "Looking first."), begin(), part("Something", index), begin(), part("Looking", index), begin("b"), block(0, read)], ["Looking first."]);
  }
  // The same text twice in one message is two notes, in one report or several, streamed or not.
  const again = ["Checking.", read, "Checking.", { ...read, id: "t2" }], live = again.flatMap((item, i) => typeof item === "string" ? [block(i, ""), part("Check", i), part("ing.", i)] : [block(i, item)]);
  const cut = live.filter((_, i) => i !== 6);
  for (const reports of [[whole("a", ...again)], [whole("a", ...again), whole("a", ...again)], again.map((item) => whole("a", item)), [whole("a", "Checking."), whole("a", ...again)]])
    for (const events of [reports, [...reports, begin(), ...live], [...reports, begin(), ...cut], [begin(), ...live, ...reports], [begin(), ...cut, ...reports], [begin(), ...live.slice(0, 5), ...reports, ...live.slice(5)]])
      check(events, ["Checking.", "Checking."], 2);
  check([whole("a", "Checking."), whole("a", "Checking."), whole("a", read)], ["Checking."]);
  // Blank texts and content that isn't a list of blocks say nothing.
  check([begin(), block(0, "\n\n"), block(1, "Looking first."), block(2, " "), block(3, read), whole("a", "\n\n", "Looking first.", " ", read)], ["Looking first."]);
  for (const content of [undefined, "Text", {}, [], [null, 1, {}, { type: 1 }, { type: "text" }, { type: "text", text: 1 }]])
    check([begin(), block(0, "Looking first."), { type: "assistant", message: { id: "a", content } }, stream({ type: "content_block_start", index: 1 }),
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta" } }), block(1, read)], ["Looking first."]);
  // A very long message, with its first text missed.
  const many = Array.from({ length: 600 }, (_, i) => "Note " + i + ".");
  check([begin(), ...many.slice(1).map((text, i) => block(i + 1, text)), block(600, read), whole("a", ...many, read)], many);
  check([begin(), ...many.slice(1).map((text) => block(null, text)), block(null, read), whole("a", ...many, read)], many);
});

test("either report of a Claude turn can be late, first, cut or missing a part without changing the notes and steps", () => {
  // The same turns every run. Many texts begin alike, so only a careful match gets them right.
  let seed = 7;
  const random = (count) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % count;
  };
  const stream = (event) => ({ type: "stream_event", event });
  const texts = ["Checking", "Checking files.", "Checking tests.", "Checking the build again.", "Next.", "Done.", "Done. All good."];
  for (let turn = 0; turn < 3000; turn++) {
    const events = [], notes = [], late = [], messages = 1 + random(3), numbered = random(4) > 0;
    let steps = 0, answer;
    for (let m = 0; m < messages; m++) {
      let said;
      const last = m === messages - 1, content = [], live = [], ids = random(4), blocks = 1 + random(last ? 2 : 5);
      for (let i = 0; i < blocks; i++) {
        const at = numbered && { index: i }, start = (part) => stream({ type: "content_block_start", ...at, content_block: part });
        const kind = last ? (i === blocks - 1 ? 0 : 5) : random(6), pieces = [];
        if (kind < 3) {
          // A message can repeat itself, though not twice in a row.
          let text = texts[random(texts.length)];
          while (text === said) text = texts[random(texts.length)];
          said = text;
          if (last) answer = text;
          else notes.push(text);
          content.push({ type: "text", text });
          const parts = text.match(/.{1,6}/g);
          // The stream can lose its end or, where numbers still tell which text it is, a piece inside.
          if (random(4) === 0) parts.splice(numbered && !last && random(2) ? 1 : Math.max(1, parts.length - 1), 1);
          pieces.push(start({ type: "text", text: "" }), ...parts.map((text) => stream({ type: "content_block_delta", ...at, delta: { type: "text_delta", text } })));
        } else if (kind < 5) {
          said = undefined;
          const call = { type: "tool_use", id: "t" + steps++, name: ["Read", "Bash"][random(2)] }, unnamed = { type: call.type, name: call.name };
          content.push(ids === 1 ? unnamed : call);
          pieces.push(start(ids === 0 ? unnamed : call));
        } else {
          content.push({ type: "thinking", thinking: "" });
          pieces.push(start({ type: "thinking", thinking: "" }));
        }
        if (!numbered || last || ids < 2 || random(4)) live.push(...pieces);
      }
      const whole = (...content) => ({ type: "assistant", message: { id: "m" + m, content } });
      const reports = random(2) ? [whole(...content)] : content.map((part) => whole(part));
      // The same lone call twice, without an id, can't be told from two calls.
      if (random(4) === 0 && (ids !== 1 || content.length > 1)) reports.push(whole(...content));
      live.unshift(stream({ type: "message_start", message: { id: "m" + m } }));
      if (random(2)) live.push(stream({ type: "message_stop" }));
      const when = random(live.length + 3);
      if (when > live.length) {
        events.push(...live);
        late.push(...reports);
      } else events.push(...live.slice(0, when), ...reports, ...live.slice(when));
      if (random(2)) events.push(...late.splice(0));
    }
    events.push(...late, { type: "result", subtype: "success", is_error: false, result: answer });
    const result = replay("Claude Code", events);
    assert.deepEqual([result.notes, result.steps], [notes, steps], JSON.stringify(events));
  }
});

const quoted = (title, through = 2) =>
  ({ to: { provider: "Codex", account: "" }, chats: [{ key: crypto.randomUUID(), title, through, room: 40 }] });
const reference = ({ chats: [{ key, title }] }) => ({ key, title });

test("each message keeps the chats it quotes while it runs, waits and moves on", () => {
  const work = new TurnQueue();
  const first = quoted("First"), second = quoted("Second");
  const turn = work.begin("One", false, first);
  work.enqueue("Two", second);
  work.enqueue("Three");
  assert.deepEqual(work.snapshot(), { inFlight: { text: "One", quoted: first }, queue: [{ text: "Two", quoted: second }, "Three"] });
  assert.equal(work.finish(turn, success, "").advance, true);
  const item = work.items.shift();
  const next = work.begin(item.text, false, item.quoted);
  assert.deepEqual(work.snapshot(), { inFlight: { text: "Two", quoted: second }, queue: ["Three"] });
  work.finish(next, success, "");
  assert.deepEqual(work.references, []);
});

test("a failed message returns to the composer with its chats, or keeps them at the front of the queue", () => {
  const sent = quoted("Notes");
  const work = new TurnQueue();
  assert.deepEqual(work.finish(work.begin("Ask", false, sent), { error: "Offline" }, ""), { draft: "Ask" });
  assert.deepEqual(work.references, [reference(sent)]);
  assert.deepEqual(work.snapshot(), { ended: { status: "Failed", error: "Offline" }, references: [reference(sent)] });
  const reopened = new TurnQueue();
  assert.equal(reopened.restore({ ...work.snapshot(), draft: "Ask" }), "Ask");
  assert.deepEqual([reopened.label, reopened.error, reopened.references], ["Failed", "Offline", [reference(sent)]]);

  // A chat picked for the next message must not join the failed one.
  for (const draft of ["", "Next thought"]) {
    const busy = new TurnQueue();
    const turn = busy.begin("Ask", false, sent);
    const next = [reference(quoted("Another"))];
    busy.references = draft ? [] : next;
    assert.deepEqual(busy.finish(turn, { error: "Offline" }, draft), { draft });
    assert.deepEqual(busy.items, [{ text: "Ask", quoted: sent }]);
    assert.deepEqual(busy.references, draft ? [] : next);
    assert.equal(busy.paused, true);
  }
});

test("a replacement takes its own chats and leaves those of the stopped message with it", () => {
  const original = quoted("Original"), better = quoted("Better");
  const start = () => {
    const work = new TurnQueue();
    const turn = work.begin("Ask", false, original);
    work.enqueue("Later");
    assert.ok(work.stop(turn, { text: "Ask better", quoted: better }));
    assert.deepEqual(work.snapshot().queue, [{ text: "Ask better", quoted: better }, "Later"]);
    return [work, turn];
  };
  const [work, turn] = start();
  assert.equal(work.finish(turn, stopped, "").advance, true);
  assert.deepEqual(work.items[0], { text: "Ask better", quoted: better });
  const [late, finished] = start();
  assert.equal(late.finish(finished, success, "").advance, true);
  assert.deepEqual(late.items, [{ text: "Ask better", quoted: better }, { text: "Later" }]);
});

test("a reload brings back quoted chats and never sends them", () => {
  const sent = quoted("Notes"), waiting = quoted("Waiting");
  const work = new TurnQueue();
  assert.equal(work.restore({ inFlight: { text: "Ask", quoted: sent }, draft: "" }), "Ask");
  assert.deepEqual([work.references, work.items, work.active], [[reference(sent)], [], null]);

  const full = new TurnQueue();
  const picked = [reference(quoted("Picked"))];
  const row = { inFlight: { text: "Ask", quoted: sent }, queue: [{ text: "Then", quoted: waiting }, "Last"], references: picked };
  assert.equal(full.restore({ ...row, draft: "" }), "");
  assert.deepEqual(full.references, picked);
  assert.deepEqual(full.snapshot().queue, [{ text: "Ask", quoted: sent }, { text: "Then", quoted: waiting }, "Last"]);
  assert.equal(full.paused, true);
});
