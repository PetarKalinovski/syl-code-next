import { localProviders } from "../src/agent-options.mjs";
import { amountLeft, currentLimits, level, refreshStatus, resetTime, statuses, statusOf, windowName } from "./agent-status.mjs";
import { escape, icon } from "./icons.mjs";

export const meter = (limit) => `<progress class="meter" data-level="${level(limit)}" max="100" value="${limit.remaining}" aria-hidden="true"></progress>`;

function section({ provider, accounts, status }, busy) {
  const limits = currentLimits(status);
  const names = accounts.filter(Boolean);
  const plan = status?.plan && status.plan[0].toUpperCase() + status.plan.slice(1);
  const note = !status ? (busy ? "Checking…" : "Usage isn’t available.") : status.error && !limits.length ? status.error :
    !limits.length ? "This sign-in reports no limits." : "";
  const { count, expires } = status?.resets ?? {};
  return `<section aria-label="${escape([provider, ...names].join(" · "))}">
    <h3>${escape(provider)}${names.length ? `<span>${escape(names.join(", "))}</span>` : ""}${plan ? `<small>${escape(plan)}</small>` : ""}</h3>
    ${limits.map((limit) => `<div class="limit"><span>${escape(windowName(limit))}</span>${meter(limit)}
      <strong>${amountLeft(limit)} left</strong><small>${escape(resetTime(limit))}</small></div>`).join("")}
    ${note ? `<p>${escape(note)}</p>` : ""}
    ${status?.error && limits.length ? `<p>${escape(status.error)} These are the last known numbers.</p>` : ""}
    ${count ? `<p>${count === 1 ? "1 free reset" : count + " free resets"} available${expires
      ? " until " + new Date(expires).toLocaleDateString(undefined, { day: "numeric", month: "long" }) : ""}. Use it in ${escape(provider)}.</p>` : ""}
  </section>`;
}

export function showUsage(agents) {
  const dialog = document.createElement("dialog");
  dialog.id = "usage";
  dialog.setAttribute("aria-labelledby", "usage-title");
  dialog.innerHTML = `<div class="heading"><h2 id="usage-title">Usage</h2>
      <button class="square" data-refresh aria-label="Check again" title="Check again">${icon("refresh", 16)}</button>
      <button class="square" data-dismiss aria-label="Close usage">${icon("close", 16)}</button></div>
    <div class="accounts"></div>
    <small role="status"></small>`;
  document.body.append(dialog);
  const get = (s) => dialog.querySelector(s);
  const refresh = get("[data-refresh]");
  let signIns = localProviders.map((provider) => ({ provider, account: "" }));
  let busy = true;

  function render() {
    // Several labels can lead to one account. Show it once with every label.
    const rows = [];
    for (const { provider, account } of signIns) {
      const status = statusOf(provider, account);
      // A CLI that isn't here has nothing to show, unless it was here before.
      if (status?.missing && !status.limits?.length) continue;
      const same = status?.who && rows.find((row) => row.status?.who === status.who && row.provider === provider);
      if (same) same.accounts.push(account);
      else rows.push({ provider, accounts: [account], status });
    }
    get(".accounts").innerHTML = rows.map((row) => section(row, busy)).join("") || "<p>Install and sign in to Codex, Claude Code or Antigravity to see usage here.</p>";
    const times = rows.map(({ status }) => status?.time).filter(Boolean);
    get("[role=status]").textContent = busy ? "Checking…" : times.length
      ? "Checked at " + new Date(Math.min(...times)).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
    refresh.disabled = busy;
  }

  async function check(age) {
    busy = true;
    render();
    const lists = await Promise.all(localProviders.map(async (provider) => {
      const { accounts = [] } = await agents.accounts(provider).catch(() => ({}));
      return ["", ...accounts].map((account) => ({ provider, account }));
    }));
    signIns = lists.flat();
    render();
    await Promise.all(signIns.map(({ provider, account }) => refreshStatus(agents, provider, account, age)));
    busy = false;
    if (dialog.isConnected) render();
  }

  statuses.addEventListener("changed", render);
  refresh.onclick = () => check(0);
  get("[data-dismiss]").onclick = () => dialog.close();
  dialog.onclick = (event) => { if (event.target === dialog) dialog.close(); };
  dialog.onclose = () => {
    statuses.removeEventListener("changed", render);
    dialog.remove();
  };
  dialog.showModal();
  get("[data-dismiss]").focus();
  check(60_000);
}
