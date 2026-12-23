import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { digest, installerFor, macInstaller } from "../src/releases.mjs";
import { stableVersion } from "../src/versions.mjs";
import { downloadUpdate, findUpdate } from "./release-download.mjs";

const run = promisify(execFile);

export function updateMenu(items, check) {
  const command = { label: "Check for Updates…", click: check };
  const [first, ...rest] = items;
  if (first?.role !== "appmenu") return [...items, { role: "help", submenu: [command] }];
  const [about, ...actions] = first.submenu.items;
  return [{ role: "appMenu", submenu: [about, command, ...actions] }, ...rest];
}

async function apply({ directory, offer, openPackage, home, revision, active }) {
  const path = join(directory, offer.name);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size !== offer.size || await digest(path) !== offer.sha256 || !active())
    throw new Error("The downloaded file changed.");
  if (offer.name === macInstaller) {
    if (await openPackage(path)) throw new Error("Could not open Installer.");
    return;
  }
  const options = { env: { HOME: home, PATH: "/usr/bin:/bin" }, timeout: 180_000 };
  await run("/usr/bin/tar", ["-xzf", path, "-C", directory], options);
  const source = join(directory, "syl-code-next");
  const metadata = JSON.parse(await readFile(join(source, "app/resources/app/package.json")));
  const manifest = JSON.parse(await readFile(join(source, "manifest.json")));
  if (metadata.version !== offer.version || metadata.revision !== offer.revision ||
      manifest.revision !== offer.revision || !active()) throw new Error("Unexpected Fedora build.");
  await run("/usr/bin/python3", ["-I", join(source, "install.py"), "--expect-current", revision], options);
}

export function attachUpdates({
  ipcMain, contents, trusted, packaged, version, revision, openPackage, home,
  platform = process.platform, arch = process.arch, fetch = globalThis.fetch, key, temp = tmpdir(),
}) {
  const name = installerFor(platform, arch);
  if (!packaged || !name || !stableVersion(version) || !/^[a-f0-9]{40}$/.test(revision)) {
    ipcMain.handle("syl:updates", () => null);
    return;
  }
  let state = { stage: "idle", installed: version, mac: name === macInstaller, sequence: 0 };
  let offer, token, deferred, directory, transfer;
  let listening = false, pendingCheck = false;
  const lifetime = new AbortController();
  const discard = () => {
    const path = directory;
    directory = undefined;
    if (path) return rm(path, { recursive: true, force: true }).catch(() => {});
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) listening = false;
  });
  contents.once("destroyed", () => {
    lifetime.abort();
    if (state.stage === "ready") void discard();
  });

  function show(stage, details = {}) {
    state = {
      stage, installed: version, mac: name === macInstaller, sequence: state.sequence + 1,
      ...(offer && { version: offer.version, notes: offer.notes, size: offer.size, token,
        deferred: deferred === offer.version }),
      ...details,
    };
    if (!contents.isDestroyed()) contents.send("syl:update-state", state);
    return state;
  }

  ipcMain.handle("syl:updates", async (event, action, id) => {
    const active = () => !lifetime.signal.aborted && trusted(event);
    if (!active()) return null;
    if (action === "status") return state;
    if (action === "listen") {
      listening = true;
      const requested = pendingCheck;
      pendingCheck = false;
      return { state, requested };
    }
    if (action === "check" && ["idle", "current", "available", "error", "opened"].includes(state.stage)) {
      offer = token = undefined;
      show("checking");
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(20_000)]);
        offer = await findUpdate({ fetch, version, name, key, signal });
        if (!offer) return show("current");
        token = randomUUID();
        return show("available");
      } catch {
        return show("error", { error: "Couldn’t check for a verified release. Try again later." });
      }
    }
    if (!offer || id !== token) return state;
    if (action === "later" && ["available", "ready"].includes(state.stage)) {
      deferred = offer.version;
      void discard();
      return show("available");
    }
    if (action === "cancel" && state.stage === "downloading") {
      deferred = offer.version;
      transfer.abort();
      return show("cancelling");
    }
    if (action === "download" && state.stage === "available") {
      transfer = new AbortController();
      const signal = AbortSignal.any([transfer.signal, lifetime.signal, AbortSignal.timeout(15 * 60_000)]);
      show("downloading", { progress: 0 });
      try {
        directory = await mkdtemp(join(temp, "syl-update-"));
        signal.throwIfAborted();
        await downloadUpdate(fetch, offer, join(directory, name), signal, (progress) => {
          if (!signal.aborted && progress !== state.progress) show("downloading", { progress });
        });
        signal.throwIfAborted();
        return show("ready");
      } catch {
        await discard();
        if (transfer.signal.aborted) return show("available");
        return show("available", { error: "The download failed or didn’t match the signed release. Try again." });
      }
    }
    if (action === "install" && state.stage === "ready") {
      show("installing");
      try {
        await apply({ directory, offer, openPackage, home, revision, active });
        // Installer may still need the package after Syl quits. Leave it in the private OS temp folder.
        if (name === macInstaller) directory = undefined;
        else await discard();
        return show(name === macInstaller ? "opened" : "installed");
      } catch {
        await discard();
        return show("error", { error: "Couldn’t apply this update. Reopen Syl and check again." });
      }
    }
    return state;
  });

  return () => {
    if (contents.isDestroyed()) return;
    if (listening) contents.send("syl:check-updates");
    else pendingCheck = true;
  };
}
