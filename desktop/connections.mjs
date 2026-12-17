import { escape, icon } from "../prototype/icons.mjs";
import { connectionName, durations, savedList } from "../src/connection-options.mjs";

export function durationOptions(minutes) {
  return [...durations].map(([value, label]) =>
    `<option value="${value}" ${value === minutes ? "selected" : ""}>${label}</option>`).join("");
}

export function localTime(at) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleTimeString([], {
    hour: "numeric", minute: "2-digit", ...(!today && { weekday: "short" }),
  });
}

export function changeAccess({ title, name, hint, action, apply }) {
  const dialog = document.createElement("dialog");
  dialog.className = "change-access";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<form>
    <h2></h2><p></p>
    ${name === undefined ? "" : '<input aria-label="Device name" maxlength="40" autocomplete="off" autofocus>'}
    <p role="alert"></p>
    <footer><button type="button" data-cancel>Cancel</button><button type="submit">${action}</button></footer>
    </form>`;
  const get = (s) => dialog.querySelector(s);
  get("h2").textContent = title;
  get("p").textContent = hint;
  const input = get("input");
  if (input) input.value = name;
  else get("[data-cancel]").autofocus = true;
  get("[data-cancel]").onclick = () => dialog.close();
  get("form").onsubmit = async (event) => {
    event.preventDefault();
    const button = get("[type=submit]");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await apply(input?.value);
      if (!result?.error) return dialog.close();
      get("[role=alert]").textContent = result.error;
    } catch {
      get("[role=alert]").textContent = "Couldn’t save this change. Try again.";
    } finally {
      button.disabled = false;
    }
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  input?.select();
  return dialog;
}

const key = (id) => "syl:computer-name:" + id;
export function nickname(id) {
  try {
    return connectionName(localStorage.getItem(key(id))) || "";
  } catch {
    return "";
  }
}

const states = {
  available: "Available", offline: "Offline or asleep", closed: "Syl Code closed", unknown: "Status unknown",
};

export function manageConnections({ computers, api, connect, disconnect, redraw, links, closed }) {
  const dialog = document.createElement("dialog");
  dialog.id = "connections";
  dialog.setAttribute("aria-labelledby", "connections-title");
  dialog.innerHTML = `
    <div class="heading"><h2 id="connections-title">Manage connections</h2>
      <button class="square" data-close aria-label="Close connections">${icon("close")}</button></div>
    <div class="gateway">
      <div><strong>Syl Connect</strong><small role="status"></small></div>
      <button data-refresh>${icon("refresh", 15)}Refresh</button>
    </div>
    <div class="hosts"></div>
    <p>Work already running can finish on its host after you disconnect. Drafts stay here until you reload or quit. Reconnecting never sends them.</p>
    <button data-links>${icon("link", 17)}<span></span>${icon("right", 16)}</button>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const gateway = get(".gateway small");
  const refresh = get("[data-refresh]");
  let report;
  const rows = computers.map((host) => {
    const { machineId, label } = host;
    const row = document.createElement("section");
    row.dataset.host = machineId;
    row.innerHTML = `
      <div class="host-name">${icon(host.image, 17)}<strong class="clip"></strong>
        <button class="square" data-rename title="Rename ${label}" aria-label="Rename ${label}">${icon("write", 15)}</button>
        <span class="availability"></span></div>
      <div class="host-detail">
        <div><small class="saved-age"></small><small class="session-state" role="status"></small></div>
        <div class="connection-actions">
          <select aria-label="Connection duration for ${label}">
            <option value="">Until disconnect</option>${durationOptions(host.minutes)}
          </select>
          <button data-connect></button>
        </div>
      </div>`;
    get(".hosts").append(row);
    const find = (s) => row.querySelector(s);
    const length = find("select");
    const button = find("[data-connect]");
    const availability = find(".availability");
    const age = find(".saved-age");
    const session = find(".session-state");
    find("[data-rename]").onclick = () => changeAccess({
      title: "Rename " + label, name: host.nickname, action: "Save",
      hint: "This nickname appears only on this desktop. Leave it blank to remove it.",
      apply(value) {
        const name = connectionName(value);
        if (name === undefined) return { error: "Choose a short name on one line." };
        if (name) localStorage.setItem(key(machineId), name);
        else localStorage.removeItem(key(machineId));
        host.nickname = name;
        redraw();
      },
    });
    button.onclick = () => {
      if (host.live || host.connecting) disconnect(host);
      else connect(host, Number(length.value) || undefined);
    };
    return () => {
      const machine = report?.machines?.find((m) => m.id === machineId);
      const name = label + (host.nickname ? " · " + host.nickname : "");
      find("strong").textContent = find("strong").title = name;
      availability.textContent = machine ? states[machine.state] : report ? states.unknown : "Checking…";
      availability.dataset.state = machine?.state ?? "";
      age.textContent = machine ? savedList(machine.snapshotAt) : "";
      age.title = machine?.snapshotAt ? new Date(machine.snapshotAt).toLocaleString() : "";
      length.hidden = host.live || host.connecting;
      session.textContent = host.live ? "Connected" + (host.expiresAt ? " until " + localTime(host.expiresAt) : "") :
        host.connecting ? "Connecting…" : host.error || (host.disconnected ? "Disconnected" : "");
      session.dataset.state = host.live ? "live" : host.error ? "error" : "";
      button.textContent = host.live ? "Disconnect" : host.connecting ? "Cancel" :
        host.disconnected || host.error ? "Reconnect" : "Connect";
      button.setAttribute("aria-label", button.textContent + " " + label);
      button.disabled = !length.hidden && machine?.state !== "available";
    };
  });
  function update() {
    for (const render of rows) render();
    get("[data-links] span").textContent = links.sharing ? "Manage shared devices" : "Link a chat";
  }
  async function check() {
    refresh.disabled = true;
    report = null;
    gateway.textContent = "Checking gateway…";
    update();
    report = await api.status().catch(() => ({ error: "Couldn’t check the gateway. Try again." }));
    if (!dialog.open) return;
    gateway.textContent = report.error || "Gateway reachable · " + localTime(Date.now());
    gateway.dataset.state = report.error ? "error" : "live";
    refresh.disabled = false;
    update();
  }
  get("[data-close]").onclick = () => dialog.close();
  get("[data-links]").onclick = () => { dialog.close(); links.manage(); };
  refresh.onclick = check;
  dialog.onclose = () => { dialog.remove(); closed(); };
  dialog.showModal();
  check();
  return () => { if (dialog.open) update(); };
}
