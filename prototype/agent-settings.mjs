import { accessFor, editAccess, hasAgentHistory, newChatDefaults, settingsFor, taskAgent, validOptions } from "../src/agent-options.mjs";
import { escape, icon } from "./icons.mjs";
import { agentFields, bindAgentFields } from "./agent-choice.mjs";
import { amountLeft, currentLimits, resetTime, statusOf, windowName } from "./agent-status.mjs";

function describeUsage(report, status) {
  const number = new Intl.NumberFormat();
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const tokens = report?.input !== undefined
    ? number.format(report.input) + " input · " + number.format(report.output) + " output tokens"
    : report && "Token usage unknown";
  const limits = currentLimits(newest(report, status));
  return [report && "Last reply · " + time.format(report.time), tokens,
    ...(!limits.length ? ["Remaining limit unknown"] : limits.map((limit) =>
      [windowName(limit), amountLeft(limit) + " left", resetTime(limit)].filter(Boolean).join(" · ")))].filter(Boolean).join("\n");
}

// The last reply and the last look at the account both carry limits.
const newest = (report, status) => status?.limits && !(report?.limits.length && report.time > status.time) ? status : report;

// `moved` means the CLI is signed in to another account than the one that wrote this chat.
// `unverified` means nobody could say which account that was.
export function editAgentSettings({ agents, provider, chat, hasContent, moved, unverified, queued, verify, save, initial, pending, running }) {
  const mission = Boolean(chat.mission);
  const dialog = document.createElement("dialog");
  dialog.id = "agent-settings";
  dialog.setAttribute("aria-labelledby", "agent-title");
  const options = settingsFor(chat);
  const preset = pending?.options ?? options;
  const saved = taskAgent(pending?.provider ?? provider, preset);
  // What the user set here, for this chat and for one another account would start.
  const kept = { here: preset.remember, apart: newChatDefaults.remember };
  const place = () => !mission && separate() ? "apart" : "here";
  dialog.innerHTML = `<form autocomplete="off">
    <div class="heading"><h2 id="agent-title">${mission ? "Mission coordinator" : escape(initial?.provider ?? provider)}</h2>
      <button type="button" class="square" data-dismiss aria-label="Close settings">${icon("close", 16)}</button>
    </div>
    ${agentFields(mission ? "Provider" : "")}
    <p class="account-usage" role="status">Checking this account…</p>
    <p class="separate"></p>
    <label>Syl context for this chat<select name="context">
      <option value="none">This message only</option>
      <option value="last">Last two messages</option>
      <option value="recent">Up to 20 recent messages</option>
    </select></label>
    <p class="context-hint"></p>
    ${chat.project ? `<label class="check"><input type="checkbox" name="remember" ${preset.remember ? "checked" : ""}>Keep the agent’s session</label>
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
  context.value = preset.context ?? "recent";
  let forget = false;
  let choice;
  let refresh;
  // A different sign-in never receives this conversation. A different model of
  // the same one can carry on with it.
  const separate = () => hasContent && (moved || choice.provider !== provider || choice.account !== options.account ||
    (unverified && (choice.model !== options.model || choice.effort !== options.effort)) ||
    (options.profile ? options.profile !== choice.profile : !chat.unsent && hasAgentHistory(chat)));

  function update() {
    const branch = !mission && separate();
    const limited = context.value !== "recent";
    const unowned = choice.provider === "Antigravity";
    const restart = when?.value === "restart";
    const details = mission && !verify
      ? "The coordinator gets the brief and your chosen context. Changing providers, models or accounts starts a fresh session here. " +
        (restart ? "This resends the current message and keeps any file edits. " : "") +
        (queued ? "Queued messages will pause. " : "") + "Other tasks keep their settings."
      : "";
    dialog.querySelector(".separate").textContent = branch
      ? "This starts a new chat with what you typed" + (choice.provider === "Antigravity" ? "" : " and this chat as a reference you can remove") +
        (queued ? ". Queued messages stay here. It starts in " : ". It starts in ") +
        (accessFor(chat) === "Read only" ? "Read only" : "Auto") + " on this computer."
      : verify ? "Check the CLI sign-in for this chat. Verifying keeps your draft and queue here without sending messages or starting a task."
      : details || (queued ? "Queued messages use the new settings." : "");
    dialog.querySelector(".context-hint").textContent = context.value === "none"
      ? "Syl leaves out earlier messages. The agent still has its selected project access."
      : "Only this chat’s messages are included, up to 32,768 characters.";
    if (remember) {
      remember.disabled = limited || unowned || !choice.profile;
      remember.checked = !remember.disabled && kept[place()];
      dialog.querySelector(".remember-hint").textContent = limited
        ? "Shorter context starts each message without a session."
        : unowned ? "Antigravity can’t say who is signed in, so each message starts without a session."
        : "The agent still knows the files it read and the commands it ran. The CLI stores this on your computer.";
    }
    if (fresh) fresh.hidden = separate() || limited || !remember.checked;
    apply.disabled = !choice?.profile;
    apply.textContent = branch ? "Start new chat" : verify ? "Verify sign-in" :
      restart ? "Stop & restart" : running ? "Apply after reply" : "Save settings";
  }

  function display(report) {
    clearTimeout(refresh);
    const status = statusOf(choice.provider, choice.account);
    usage.textContent = describeUsage(report, status);
    const future = currentLimits(newest(report, status)).filter(({ reset }) => reset);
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
  if (remember) remember.onchange = () => {
    kept[place()] = remember.checked;
    update();
  };
  if (when) when.onchange = update;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!dialog.open || apply.disabled || !choice?.profile) return;
    const { provider: selected, ...fields } = choice;
    const value = { ...fields, context: context.value, remember: context.value === "recent" && kept[place()] };
    if (!validOptions(value)) {
      alert.textContent = "Enter a valid model ID or leave it blank for the CLI default.";
      return;
    }
    const previous = { context: "recent", ...options };
    const reset = forget || moved || selected !== provider || Object.keys(value).some((key) => previous[key] !== value[key]);
    const error = save(value, !mission && separate(), reset, selected, when?.value);
    if (typeof error === "string") alert.textContent = error;
    else dialog.close();
  };
  dialog.showModal();
  bindAgentFields(dialog, saved, (current, state) => {
    choice = current;
    clearTimeout(refresh);
    alert.textContent = state?.error ?? "";
    usage.hidden = Boolean(state) && !state.report && !(state.profile && statusOf(current.provider, current.account)?.limits);
    if (!state) usage.textContent = "Checking this account…";
    else display(state.report);
    update();
  }, { agents, start: initial ?? saved, editable: editAccess(chat) });
}
