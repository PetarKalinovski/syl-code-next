import { createHmac, randomBytes } from "node:crypto";
import { NotInstalled, readStatus } from "../src/agent-status.mjs";
import { profileKey } from "./agent-accounts.mjs";

const minute = 60_000;
// Two labels can lead to one account. The page only learns that they match.
const secret = randomBytes(32);
const sameAs = (who) => who ? createHmac("sha256", secret).update(who).digest("hex") : undefined;

// Newer numbers replace the same window and add one that was missing.
function merge(limits = [], newer = []) {
  const same = (a) => (b) => a.minutes === b.minutes && a.scope === b.scope;
  return [...limits.map((limit) => newer.find(same(limit)) ?? limit), ...newer.filter((limit) => !limits.some(same(limit)))]
    .sort((a, b) => Boolean(a.scope) - Boolean(b.scope) || (a.scope ? 0 : a.minutes - b.minutes));
}

// Remember what each sign-in reported. Reads start a CLI, so a provider gets
// one at a time and callers share the one that is running.
export function agentStatus(accounts, { read = readStatus, now = Date.now, patience = 2_500 } = {}) {
  const known = new Map();
  const running = new Map();

  function remember(profile, entry) {
    known.delete(profile);
    known.set(profile, entry);
    if (known.size > 32) known.delete(known.keys().next().value);
    return entry;
  }

  async function check(provider, label, age = 5 * minute) {
    const account = await accounts.resolve(provider, label);
    const profile = profileKey(provider, label, account);
    const entry = known.get(profile) ?? remember(profile, { profile });
    // A CLI that just failed gets a minute before the next try.
    if (entry.pending || now() - (entry.tried ?? -Infinity) < (entry.error ? Math.min(age, minute) : age))
      return entry.pending ?? entry;
    const before = entry.who;
    const turn = (running.get(provider) ?? Promise.resolve()).then(async () => {
      delete entry.reported;
      try {
        const { who, refused, ...status } = await read(provider, account?.path);
        const current = await accounts.resolve(provider, label, account);
        if (profileKey(provider, label, current) !== profile) throw new Error("The sign-in changed.");
        const owner = sameAs(who);
        const { limits, plan, resets, time } = entry;
        for (const key of ["error", "missing", "limits", "plan", "resets"]) delete entry[key];
        Object.assign(entry, status, { who: owner, time: now() });
        // The CLI answered, but not about usage. Its last numbers still stand for the same account.
        if (refused) {
          entry.error = provider + " didn’t share its limits.";
          if (limits && before === owner) Object.assign(entry, { limits, time, ...(plan && { plan }), ...(resets && { resets }) });
        }
        // A reply that ended while the CLI was answering knows better.
        if (entry.reported && (!before || before === owner)) entry.limits = merge(entry.limits, entry.reported);
      } catch (error) {
        entry.error = error instanceof NotInstalled ? error.message : provider + " didn’t answer.";
        entry.missing = error instanceof NotInstalled;
      }
      entry.tried = now();
      delete entry.pending;
      return entry;
    });
    entry.pending = turn;
    running.set(provider, turn);
    return turn;
  }

  return {
    check,
    // A model list shouldn't wait for a CLI that hangs. The caller has its own
    // names to show until this one is ready.
    async models(provider, label) {
      const late = Promise.withResolvers();
      const timer = setTimeout(late.resolve, patience);
      const entry = await Promise.race([check(provider, label, 60 * minute).catch(() => undefined), late.promise]);
      clearTimeout(timer);
      return entry?.models?.length ? entry.models : undefined;
    },
    // A reply can report limits too. They are newer than the last read, but
    // cover fewer windows.
    update(profile, limits) {
      if (!limits?.length) return;
      const entry = known.get(profile) ?? remember(profile, { profile });
      entry.limits = merge(entry.limits, limits);
      entry.time ??= now();
      entry.reported = merge(entry.reported, limits);
    },
  };
}
