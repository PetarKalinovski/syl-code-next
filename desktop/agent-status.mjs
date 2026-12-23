import { createHmac, randomBytes } from "node:crypto";
import { NotInstalled, readStatus } from "../src/agent-status.mjs";
import { mergeLimits, newestLimits } from "../src/agent-usage.mjs";
import { ownerKey, profileKey } from "./agent-accounts.mjs";

const minute = 60_000;
// Two labels can lead to one account. The page only learns that they match.
const secret = randomBytes(32);
const sameAs = (provider, who) => who ? createHmac("sha256", secret).update(JSON.stringify([provider, who])).digest("hex") : undefined;

// When a number was true. A read counts from its start, because a reply that
// ends during it knows better.
const dated = (limits, time) => limits?.map((limit) => ({ ...limit, time }));

// What the page gets to see of a sign-in.
const shown = ({ label, profile, who, models, standard, limits, plan, resets, time, error, missing }) =>
  ({ label, profile, who, models, standard, limits, plan, resets, time, error, missing });

// Remember what each sign-in reported. Reads start a CLI, so a provider gets
// one at a time and callers share the one that is running.
export function agentStatus(accounts, { read: ask = readStatus, now = Date.now, patience = 2_500 } = {}) {
  const known = new Map();
  const running = new Map();

  function remember(profile, entry) {
    known.delete(profile);
    known.set(profile, entry);
    if (known.size > 32) known.delete(known.keys().next().value);
    return entry;
  }

  // Another account is behind this sign-in now. What the one before reported
  // stays with another label that leads there.
  function forget(entry) {
    const other = entry.who && [...known.values()].find((other) => other !== entry && other.who === entry.who);
    if (other) Object.assign(other, newestLimits(other, known.values()));
    for (const key of ["who", "owner", "limits", "plan", "resets", "time", "error", "missing", "tried"]) delete entry[key];
  }

  // Ask the CLI once. A reply that ends in the meantime can come from another
  // account than the CLI named. Then the result is true and nothing is kept.
  async function read(entry, provider, label, account) {
    delete entry.reported;
    const began = now();
    const before = entry.who;
    const { who, owner = who, refused, ...status } = await ask(provider, account?.path);
    const current = await accounts.resolve(provider, label, account);
    if (profileKey(provider, label, current) !== entry.profile) throw new Error("The sign-in changed.");
    const { limits, plan, resets, time, reported } = entry;
    for (const key of ["error", "missing", "limits", "plan", "resets"]) delete entry[key];
    Object.assign(entry, status, { who: sameAs(provider, who), owner: owner ? ownerKey(provider, owner) : "", time: began,
      ...(status.limits && { limits: dated(status.limits, began) }) });
    // The CLI answered, but not about usage. Its last numbers still stand for the same account.
    if (refused) {
      entry.error = provider + " didn’t share its limits.";
      if (limits && before === entry.who) Object.assign(entry, { limits, time, ...(plan && { plan }), ...(resets && { resets }) });
    }
    if (!reported) return false;
    if (reported.owner !== undefined && reported.owner !== entry.owner) {
      forget(entry);
      return true;
    }
    // A reply that ended while the CLI was answering knows better.
    if (reported.owner !== undefined || !before || before === entry.who) entry.limits = mergeLimits(entry.limits, reported.limits);
    return false;
  }

  async function check(provider, label, age = 5 * minute) {
    const account = await accounts.resolve(provider, label);
    const profile = profileKey(provider, label, account);
    const entry = known.get(profile) ?? remember(profile, { profile });
    Object.assign(entry, { provider, label });
    for (const [id, other] of known) {
      if (id === profile || other.provider !== provider || other.label !== label) continue;
      forget(other);
      known.delete(id);
    }
    // A CLI that just failed gets a minute before the next try.
    if (entry.pending || now() - (entry.tried ?? -Infinity) < (entry.error ? Math.min(age, minute) : age))
      return entry.pending ?? entry;
    const turn = (running.get(provider) ?? Promise.resolve()).then(async () => {
      try {
        if (await read(entry, provider, label, account)) await read(entry, provider, label, account);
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
    // Another label of the same account can have learned more. A page that just
    // loaded knows only the label it asks for, so it gets what they reported too.
    async check(...args) {
      const entry = await check(...args);
      const same = entry.who ? [...known.values()].filter((other) => other !== entry && other.who === entry.who) : [];
      return { ...shown(entry), ...(same.length && { same: same.map(shown) }) };
    },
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
    // cover fewer windows. `owner` says who was signed in for it, unless the
    // profile already does.
    update(profile, limits = [], owner) {
      const entry = known.get(profile) ?? remember(profile, { profile });
      const newer = dated(limits, now());
      const { reported } = entry;
      entry.reported = { owner, limits: mergeLimits(reported?.owner === owner ? reported?.limits : [], newer) };
      // Another account can be signed in without a trace. What is known belongs
      // to the one before, so the next look asks again.
      if (owner !== undefined && (entry.owner ??= owner) !== owner) forget(entry);
      else if (newer.length) {
        entry.limits = mergeLimits(entry.limits, newer);
        entry.time ??= now();
      }
    },
  };
}
