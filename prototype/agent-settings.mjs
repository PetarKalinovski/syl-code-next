import { accessFor, hasAgentHistory, settingsFor, taskAgent, validOptions } from "../src/agent-options.mjs";
import { escape, icon } from "./icons.mjs";
import { agentFields, bindAgentFields } from "./agent-choice.mjs";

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

export function editAgentSettings({ agents, provider, chat, hasContent, queued, verify, save, initial, running }) {
  const mission = Boolean(chat.mission);
  const dialog = document.createElement("dialog");
  dialog.id = "agent-settings";
  dialog.setAttribute("aria-labelledby", "agent-title");
  const options = settingsFor(chat);
  dialog.innerHTML = `<form autocomplete="off">
    <div class="heading"><h2 id="agent-title">${mission ? "Mission coordinator" : escape(provider)}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close settings">${icon("close", 16)}</button>
    </div>
    ${agentFields(mission ? "Provider" : "")}
    <p class="account-usage" role="status">Checking this account…</p>
    <p class="account-help" hidden>For work and personal accounts, list separate CLI profile folders in agent-accounts.json.</p>
    <p class="separate"></p>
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
    ${running ? `<label>Apply change<select name="when"><option value="after">After this reply</option>
      <option value="restart">Stop and restart this message</option></select></label>` : ""}
    <p role="alert"></p>
    <footer><button type="button" data-dismiss>Cancel</button><button class="apply" disabled>Save settings</button></footer>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const { context, remember, when } = form.elements;
  const alert = dialog.querySelector("[role=alert]");
  const usage = dialog.querySelector(".account-usage");
  const apply = dialog.querySelector(".apply");
  const fresh = dialog.querySelector(".fresh");
  context.value = options.context ?? "recent";
  let forget = false;
  let choice;
  let refresh;
  const separate = () => hasContent && (choice.provider !== provider || choice.account !== options.account ||
    choice.model !== options.model || choice.effort !== options.effort ||
    (options.profile ? options.profile !== choice.profile : !chat.unsent && hasAgentHistory(chat)));

  function update() {
    const branch = !mission && separate();
    const limited = context.value !== "recent";
    const restart = when?.value === "restart";
    const details = mission && !verify
      ? "The coordinator gets the brief and your chosen context. Changing providers, models or accounts starts a fresh session here. " +
        (restart ? "This resends the current message and keeps any file edits. " : "") +
        (queued ? "Queued messages will pause. " : "") + "Other tasks keep their settings."
      : "";
    dialog.querySelector(".separate").textContent = branch
      ? "Your history, drafts and queue stay in the original chat. The new chat starts in " +
        accessFor({ project: chat.project }) + " on this computer."
      : verify ? "Check the CLI sign-in for this chat. Verifying keeps your draft and queue here without sending messages or starting a task."
      : details || (queued ? "Finish or remove queued messages before changing this chat’s settings." : "");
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
    if (fresh) fresh.hidden = separate() || limited || !remember.checked;
    apply.disabled = !choice?.profile || (!mission && queued && !branch && !verify);
    apply.textContent = branch ? "Start new chat" : verify ? "Verify sign-in" :
      restart ? "Stop & restart" : running ? "Apply after reply" : "Save settings";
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

  dialog.addEventListener("close", () => {
    clearTimeout(refresh);
    dialog.remove();
  }, { once: true });
  for (const button of dialog.querySelectorAll("[data-dismiss]")) button.onclick = () => dialog.close();
  fresh?.addEventListener("click", () => {
    forget = !forget;
    fresh.textContent = forget ? "Keep the current session" : "Start fresh next time";
  });
  context.onchange = update;
  if (remember) remember.onchange = update;
  if (when) when.onchange = update;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!dialog.open || apply.disabled || !choice?.profile) return;
    const { provider: selected, ...fields } = choice;
    const value = { ...fields, context: context.value, remember: remember?.checked ?? false };
    if (!validOptions(value)) {
      alert.textContent = "Enter a valid model ID or leave it blank for the CLI default.";
      return;
    }
    const previous = { context: "recent", ...options };
    const reset = forget || selected !== provider || Object.keys(value).some((key) => previous[key] !== value[key]);
    const error = save(value, !mission && separate(), reset, selected, when?.value);
    if (typeof error === "string") alert.textContent = error;
    else dialog.close();
  };
  dialog.showModal();
  bindAgentFields(dialog, initial ?? taskAgent(provider, options), (current, state) => {
    if (state && remember && (current.provider !== provider || current.account !== options.account ||
        (options.profile && current.profile !== options.profile))) remember.checked = false;
    choice = current;
    clearTimeout(refresh);
    alert.textContent = state?.error ?? "";
    usage.hidden = mission && Boolean(state) && !state.report;
    if (!state) usage.textContent = "Checking this account…";
    else display(state.report);
    dialog.querySelector(".account-help").hidden = !state || state.named || Boolean(state.error) || current.provider === "Antigravity";
    update();
  }, agents);
}
