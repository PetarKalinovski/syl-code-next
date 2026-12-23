import { cameBack, includesChat, markUnread, pinnedFirst, topState } from "../src/sidebar.mjs";
import { displayName, entryId, isInFront, isVisibleChat, markers, menuButton, quietMode, topLine } from "../prototype/sidebar.mjs";
import { matchesChat, terms } from "../src/saved-search.mjs";
import { escape, icon } from "../prototype/icons.mjs";
import { accessFor } from "../src/agent-options.mjs";
import { folderLabel } from "../src/projects.mjs";
import { sharedChat } from "../src/shared-chat.mjs";
import { durations, maxLinkedDevices } from "../src/connection-options.mjs";
import { changeAccess, durationOptions, localTime } from "./connections.mjs";

const errors = {
  invalid: "Paste the full private link copied from Syl Code Next.",
  ended: "This link expired or was already used. Copy another link on the host.",
  offline: "Check Tailscale and keep Syl open on the host. You may need a new link.",
  limit: "Disconnect one of your linked chats before opening another.",
};

function confirmRevoke(host, { id, name }, pending = false) {
  return changeAccess({
    title: pending ? "Cancel the link for " + name + "?" : "Revoke access for " + name + "?",
    action: pending ? "Cancel link" : "Revoke",
    hint: pending ? "The copied link will stop working. Other devices stay linked." :
      "Pending requests from this device will stop. Work already running can finish here. A new link is needed to reconnect.",
    apply: () => host.revoke(id),
  });
}

function confirmLinked(host, button, notice) {
  let active;
  function clear() {
    active = null;
    button.hidden = true;
    notice();
  }
  host.onApproval((request) => {
    if (request.canceled) {
      if (active?.id === request.id) {
        active.dialog?.close();
        clear();
      }
      return;
    }
    active = { ...request };
    button.hidden = false;
    notice();
  });
  button.onclick = () => {
    const request = active;
    if (!request || request.dialog) return;
    const dialog = document.createElement("dialog");
    request.dialog = dialog;
    dialog.id = "linked-approval";
    dialog.setAttribute("aria-labelledby", "linked-request-title");
    dialog.innerHTML = `
      <div class="linked-sender"><small></small><button data-revoke>Revoke device</button></div>
      <h2 id="linked-request-title"></h2><strong></strong><p class="review-location"></p>
      <p class="check-login"></p>
      <pre tabindex="0" aria-label="Full message"></pre>
      <p class="permissions"></p>
      <footer><button data-end>Stop sharing</button><button data-decline autofocus>Decline</button>
        <button data-allow>Allow once</button></footer>`;
    const get = (selector) => dialog.querySelector(selector);
    get("small").textContent = "Request from " + request.device.name;
    let revoking;
    get("[data-revoke]").onclick = () => { revoking = confirmRevoke(host, request.device); };
    get("h2").textContent = "Allow this request?";
    get("strong").textContent = request.title;
    get(".review-location").textContent = [
      request.provider, request.account || "Current CLI sign-in", request.cwd || "No project",
    ].join(" · ");
    if (request.confirmLogin) get(".check-login").textContent =
      "Syl can’t verify the current sign-in. Check the account on this computer before allowing this request.";
    get("pre").textContent = request.text;
    get(".permissions").textContent = {
      auto: "The agent can edit files and run commands. Its own classifier checks each action.",
      full: "The agent can edit files and run commands without any approval.",
    }[request.editable] ?? "The agent will have read-only access.";
    get("[data-end]").onclick = () => host.stop();
    get("[data-decline]").onclick = () => dialog.close();
    get("[data-allow]").onclick = () => dialog.close("allow");
    dialog.onclose = () => {
      revoking?.close();
      if (active === request) clear();
      dialog.remove();
      host.decide(request.id, dialog.returnValue === "allow");
    };
    document.body.append(dialog);
    dialog.showModal();
  };
}

function showDevices(list, state, host) {
  const invitation = state?.invitation;
  const paired = state?.paired ?? [];
  list.hidden = !paired.length && !invitation;
  if (list.hidden) return list.replaceChildren();
  const rows = [];
  function add(device, hint, pending) {
    const { id, name } = device;
    const row = document.createElement("div");
    row.className = "linked-device";
    row.innerHTML = `<div><strong></strong><small></small></div>
      ${pending ? "" : `<button class="square" data-rename>${icon("write", 15)}</button>`}
      <button data-revoke>${pending ? "Cancel link" : "Revoke"}</button>`;
    row.querySelector("strong").textContent = name;
    row.querySelector("small").textContent = hint;
    const rename = row.querySelector("[data-rename]");
    if (rename) {
      rename.title = "Rename " + name;
      rename.setAttribute("aria-label", rename.title);
      rename.onclick = () => changeAccess({
        title: "Rename device", name, action: "Save",
        hint: "Only this computer sees the name.",
        apply: (value) => host.rename(id, value),
      });
    }
    const revoke = row.querySelector("[data-revoke]");
    revoke.setAttribute("aria-label", revoke.textContent + " for " + name);
    revoke.onclick = () => confirmRevoke(host, device, pending);
    rows.push(row);
  }
  if (invitation) add(invitation, "Pair by " + localTime(invitation.until) +
    " · Up to " + durations.get(invitation.minutes), true);
  for (const device of paired) add(device, "Linked until " + localTime(device.expiresAt), false);
  list.replaceChildren(...rows);
}

export function chatLinks({ app, sidebar, notice, shareable, enter, leave, back, copyHere }) {
  const connections = new Map();
  const host = window.sylHost;
  confirmLinked(host, app.querySelector("#review-linked"), notice);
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

  function lookAgain() {
    if (!current || !isVisibleChat()) return;
    const { scrollTop, clientHeight, scrollHeight } = current.panel.querySelector(".link-scroll");
    if (scrollTop + clientHeight >= scrollHeight - 60 && cameBack(current.state)) sidebar();
  }

  function hide() {
    current?.panel.remove();
    current = null;
  }

  function refreshTitle() {
    if (current) current.panel.querySelector("h1").textContent = displayName(current.state, current.view.title);
  }

  function select(id) {
    const target = connections.get(id);
    if (!target) return;
    leave();
    delete target.state.unread;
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
        copyHere,
        onView(view, messagesChanged, following) {
          if (messagesChanged || (view.receipt?.status === "approval" && target.view.receipt?.status !== "approval")) {
            target.closed = false;
            if (current !== target || !isVisibleChat() || (messagesChanged && !following)) markUnread(target.state, true);
          } else if (target.view.busy && !view.busy && !target.closed && (current !== target || !isInFront())) {
            markUnread(target.state, true);
          }
          target.view = view;
          if (current === target) refreshTitle();
          sidebar();
        },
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
      target.panel.querySelector(".link-scroll").addEventListener("scroll", lookAgain);
    }
    refreshTitle();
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
        <div class="invite-options">
          <label>Device name<input data-name maxlength="40" autocomplete="off" placeholder="Optional"></label>
          <label>Access for<select data-duration>${durationOptions(480)}</select></label>
        </div>
        <div class="link-actions">
          <button data-invite>${icon("copy", 16)}<span>Copy private link</span></button>
          <button data-stop hidden>Stop sharing</button>
        </div>
        <p role="status" class="link-result"></p>
        <div class="device-list" role="group" aria-label="Linked devices and unused link" hidden></div>
        <p class="sharing-end"></p>
      </section>
      <section>
        <h2>Open a link</h2>
        <p>Continue a chat from another computer on your tailnet.</p>
        <div class="link-input">
          <input type="password" autocomplete="off" spellcheck="false" placeholder="Paste a private link" aria-label="Private link">
          <button data-join disabled>Open</button>
        </div>
        <p role="alert"></p>
        <div class="joined-chats"></div>
      </section>`;
    document.body.append(dialog);
    const get = (s) => dialog.querySelector(s);
    const copy = get("[data-invite]");
    const stop = get("[data-stop]");
    const result = get(".link-result");
    const input = get("input[type=password]");
    const name = get("[data-name]");
    const duration = get("[data-duration]");
    const open = get("[data-join]");
    let inviting = false;
    let starting = false;
    let connecting = false;

    function update() {
      const source = sharing ?? chat;
      const full = sharing?.devices >= maxLinkedDevices;
      get(".link-source").hidden = !source;
      get(".link-source strong").textContent = quietMode() ? "Shared chat" : source?.title ?? "";
      get(".link-source small").textContent = !sharing ? "" : sharing.starting ? "Starting…" :
        sharing.devices + (sharing.devices === 1 ? " device" : " devices");
      const access = sharing ? { auto: "Auto", full: "Full access" }[sharing.editable] ?? "Read only" : chat && accessFor(chat);
      get(".link-access").textContent = source ? (folderLabel(source.project) ?? "No project") + " · " + access : "";
      get(".link-hint").textContent = source
        ? "Only use your own devices on Tailscale. Anyone with the link can read recent messages and send messages that run with this chat’s access."
        : "Open a saved chat on this computer to share it with another device.";
      get(".invite-options").hidden = !source || full;
      name.disabled = duration.disabled = inviting || connecting;
      get(".sharing-end").textContent = sharing?.expiresAt
        ? "Sharing ends by " + localTime(sharing.expiresAt) + " or when you quit. Pending requests stop. Running work can finish here."
        : source ? "Access starts when the link opens. All links end within 8 hours or when you quit." : "";
      if (full) result.textContent = "All eight slots are in use. Revoke a device to copy another link.";
      copy.hidden = !source || full;
      copy.disabled = inviting || connecting || full || Boolean(sharing?.starting);
      get("[data-invite] span").textContent = inviting ? "Preparing…" : sharing ? "Copy another link" : "Copy private link";
      stop.hidden = !sharing;
      input.disabled = connecting;
      open.disabled = inviting || connecting || !input.value.trim();
      open.textContent = connecting ? "Opening…" : "Open";
    }
    function devices() {
      showDevices(get(".device-list"), sharing, host);
      if (!inviting) result.textContent = !sharing ? "Sharing stopped." : "";
      update();
    }
    refresh = devices;
    copy.onclick = async () => {
      const source = sharing ?? chat;
      if (!source || copy.disabled) return;
      starting = !sharing;
      inviting = true;
      result.textContent = "";
      update();
      const response = await host.invite(source.id, {
        name: name.value, minutes: Number(duration.value),
      }).catch(() => ({ error: "Couldn’t start sharing." }));
      inviting = starting = false;
      if (!response.error) name.value = "";
      result.textContent = response.error ?? "Copied. Use once by the time below. Any previous unused link is canceled.";
      update();
    };
    stop.onclick = () => host.stop();
    for (const { id, label, view, panel, state } of connections.values()) {
      const row = document.createElement("div");
      row.className = "linked-device";
      row.innerHTML = `<div><strong></strong><small></small></div><button></button>`;
      row.querySelector("strong").textContent = displayName(state, view.title);
      row.querySelector("small").textContent = label;
      const button = row.querySelector("button");
      const leave = panel.querySelector("[data-disconnect]");
      button.textContent = leave.textContent;
      button.onclick = () => {
        dialog.close();
        select(id);
        leave.click();
      };
      get(".joined-chats").append(row);
    }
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
      connections.set(response.id, { ...response, panel: document.createElement("main"), state: {}, closed: false });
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
    showDevices(get(".device-list"), sharing, host);
    update();
    dialog.showModal();
    if (!chat && !sharing) input.focus();
  }

  const button = () => current && !sharing ? "" : `<button class="connect link-action" data-remote="links" aria-haspopup="dialog">
    ${icon("link", 17)}${sharing ? "Manage sharing" : "Link a chat"}
    <small>${sharing ? sharing.devices + " linked" : "Share or join"}</small></button>`;

  function list(filter, closed, category, keep) {
    let html = "", top = "";
    const results = filter || closed || category;
    for (const entry of pinnedFirst([...connections.values()], (target) => target.state)) {
      const { id, label, view, badge, state, online } = entry;
      const activity = !online ? null : view.receipt?.status === "approval" ? "approval" :
        view.busy ? "running" : null;
      const title = displayName(state, view.title);
      const action = entry.closed ? "reopen" : "close";
      const hint = activity === "approval" ? "Approval" : badge;
      const row = (place) => `<div class="row remote-row linked-row" data-key="${entryId(state)}" ${place ? `data-top="${place}"` : ""}>
        <button data-remote="linked" data-entry="${escape(id)}" aria-current="${current?.id === id}">
          <span><span class="row-name">${markers(state)}<span class="clip">${escape(title)}</span></span>
          ${place ? topLine(hint ? `<em class="turn-status" data-state="${hint}">${hint}</em>` : "", label + " · " + view.project)
            : `<small class="clip">${escape(label)} · ${escape(view.project)}${entry.closed ? " · Closed" : ""}</small>`}</span>
          ${hint && !place ? `<em>${hint}</em>` : ""}
        </button>
        <button class="row-action" data-remote="linked-${action}" data-entry="${escape(id)}"
          aria-label="${entry.closed ? "Reopen" : "Close"} ${escape(title)} here" title="Only on this computer">
          ${icon(entry.closed ? "reopen" : "archive", 17)}</button>${menuButton(state, title)}
      </div>`;
      const place = !entry.closed && topState(state, { activities: [activity], open: current?.id === id });
      if (place) top += row(place);
      if ((place && !results) || (!(keep && current?.id === id) && !includesChat(category, state, activity))) continue;
      if (filter ? matchesChat(terms(filter), [label, view.title, title, state.alias, view.project], view.messages)
        : closed === entry.closed) html += row();
    }
    return { html, top };
  }
  return {
    list, button, hide, manage, select, refreshTitle, lookAgain,
    setClosed(id, closed) {
      const target = connections.get(id);
      if (!target) return;
      target.closed = closed;
      sidebar();
    },
    get closed() { return [...connections.values()].filter((entry) => entry.closed).length; },
    get count() { return connections.size; },
    get online() { return [...connections.values()].filter((entry) => entry.online).length; },
    get sharing() { return Boolean(sharing); },
    get active() { return Boolean(current); },
  };
}
