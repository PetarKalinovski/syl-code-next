import { execFileSync } from "node:child_process";
import { sign } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { digest, manifestName, phonePage, releaseFiles, repository, verifiedRelease } from "../src/releases.mjs";
import { newerVersion, stableVersion } from "../src/versions.mjs";
import { assemble } from "./build.mjs";
import { inspect } from "./smoke.mjs";
import { config, root } from "./stage.mjs";

const assets = [...releaseFiles, manifestName, "SHA256SUMS"];
const run = (program, args) => execFileSync(program, args, { encoding: "utf8", cwd: root }).trim();

function cleanRevision() {
  if (run("git", ["status", "--porcelain", "-uall"])) throw new Error("Use a clean, reviewed commit.");
  return run("git", ["rev-parse", "HEAD"]);
}

async function filesIn(folder) {
  const files = {};
  for (const name of releaseFiles) {
    const path = join(folder, name);
    const stat = await lstat(path);
    if (!stat.isFile()) throw new Error("Expected a regular release file.");
    files[name] = { size: stat.size, sha256: await digest(path) };
  }
  return files;
}

async function checksums(folder, files) {
  const sums = releaseFiles.map((name) => files[name].sha256 + "  " + name);
  sums.push(await digest(join(folder, manifestName)) + "  " + manifestName);
  return sums.join("\n") + "\n";
}

export async function signBundle(folder, { version, revision, notes }, privateKey, publicKey) {
  const files = await filesIn(folder);
  const release = { version, revision, notes, files };
  const signature = sign(null, Buffer.from(JSON.stringify(release)), privateKey).toString("base64");
  const envelope = { release, signature };
  verifiedRelease(envelope, version, publicKey);
  await writeFile(join(folder, manifestName), JSON.stringify(envelope, null, 2) + "\n", { flag: "wx" });
  await writeFile(join(folder, "SHA256SUMS"), await checksums(folder, files));
}

export async function checkBundle(folder, version, revision, publicKey) {
  for (const name of [manifestName, "SHA256SUMS"]) {
    if (!(await lstat(join(folder, name))).isFile()) throw new Error("Unexpected release metadata.");
  }
  const envelope = JSON.parse(await readFile(join(folder, manifestName), "utf8"));
  const release = verifiedRelease(envelope, version, publicKey);
  if (release.revision !== revision) throw new Error("The signed release targets another commit.");
  const files = await filesIn(folder);
  for (const name of releaseFiles) {
    const { size, sha256 } = release.files[name];
    if (files[name].size !== size || files[name].sha256 !== sha256)
      throw new Error("Release changed since signing. Check " + name);
  }
  if (await readFile(join(folder, "SHA256SUMS"), "utf8") !== await checksums(folder, files))
    throw new Error("Checksum list changed.");
  return release;
}

async function prepare(folder, version, revision, notesPath) {
  const key = join(homedir(), ".config/syl-code-next-release/ed25519.pem");
  const info = await lstat(key);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw new Error("Use the private owner-only release signing key.");
  const notes = (await readFile(notesPath, "utf8")).trim();
  if (!notes || notes.length > 4000) throw new Error("Supply 1–4000 characters of public release notes.");
  const out = join(root, "dist/releases");
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, ".prepare-"));
  try {
    const target = await assemble(work, revision, "all");
    await inspect(target, revision);
    execFileSync(process.execPath, ["phone/build.mjs"], { cwd: root, stdio: "inherit" });
    await writeFile(join(target, phonePage), await readFile(join(root, "dist", phonePage)), { flag: "wx" });
    if (cleanRevision() !== revision) throw new Error("Build changed while preparing release.");
    await signBundle(target, { version, revision, notes }, await readFile(key));
    await checkBundle(target, version, revision);
    await rename(target, folder);
    console.log("Prepared and verified local release files in", folder);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function publish(folder, { version, revision, notes }, execute = run) {
  const tag = "v" + version;
  const repo = ["--repo", "github.com/" + repository];
  const tags = execute("git", ["ls-remote", "--tags", "--refs", "https://github.com/" + repository + ".git"]);
  for (const line of tags.split("\n")) {
    const prior = line.split("\trefs/tags/v")[1];
    if (stableVersion(prior) && !newerVersion(version, prior)) throw new Error("Choose a new, higher version.");
  }
  return execute("gh", ["release", "create", tag, ...repo, "--target", revision, "--latest",
    "--title", "Syl Code Next " + version, "--notes=" + notes, ...assets.map((name) => join(folder, name))]);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, value, ...extra] = process.argv.slice(2);
  const revision = cleanRevision();
  const { version } = config;
  if (!stableVersion(version) || extra.length) throw new Error("Check the version and arguments.");
  const folder = join(root, "dist/releases/v" + version + "-" + revision.slice(0, 12));
  if (action === "prepare" && value) await prepare(folder, version, revision, value);
  else if (action === "verify" && !value) {
    const release = await checkBundle(folder, version, revision);
    console.log("Verified all five files for v" + version, revision, "\n" + release.notes);
  } else if (action === "publish" && value === "v" + version) {
    const release = await checkBundle(folder, version, revision);
    console.log(publish(folder, release));
  } else throw new Error("Choose prepare <public-notes-file>, verify or publish v" + version);
}
