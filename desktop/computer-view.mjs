import { icon } from "../prototype/icons.mjs";

const watching = "Take over to use the mouse, keyboard or clipboard. This pauses Syl’s desktop controls.";
const controlling = "Click a field on Pi before pasting. To copy here, copy text on Pi first.";
const clipboardHint = (text) => text ? "Pi text ready. Choose Copy from Pi to replace this computer’s clipboard." : controlling;
const offline = "The Pi screen disconnected. Reconnect to view it again.";

export function openComputer(api = window.sylComputer) {
  if (!api || document.querySelector("#computer")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "computer";
  dialog.setAttribute("aria-labelledby", "computer-title");
  dialog.innerHTML = `
    <div class="computer-bar">
      ${icon("desktop", 20)}<h2 id="computer-title">Pi screen</h2>
      <span data-mode></span>
      <button data-pi="take" hidden>Take over</button>
      <button class="square" data-pi="close" aria-label="Close Pi screen" title="Close (Esc)">${icon("close", 19)}</button>
    </div>
    <div class="computer-stage">
      <div data-viewer></div>
      <div data-signin>
        ${icon("pi", 31)}
        <p role="status"></p>
        <form hidden>
          <label>Screen password<input type="password" required maxlength="256" autocomplete="off"></label>
          <button>View screen</button>
        </form>
        <button data-pi="retry" hidden>${icon("refresh", 16)}Reconnect</button>
      </div>
    </div>
    <div class="computer-tools" hidden>
      <button data-pi="size" title="Show at original size">${icon("expand", 16)}<span>Actual size</span></button>
      <button data-pi="paste" disabled>${icon("save", 16)}Paste on Pi</button>
      <button data-pi="copy" disabled>${icon("copy", 16)}Copy from Pi</button>
    </div>
    <p data-hint role="status"></p>`;
  const find = (s) => dialog.querySelector(s);
  const button = (name) => find('[data-pi="' + name + '"]');
  const take = button("take"), stage = find("[data-viewer]"), hint = find("[data-hint]");
  const signin = find("[data-signin]"), form = find("form"), password = find("input");
  const listeners = new AbortController();
  let session;

  function status(message, state) {
    signin.hidden = state === "live";
    find("[data-mode]").textContent = state === "live" ? "View only" : "";
    find("[role=status]").textContent = message;
    form.hidden = state !== "password";
    button("retry").hidden = state !== "offline";
    find(".computer-tools").hidden = take.hidden = state !== "live";
    hint.textContent = state === "live" ? watching : "";
    if (state === "password") password.focus();
  }

  function controls(s, message) {
    const held = s.control?.active;
    take.textContent = s.control ? "Give back" : "Take over";
    find("[data-mode]").textContent = held ? "In control" : s.control ? "Requesting…" : "View only";
    dialog.classList.toggle("controlling", !!held);
    button("paste").disabled = !held || s.control.busy;
    button("copy").disabled = !held || s.control.busy || !s.control.remote;
    hint.textContent = message;
  }

  function viewOnly(s, message) {
    const control = s.control;
    if (!control) return;
    s.viewer.control(false);
    control.remote = "";
    s.control = null;
    controls(s, message || watching);
    return control;
  }

  function release(s) {
    const control = viewOnly(s);
    if (!control) return;
    void api.release(s.id, control.key).then((result) => {
      if (session === s && !s.control && result?.error) hint.textContent = result.error;
    });
  }

  function finish(s, message) {
    if (session !== s) return;
    release(s);
    session = null;
    password.value = "";
    s.viewer?.disconnect();
    stage.replaceChildren();
    if (message) status(message, "offline");
  }

  function close() {
    if (session) finish(session);
    listeners.abort();
    unsubscribe();
    dialog.close();
    dialog.remove();
  }

  const unsubscribe = api.onEvent(({ id, open, bytes, error, released, message }) => {
    const s = session;
    if (!s || s.id !== id) return;
    try {
      if (error) return finish(s, error);
      if (released && released === s.control?.key) return viewOnly(s, message);
      if (open) {
        s.channel.readyState = "open";
        s.channel.onopen();
      } else if (bytes) s.channel.onmessage({ data: bytes });
    } catch {
      finish(s, offline);
    }
  });

  async function start() {
    const s = session = { id: crypto.randomUUID() };
    status("Connecting to the Pi screen…");
    try {
      const { PiViewer } = await import("./computer-screen.mjs");
      if (session !== s) return;
      const channel = s.channel = {
        readyState: "connecting", protocol: "", binaryType: "arraybuffer",
        onopen: null, onmessage: null, onerror: null, onclose: null,
        send(data) {
          if (session !== s) return;
          // The noVNC send queue reuses its backing buffer after send().
          void api.send(s.id, s.control?.key, data.slice()).catch(() => finish(s, offline));
        },
        close() {
          this.readyState = "closed";
          void api.close(s.id);
          queueMicrotask(() => this.onclose({ code: 1000 }));
        },
      };
      const viewer = s.viewer = new PiViewer(stage, channel, { shared: true });
      viewer.viewOnly = true;
      viewer.focusOnClick = false;
      viewer.scaleViewport = true;
      viewer.background = "#111116";
      stage.querySelector("canvas").setAttribute("aria-label", "Pi desktop");
      viewer.addEventListener("credentialsrequired", () => {
        if (session === s) status("Sign in to view the Pi. The password won’t be saved.", "password");
      });
      viewer.addEventListener("connect", () => {
        if (session !== s) return;
        viewer.control(false);
        s.live = true;
        status("", "live");
        controls(s, watching);
        button("size").title = button("size").querySelector("span").textContent = "Actual size";
        take.focus();
      });
      viewer.addEventListener("disconnect", () => finish(s, offline));
      viewer.addEventListener("clipboard", ({ detail }) => {
        if (session !== s || !s.control?.active) return;
        s.control.remote = detail.text;
        if (!s.control.busy) controls(s, clipboardHint(detail.text));
      });
      const result = await api.open(s.id);
      if (result?.error) finish(s, result.error);
    } catch {
      finish(s, offline);
    }
  }

  async function control(s) {
    if (s.control) return release(s);
    const hold = s.control = { key: crypto.randomUUID() };
    controls(s, "Waiting for the Pi to pause Syl’s desktop controls…");
    const result = await api.take(s.id, hold.key);
    if (session !== s || hold !== s.control) return;
    if (result?.error) return viewOnly(s, result.error);
    hold.active = true;
    s.viewer.control(true);
    controls(s, controlling);
  }

  async function transfer(s, action) {
    const hold = s.control;
    if (!hold?.active || hold.busy) return;
    const { target, remote } = hold;
    hold.busy = true;
    controls(s, action === "paste" ? "Reading this computer’s clipboard…" : "Copying from Pi…");
    const result = action === "paste"
      ? await api.paste(s.id, hold.key)
      : await api.copy(s.id, hold.key, remote);
    if (session !== s || hold !== s.control) return;
    hold.busy = false;
    if (result?.error) return controls(s, result.error);
    if (action === "copy" && hold.remote !== remote) return controls(s, clipboardHint(hold.remote));
    if (action === "paste" && hold.target !== target)
      return controls(s, "The destination changed. Nothing was sent. Click the field and paste again.");
    hold.remote = "";
    controls(s, action === "paste" ? s.viewer.paste(result.text, target) : "Copied text from Pi to this computer.");
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    if (!session || !password.value || form.hidden) return;
    session.viewer.sendCredentials({ password: password.value });
    password.value = "";
    status("Checking the screen password…");
  };
  stage.addEventListener("pointerdown", (event) => {
    if (event.isTrusted && event.target.matches("canvas") && session?.control?.active)
      session.control.target = (session.control.target || 0) + 1;
  }, true);
  dialog.onclick = async (event) => {
    if (!event.isTrusted) return;
    const action = event.target.closest("button")?.dataset.pi;
    if (action === "close") return close();
    if (action === "retry" && !session) return start();
    const s = session;
    if (!s?.live) return;
    try {
      if (action === "take") await control(s);
      if ((action === "copy" || action === "paste") && event.detail < 2) await transfer(s, action);
      if (action === "size") {
        s.viewer.scaleViewport = !s.viewer.scaleViewport;
        const label = s.viewer.scaleViewport ? "Actual size" : "Fit to window";
        button("size").title = label;
        button("size").querySelector("span").textContent = label;
      }
    } catch {
      finish(s, offline);
    }
  };
  dialog.addEventListener("keydown", (event) => {
    if (event.repeat && event.key === "Enter" && event.target.matches("button")) event.preventDefault();
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }, true);
  dialog.oncancel = (event) => { event.preventDefault(); close(); };
  dialog.onclose = () => { if (dialog.isConnected) close(); };
  window.addEventListener("pagehide", close, { signal: listeners.signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && session?.control) release(session);
  }, { signal: listeners.signal });
  document.body.append(dialog);
  dialog.showModal();
  void start();
}
