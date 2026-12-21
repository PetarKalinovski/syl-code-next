import { localProviders } from "../src/agent-options.mjs";
import { accountField, bindAccount } from "./agent-choice.mjs";
import { escape, icon } from "./icons.mjs";

export function modelPicker({ anchor, agents, initial, editable, mission, separate, apply, settings, picked }) {
  const dialog = document.createElement("dialog");
  dialog.id = "model-picker";
  dialog.setAttribute("aria-labelledby", "model-title");
  dialog.innerHTML = `<div class="heading"><h2 id="model-title">${mission ? "Mission coordinator" : "Choose model"}</h2>
      <button class="square" data-dismiss aria-label="Close model picker">${icon("close", 16)}</button></div>
    <div class="providers" role="group" aria-label="Provider">${localProviders.map((name) =>
      `<button data-provider="${name}" ${name === "Antigravity" && !editable ? 'disabled aria-describedby="needs-project"' : ""}>${name}</button>`).join("")}</div>
    ${!editable ? '<small id="needs-project">Antigravity needs a project with Auto or Full access.</small>' : ""}
    <div class="account">${accountField}</div>
    <label class="model-search">${icon("search", 15)}<input type="search" aria-label="Find a model" placeholder="Find a model" autocomplete="off"><small></small></label>
    <div class="model-list" role="group" aria-label="Models"></div>
    <small role="status"></small>
    <small class="consequence"></small>
    <button data-action="agent-settings">${icon("model", 16)}Account, effort &amp; context${icon("right", 14)}</button>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const list = get(".model-list"), search = get("input"), status = get("[role=status]");
  const buttons = dialog.querySelectorAll("[data-provider]");
  const footer = get("[data-action=agent-settings]");
  const message = get(".consequence");
  let provider;
  let account;
  let state;
  let options;
  const current = () => provider === initial.provider && account === initial.account &&
    (!initial.profile || state?.profile === initial.profile);
  function choice(model) {
    return { provider, model, account, profile: state?.profile, effort: current() ? initial.effort : "" };
  }

  function render() {
    const query = search.value.toLowerCase().trim().split(/\s+/);
    const rows = [{ id: "", name: "Provider default" }, ...(options ?? [])];
    if (current() && initial.model && !rows.some((item) => item.id === initial.model))
      rows.push({ id: initial.model, name: initial.model });
    const matches = rows.filter(({ id, name }) => query.every((word) => (name + " " + id).toLowerCase().includes(word)));
    get(".model-search small").textContent = options?.length ? options.length + (options.length === 1 ? " model" : " models") : "";
    list.innerHTML = matches.map(({ id, name }) => {
      const active = current() && id === initial.model;
      return `<button data-model="${escape(id)}" title="${escape(id || "Use the provider’s default model")}"
        aria-pressed="${active}" ${state?.profile ? "" : "disabled"}><span>${escape(name)}</span>${active ? icon("check", 16) : ""}</button>`;
    }).join("");
    list.scrollTop = 0;
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    status.textContent = state?.error || (!state ? "Checking account…" : !options ? "Loading models…" :
      !matches.length ? "No matching models." : !options.length ? "Model list unavailable. Use the default or set a custom ID in settings." : "");
    message.textContent = mission ? "Changing models starts a fresh session in this mission. Queued messages will pause." :
      separate ? "A change starts a new chat here. This chat, drafts and queue stay together." : "";
    footer.disabled = !state;
  }

  const selectAccount = bindAccount(dialog, agents, (label, result) => {
    account = label;
    state = result;
    get(".account").hidden = get("[name=account]").options.length === 1 && !state?.error;
    render();
  }, (models) => { options = models; render(); });

  function select(name) {
    provider = name;
    search.value = "";
    for (const el of buttons) el.setAttribute("aria-pressed", String(el.dataset.provider === provider));
    selectAccount({ provider, account: provider === initial.provider ? initial.account : "" });
  }

  for (const button of buttons) button.onclick = () => select(button.dataset.provider);
  search.oninput = render;
  dialog.onkeydown = (event) => {
    if (event.target !== search && !event.target.matches("[data-model]")) return;
    const rows = [...list.querySelectorAll("button:enabled")];
    if (!rows.length || event.isComposing) return;
    if (event.key === "Enter" && event.target === search) {
      event.preventDefault();
      if (rows.length === 1) rows[0].click();
      else rows[0].focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = rows.indexOf(event.target);
      const next = event.key === "ArrowDown" ? index + 1 : index < 0 ? rows.length - 1 : index - 1;
      (rows[next] ?? search).focus();
    }
  };
  list.onclick = (event) => {
    const row = event.target.closest("[data-model]");
    if (!row || row.disabled || !state?.profile) return;
    const error = apply(choice(row.dataset.model));
    if (error) status.textContent = error;
    else {
      dialog.close();
      picked();
    }
  };
  footer.onclick = () => {
    dialog.close();
    settings(choice(current() ? initial.model : ""));
  };
  get("[data-dismiss]").onclick = () => dialog.close();
  dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  const { left, top } = anchor.getBoundingClientRect();
  dialog.style.setProperty("--anchor-x", left + "px");
  dialog.style.setProperty("--anchor-bottom", (window.innerHeight - top + 6) + "px");
  dialog.showModal();
  select(initial.provider);
  if (matchMedia("(min-width: 681px)").matches) search.focus();
  else get('[aria-pressed="true"]')?.focus();
}
