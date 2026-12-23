export function stableVersion(value) {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);
}

export function newerVersion(candidate, installed) {
  if (!stableVersion(candidate) || !stableVersion(installed)) return false;
  const next = candidate.split(".").map(Number);
  const current = installed.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== current[i]) return next[i] > current[i];
  }
  return false;
}
