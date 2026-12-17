export const durations = new Map([
  [15, "15 minutes"], [60, "1 hour"], [240, "4 hours"], [480, "8 hours"],
]);

export function connectionName(value) {
  if (typeof value !== "string" || !value.isWellFormed() || value.length > 40 ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return;
  return value.trim().normalize();
}
