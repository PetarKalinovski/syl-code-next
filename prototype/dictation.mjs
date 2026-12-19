// Keep transcription out of the saved draft until the user accepts it.
// No recording API, remote recognizer, automatic language download or auto-send.
export function dictation() {
  let close;
  function start(input, current) {
    close?.();
    const original = input.value;
    const position = input.selectionEnd;
    const panel = document.createElement("section");
    panel.id = "dictation";
    panel.className = "column";
    panel.setAttribute("aria-label", "Dictation");
    panel.innerHTML = `<strong>Dictate a draft</strong>
      <p role="status"></p>
      <textarea rows="2" spellcheck="false" autocomplete="off" aria-label="Review dictation"
        placeholder="Review your words here…"></textarea>
      <footer><button data-listen>Start listening</button>
        <button data-cancel>Cancel</button><button data-insert disabled>Add to draft</button></footer>`;
    document.querySelector("#compose").before(panel);
    const status = panel.querySelector("[role=status]");
    const listen = panel.querySelector("[data-listen]");
    const add = panel.querySelector("[data-insert]");
    const review = panel.querySelector("textarea");
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    const fallback = "On-device speech is unavailable. Use keyboard dictation in the review field.";
    const events = new AbortController();
    let active;
    const valid = () => !events.signal.aborted && current() && input.isConnected &&
      input.value === original && !document.hidden;

    function release() {
      const run = active;
      if (!run) return;
      active = undefined;
      clearTimeout(run.timeout);
      window.sylAgents.dictation(run.id, false).catch(() => {});
      try { run.engine?.abort(); } catch { /* Already stopped. */ }
    }

    function cancel() {
      events.abort();
      release();
      panel.remove();
      close = undefined;
    }
    close = cancel;
    const on = (target, name, handle) => target.addEventListener(name, handle,
      { capture: true, signal: events.signal });
    on(input, "input", cancel);
    on(window, "pagehide", cancel);
    on(window, "blur", (event) => { if (event.target === window && active) cancel(); });
    on(document, "visibilitychange", () => { if (document.hidden) cancel(); });
    on(document, "click", (event) => { if (!panel.contains(event.target)) cancel(); });
    on(window, "keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      input.focus();
    });

    function ready(message) {
      release();
      status.textContent = message;
      review.readOnly = false;
      add.disabled = !review.value.trim();
      listen.disabled = false;
      listen.hidden = !Recognition?.available || Boolean(review.value);
      listen.textContent = "Start listening";
    }

    async function begin() {
      if (!valid()) return cancel();
      const run = { id: crypto.randomUUID() };
      active = run;
      const live = () => active === run && valid();
      listen.disabled = review.readOnly = true;
      status.textContent = "Checking on-device speech…";
      run.timeout = setTimeout(() => {
        if (live()) ready("Dictation timed out. Try again.");
      }, 60_000);
      try {
        if (!await window.sylAgents.dictation(run.id, true)) {
          if (live()) ready("Microphone access denied. Try again or use keyboard dictation.");
          return;
        }
        if (!live()) return;
        const lang = navigator.language || "en-US";
        const available = await Recognition.available({ langs: [lang], processLocally: true });
        if (!live()) return;
        if (available !== "available") return ready(fallback);
        const engine = run.engine = new Recognition();
        if (!("processLocally" in engine)) return ready(fallback);
        engine.processLocally = true;
        if (engine.processLocally !== true) return ready(fallback);
        engine.lang = lang;
        engine.continuous = false;
        engine.interimResults = false;
        engine.onstart = () => {
          if (!live()) return;
          status.textContent = "Listening on this device…";
          listen.textContent = "Stop";
          listen.disabled = false;
        };
        engine.onresult = (event) => {
          if (!live()) return;
          const words = Array.from(event.results).filter((result) => result.isFinal)
            .map((result) => result[0]?.transcript?.trim()).filter(Boolean);
          if (words.length) review.value = words.join(" ");
        };
        engine.onerror = (event) => {
          if (!live()) return;
          ready(["not-allowed", "service-not-allowed"].includes(event.error)
            ? "Microphone access denied. Try again or use keyboard dictation."
            : "Couldn’t transcribe on this device. Try again or use keyboard dictation.");
        };
        engine.onend = () => {
          if (!live()) return;
          ready(review.value ? "Check the text before adding it to your draft." : "No speech detected. Try again.");
        };
        engine.start();
      } catch {
        if (live()) ready(fallback);
      }
    }

    listen.onclick = () => {
      if (!active) return begin();
      listen.disabled = true;
      status.textContent = "Finishing dictation…";
      try { active.engine.stop(); } catch { ready("Couldn’t finish dictation. Try again."); }
    };
    review.oninput = () => {
      add.disabled = Boolean(active) || !review.value.trim();
      listen.hidden = !Recognition?.available || Boolean(review.value);
    };
    panel.querySelector("[data-cancel]").onclick = () => { cancel(); input.focus(); };
    add.onclick = () => {
      if (!valid()) return cancel();
      if (active || !review.value.trim()) return;
      const before = original.slice(0, position);
      const after = original.slice(position);
      const text = (/\S$/.test(before) ? " " : "") + review.value.trim() + (/^\S/.test(after) ? " " : "");
      cancel();
      input.setRangeText(text, position, position, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    };
    ready(Recognition?.available ? "The microphone starts only when you choose Start listening. Speech stays on this device." : fallback);
    (listen.hidden ? review : listen).focus();
  }
  return { start, cancel: () => close?.() };
}
