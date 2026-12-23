import { effortLevels, effortName, fitEffort, localProviders } from "../src/agent-options.mjs";
import { accountField, bindAccount } from "./agent-choice.mjs";
import { amountLeft, describeModel, effective, refreshStatus, resetTime, statuses, statusOf, tightest, level, windowName } from "./agent-status.mjs";
import { escape, icon } from "./icons.mjs";

// The dialog is narrow, so the strip shortens one name.
const shortEffort = (value) => value === "xhigh" ? "X-high" : effortName(value);

// `apply` returns an error to show, or true once this chat uses the choice.
// Anything else means the choice opened somewhere else.
export function modelPicker({ anchor, agents, initial, editable, mission, separate, apply, settings, usage, picked }) {
  const dialog = document.createElement("dialog");
  dialog.id = "model-picker";
  dialog.setAttribute("aria-labelledby", "model-title");
  dialog.innerHTML = `<div class="heading"><h2 id="model-title">${mission ? "Mission coordinator" : "Choose model"}</h2>
      <button class="square" data-dismiss aria-label="Close model picker">${icon("close", 16)}</button></div>
    <div class="providers" role="group" aria-label="Provider">${localProviders.map((name) =>
      `<button data-provider="${name}" ${name === "Antigravity" && !editable ? 'disabled aria-describedby="needs-project"' : ""}>${name}</button>`).join("")}</div>
    ${!editable ? '<small id="needs-project">Antigravity needs a project with Auto or Full access.</small>' : ""}
    <div class="account">${accountField}</div>
    <label class="model-search">${icon("search", 15)}<input type="search" aria-label="Find a model" placeholder="Find a model" autocomplete="off"><small></small></label>
    <div class="model-list" role="group" aria-label="Models"></div>
    <small role="status"></small>
    <div class="efforts" role="group" aria-label="Reasoning effort"><span>Effort</span><div></div></div>
    <small class="consequence"></small>
    <div class="more"><button class="limit" hidden></button>
      <button data-action="agent-settings">More settings${icon("right", 14)}</button></div>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const list = get(".model-list"), search = get("input"), status = get("[role=status]");
  const buttons = dialog.querySelectorAll("[data-provider]");
  const footer = get("[data-action=agent-settings]");
  const message = get(".consequence");
  const strip = get(".efforts"), limit = get(".limit");
  let provider;
  let account;
  let state;
  let options;
  let settled = false;
  // What the next choice will use. It starts as this chat's own effort.
  let effort = "";
  const current = () => provider === initial.provider && account === initial.account &&
    (!initial.profile || state?.profile === initial.profile);
  // An effort goes along only to a model known to have it or one below it.
  function choice(model) {
    const entry = options?.find(({ id }) => id === model);
    const keep = current() && model === initial.model;
    return { provider, model, account, profile: state?.profile,
      effort: !model ? "" : entry?.efforts ? fitEffort(effort, entry) : keep ? effort : "" };
  }

  function row({ id, name, note }) {
    const active = current() && id === initial.model;
    return `<button data-model="${escape(id)}" title="${escape(id || "Use the default from " + provider)}" aria-label="${escape(name)}"
      ${note ? `aria-description="${escape(note)}"` : ""} aria-pressed="${active}" ${state?.profile ? "" : "disabled"}><span>${escape(name)}${
      note ? `<small>${escape(note)}</small>` : ""}</span>${active ? icon("check", 16) : ""}</button>`;
  }

  // Levels of the model in use, or every level this provider's models have.
  // They can't be used before the CLI has listed them.
  function renderEffort() {
    const uses = effective(provider, current() ? { ...initial, effort } : { account, effort }, editable);
    const known = current() ? options?.find(({ id }) => id === uses.id)?.efforts : options?.flatMap(({ efforts }) => efforts ?? []);
    const loading = !known?.length && !settled;
    const levels = effortLevels.filter((value) => loading ? value !== "ultra" : known?.includes(value));
    strip.hidden = !levels.length;
    const shown = effort || (current() ? uses.effort : "");
    strip.lastElementChild.innerHTML = levels.map((value) => `<button data-effort="${value}" aria-label="${effortName(value)}" ${loading ? "disabled" : ""}
      aria-pressed="${value === shown}" ${!effort && value === shown ? 'title="Default for this model"' : ""}>${shortEffort(value)}</button>`).join("");
  }

  function renderLimit() {
    const uses = effective(provider, current() ? initial : { account }, editable);
    const least = tightest(statusOf(provider, account), uses);
    limit.hidden = !least;
    if (!least) return;
    limit.dataset.level = level(least);
    limit.innerHTML = icon("gauge", 15) + escape(`${windowName(least)} · ${amountLeft(least)} left`);
    limit.title = [resetTime(least), "Show usage for every account"].filter(Boolean).join(". ");
  }

  function render() {
    const query = search.value.toLowerCase().trim().split(/\s+/);
    const usual = describeModel(effective(provider, { account }, editable));
    const rows = [{ id: "", name: "Default", note: usual ? usual + (editable ? ", set in " + provider : "")
      : settled && options?.length ? provider + " doesn’t say which model this is" : "" }, ...(options ?? [])];
    if (current() && initial.model && !rows.some((item) => item.id === initial.model))
      rows.push({ id: initial.model, name: initial.model });
    const matches = rows.filter(({ id, name, note = "" }) => query.every((word) => [name, id, note].join(" ").toLowerCase().includes(word)));
    const older = matches.filter((item) => item.older);
    list.innerHTML = matches.filter((item) => !item.older).map(row).join("") +
      (older.length ? `<h3>Older models</h3>${older.map(row).join("")}` : "");
    list.scrollTop = 0;
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    status.textContent = state?.error || (!state ? "Checking account…" : !options ? "Loading models…" :
      !matches.length ? "No matching models." : !options.length ? "Model list unavailable. Use the default or enter a model ID in More settings." : "");
    message.textContent = mission ? "Changing models starts a fresh session in this mission. Queued messages will pause." :
      separate && provider && (provider !== initial.provider || account !== initial.account || !initial.profile)
        ? "Picking one starts a new chat with what you typed." + (provider === "Antigravity" ? "" : " This chat comes along as a reference you can remove.") : "";
    footer.disabled = !state;
    renderEffort();
    renderLimit();
  }

  const selectAccount = bindAccount(dialog, agents, (label, result) => {
    account = label;
    state = result;
    get(".account").hidden = get("[name=account]").options.length === 1 && !state?.error;
    render();
  }, (models, done = false) => {
    options = models;
    settled = done;
    render();
  });

  function select(name) {
    provider = name;
    search.value = "";
    effort = provider === initial.provider ? initial.effort : "";
    for (const el of buttons) el.setAttribute("aria-pressed", String(el.dataset.provider === provider));
    selectAccount({ provider, account: provider === initial.provider ? initial.account : "" });
  }

  for (const button of buttons) button.onclick = () => select(button.dataset.provider);
  search.oninput = render;
  dialog.onkeydown = (event) => {
    if (event.target !== search && !event.target.matches("[data-model]")) return;
    const rows = [...list.querySelectorAll("button:enabled")];
    if (!rows.length || event.isComposing) return;
    if (event.key === "Enter" && event.target === search) {
      event.preventDefault();
      if (rows.length === 1) rows[0].click();
      else rows[0].focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = rows.indexOf(event.target);
      const next = event.key === "ArrowDown" ? index + 1 : index < 0 ? rows.length - 1 : index - 1;
      (rows[next] ?? search).focus();
    }
  };
  list.onclick = (event) => {
    const row = event.target.closest("[data-model]");
    if (!row || row.disabled || !state?.profile) return;
    const result = apply(choice(row.dataset.model));
    if (typeof result === "string") status.textContent = result;
    else {
      dialog.close();
      picked();
    }
  };
  // Effort for the model in use applies at once and leaves the list open, so a
  // different model can follow. For another provider it waits for that model.
  strip.onclick = (event) => {
    const value = event.target.closest("[data-effort]")?.dataset.effort;
    if (!value || !state?.profile) return;
    effort = value;
    if (current()) {
      const result = apply({ ...choice(initial.model), effort });
      if (typeof result === "string") return void (status.textContent = result);
      if (!result) return dialog.close();
      initial = { ...initial, effort };
    }
    renderEffort();
    strip.querySelector('[data-effort="' + value + '"]')?.focus();
  };
  limit.onclick = () => {
    dialog.close();
    usage();
  };
  footer.onclick = () => {
    dialog.close();
    // Opening settings changes nothing, so an effort chosen for Default goes along.
    settings(current() ? { ...choice(initial.model), effort } : choice(""));
  };
  get("[data-dismiss]").onclick = () => dialog.close();
  dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };
  const update = () => { if (state) render(); };
  statuses.addEventListener("changed", update);
  dialog.onclose = () => {
    statuses.removeEventListener("changed", update);
    dialog.remove();
  };
  const { left, top } = anchor.getBoundingClientRect();
  dialog.style.setProperty("--anchor-x", left + "px");
  dialog.style.setProperty("--anchor-bottom", (window.innerHeight - top + 6) + "px");
  dialog.showModal();
  select(initial.provider);
  for (const name of localProviders) if (name !== provider) refreshStatus(agents, name);
  if (matchMedia("(min-width: 681px)").matches) search.focus();
  else get('[aria-pressed="true"]')?.focus();
}
