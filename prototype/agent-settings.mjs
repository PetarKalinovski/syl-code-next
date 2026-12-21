import { accessFor, effortLevels, hasAgentHistory, settingsFor, validOptions } from "../src/agent-options.mjs";
import { escape, icon } from "./icons.mjs";

export function suggestModels(input, provider, account) {
  const list = input.parentNode.querySelector("datalist") ?? document.createElement("datalist");
  if (!list.id) list.id = "models-" + crypto.randomUUID();
  list.replaceChildren();
  input.after(list);
  input.setAttribute("list", list.id);
  const load = async () => {
    const models = await window.sylAgents?.models?.(provider, account).catch(() => []);
    if (input.isConnected && input.onfocus === load && models)
      list.replaceChildren(...models.map((name) => new Option(name, name)));
  };
  input.onfocus = load;
}

function describeUsage(report) {
  const number = new Intl.NumberFormat();
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
  const tokens = report?.input !== undefined
    ? number.format(report.input) + " input · " + number.format(report.output) + " output tokens"
    : "Token usage unknown";
  const limits = (report?.limits ?? []).filter(({ reset }) => reset > Date.now());
  const details = limits.map(({ minutes, remaining, reset }) => {
    const window = minutes % 1440 === 0 ? minutes / 1440 + "d" :
      minutes % 60 === 0 ? minutes / 60 + "h" : minutes + "m";
    const amount = remaining > 0 && remaining < 1 ? "<1" : Math.floor(remaining);
    return window + " · " + amount + "% left until " + time.format(reset);
  });
  return [report && "Last reply · " + time.format(report.time), tokens,
    ...(!details.length ? ["Remaining limit unknown"] : details)].filter(Boolean).join("\n");
}

export function editAgentSettings({ agents, provider, chat, hasContent, queued, verify, save }) {
  const dialog = document.createElement("dialog");
  dialog.id = "agent-settings";
  dialog.setAttribute("aria-labelledby", "agent-title");
  const options = settingsFor(chat);
  dialog.innerHTML = `<form autocomplete="off">
    <div class="heading"><h2 id="agent-title">${escape(provider)}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close settings">${icon("close", 16)}</button>
    </div>
    <label>Account<select name="account" disabled><option value="">Current CLI sign-in</option></select></label>
    <p class="account-usage" role="status">Checking this account…</p>
    <p class="account-help" hidden>For work and personal accounts, list separate CLI profile folders in agent-accounts.json.</p>
    <p class="separate"></p>
    <div class="model-settings">
      <label>Model<input name="model" placeholder="CLI default" maxlength="128" spellcheck="false"
        autocapitalize="off" value="${escape(options.model)}"></label>
      <label>Reasoning effort<select name="effort">
        <option value="">CLI default</option>
        ${effortLevels.map((value, index) =>
          `<option value="${value}" ${options.effort === value ? "selected" : ""}>${["Low", "Medium", "High", "Extra high"][index]}</option>`).join("")}
      </select></label>
    </div>
    <label>Syl context for this chat<select name="context">
      <option value="none">This message only</option>
      <option value="last">Last two messages</option>
      <option value="recent">Up to 20 recent messages</option>
    </select></label>
    <p class="context-hint"></p>
    ${chat.project ? `<label class="check"><input type="checkbox" name="remember" ${options.remember ? "checked" : ""}>Resume the CLI session</label>
      <p class="remember-hint"></p>
      ${chat.agentSession ? '<button type="button" class="fresh">Start fresh next time</button>' : ""}`
      : "<p>Choose a project to enable editing and session history.</p>"}
    <p role="alert"></p>
    <footer><button type="button" data-dismiss>Cancel</button><button class="apply" disabled>Save settings</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const { account, model, effort, context, remember } = form.elements;
  const alert = dialog.querySelector("[role=alert]");
  const usage = dialog.querySelector(".account-usage");
  const apply = dialog.querySelector(".apply");
  const fresh = dialog.querySelector(".fresh");
  context.value = options.context ?? "recent";
  let forget = false;
  let profile;
  let sequence = 0;
  let refresh;
  const separate = () => hasContent && (account.value !== options.account ||
    model.value.trim() !== options.model || effort.value !== options.effort ||
    (options.profile ? options.profile !== profile : !chat.unsent && hasAgentHistory(chat)));

  function update() {
    const branch = separate();
    const limited = context.value !== "recent";
    dialog.querySelector(".separate").textContent = branch
      ? "Your history, drafts and queue stay in the original chat. The new chat starts in " +
        accessFor({ project: chat.project }) + " on this computer."
      : verify ? "Check the CLI sign-in for this chat. Verifying keeps your draft and queue here without sending messages or starting a task."
      : queued ? "Finish or remove queued messages before changing this chat’s settings." : "";
    dialog.querySelector(".context-hint").textContent = context.value === "none"
      ? "Syl leaves out earlier messages. The agent still has its selected project access."
      : "Only this chat’s messages are included, up to 32,768 characters.";
    if (remember) {
      remember.disabled = limited;
      if (limited) remember.checked = false;
      dialog.querySelector(".remember-hint").textContent = limited
        ? "Shorter context starts each request without a saved session."
        : "A resumed session keeps its own history in the CLI, including older messages.";
    }
    if (fresh) fresh.hidden = branch || limited || !remember.checked;
    apply.disabled = !profile || (queued && !branch && !verify);
    apply.textContent = branch ? "Start new chat" : verify ? "Verify sign-in" : "Save settings";
  }

  function display(report) {
    clearTimeout(refresh);
    usage.textContent = describeUsage(report);
    const future = report?.limits.filter(({ reset }) => reset > Date.now()) ?? [];
    if (future.length) {
      const delay = Math.min(...future.map(({ reset }) => reset)) - Date.now();
      refresh = setTimeout(() => display(report), Math.min(2_147_483_647, delay));
    }
  }

  async function inspect() {
    clearTimeout(refresh);
    const request = ++sequence;
    const selected = account.value;
    suggestModels(model, provider, selected);
    profile = undefined;
    apply.disabled = true;
    usage.textContent = "Checking this account…";
    alert.textContent = "";
    const result = await agents.accounts(provider, selected).catch(() => ({ error: "Couldn’t check the CLI account." }));
    if (!dialog.open || request !== sequence || selected !== account.value) return;
    profile = result.profile;
    alert.textContent = result.error ?? "";
    if (remember && selected === options.account && options.profile && profile !== options.profile)
      remember.checked = false;
    display(result.report);
    update();
  }

  dialog.addEventListener("close", () => {
    clearTimeout(refresh);
    dialog.remove();
  }, { once: true });
  for (const button of dialog.querySelectorAll("[data-dismiss]")) {
    button.addEventListener("click", () => dialog.close());
  }
  fresh?.addEventListener("click", () => {
    forget = !forget;
    fresh.textContent = forget ? "Keep the current session" : "Start fresh next time";
  });
  account.onchange = () => {
    if (remember) remember.checked = false;
    inspect();
  };
  model.oninput = update;
  effort.onchange = update;
  context.onchange = update;
  if (remember) remember.onchange = update;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!dialog.open || apply.disabled || !profile) return;
    const value = {
      account: account.value, profile, context: context.value,
      model: model.value.trim(), effort: effort.value, remember: remember?.checked ?? false,
    };
    if (!validOptions(value)) {
      alert.textContent = "Enter a valid model ID or leave it blank for the CLI default.";
      return;
    }
    dialog.close();
    const previous = { context: "recent", ...options };
    save(value, separate(), forget || Object.keys(value).some((key) => previous[key] !== value[key]));
  });
  dialog.showModal();
  agents.accounts(provider).then(({ accounts, error }) => {
    if (!dialog.open) return;
    for (const name of accounts ?? []) account.add(new Option(name, name));
    if (options.account && !accounts?.includes(options.account)) {
      account.add(new Option(options.account + " (unavailable)", options.account));
    }
    dialog.querySelector(".account-help").hidden = Boolean(accounts?.length || error || provider === "Antigravity");
    account.value = options.account;
    account.disabled = false;
    if (error) {
      usage.textContent = describeUsage();
      alert.textContent = error;
    } else inspect();
  }).catch(() => { alert.textContent = "Couldn’t load CLI accounts."; });
}
