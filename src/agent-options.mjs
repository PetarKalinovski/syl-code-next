export const localProviders = Object.freeze(["Codex", "Claude Code", "Antigravity"]);
// Shown until the CLI has listed its own models.
export const claudeModels = ["Opus", "Fable", "Sonnet", "Haiku"].map((name) => ({ id: name.toLowerCase(), name }));

export const agentDefaults = Object.freeze({
  model: "",
  effort: "",
  account: "",
  remember: false,
});

// A new chat keeps the agent's session, so a follow-up still knows the files
// it read and the commands it ran. Older chats keep the setting they had.
export const newChatDefaults = Object.freeze({ ...agentDefaults, remember: true });

// The setting stays with a chat wherever it goes. It only counts in a project
// and with every recent message, because a CLI session holds them all.
// Antigravity can't say who is signed in, so its sessions could be anyone's.
export function keepsSession({ remember, context = "recent" }, provider, project) {
  return remember && Boolean(project) && context === "recent" && provider !== "Antigravity";
}

export const settingsFor = (chat) => chat.agent ?? agentDefaults;

// What a message from this chat goes out with.
export function sendOptions(chat, provider) {
  const options = settingsFor(chat);
  return { ...options, remember: keepsSession(options, provider, chat.project) };
}

export function taskAgent(provider, { model, effort, account, profile }) {
  return { provider, model, effort, account, profile };
}

export function validTaskAgent(value) {
  if (!value || typeof value !== "object" || !localProviders.includes(value.provider) || !value.profile) return false;
  const { provider, ...options } = value;
  return Object.keys(options).length === 4 && validOptions({ ...options, remember: false }) &&
    (provider !== "Antigravity" || !options.account);
}

export const accessModes = ["Auto", "Full access", "Read only"];

// A mission's brief goes to its coordinator with every turn.
export const briefLimit = 16 * 1024;

export function validBrief(value) {
  return typeof value === "string" && value.trim().length > 0 && new TextEncoder().encode(value).length <= briefLimit;
}

export function validMission(value) {
  return value !== null && typeof value === "object" && Object.keys(value).length === 1 && validBrief(value.brief);
}

// Saved chats can still say "Ask to edit" or nothing. Both mean Auto.
export function accessFor(chat) {
  if (!chat.project) return "Read only";
  return accessModes.includes(chat.mode) ? chat.mode : "Auto";
}

// Edit access is false, "auto" (the CLI's own classifier approves each
// action) or "full" (nothing is approved).
export const editLevels = [false, "auto", "full"];

export function editAccess(chat) {
  return { Auto: "auto", "Full access": "full" }[accessFor(chat)] ?? false;
}

// A reviewed copy contains only roles and text, even after the user chooses
// a provider. Older local replies may predate profile binding.
export function hasAgentHistory(chat) {
  return Boolean(chat.agent?.profile || chat.agent?.account || chat.agentSession ||
    chat.history.some((message) => message.provider !== undefined));
}

const contextLevels = ["none", "last", "recent"];

// The agent should know that a reply didn't get to its end, also when it said nothing.
export const promptHistory = (history) => history.map((message) => message.ended ? { ...message,
  text: [message.text, message.ended === "Stopped" ? "[The user stopped this reply.]" : "[This reply failed before it was finished.]"]
    .filter(Boolean).join("\n\n") } : message);

// What an agent that keeps its session may not know: messages whose reply was stopped or failed.
// The CLI can have ended before it stored them.
export function sinceAnswer(history) {
  const messages = history.filter(({ task }) => !task);
  let from = messages.length;
  while (messages[from - 1]?.ended) from -= 2;
  return messages.slice(Math.max(from, 0));
}

export function chatContext(history, context = "recent") {
  if (context === "none" || !contextLevels.includes(context)) return [];
  if (context === "last") return history.slice(-2);
  return history.slice(-20);
}

const effortNames = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra" };
export const effortLevels = Object.keys(effortNames);
export const effortName = (level) => effortNames[level] ?? "";
// A reply names its model, which can be a 128-character ID, and its effort.
export const replyLabelLimit = 160;

// A model can stop short of the effort chosen for another one. Use the
// closest it has below that, and its own default if there is none.
export function fitEffort(effort, model) {
  if (!model?.efforts || model.efforts.includes(effort)) return effort;
  const most = effortLevels.indexOf(effort);
  return model.efforts.findLast((level) => effortLevels.indexOf(level) < most) ?? "";
}

export function validOptions(value) {
  return value !== null && typeof value === "object" &&
    Object.keys(value).every((key) => Object.hasOwn(agentDefaults, key) || key === "context" || key === "profile") &&
    (value.profile === undefined || (typeof value.profile === "string" && /^[a-f0-9]{64}$/.test(value.profile))) &&
    (value.context === undefined || (contextLevels.includes(value.context) &&
      (!value.remember || value.context === "recent"))) &&
    typeof value.model === "string" && /^(?:[\w][\w./:+-]{0,127})?$/.test(value.model) &&
    (value.effort === "" || effortLevels.includes(value.effort)) &&
    typeof value.account === "string" && /^[\w .-]{0,64}$/.test(value.account) &&
    typeof value.remember === "boolean";
}

export function validSessionId(id) {
  return typeof id === "string" &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);
}

export function validSession(value) {
  return value !== null && typeof value === "object" && Object.keys(value).length === 2 &&
    validSessionId(value.id) &&
    typeof value.scope === "string" && /^[a-f\d]{64}$/.test(value.scope);
}
