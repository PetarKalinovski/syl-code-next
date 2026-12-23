import { oneAccount, referenceLimits, writersOf } from "../src/chat-references.mjs";
import { matchesChat, terms } from "../src/saved-search.mjs";
import { cliSignIn } from "./agent-choice.mjs";
import { escape, icon } from "./icons.mjs";

// Repeated spaces would look like one, and hide which of two accounts is meant.
export const signInName = ({ provider, account }) =>
  provider + " · " + (account.replace(/ {2,}/g, (spaces) => "␣".repeat(spaces.length)) || cliSignIn);

// What each sign-in leads to now, by provider and label. The person behind one
// can change while its label stays, so each dialog asks again and doesn't name
// an account until it knows.
function checkAccounts(agents, providers, accounts) {
  return Promise.all(providers.map(async (provider) => {
    const { accounts: labels = [] } = await agents.accounts(provider).catch(() => ({}));
    const found = await Promise.all(["", ...labels].map(async (label) =>
      [label, await agents.owner(provider, label).catch(() => ({}))]));
    accounts.set(provider, new Map(found));
  }));
}

// Whether a sign-in leads to the account a chat uses. It has a profile where the
// owner alone doesn't tell accounts apart.
const isKnown = (signIn) => Boolean(signIn?.owner || signIn?.profile);
const leadsTo = (signIn, { owner, agent }) => isKnown(signIn) && signIn.owner === owner &&
  (!signIn.profile || signIn.profile === agent?.profile);

// The name of the sign-in that leads to the account a chat uses, if one does.
const signInOf = (chat, known) => chat.unverified ? undefined :
  [chat.agent?.account ?? "", ...known.keys()].find((label) => leadsTo(known.get(label), chat));

function describeWriter(chat, provider, receiver, accounts) {
  const names = writersOf(chat.history);
  if (!names.length) return { text: chat.legacy ? "Imported from Syl Code" : "Copied, writer not recorded" };
  const own = chat.agent?.account ?? "";
  const known = accounts.get(provider), to = accounts.get(receiver.provider)?.get(receiver.account);
  const label = known && signInOf(chat, known);
  const other = names.some((name) => name !== receiver.provider) ||
    (chat.owner && isKnown(to) ? !leadsTo(to, chat) : (label ?? own) !== receiver.account);
  // Only a "·" goes before the name of a sign-in, because one can have any words for a name.
  const by = (account) => "By " + names.map((name) => name === provider && account || name).join(" and ");
  if (label !== undefined) {
    const signIn = signInName({ provider, account: label });
    return { other, text: oneAccount(chat) ? by(signIn) : by() + ", now with " + signIn };
  }
  const open = !known && !chat.unverified && (chat.owner || chat.agent?.profile);
  const now = known?.get(own)?.owner;
  return { other, text: by() + (open ? ", checking the account" :
    chat.owner && now && now !== chat.owner ? ", from an earlier sign-in" : ", account not known") };
}

// `chats` lists every chat that can be quoted and `receiver` says who gets them.
// `toggle` adds or removes one and returns false when the message has no room for
// another. Call the returned function when a reply arrives behind the dialog.
export function pickReferences({ agents, chats, receiver, chosen, toggle, closed }) {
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
  const accounts = new Map(), asked = new Set();
  // Rows keep their place while the dialog is open, so none moves under the pointer.
  const rows = [], places = new Map();
  const search = dialog.querySelector("input"), list = dialog.querySelector(".reference-list"), status = dialog.querySelector("[role=status]");

  function describe(button) {
    const { chat, provider, place } = rows[button.dataset.index];
    const { text, other } = describeWriter(chat, provider, receiver(), accounts);
    button.querySelector("small").textContent = text + " · " + place;
    button.querySelector("em").hidden = !other;
  }

  function mark(button) {
    button.setAttribute("aria-pressed", String(chosen(rows[button.dataset.index].chat)));
  }

  // Shows the chats that match by now, below those that are already there.
  function refresh() {
    for (const row of chats()) {
      const key = JSON.stringify([row.chat.machineId, row.chat.id]);
      if (!places.has(key)) places.set(key, places.size);
      rows[places.get(key)] = row;
    }
    dialog.querySelector("p b").textContent = signInName(receiver());
    const words = terms(search.value), listed = new Set([...list.children].map(({ dataset }) => dataset.index));
    list.insertAdjacentHTML("beforeend", rows.map(({ chat, name, fields }, index) =>
      listed.has(String(index)) || !matchesChat(words, fields, chat.history) ? "" :
        `<button data-index="${index}"><span><span class="clip" dir="auto">${escape(name)}</span>
          <small></small></span><em>Other account</em>${icon("check", 16)}</button>`).join(""));
    for (const button of list.children) {
      describe(button);
      mark(button);
    }
    const empty = ["No other chats on this computer have messages yet.", "No matching chats."];
    if (!list.children.length) status.textContent = empty[Number(rows.length > 0)];
    else if (empty.includes(status.textContent)) status.textContent = "";
    // A reply can bring the first chat of a provider, or a mission's next coordinator.
    const signedIn = rows.filter(({ chat }) => chat.owner || chat.agent?.profile).map(({ provider }) => provider);
    const unchecked = [...new Set([receiver().provider, ...signedIn])].filter((provider) => !asked.has(provider));
    if (!unchecked.length) return;
    for (const provider of unchecked) asked.add(provider);
    checkAccounts(agents, unchecked, accounts).then(refresh);
  }

  search.oninput = () => {
    list.replaceChildren();
    status.textContent = "";
    refresh();
    list.scrollTop = 0;
  };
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
  refresh();
  dialog.showModal();
  search.focus();
  return refresh;
}

// `name` is what this computer calls the chat, and `note` how much goes along.
const label = ({ name, note }) => `${icon("chat", 14)}<span><bdi class="clip">${escape(name)}</bdi><small>${escape(note)}</small></span>`;

export const stagedChips = (chips) => chips.map((chip) => `<span class="chat-chip" ${chip.gone ? "data-gone" : ""}>${label(chip)}
  <button type="button" data-action="drop-reference" data-key="${chip.key}" aria-label="Remove ${escape(chip.name)}" title="Remove">${icon("close", 14)}</button></span>`).join("");

export const sentChips = (chips) => !chips?.length ? "" : `<div class="chat-chips">${chips.map((chip) => chip.gone
  ? `<span class="chat-chip" data-gone>${label(chip)}</span>`
  : `<button type="button" class="chat-chip" data-action="open-reference" data-key="${chip.key}" title="Open this chat">${label(chip)}</button>`).join("")}</div>`;
