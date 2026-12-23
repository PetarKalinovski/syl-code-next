import { agentDefaults, claudeModels, effortLevels, effortName, fitEffort, localProviders, taskAgent } from "../src/agent-options.mjs";
import { effective, refreshStatus, statuses } from "./agent-status.mjs";
import { escape, icon } from "./icons.mjs";

// Keep the provider's label for display. Only the actual ID goes into saved settings.
const catalogs = new Map();
const pending = new Map();
export const modelNames = new EventTarget();

function loadModels(agents, provider, account, profile) {
  if (!agents?.models) return [];
  if (pending.has(profile)) return pending.get(profile);
  const request = agents.models(provider, account, profile).catch(() => []).then((options) => {
    pending.delete(profile);
    if (options.length) {
      catalogs.set(profile, options);
      if (catalogs.size > 32) catalogs.delete(catalogs.keys().next().value);
      modelNames.dispatchEvent(new CustomEvent("loaded", { detail: profile }));
    }
    return options;
  });
  pending.set(profile, request);
  return request;
}

// A CLI's own list can arrive after a shorter one was shown.
statuses.addEventListener("changed", ({ detail: { status } }) => {
  if (status.profile && status.models?.length) catalogs.set(status.profile, status.models);
});

export function restoreModelName(agents, provider, options) {
  if (options?.model && options.profile && !catalogs.has(options.profile))
    loadModels(agents, provider, options.account, options.profile);
}

export function modelLabel(options = {}, provider = options.provider) {
  const { model, profile } = options;
  if (!model) return "";
  const models = catalogs.get(profile) ?? (provider === "Claude Code" ? claudeModels : []);
  return models.find((item) => item.id === model)?.name ?? model;
}

export function optionalAgent(title, editable = true) {
  return `<details class="agent-options">
    <summary>${icon("model", 16)}${escape(title)}<span class="clip"></span>${icon("down", 14)}</summary>
    ${agentFields("Provider", editable)}
  </details>`;
}

// agent-accounts.json refuses this name, so no other account can look like it.
export const cliSignIn = "Current CLI sign-in";
export const accountField = `<label>Account<select name="account" disabled>
  <option value="">${cliSignIn}</option></select></label>`;

export function agentFields(title, editable = true) {
  return `<div class="agent-choice">
    <div class="model-settings">
      <label ${title ? "" : "hidden"}>${escape(title)}<select name="provider">
        ${localProviders.map((name) => `<option ${!editable && name === "Antigravity" ? "disabled" : ""}>${name}</option>`).join("")}
      </select></label>
      ${accountField}
    </div>
    <div class="model-settings">
      <label>Model<select name="model"></select></label>
      <label>Reasoning effort<select name="effort">
        <option value="">Default</option>
        ${effortLevels.map((value) => `<option value="${value}">${effortName(value)}</option>`).join("")}
      </select></label>
    </div>
    <label hidden>Custom model ID<input name="custom" maxlength="128" spellcheck="false"
      autocapitalize="off" autocomplete="off"></label>
    <small class="catalog-state" role="status"></small>
  </div>`;
}

// The account list and catalog can finish out of order, including after a
// different provider, account or dialog has taken over.
// `models` gets the list, or nothing while it loads, and whether the CLI has
// said all it will about it. A list can come first without effort levels.
export function bindAccount(dialog, agents, changed, models) {
  const account = dialog.querySelector("[name=account]");
  let revision = 0;
  let provider;
  let profile;

  async function inspect() {
    const id = ++revision;
    const selected = account.value;
    profile = undefined;
    changed(selected);
    models();
    const result = await agents.accounts(provider, selected).catch(() => ({ error: "Couldn’t check the account." }));
    if (id !== revision || !dialog.open) return;
    changed(selected, result);
    if (!result.profile) return models([], true);
    let options = await loadModels(agents, provider, selected, result.profile);
    if (id !== revision || !dialog.open) return;
    models(options);
    profile = result.profile;
    const status = await refreshStatus(agents, provider, selected);
    if (id !== revision || !dialog.open) return;
    if (status?.profile === profile && status.models?.length) options = status.models;
    models(options, true);
  }

  async function select(value) {
    const id = ++revision;
    provider = value.provider;
    profile = undefined;
    account.disabled = true;
    account.replaceChildren(new Option(cliSignIn, ""));
    changed(value.account);
    models();
    const { accounts, error } = await agents.accounts(provider).catch(() => ({ error: "Couldn’t load accounts." }));
    if (id !== revision || !dialog.open) return;
    if (error) {
      models([], true);
      return changed(value.account, { error });
    }
    for (const name of accounts ?? []) account.add(new Option(name, name));
    if (value.account && !accounts?.includes(value.account))
      account.add(new Option(value.account + " (unavailable)", value.account));
    account.value = value.account;
    account.disabled = false;
    inspect();
  }

  const update = ({ detail: { status } }) => {
    if (profile && status.profile === profile && status.models?.length) models(status.models, true);
  };
  statuses.addEventListener("changed", update);
  dialog.addEventListener("close", () => statuses.removeEventListener("changed", update), { once: true });
  account.onchange = inspect;
  return select;
}

export function bindAgentFields(dialog, preset, changed, { agents = window.sylAgents, start = preset, editable = true } = {}) {
  const get = (name) => dialog.querySelector('.agent-choice [name="' + name + '"]');
  const provider = get("provider"), model = get("model"), effort = get("effort"), custom = get("custom");
  const summary = dialog.querySelector(".agent-options summary span");
  const status = dialog.querySelector(".catalog-state");
  let state;
  let account;
  let selected;
  let fieldsProfile;
  let models;
  let settled = false;
  let saved = preset;

  // Offer only the levels the model has. Until the CLI has listed them, and
  // for a model it doesn't list, only the one already in use stays.
  function levels() {
    const id = selected || effective(provider.value, { account }, editable).id;
    const entry = models?.find((item) => item.id === id);
    const own = provider.value === saved.provider && account === saved.account && selected === saved.model;
    const known = entry?.efforts ?? [settled ? own && saved.effort : effort.value];
    effort.value = entry?.efforts ? fitEffort(effort.value, entry) : known.includes(effort.value) ? effort.value : "";
    for (const option of effort.options) option.hidden = option.disabled = Boolean(option.value) && !known.includes(option.value);
    const listed = models?.length;
    status.textContent = !models ? "Loading models…" : [!listed && !state?.error && "No list available. Use the provider default or a custom ID.",
      settled && state?.profile && !entry?.efforts && "Syl can’t check which effort levels this model has, so it doesn’t offer any."].filter(Boolean).join(" ");
  }

  function fields(value) {
    fieldsProfile = value.profile;
    selected = value.model;
    effort.value = value.effort;
    custom.parentElement.hidden = true;
    custom.value = "";
  }

  function notify() {
    const value = taskAgent(provider.value, { account, profile: state?.profile,
      model: selected, effort: effort.value });
    if (value.profile && value.profile === preset.profile) preset = value;
    if (summary) {
      summary.textContent = [value.provider, value.account, modelLabel(value) || "Default model", effortName(value.effort)]
        .filter(Boolean).join(" · ");
      summary.title = summary.textContent;
      if (state?.error) summary.closest("details").open = true;
    }
    changed(value, state);
  }

  function catalog(options, done = false) {
    const typing = !custom.parentElement.hidden;
    models = options;
    settled = done;
    model.replaceChildren(new Option("Default", ""));
    for (const { id, name } of options ?? []) model.add(new Option(name, id));
    if (selected && !typing && !options?.some((item) => item.id === selected))
      model.add(new Option(selected, selected));
    model.add(new Option("Custom ID…", "@"));
    model.value = typing ? "@" : selected;
    const before = effort.value;
    levels();
    if ((options?.length && summary) || effort.value !== before) notify();
  }

  const selectAccount = bindAccount(dialog, agents, (label, result) => {
    if (label !== account) fields(agentDefaults);
    account = label;
    state = result;
    model.disabled = effort.disabled = custom.disabled = !state?.profile;
    // A profile includes the provider, account label and current CLI sign-in.
    if (state?.profile && fieldsProfile !== state.profile) {
      if (state.profile === preset.profile) fields(preset);
      else if (fieldsProfile) fields(agentDefaults);
      catalog();
    }
    notify();
  }, catalog);

  function select(value) {
    provider.value = value.provider;
    account = value.account;
    fields(value);
    state = undefined;
    selectAccount(value);
  }

  provider.onchange = () => select(provider.value === preset.provider ? preset :
    taskAgent(provider.value, agentDefaults));
  model.onchange = () => {
    const typing = model.value === "@";
    custom.parentElement.hidden = !typing;
    selected = typing ? custom.value.trim() : model.value;
    if (typing) custom.focus();
    levels();
    notify();
  };
  custom.oninput = () => { selected = custom.value.trim(); levels(); notify(); };
  effort.onchange = notify;
  select(start);
  return {
    reset(value) {
      preset = saved = value;
      select(value);
    },
  };
}
