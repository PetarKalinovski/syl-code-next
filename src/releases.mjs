import { createHash, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { releaseKey } from "./update-key.mjs";
import { stableVersion } from "./versions.mjs";

export const repository = "PetarKalinovski/syl-code-next";
export const manifestName = "syl-update.json";
export const macInstaller = "Syl-Code-Next-mac-arm64.pkg";
export const fedoraInstaller = "syl-code-next-fedora-x64.tar.gz";
export const phonePage = "phone-workspace.html";
export const releaseFiles = [macInstaller, fedoraInstaller, phonePage];

export async function digest(path) {
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(path)) sha.update(chunk);
  return sha.digest("hex");
}

export function installerFor(platform, arch) {
  if (platform === "darwin" && arch === "arm64") return macInstaller;
  if (platform === "linux" && arch === "x64") return fedoraInstaller;
}

export function verifiedRelease(envelope, version, key = releaseKey) {
  const { release, signature } = envelope ?? {};
  if (!stableVersion(version) || release?.version !== version ||
      typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, Buffer.from(JSON.stringify(release)), key, Buffer.from(signature, "base64")) ||
      typeof release.revision !== "string" || !/^[0-9a-f]{40}$/.test(release.revision) ||
      typeof release.notes !== "string" || !release.notes.trim() || release.notes.length > 4000) {
    throw new Error("Invalid signed release.");
  }
  for (const name of releaseFiles) {
    const file = release.files?.[name];
    if (!Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > 512 * 1024 * 1024 ||
        typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256))
      throw new Error("Invalid release file.");
  }
  return release;
}
