// Only accept counts from the terminal provider event. CLI diagnostics, message
// contents and percentages inferred from token counts are not account limits.
function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function readLimit(provider, data) {
  if (!data || typeof data !== "object") return;
  const codex = provider === "Codex";
  const used = codex ? data.used_percent : data.utilization;
  const scale = codex ? 100 : 1;
  const reset = codex ? data.resets_at : data.resetsAt;
  if (!Number.isFinite(used) || used < 0 || used > scale ||
      !count(reset) || reset === 0 || reset > 8_640_000_000_000) return;
  const window = codex ? data.window_minutes : ({
    five_hour: 300, seven_day: 10080,
  })[data.rateLimitType];
  if (!count(window) || !window || window > 60 * 24 * 365) return;
  const percent = used * (100 / scale);
  // 0.55 * 100 is slightly above 55. Keep exact hundredths without rounding fractional usage.
  const whole = Math.round(percent);
  const remaining = 100 - (!codex && whole / 100 === used ? whole : percent);
  return { minutes: window, remaining, reset: reset * 1000 };
}

export function readUsage(provider, event, limit) {
  const { input_tokens: input, output_tokens: output } = event.usage ?? {};
  const tokens = count(input) && count(output) ? { input, output } : undefined;
  const limits = provider === "Codex"
    ? [event.rate_limits?.primary, event.rate_limits?.secondary].map((entry) => readLimit(provider, entry)).filter(Boolean)
    : limit ? [limit] : [];
  if (tokens || limits.length) return { ...tokens, limits };
}

// Several labels can lead to one account. Its limits are the newest that any of
// them learned, so every place shows the same ones.
export function newestLimits(own, known) {
  if (!own?.who) return own;
  const same = [...known].filter(({ who }) => who === own.who);
  // A CLI that failed without any numbers says nothing about them.
  const answers = same.filter(({ limits, error }) => limits || !error);
  if (!answers.length) return own;
  const last = answers.reduce((a, b) => b.time > a.time ? b : a);
  const { plan, resets, time, error, missing } = last;
  // A reply can have reported a window since.
  const since = same.flatMap(({ limits = [] }) => limits.filter((limit) => limit.time > time)).sort((a, b) => a.time - b.time);
  const limits = since.reduce((all, limit) => mergeLimits(all, [limit]), last.limits);
  return { ...own, limits, plan, resets, time, error, missing };
}

// Newer numbers replace the same window and add one that was missing.
export function mergeLimits(limits = [], newer = []) {
  const same = (a) => (b) => a.minutes === b.minutes && a.scope === b.scope;
  return [...limits.map((limit) => newer.find(same(limit)) ?? limit), ...newer.filter((limit) => !limits.some(same(limit)))]
    .sort((a, b) => Boolean(a.scope) - Boolean(b.scope) || (a.scope ? 0 : a.minutes - b.minutes));
}
