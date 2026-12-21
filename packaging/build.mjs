import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { config, id, manifest, name, root, stage, wordmark } from "./stage.mjs";
import { digest, fedoraInstaller, macInstaller } from "../src/releases.mjs";

const run = (program, args) => execFileSync(program, args, {
  cwd: root, env: { ...process.env, COPYFILE_DISABLE: "1" }, encoding: "utf8",
}).trim();

async function electron(platform, arch, dir, work, icon) {
  const electronVersion = manifest.devDependencies.electron;
  const filename = `electron-v${electronVersion}-${platform}-${arch}.zip`;
  const checksums = JSON.parse(await readFile(join(root, "node_modules/electron/checksums.json")));
  const electronZipDir = process.env.SYL_ELECTRON_ZIPS;
  if (!checksums[filename] || (electronZipDir && await digest(join(electronZipDir, filename)) !== checksums[filename]))
    throw new Error("Unexpected Electron archive for " + filename);
  const [path] = await packager({
    dir, out: join(work, "packages"), name, platform, arch, appVersion: config.version,
    electronVersion, electronZipDir, download: { checksums }, appBundleId: id, icon,
    executableName: platform === "linux" ? config.name : name,
    asar: false, prune: false, junk: false, quiet: true,
  });
  return path;
}

async function mac(dir, work, out, icons) {
  const icon = join(work, "Syl.icns");
  run("iconutil", ["--convert", "icns", "--output", icon, icons]);
  const packed = await electron("darwin", "arm64", dir, work, icon);
  const payload = join(work, "payload");
  await mkdir(payload);
  const bundle = name + ".app", app = join(payload, bundle);
  await rename(join(packed, bundle), app);
  for (const notice of ["LICENSE", "LICENSES.chromium.html"]) {
    await cp(join(packed, notice), join(app, "Contents/Resources", notice));
  }
  run("codesign", ["--force", "--deep", "--sign", "-", "--timestamp=none", app]);
  run("codesign", ["--verify", "--strict", "--deep", app]);
  const rules = join(work, "components.plist");
  run("pkgbuild", ["--analyze", "--root", payload, rules]);
  const records = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", rules]));
  if (records.length !== 1 || records[0].RootRelativeBundlePath !== bundle)
    throw new Error("Unexpected installer payload.");
  Object.assign(records[0], {
    BundleIsRelocatable: false, BundleOverwriteAction: "upgrade", BundleIsVersionChecked: true,
  });
  await writeFile(rules, JSON.stringify(records));
  run("plutil", ["-convert", "xml1", rules]);
  run("pkgbuild", ["--root", payload, "--component-plist", rules, "--install-location", "/Applications",
    "--identifier", id + ".pkg", "--version", config.version, join(out, macInstaller)]);
  console.log("Prepared the arm64 Mac installer with an ad hoc app signature.");
}

async function fedora(dir, work, out, icons, revision) {
  const packed = await electron("linux", "x64", dir, work);
  const wrapper = join(work, config.name);
  const payload = join(wrapper, "app");
  await mkdir(wrapper);
  await rename(packed, payload);
  await cp(join(icons, "icon_512x512.png"), join(payload, "syl.png"));
  const files = {};
  for (const path of (await readdir(payload, { recursive: true })).sort()) {
    const file = join(payload, path), stat = await lstat(file);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || (stat.mode & 0o6000)) throw new Error("Unexpected packaged file " + path);
    files[path] = [await digest(file), Boolean(stat.mode & 0o100)];
  }
  await writeFile(join(wrapper, "manifest.json"), JSON.stringify({ revision, files }, null, 2) + "\n");
  await cp(join(root, "packaging/install.py"), join(wrapper, "install.py"));
  run("tar", ["-czf", join(out, fedoraInstaller), "-C", work, config.name]);
  console.log("Prepared the x64 Fedora installer with", Object.keys(files).length, "checked files.");
}

export async function assemble(out, revision, target) {
  if (!["all", "fedora", "mac"].includes(target) || !/^[a-f0-9]{40}$/.test(revision))
    throw new Error("Supply a valid build target and revision.");
  if (target !== "fedora" && process.platform !== "darwin") throw new Error("Use macOS for Mac packages.");
  const work = await mkdtemp(join(out, ".build-"));
  try {
    const dir = join(work, "source"), artifacts = join(work, "artifacts");
    await mkdir(artifacts);
    await stage(dir, revision);
    const icons = await wordmark(work);
    if (target !== "fedora") await mac(dir, work, artifacts, icons);
    if (target !== "mac") await fedora(dir, work, artifacts, icons, revision);
    const lines = [];
    for (const file of (await readdir(artifacts)).sort()) {
      lines.push(await digest(join(artifacts, file)) + "  " + file);
    }
    await writeFile(join(artifacts, "SHA256SUMS"), lines.join("\n") + "\n");
    const destination = join(out, revision.slice(0, 12) + "-" + target);
    await rename(artifacts, destination);
    return destination;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (run("git", ["status", "--porcelain", "-uall"])) throw new Error("Package a clean commit.");
  const revision = run("git", ["rev-parse", "HEAD"]);
  const out = resolve(root, "dist/installers");
  await mkdir(out, { recursive: true });
  const built = await assemble(out, revision, process.argv[2] ?? "all");
  console.log("Local installers and SHA256SUMS for", revision, "are in", built);
}
