// Without an answer. Its reason stays with the chat until the next message or edit.
export const endings = new Set(["Failed", "Stopped", "Declined"]);
const waiting = new Set(["Starting", "Working", "Waiting for approval"]);

export function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
  return minutes ? minutes + "m " + (seconds % 60) + "s" : seconds + "s";
}

export const stepCount = (steps) => steps ? steps + (steps === 1 ? " step" : " steps") : "";

// Each queue belongs to a conversation, independent of the visible composer.
// Only text is recoverable across reload. Sending always needs a new user action.
export class TurnQueue {
  active = null;
  // An editor keeps a reference to its item while a failed turn can move to the front.
  items = [];
  paused = false;
  editing = false;
  status = "";
  error = "";

  restore({ inFlight, ended, queue, draft }) {
    this.items = queue?.map((text) => ({ text })) ?? [];
    if (inFlight) {
      this.status = "Stopped";
      if (inFlight.source === "link") {
        this.error = "A linked reply was interrupted. Check for any edits before trying again.";
      } else {
        this.error = "The previous reply was interrupted. Check for any edits before retrying.";
        if (draft || this.items.length) this.items.unshift({ text: inFlight });
        else draft = inFlight;
      }
    } else if (ended) {
      this.status = ended.status;
      this.error = ended.error;
    }
    this.paused = this.items.length > 0;
    return draft;
  }

  snapshot() {
    const queue = this.items.map((item) => item.text);
    if (this.active?.replacement) queue.unshift(this.active.replacement);
    const { status, error } = this;
    return {
      ...(this.active ? { inFlight: this.active.fromLink ? { source: "link" } : this.active.text }
        : endings.has(status) && error.trim() && { ended: { status, error } }),
      ...(queue.length && { queue }),
    };
  }

  get label() {
    if (this.active?.stopping) return "Stopping";
    if (this.active?.action === "Waiting for approval") return "Approval";
    if (this.active) return "Working";
    if (endings.has(this.status)) return this.status;
    return this.paused ? "Paused" : this.status;
  }

  begin(text, fromLink = false) {
    if (this.active || !text.trim()) return;
    this.error = "";
    this.status = "";
    this.active = { turnId: crypto.randomUUID(), text, fromLink, action: "Starting", partial: "",
      notes: [], steps: 0, startedAt: Date.now() };
    return this.active;
  }

  // An agent often writes a few short messages before its answer. Keep them
  // readable while it works. Only the final answer joins the saved history.
  // A correction replaces some of them, and the text being written.
  progress({ action, steps, delta, reset, from, count, notes, text }) {
    const turn = this.active;
    if (action) {
      turn.action = action;
      if (!waiting.has(action)) turn.steps++;
    }
    if (steps !== undefined) turn.steps = steps;
    if (reset) {
      if (turn.partial.trim()) turn.notes.push(turn.partial);
      turn.partial = "";
    }
    if (notes) {
      turn.notes.splice(from, count, ...notes);
      turn.partial = text;
      turn.revised = Math.min(turn.revised ?? from, from);
    }
    if (delta) {
      turn.action = "Writing";
      turn.partial += delta;
    }
  }

  // Completed messages came before the answer, whatever they say. The one still
  // open is the answer, whole or cut short, unless the answer was never streamed.
  record(answer, now = Date.now()) {
    const { notes, partial, steps, startedAt } = this.active;
    const answered = answer.trim().startsWith(partial.trim());
    return { notes: answered ? [...notes] : [...notes, partial], steps, time: now - startedAt };
  }

  enqueue(text) {
    if (!this.active || this.active.stopping || !text.trim()) return false;
    this.items.push({ text });
    return true;
  }

  remove(index) {
    this.items.splice(index, 1);
    if (index === 0 && !this.active && this.error) {
      this.status = "";
      this.error = "";
    }
    if (!this.items.length) this.paused = false;
  }

  pause() {
    this.paused = this.items.length > 0;
  }

  stop(turn, replacement) {
    if (this.active !== turn || !turn || turn.stopping) return false;
    if (replacement !== undefined && !replacement.trim()) return false;
    turn.stopping = true;
    turn.replacement = replacement;
    this.pause();
    return true;
  }

  // A stop request can race a successful reply. Only the original run can
  // confirm cancellation. An IPC acknowledgement alone must never send text.
  finish(turn, response, draft) {
    if (!turn || this.active !== turn) return;
    this.active = null;
    const { answer, stopped, declined, error, scope } = response;
    if (turn.stopping || this.editing || !scope || !answer) this.pause();
    if (turn.replacement && stopped && !answer && scope) {
      this.items.unshift({ text: turn.replacement });
      return { draft, advance: true, scope };
    }
    if (turn.replacement) {
      if (draft || this.items.length) this.items.unshift({ text: turn.replacement });
      else draft = turn.replacement;
      this.pause();
    }
    if (!answer) {
      this.status = stopped ? "Stopped" : declined ? "Declined" : "Failed";
      this.error = error || "No complete answer. Check the project before retrying.";
      // The sender keeps a failed linked message. A local retry would duplicate it.
      if (turn.fromLink) return { draft };
      if (!draft && !this.items.length) draft = turn.text;
      else {
        this.items.unshift({ text: turn.text });
        this.pause();
        this.error += " Check the first queued message before resuming.";
      }
    } else {
      this.status = "Finished";
      if (turn.replacement) this.error = "The reply finished first. Your replacement hasn’t been sent.";
      if (this.items.length && !this.paused) return { draft, advance: true, scope };
    }
    return { draft };
  }
}
