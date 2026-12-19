const disallowed = /[\\?#:%\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const secret = /^(?:auth\.json|tokens?\.json|credentials(?:\..*)?|secrets(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx))$/i;

// Absolute host paths can bypass workspace checks on the old host. Only pass
// canonical, unambiguous relative paths through either file-reading boundary.
export function fileReference(raw, root) {
  if (typeof raw !== "string" || !raw || raw.length > 3072 || typeof root !== "string" ||
      !root.startsWith("/") || root === "/" || root.startsWith("//")) return;
  const match = /(?::([1-9]\d{0,7})(?::[1-9]\d{0,7})?|#L([1-9]\d{0,7})(?:-L?[1-9]\d{0,7})?)$/.exec(raw);
  let path;
  try { path = decodeURIComponent(match ? raw.slice(0, match.index) : raw); } catch { return; }
  const prefix = root.replace(/\/+$/, "") + "/";
  if (path.startsWith(prefix)) path = path.slice(prefix.length);
  if (path.startsWith("./")) path = path.slice(2);
  const parts = path.split("/");
  if (path.length > 1024 || parts.length > 24 || disallowed.test(path) ||
      parts.some((part) => !part || part !== part.trim() || part.length > 255 ||
        /^[.~]/.test(part) || secret.test(part))) return;
  if (/\.(?:jpe?g|png|webp|gif|avif|mp4|m4v|webm|mov|ogv|m4a|mp3|ogg|wav|flac|aac|opus|weba)$/i.test(path)) return;
  if (!(match && parts.length > 1) && !/\.[\w+-]{1,16}$|^(?:Dockerfile|Makefile|LICENSE|README)$/.test(parts.at(-1))) return;
  return { path, line: Number(match?.[1] ?? match?.[2] ?? 1) };
}

export const previewUnavailable = {
  error: "This host can’t preview files without following links. Open the file on its computer.",
};

export function projectText(result, path, label) {
  if (result?.relativePath !== path || result.truncated !== false || result.exists === false ||
      typeof result.contents !== "string" || result.contents.length > 256 * 1024 ||
      new TextEncoder().encode(result.contents).length > 256 * 1024 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(result.contents))
    return { error: "Choose a UTF-8 text file up to 256 KiB in this project." };
  return { contents: result.contents, label };
}
