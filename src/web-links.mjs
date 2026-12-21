const limit = 2048;

// Replies can name any address. Only a plain web page may leave the app, and
// the interface and the process that opens it apply the same rule.
export function webLink(raw) {
  if (typeof raw !== "string" || raw.length > limit || /[\s\\\p{Cc}\p{Cf}]/u.test(raw)) return;
  let url;
  try { url = new URL(raw); } catch { return; }
  // Encoding can lengthen an address, and the next check reads the encoded one.
  if (url.href.length > limit) return;
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return;
  return { href: url.href, host: url.host };
}
