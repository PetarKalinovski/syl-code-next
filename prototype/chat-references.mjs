import { referenceLimits, writersOf } from "../src/chat-references.mjs";
import { matchesChat, terms } from "../src/saved-search.mjs";
import { escape, icon } from "./icons.mjs";

export const signInName = ({ provider, account }) => provider + " · " + (account || "Current sign-in");

// The account each sign-in leads to now, by provider and label. The person
// behind a sign-in can change while its label stays.
const accounts = new Map();
async function checkAccounts(agents, providers) {
  await Promise.all(providers.map(async (provider) => {
    const { accounts: labels = [] } = await agents.accounts(provider).catch(() => ({}));
    const found = await Promise.all(["", ...labels].map(async (label) =>
      [label, (await agents.owner(provider, label).catch(() => ({}))).owner]));
    accounts.set(provider, new Map(found));
  }));
}

function accountOf(chat, provider) {
  const own = chat.agent?.account ?? "";
  const known = chat.owner && accounts.get(provider);
  if (!known || known.get(own) === chat.owner) return own;
  const other = [...known].find(([, owner]) => owner === chat.owner);
  // A sign-in that can't be checked right now keeps its label.
  return other ? other[0] : known.get(own) ? "An earlier sign-in" : own;
}

function describeWriter(chat, provider, receiver) {
  const names = writersOf(chat);
  if (!names.length) return { text: chat.legacy ? "Imported from Syl Code" : "Copied, writer not recorded" };
  const elsewhere = names.some((name) => name !== receiver.provider);
  // Nobody could say who was signed in when it was written.
  if (chat.unverified) return { other: elsewhere, text: "By " + names.join(" and ") + " · Account not known" };
  const account = accountOf(chat, provider);
  const to = receiver.owner ?? accounts.get(receiver.provider)?.get(receiver.account);
  const other = elsewhere || (chat.owner && to ? chat.owner !== to : account !== receiver.account);
  return { other, text: "By " + names.map((name) => name === provider ? signInName({ provider, account }) : name).join(" and ") };
}

// `rows` holds every chat that can be quoted. `toggle` adds or removes one and
// returns false when the message has no room for another.
export function pickReferences({ agents, rows, receiver, chosen, toggle, closed }) {
  const dialog = document.createElement("dialog");
  dialog.id = "reference-picker";
  dialog.setAttribute("aria-labelledby", "reference-title");
  dialog.innerHTML = `<div class="heading"><h2 id="reference-title">Reference a chat</h2>
      <button class="square" data-dismiss aria-label="Close chat picker">${icon("close", 16)}</button></div>
    <p>Chats you add are shared with <b>${escape(signInName(receiver))}</b> when you send this message.</p>
    <label class="find">${icon("search", 16)}<input type="search" aria-label="Find a chat" placeholder="Title, project or text" autocomplete="off"></label>
    <div class="reference-list" role="group" aria-label="Chats"></div>
    <small role="status"></small>
    <footer><small>The newest messages go first, up to ${referenceLimits.characters.toLocaleString("en-US")} characters in total.</small>
      <button class="confirm" data-dismiss>Done</button></footer>`;
  document.body.append(dialog);
  const search = dialog.querySelector("input"), list = dialog.querySelector(".reference-list"), status = dialog.querySelector("[role=status]");

  function describe(button) {
    const { chat, provider } = rows[button.dataset.index];
    const { text, other } = describeWriter(chat, provider, receiver);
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

  search.oninput = render;
  list.onclick = (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    status.textContent = toggle(rows[button.dataset.index].chat) === false
      ? `A message can quote up to ${referenceLimits.chats} chats. Remove one to add another.` : "";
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
  dialog.showModal();
  search.focus();
  const providers = [...new Set([receiver.provider, ...rows.filter(({ chat }) => chat.owner).map(({ provider }) => provider)])];
  checkAccounts(agents, providers).then(() => {
    for (const button of list.children) describe(button);
  });
}

// `name` is what this computer calls the chat, and `note` how much goes along.
const label = ({ name, note }) => `${icon("chat", 14)}<span><bdi class="clip">${escape(name)}</bdi><small>${escape(note)}</small></span>`;

export const stagedChips = (chips) => chips.map((chip) => `<span class="chat-chip" ${chip.gone ? "data-gone" : ""}>${label(chip)}
  <button type="button" data-action="drop-reference" data-key="${chip.key}" aria-label="Remove ${escape(chip.name)}" title="Remove">${icon("close", 14)}</button></span>`).join("");

export const sentChips = (chips) => !chips?.length ? "" : `<div class="chat-chips">${chips.map((chip) => chip.gone
  ? `<span class="chat-chip" data-gone>${label(chip)}</span>`
  : `<button type="button" class="chat-chip" data-action="open-reference" data-key="${chip.key}" title="Open this chat">${label(chip)}</button>`).join("")}</div>`;
