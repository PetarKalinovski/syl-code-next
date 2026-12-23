import { unsentReferences } from "./chat-references.mjs";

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

// A message has text, and the chats it quotes if any. It is saved as text alone
// when it quotes nothing.
const message = ({ text, quoted }) => quoted ? { text, quoted } : { text };
const saved = ({ text, quoted }) => quoted ? { text, quoted } : text;
const opened = (value) => typeof value === "string" ? { text: value } : value;

// Each queue belongs to a conversation, independent of the visible composer.
// Only text and the chats it quotes are recoverable across reload. Sending
// always needs a new user action.
export class TurnQueue {
  active = null;
  // Chats the composer's text will quote.
  references = [];
  // An editor keeps a reference to its item while a failed turn can move to the front.
  items = [];
  paused = false;
  editing = false;
  status = "";
  error = "";
  // The failed message came over a link, so none of the queued ones is it.
  linked = false;

  restore({ inFlight, ended, queue, draft, references = [] }) {
    this.items = queue?.map(opened) ?? [];
    this.references = references;
    this.linked = (inFlight ?? ended)?.source === "link";
    if (inFlight) {
      this.status = "Stopped";
      if (this.linked) {
        this.error = "A linked reply was interrupted. Check for any edits before trying again.";
      } else {
        this.error = "The previous reply was interrupted. Check for any edits before retrying.";
        const unsent = opened(inFlight);
        if (this.composing(draft) || this.items.length) this.items.unshift(unsent);
        else {
          draft = unsent.text;
          this.references = unsentReferences(unsent.quoted);
        }
      }
    } else if (ended) {
      this.status = ended.status;
      this.error = ended.error;
    }
    this.paused = this.items.length > 0;
    return draft;
  }

  snapshot() {
    const queue = this.items.map(saved);
    if (this.active?.replacement) queue.unshift(saved(this.active.replacement));
    const { status, error, linked } = this;
    return {
      ...(this.active ? { inFlight: this.active.fromLink ? { source: "link" } : saved(this.active) }
        : endings.has(status) && error.trim() && { ended: { status, error, ...(linked && { source: "link" }) } }),
      ...(queue.length && { queue }),
      ...(this.references.length && { references: this.references }),
    };
  }

  composing(draft) {
    return Boolean(draft || this.references.length);
  }

  get label() {
    if (this.active?.stopping) return "Stopping";
    if (this.active?.action === "Waiting for approval") return "Approval";
    if (this.active) return "Working";
    if (endings.has(this.status)) return this.status;
    return this.paused ? "Paused" : this.status;
  }

  begin(text, fromLink = false, quoted) {
    if (this.active || !text.trim()) return;
    this.error = "";
    this.status = "";
    this.linked = false;
    this.active = { turnId: crypto.randomUUID(), text, quoted, fromLink, action: "Starting", partial: "",
      notes: [], steps: 0, startedAt: Date.now() };
    return this.active;
  }

  // What the agent wrote before it was stopped or failed.
  written() {
    const { notes, partial } = this.active;
    return [...notes, partial].filter((text) => text.trim()).join("\n\n");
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

  enqueue(text, quoted) {
    if (!this.active || this.active.stopping || !text.trim()) return false;
    this.items.push(message({ text, quoted }));
    return true;
  }

  // A failed message waits first. Changing it answers why it failed.
  changed(index) {
    if (index !== 0 || this.active || this.linked || !this.error) return;
    this.status = "";
    this.error = "";
  }

  remove(index) {
    this.items.splice(index, 1);
    this.changed(index);
    if (!this.items.length) this.paused = false;
  }

  pause() {
    this.paused = this.items.length > 0;
  }

  // The replacement goes out as soon as the reply has ended, before anything queued.
  stop(turn, replacement) {
    if (this.active !== turn || !turn || turn.stopping) return false;
    if (replacement && !replacement.text.trim()) return false;
    turn.stopping = true;
    turn.replacement = replacement && message(replacement);
    return true;
  }

  // Whether a message goes out once the running reply is stopped.
  get steers() {
    return Boolean(this.active?.stopping && (this.active.replacement || (this.items.length && !this.paused && !this.editing)));
  }

  // kept: the message stays in the chat with what the agent wrote so far.
  // Only the original run can confirm that it was stopped. An IPC
  // acknowledgement alone must never send text.
  finish(turn, response, draft) {
    if (!turn || this.active !== turn) return;
    const { answer, stopped, declined, error, scope } = response;
    // The next message follows an answer, or a reply the user stopped. Anything else needs a look first.
    const advance = Boolean(answer ? scope && (turn.replacement || (this.items.length && !this.paused && !this.editing)) :
      stopped && this.steers);
    this.active = null;
    if (!advance) this.pause();
    // An unsent message goes back to an empty composer with the chats it
    // quotes, or else to the front of the queue.
    const restore = (unsent) => {
      const free = !this.composing(draft) && !this.items.length;
      if (free) {
        draft = unsent.text;
        this.references = unsentReferences(unsent.quoted);
      } else this.items.unshift(message(unsent));
      return free;
    };
    if (turn.replacement) {
      if (advance) this.items.unshift(turn.replacement);
      else restore(turn.replacement);
    }
    if (advance) {
      this.status = answer ? "Finished" : "";
      return { draft, advance, scope };
    }
    if (!answer) {
      this.status = stopped ? "Stopped" : declined ? "Declined" : "Failed";
      this.error = error || "No complete answer. Check the project before retrying.";
      this.linked = turn.fromLink;
      // The sender keeps a failed linked message. A local retry would duplicate it.
      if (turn.fromLink || response.kept) return { draft };
      if (!restore(turn)) {
        this.pause();
        this.error += " Check the first queued message before resuming.";
      }
    } else this.status = "Finished";
    return { draft };
  }
}
