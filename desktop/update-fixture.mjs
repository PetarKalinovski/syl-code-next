import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { macInstaller, manifestName, releaseFiles, repository } from "../src/releases.mjs";

export const revision = "a".repeat(40);
const next = "b".repeat(40);
const hash = (data) => createHash("sha256").update(data).digest("hex");

export function fakeRelease(name = macInstaller, data = Buffer.from("Mac package")) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const version = "0.10.0";
  const release = {
    version, revision: next,
    notes: "Keep drafts when switching devices.\nFind active projects faster in the sidebar.",
    files: Object.fromEntries(releaseFiles.map((file) => [file, { size: data.length, sha256: hash(data) }])),
  };
  const envelope = { release, signature: sign(null, Buffer.from(JSON.stringify(release)), privateKey).toString("base64") };
  const info = {
    tag_name: "v" + version, draft: false, prerelease: false,
    assets: [manifestName, name].map((name) => ({ name, state: "uploaded", size: data.length })),
  };
  const asset = "https://github.com/" + repository + "/releases/download/v" + version + "/";
  const calls = [];
  const source = {
    key: publicKey, envelope, info, calls,
    download: () => new Response(data),
    async fetch(url, options) {
      assert.equal(options.credentials, "omit");
      calls.push(url);
      if (url === "https://api.github.com/repos/" + repository + "/releases/latest") return Response.json(info);
      assert.equal(options.redirect, "manual");
      if (url === asset + manifestName) return Response.json(envelope);
      assert.equal(url, asset + name);
      return source.download(options.signal);
    },
  };
  return source;
}

// A tiny Fedora payload goes through the real per-user installer in an isolated home.
export async function fakeFedora(dir, home) {
  const folder = join(dir, "syl-code-next");
  const installer = join(folder, "install.py");
  const archive = join(dir, "update.tar.gz");
  await mkdir(join(folder, "app/resources/app"), { recursive: true });
  await cp(new URL("../packaging/install.py", import.meta.url), installer);
  for (const [version, build] of [["0.2.0", revision], ["0.10.0", next]]) {
    const files = {
      "syl-code-next": "dummy", "syl.png": "icon",
      "resources/app/package.json": JSON.stringify({ version, revision: build }),
    };
    const records = {};
    for (const [file, text] of Object.entries(files)) {
      const executable = file === "syl-code-next";
      await writeFile(join(folder, "app", file), text, { mode: executable ? 0o755 : 0o644 });
      records[file] = [hash(text), executable];
    }
    await writeFile(join(folder, "manifest.json"), JSON.stringify({ revision: build, files: records }));
    if (build === revision)
      execFileSync("/usr/bin/python3", ["-I", installer], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
  }
  execFileSync("/usr/bin/tar", ["-czf", archive, "-C", dir, "syl-code-next"], { env: { COPYFILE_DISABLE: "1" } });
  return readFile(archive);
}
