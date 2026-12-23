import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { manifestName, repository, verifiedRelease } from "../src/releases.mjs";
import { newerVersion, stableVersion } from "../src/versions.mjs";

const latest = "https://api.github.com/repos/" + repository + "/releases/latest";

async function json(response, limit) {
  if (!response.ok || !response.body) throw new Error("Release information unavailable.");
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error("Unexpected release information.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Only GitHub may choose the temporary asset storage URL. Never follow URLs in release text.
async function asset(fetch, version, name, signal) {
  const url = "https://github.com/" + repository + "/releases/download/v" + version + "/" + name;
  const options = { signal, redirect: "manual", credentials: "omit" };
  const response = await fetch(url, options);
  if (![301, 302, 303, 307, 308].includes(response.status)) return response;
  await response.body?.cancel();
  const target = new URL(response.headers.get("location"));
  if (!["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"].includes(target.origin) ||
      target.username || target.password) throw new Error("Unexpected download destination.");
  return fetch(target.href, { ...options, redirect: "error" });
}

export async function findUpdate({ fetch, version, name, key, signal }) {
  const response = await fetch(latest, {
    signal, redirect: "error", credentials: "omit",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Syl-Code-Next" },
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const info = await json(response, 256 * 1024);
  const next = typeof info.tag_name === "string" && info.tag_name.startsWith("v") && info.tag_name.slice(1);
  if (info.draft || info.prerelease) return null;
  if (!stableVersion(next) || info.draft !== false || info.prerelease !== false)
    throw new Error("Unexpected release.");
  if (!newerVersion(next, version)) return null;
  const file = info.assets.find((item) => item.name === name && item.state === "uploaded");
  if (!file || !info.assets.some((item) => item.name === manifestName && item.state === "uploaded"))
    throw new Error("Incomplete release.");
  const envelope = await json(await asset(fetch, next, manifestName, signal), 32 * 1024);
  const { files, notes, revision } = verifiedRelease(envelope, next, key);
  if (files[name].size !== file.size) throw new Error("Release file changed.");
  const { size, sha256 } = files[name];
  return { version: next, notes, revision, name, size, sha256 };
}

export async function downloadUpdate(fetch, offer, path, signal, progress) {
  const response = await asset(fetch, offer.version, offer.name, signal);
  if (response.status !== 200 || !response.body) throw new Error("Download unavailable.");
  const file = await open(path, "wx", 0o600);
  try {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > offer.size) throw new Error("Unexpected file size.");
      hash.update(chunk);
      await file.writeFile(chunk);
      progress(Math.floor(size * 100 / offer.size));
    }
    if (size !== offer.size || hash.digest("hex") !== offer.sha256)
      throw new Error("Invalid download.");
  } finally {
    await file.close();
  }
}
