import { effortLevels, localProviders, taskAgent } from "../src/agent-options.mjs";
import { escape, icon } from "./icons.mjs";

export function optionalAgent(title, editable = true) {
  return `<details class="agent-options">
    <summary>${icon("model", 16)}${escape(title)}<span class="clip"></span>${icon("down", 14)}</summary>
    ${agentFields("Provider", editable)}
  </details>`;
}

export function agentFields(title, editable = true) {
  return `<div class="agent-choice">
    <div class="model-settings">
      <label ${title ? "" : "hidden"}>${escape(title)}<select name="provider">
        ${localProviders.map((name) => `<option ${!editable && name === "Antigravity" ? "disabled" : ""}>${name}</option>`).join("")}
      </select></label>
      <label>Account<select name="account" disabled><option value="">Current CLI sign-in</option></select></label>
    </div>
    <div class="model-settings">
      <label>Model<input name="model" placeholder="CLI default" maxlength="128" spellcheck="false"
        autocapitalize="off" autocomplete="off"><datalist></datalist></label>
      <label>Reasoning effort<select name="effort">
        <option value="">CLI default</option>
        ${effortLevels.map((value, i) => `<option value="${value}">${["Low", "Medium", "High", "Extra high"][i]}</option>`).join("")}
      </select></label>
    </div>
  </div>`;
}

// Only offer the selected account's models. A stale lookup cannot enable Save
// after the user has switched profiles or dismissed the picker.
export function bindAgentFields(dialog, initial, changed, agents = window.sylAgents) {
  const get = (name) => dialog.querySelector('.agent-choice [name="' + name + '"]');
  const provider = get("provider"), account = get("account"), model = get("model"), effort = get("effort");
  const list = dialog.querySelector(".agent-choice datalist");
  list.id = "models-" + crypto.randomUUID();
  model.setAttribute("list", list.id);
  let revision = 0;
  let state;

  function choice() {
    return taskAgent(provider.value, { account: account.value, profile: state?.profile,
      model: model.value.trim(), effort: effort.value });
  }

  function notify() {
    const selected = choice();
    const summary = dialog.querySelector(".agent-options summary span");
    if (summary) {
      summary.textContent = [selected.provider, selected.account, selected.model || "CLI default", selected.effort]
        .filter(Boolean).join(" · ");
      summary.title = summary.textContent;
      if (state?.error) summary.closest("details").open = true;
    }
    changed(selected, state);
  }

  async function inspect() {
    const id = ++revision;
    const selected = account.value;
    const name = provider.value;
    state = undefined;
    list.replaceChildren();
    let requested = false;
    model.onfocus = async () => {
      if (requested || !agents.models) return;
      requested = true;
      const models = await agents.models(name, selected).catch(() => []);
      if (id === revision && dialog.open) list.replaceChildren(...models.map((value) => new Option(value, value)));
    };
    if (model === document.activeElement) model.onfocus();
    notify();
    const result = await agents.accounts(name, selected).catch(() => ({ error: "Couldn’t check the CLI account." }));
    if (id !== revision || !dialog.open) return;
    state = { ...result, named: account.options.length > 1 };
    notify();
  }

  async function select(value) {
    const id = ++revision;
    provider.value = value.provider;
    model.value = value.model;
    effort.value = value.effort;
    account.disabled = true;
    account.replaceChildren(new Option("Current CLI sign-in", ""));
    list.replaceChildren();
    model.onfocus = null;
    state = undefined;
    notify();
    const { accounts, error } = await agents.accounts(value.provider).catch(() => ({ error: "Couldn’t load CLI accounts." }));
    if (id !== revision || !dialog.open) return;
    if (error) {
      state = { error };
      return notify();
    }
    for (const name of accounts ?? []) account.add(new Option(name, name));
    if (value.account && !accounts?.includes(value.account))
      account.add(new Option(value.account + " (unavailable)", value.account));
    account.value = value.account;
    account.disabled = false;
    inspect();
  }

  provider.onchange = () => select(provider.value === initial.provider ? initial :
    { provider: provider.value, model: "", effort: "", account: "" });
  account.onchange = inspect;
  model.oninput = notify;
  effort.onchange = notify;
  select(initial);
  return { choice, select };
}
