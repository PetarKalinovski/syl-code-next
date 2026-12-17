export const durations = new Map([
  [15, "15 minutes"], [60, "1 hour"], [240, "4 hours"], [480, "8 hours"],
]);
export const maxLinkedDevices = 8;

export const computers = [
  ["fedora-1", "Fedora", "desktop"],
  ["petars-macbook-pro", "MacBook", "laptop"],
  ["pi", "Pi", "pi"],
];

// The gateway reports the list snapshot, not the time of each saved message.
export function snapshotTime(value) {
  let at;
  if (typeof value === "number") {
    at = Math.round(value < 1e11 ? value * 1000 : value);
  } else if (typeof value === "string" && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(value)) {
    // Date.parse can roll February 31 into March. Check the day before applying the offset.
    const date = new Date(value.slice(0, 10));
    if (date.getUTCDate() !== Number(value.slice(8, 10))) return null;
    at = Date.parse(value);
  }
  return Number.isSafeInteger(at) && at > 0 && at <= Date.now() ? at : null;
}

export function savedList(at) {
  if (!at) return "Saved list · Sync time unknown";
  const minutes = Math.floor((Date.now() - at) / 60_000);
  const age = minutes < 1 ? "Just now" : minutes < 60 ? minutes + "m ago" :
    minutes < 1440 ? Math.floor(minutes / 60) + "h ago" : Math.floor(minutes / 1440) + "d ago";
  return "Saved list · " + age + (minutes >= 60 ? " · Stale" : "");
}

export function connectionName(value) {
  if (typeof value !== "string" || !value.isWellFormed() || value.length > 40 ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return;
  return value.trim().normalize();
}
