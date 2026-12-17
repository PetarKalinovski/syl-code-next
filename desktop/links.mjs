import { escape, icon } from "../prototype/icons.mjs";
import { folderLabel } from "../src/projects.mjs";
import { sharedChat } from "../src/shared-chat.mjs";

const errors = {
  invalid: "Paste the full private link copied from Syl Code Next.",
  ended: "This link expired or was already used. Copy another link on the host.",
  offline: "Check Tailscale and keep Syl open on the host. You may need a new link.",
  limit: "Disconnect one of your linked chats before opening another.",
};

function confirmLinked(host) {
  let active;
  host.onApproval((request) => {
    if (request.canceled) {
      if (active?.id === request.id) active.dialog.close();
      return;
    }
    const dialog = document.createElement("dialog");
    active = { id: request.id, dialog };
    dialog.id = "linked-approval";
    dialog.setAttribute("aria-labelledby", "linked-request-title");
    dialog.innerHTML = `
      <small>Request from a linked device</small>
      <h2 id="linked-request-title"></h2><strong></strong><p class="review-location"></p>
      <p class="check-login"></p>
      <pre tabindex="0" aria-label="Full message"></pre>
      <p class="permissions"></p>
      <footer><button data-end>Stop sharing</button><button data-decline autofocus>Decline</button>
        <button data-allow>Allow once</button></footer>`;
    const get = (selector) => dialog.querySelector(selector);
    get("h2").textContent = request.editable ? "Allow this edit?" : "Allow a read-only reply?";
    get("strong").textContent = request.title;
    get(".review-location").textContent = [
      request.provider, request.account || "Current CLI sign-in", request.cwd || "No project",
    ].join(" · ");
    if (request.confirmLogin) get(".check-login").textContent =
      "Syl can’t verify the current sign-in. Check the account on this computer before allowing this request.";
    get("pre").textContent = request.text;
    get(".permissions").textContent = !request.editable ? "The agent will have read-only access." :
      request.provider === "Codex" ? "Codex can change files and run commands in its workspace sandbox."
        : "Claude Code can read and edit project files.";
    get("[data-end]").onclick = () => host.stop();
    get("[data-decline]").onclick = () => dialog.close();
    get("[data-allow]").onclick = () => dialog.close("allow");
    dialog.onclose = () => {
      if (active?.dialog === dialog) active = null;
      dialog.remove();
      host.decide(request.id, dialog.returnValue === "allow");
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function chatLinks({ app, sidebar, shareable, enter, leave, back }) {
  const connections = new Map();
  const host = window.sylHost;
  confirmLinked(host);
  const links = window.sylLinks;
  let sharing;
  let current;
  let refresh;

  host.onState((state) => {
    sharing = state;
    app.classList.toggle("sharing", Boolean(state));
    refresh?.();
    sidebar();
  });

  function hide() {
    current?.panel.remove();
    current = null;
  }

  function select(id) {
    const target = connections.get(id);
    if (!target) return;
    leave();
    current = target;
    enter();
    // A compact drawer leaves hidden panels inert until they rejoin the app.
    target.panel.inert = false;
    app.append(target.panel);
    if (!target.panel.childElementCount) {
      sharedChat(target.panel, {
        label: target.label, view: target.view,
        read: (after) => links.read(id, after),
        reply: (message) => links.reply(id, message),
        leave: () => links.leave(id),
      }, {
        desktop: true,
        changed(badge, online) {
          target.badge = badge;
          target.online = online;
          sidebar();
        },
        disconnect() {
          connections.delete(id);
          if (current === target) back();
          else sidebar();
        },
      });
    }
    const scroll = target.panel.querySelector(".link-scroll");
    scroll.scrollTop = scroll.scrollHeight;
    sidebar();
  }

  function manage() {
    const chat = shareable();
    const dialog = document.createElement("dialog");
    dialog.id = "chat-links";
    dialog.setAttribute("aria-label", "Link a chat");
    dialog.innerHTML = `
      <div class="heading">Link a chat<button class="square" data-close aria-label="Close links">${icon("close")}</button></div>
      <section>
        <h2>Share from this computer</h2>
        <div class="link-source">${icon("chat", 17)}<strong class="clip"></strong><small></small></div>
        <small class="link-access clip"></small>
        <p class="link-hint"></p>
        <div class="link-actions">
          <button data-invite>${icon("copy", 16)}<span>Copy private link</span></button>
          <button data-stop hidden>Stop sharing</button>
        </div>
        <p role="status" class="link-result"></p>
      </section>
      <section>
        <h2>Open a link</h2>
        <p>Continue a chat from another computer on your tailnet.</p>
        <div class="link-input">
          <input type="password" autocomplete="off" spellcheck="false" placeholder="Paste a private link" aria-label="Private link">
          <button data-join disabled>Open</button>
        </div>
        <p role="alert"></p>
      </section>`;
    document.body.append(dialog);
    const get = (s) => dialog.querySelector(s);
    const copy = get("[data-invite]");
    const stop = get("[data-stop]");
    const result = get(".link-result");
    const input = get("input");
    const open = get("[data-join]");
    let inviting = false;
    let starting = false;
    let connecting = false;

    function update() {
      const source = sharing ?? chat;
      get(".link-source").hidden = !source;
      get(".link-source strong").textContent = source?.title ?? "";
      get(".link-source small").textContent = !sharing ? "" : sharing.starting ? "Starting…" :
        sharing.devices + (sharing.devices === 1 ? " device" : " devices");
      const editable = sharing?.editable ?? (chat?.project && chat.mode === "Ask to edit");
      get(".link-access").textContent = source ? (folderLabel(source.project) ?? "No project") +
        (editable ? " · Approve edits here" : " · Read only") : "";
      get(".link-hint").textContent = source
        ? "Use only your own devices on Tailscale. They can read recent messages and ask the agent to read files. Sharing ends when you quit Syl or after 8 hours."
        : "Open a saved chat on this computer to share it with another device.";
      copy.hidden = !source;
      copy.disabled = inviting || connecting || Boolean(sharing?.starting);
      get("[data-invite] span").textContent = inviting ? "Preparing…" : sharing ? "Copy another link" : "Copy private link";
      stop.hidden = !sharing;
      input.disabled = connecting;
      open.disabled = inviting || connecting || !input.value.trim();
      open.textContent = connecting ? "Opening…" : "Open";
    }
    refresh = () => {
      if (!sharing && !inviting) result.textContent = "Sharing stopped.";
      update();
    };
    copy.onclick = async () => {
      const source = sharing ?? chat;
      if (!source || copy.disabled) return;
      starting = !sharing;
      inviting = true;
      result.textContent = "";
      update();
      const response = await host.invite(source.id).catch(() => ({ error: "Couldn’t start sharing." }));
      inviting = starting = false;
      result.textContent = response.error ??
        "Copied. Open on one device within 10 minutes. This replaces any unused link.";
      update();
    };
    stop.onclick = () => host.stop();
    input.oninput = update;
    input.onkeydown = (event) => {
      if (event.key === "Enter" && !event.isComposing && !event.repeat) open.click();
    };
    open.onclick = async () => {
      if (open.disabled) return;
      connecting = true;
      get("[role=alert]").textContent = "";
      const link = input.value.trim();
      input.value = "";
      update();
      const response = await links.join(link).catch(() => ({ error: "offline" }));
      if (!dialog.open) {
        if (response.id) links.leave(response.id);
        return;
      }
      if (response.error) {
        get("[role=alert]").textContent = errors[response.error] ?? errors.offline;
        connecting = false;
        update();
        input.focus();
        return;
      }
      connections.set(response.id, { ...response, panel: document.createElement("main") });
      dialog.close();
      select(response.id);
    };
    get("[data-close]").onclick = () => dialog.close();
    dialog.onclose = () => {
      if (starting) host.stop();
      input.value = "";
      refresh = null;
      dialog.remove();
    };
    update();
    dialog.showModal();
    if (!chat && !sharing) input.focus();
  }

  function list(filter, closed) {
    let html = "";
    if (!filter && !closed && (!current || sharing)) {
      html += `<button class="connect link-action" data-remote="links" aria-haspopup="dialog">
        ${icon("link", 17)}${sharing ? "Manage sharing" : "Link a chat"}
        <small>${sharing ? sharing.devices + " linked" : "Share or join"}</small></button>`;
    }
    for (const { id, label, view, badge } of connections.values()) {
      if (filter ? ![label, view.title, view.project].some((v) => v.toLowerCase().includes(filter)) : closed) continue;
      html += `<div class="row remote-row linked-row">
        <button data-remote="linked" data-entry="${id}" aria-current="${current?.id === id}">
          <span><span class="clip">${escape(view.title)}</span>
          <small class="clip">${escape(label)} · ${escape(view.project)}</small></span>
          ${badge ? `<em>${badge}</em>` : ""}
        </button>
      </div>`;
    }
    if (!filter && !closed && connections.size) html += '<div class="connect-label">Syl Connect</div>';
    return html;
  }
  return {
    list, hide, manage, select,
    get count() { return connections.size; },
    get online() { return [...connections.values()].filter((entry) => entry.online).length; },
    get sharing() { return Boolean(sharing); },
    get active() { return Boolean(current); },
  };
}
