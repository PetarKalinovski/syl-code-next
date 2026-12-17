import { agentDefaults, effortLevels, validOptions } from "../src/agent-options.mjs";
import { escape, icon } from "./icons.mjs";

export function editAgentSettings({ agents, provider, chat, save }) {
  const dialog = document.createElement("dialog");
  dialog.id = "agent-settings";
  dialog.setAttribute("aria-labelledby", "agent-title");
  const options = chat.agent ?? agentDefaults;
  dialog.innerHTML = `<form autocomplete="off">
    <div class="heading"><h2 id="agent-title">${provider}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close settings">${icon("close", 16)}</button>
    </div>
    <label>Account<select name="account" disabled><option value="">Current CLI sign-in</option></select></label>
    <label>Model<input name="model" placeholder="CLI default" maxlength="128" spellcheck="false"
      autocapitalize="off" value="${escape(options.model)}"></label>
    <label>Reasoning effort<select name="effort">
      <option value="">CLI default</option>
      ${effortLevels.map((value, index) =>
        `<option value="${value}" ${options.effort === value ? "selected" : ""}>${["Low", "Medium", "High", "Extra high"][index]}</option>`).join("")}
    </select></label>
    ${chat.project ? `<label class="check"><input type="checkbox" name="remember" ${options.remember ? "checked" : ""}>Resume the CLI session</label>
      <p>Keeps this project’s session in the CLI’s local history. Changes to the agent, sign-in, project or permissions start a new session.</p>
      ${chat.agentSession ? '<button type="button" class="fresh">Start fresh next time</button>' : ""}`
      : "<p>Choose a project to enable editing and session history.</p>"}
    <p role="alert"></p>
    <footer><button type="button" data-dismiss>Cancel</button><button class="apply">Save settings</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const { account, model, effort, remember } = form.elements;
  const alert = dialog.querySelector("[role=alert]");
  let forget = false;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  for (const button of dialog.querySelectorAll("[data-dismiss]")) {
    button.addEventListener("click", () => dialog.close());
  }
  dialog.querySelector(".fresh")?.addEventListener("click", (event) => {
    forget = !forget;
    event.target.textContent = forget ? "Keep the current session" : "Start fresh next time";
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = {
      account: account.disabled ? options.account : account.value,
      model: model.value.trim(),
      effort: effort.value,
      remember: remember?.checked ?? false,
    };
    if (!validOptions(value)) {
      alert.textContent = "Enter a valid model ID or leave it blank for the CLI default.";
      return;
    }
    if (forget || Object.keys(value).some((key) => options[key] !== value[key])) {
      delete chat.agentSession;
    }
    chat.agent = value;
    dialog.close();
    save();
  });
  dialog.showModal();
  agents.accounts(provider).then(({ accounts, error }) => {
    if (!dialog.open) return;
    if (error) alert.textContent = error;
    for (const name of accounts ?? []) account.add(new Option(name, name));
    if (options.account && !accounts?.includes(options.account)) {
      account.add(new Option(options.account + " (unavailable)", options.account));
    }
    account.value = options.account;
    account.disabled = false;
  }).catch(() => { alert.textContent = "Couldn’t load CLI accounts."; });
}
