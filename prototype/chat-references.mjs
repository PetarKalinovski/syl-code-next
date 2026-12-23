import { referenceLimits, writersOf } from "../src/chat-references.mjs";
import { matchesChat, terms } from "../src/saved-search.mjs";
import { cliSignIn } from "./agent-choice.mjs";
import { escape, icon } from "./icons.mjs";

export const signInName = ({ provider, account }) => provider + " · " + (account || cliSignIn);

// What each sign-in leads to now, by provider and label. The person behind a
// sign-in can change while its label stays.
const accounts = new Map();
async function checkAccounts(agents, providers) {
  await Promise.all(providers.map(async (provider) => {
    const { accounts: labels = [] } = await agents.accounts(provider).catch(() => ({}));
    const found = await Promise.all(["", ...labels].map(async (label) =>
      [label, await agents.owner(provider, label).catch(() => ({}))]));
    accounts.set(provider, new Map(found));
  }));
}

// The name of the sign-in that leads to the account a chat uses, if one does.
function signInOf(chat, provider) {
  const own = chat.agent?.account ?? "", profile = chat.agent?.profile;
  const known = accounts.get(provider) ?? new Map();
  const leads = (label) => {
    const now = known.get(label);
    return chat.owner ? now?.owner === chat.owner : Boolean(profile) && now?.profile === profile;
  };
  return [own, ...known.keys()].find(leads);
}

function describeWriter(chat, provider, receiver) {
  const names = writersOf(chat.history);
  if (!names.length) return { text: chat.legacy ? "Imported from Syl Code" : "Copied, writer not recorded" };
  const label = signInOf(chat, provider);
  const own = chat.agent?.account ?? "";
  const known = accounts.get(provider), to = receiver.owner ?? accounts.get(receiver.provider)?.get(receiver.account)?.owner;
  const other = names.some((name) => name !== receiver.provider) ||
    (chat.owner && to ? chat.owner !== to : (label ?? own) !== receiver.account);
  // Only a "·" goes before the name of a sign-in, because one can have any words for a name.
  const signIn = label !== undefined ? signInName({ provider, account: label }) : "";
  const missing = !known && (chat.owner || chat.agent?.profile) ? "" : chat.owner && known?.get(own)?.owner ? ", from an earlier sign-in" : ", account not known";
  const by = "By " + names.map((name) => name === provider && !chat.mission && signIn || name).join(" and ");
  // A mission can change coordinators, so what it uses now may not have written all of it.
  return { other, text: by + (!signIn ? missing : chat.mission ? ", now with " + signIn : "") };
}

// `rows` holds every chat that can be quoted. `toggle` adds or removes one and
// returns false when the message has no room for another. A reply can arrive behind
// the dialog, so ask for the `receiver` and the `latest` state of a chosen chat.
export function pickReferences({ agents, rows, receiver, latest, chosen, toggle, closed }) {
  const dialog = document.createElement("dialog");
  dialog.id = "reference-picker";
  dialog.setAttribute("aria-labelledby", "reference-title");
  dialog.innerHTML = `<div class="heading"><h2 id="reference-title">Reference a chat</h2>
      <button class="square" data-dismiss aria-label="Close chat picker">${icon("close", 16)}</button></div>
    <p>Chats you add are shared with <b></b> when you send this message.</p>
    <label class="find">${icon("search", 16)}<input type="search" aria-label="Find a chat" placeholder="Title, project or text" autocomplete="off"></label>
    <div class="reference-list" role="group" aria-label="Chats"></div>
    <small role="status"></small>
    <footer><small>The newest messages go first, up to ${referenceLimits.characters.toLocaleString("en-US")} characters in total.</small>
      <button class="confirm" data-dismiss>Done</button></footer>`;
  document.body.append(dialog);
  const search = dialog.querySelector("input"), list = dialog.querySelector(".reference-list"), status = dialog.querySelector("[role=status]");

  function describe(button) {
    const { chat, provider } = rows[button.dataset.index];
    const { text, other } = describeWriter(chat, provider, receiver());
    button.querySelector(".writer").textContent = text;
    button.querySelector("em").hidden = !other;
  }

  function mark(button) {
    button.setAttribute("aria-pressed", String(chosen(rows[button.dataset.index].chat)));
  }

  function render() {
    const words = terms(search.value);
    list.innerHTML = rows.map(({ chat, name, place, fields }, index) => !matchesChat(words, fields, chat.history) ? "" :
      `<button data-index="${index}"><span><span class="clip" dir="auto">${escape(name)}</span>
        <small><span class="writer"></span> · ${escape(place)}</small></span><em>Other account</em>${icon("check", 16)}</button>`).join("");
    for (const button of list.children) {
      describe(button);
      mark(button);
    }
    list.scrollTop = 0;
    status.textContent = list.children.length ? "" : rows.length ? "No matching chats." : "No other chats on this computer have messages yet.";
  }

  function refresh() {
    dialog.querySelector("p b").textContent = signInName(receiver());
    for (const button of list.children) {
      describe(button);
      mark(button);
    }
  }

  search.oninput = render;
  list.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const row = Object.assign(rows[button.dataset.index], latest(rows[button.dataset.index].chat));
    status.textContent = toggle(row.chat) === false
      ? `A message can quote up to ${referenceLimits.chats} chats. Remove one to add another.` : "";
    describe(button);
    mark(button);
  };
  dialog.onkeydown = (event) => {
    if (event.isComposing || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    const buttons = [...list.children], index = buttons.indexOf(event.target);
    if (event.target !== search && index < 0) return;
    if (event.key === "Enter") {
      if (event.target !== search) return;
      event.preventDefault();
      if (buttons.length === 1 && !event.repeat) buttons[0].click();
      else buttons[0]?.focus();
      return;
    }
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
    (buttons[next] ?? search).focus();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog || event.target.closest("[data-dismiss]")) dialog.close();
  };
  dialog.onclose = () => {
    dialog.remove();
    closed();
  };
  render();
  refresh();
  dialog.showModal();
  search.focus();
  const signedIn = rows.filter(({ chat }) => chat.owner || chat.agent?.profile).map(({ provider }) => provider);
  checkAccounts(agents, [...new Set([receiver().provider, ...signedIn])]).then(refresh);
  return refresh;
}

// `name` is what this computer calls the chat, and `note` how much goes along.
const label = ({ name, note }) => `${icon("chat", 14)}<span><bdi class="clip">${escape(name)}</bdi><small>${escape(note)}</small></span>`;

export const stagedChips = (chips) => chips.map((chip) => `<span class="chat-chip" ${chip.gone ? "data-gone" : ""}>${label(chip)}
  <button type="button" data-action="drop-reference" data-key="${chip.key}" aria-label="Remove ${escape(chip.name)}" title="Remove">${icon("close", 14)}</button></span>`).join("");

export const sentChips = (chips) => !chips?.length ? "" : `<div class="chat-chips">${chips.map((chip) => chip.gone
  ? `<span class="chat-chip" data-gone>${label(chip)}</span>`
  : `<button type="button" class="chat-chip" data-action="open-reference" data-key="${chip.key}" title="Open this chat">${label(chip)}</button>`).join("")}</div>`;
