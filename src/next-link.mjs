const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const originPattern = new RegExp("^https://" + label + "\\." + label + "\\.ts\\.net:8899$");

// Check the original spelling before a URL parser can normalize it.
export function isNextOrigin(value) {
  return typeof value === "string" && originPattern.test(value) && URL.canParse(value);
}

export function parseNextLink(value) {
  if (typeof value !== "string") return null;
  const join = /\/#join=([A-Za-z0-9_-]{43})$/.exec(value);
  if (!join) return null;
  const origin = value.slice(0, join.index);
  return isNextOrigin(origin) ? { origin, token: join[1] } : null;
}
