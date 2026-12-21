// Replies can name any address. Only a plain web page may leave the app, and
// the interface and the process that opens it apply the same rule.
export function webLink(raw) {
  if (typeof raw !== "string" || raw.length > 2048 || /[\s\\\p{Cc}\p{Cf}]/u.test(raw)) return;
  let url;
  try { url = new URL(raw); } catch { return; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return;
  return { href: url.href, host: url.host };
}
