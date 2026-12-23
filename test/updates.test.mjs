import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findUpdate } from "../desktop/release-download.mjs";
import { fakeFedora, fakeRelease, revision } from "../desktop/update-fixture.mjs";
import { attachUpdates, updateMenu } from "../desktop/update-ipc.mjs";
import { checkBundle, publish, signBundle } from "../packaging/release.mjs";
import { fedoraInstaller, macInstaller, manifestName, releaseFiles, repository, verifiedRelease } from "../src/releases.mjs";
import { newerVersion, stableVersion } from "../src/versions.mjs";

async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "syl-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function updater(temp, source, options) {
  const contents = new EventEmitter();
  const changes = [], opened = [];
  const event = {};
  let handle;
  const check = attachUpdates({
    ipcMain: { handle(channel, callback) { assert.equal(channel, "syl:updates"); handle = callback; } },
    contents: Object.assign(contents, { isDestroyed: () => false, send: (_, state) => changes.push(state) }),
    trusted: (sender) => sender === event, version: "0.2.0", revision,
    platform: "darwin", arch: "arm64", packaged: true, temp, key: source.key, fetch: source.fetch,
    openPackage: async (file) => { opened.push(await readFile(file, "utf8")); return ""; }, ...options,
  });
  const command = (action, token) => handle(event, action, token);
  return { command, changes, opened, contents, handle, check };
}

test("update versions are stable, strictly newer numeric triples", () => {
  for (const invalid of ["1.0", "01.2.3", "0.2.0-beta", "1.2.3+build", "1.2.3\n", "../5", "1.9999999999.1", [], null]) {
    assert.equal(stableVersion(invalid), false);
    assert.equal(newerVersion(invalid, "0.0.1"), false);
  }
  assert.equal(newerVersion("0.10.0", "0.9.2"), true);
  assert.equal(newerVersion("1.0.0", "0.999.9"), true);
  assert.equal(newerVersion("1.0.0", "1.0.0"), false);
  assert.equal(newerVersion("0.9.2", "0.10.0"), false);
});

test("no automatic network or update controls for source, unknown builds or unsupported hardware", async () => {
  const source = fakeRelease();
  for (const options of [{ packaged: false }, { revision: undefined }, { platform: "linux" }, { arch: "x64" }, { platform: "win32" }]) {
    const { command, check } = updater(undefined, source, options);
    assert.equal(check, undefined);
    assert.equal(await command("status"), null);
    assert.equal(await command("check"), null);
  }
  assert.deepEqual(source.calls, []);
});

test("manual updates use the Mac app menu or Fedora Help and keep the standard commands", () => {
  const common = [{ role: "filemenu" }, { role: "editmenu" }, { role: "viewmenu" }, { role: "windowmenu" }];
  const about = { role: "about" }, quit = { role: "quit" };
  const { check } = updater(undefined, fakeRelease());
  const command = { label: "Check for Updates…", click: check };
  assert.deepEqual(updateMenu([{ role: "appmenu", submenu: { items: [about, quit] } }, ...common], check),
    [{ role: "appMenu", submenu: [about, command, quit] }, ...common]);
  assert.deepEqual(updateMenu(common, check), [...common, { role: "help", submenu: [command] }]);
});

test("older versions, preview releases and an empty release feed need no further requests", async () => {
  for (const extra of [{ tag_name: "v0.1.0" }, { tag_name: "v0.2.0" }, { draft: true }, { prerelease: true }]) {
    const source = fakeRelease();
    Object.assign(source.info, extra);
    assert.equal((await updater(undefined, source).command("check")).stage, "current");
    assert.equal(source.calls.length, 1);
  }
  for (const status of [404, 429, 500]) {
    const { command } = updater(undefined, { fetch: () => new Response(null, { status }) });
    assert.equal((await command("check")).stage, status === 404 ? "current" : "error");
  }
});

test("incomplete, changed, wrongly signed and oversized release information fails closed", async () => {
  const check = (source) => findUpdate({ ...source, version: "0.2.0", name: macInstaller });
  for (const change of [
    (s) => { s.info.tag_name = "main"; },
    (s) => { s.info.assets.pop(); },
    (s) => { s.info.assets[0].state = "new"; },
    (s) => { s.info.assets[1].size++; },
    (s) => { s.envelope.release.notes = "Other notes"; },
    (s) => { s.envelope.signature = ""; },
    (s) => { s.key = fakeRelease().key; },
    (s) => { s.info.body = "a".repeat(300_000); },
  ]) {
    const source = fakeRelease();
    change(source);
    await assert.rejects(check(source));
    assert.ok(source.calls.length <= 2);
  }
  const source = fakeRelease();
  assert.throws(() => verifiedRelease(source.envelope, "0.10.1", source.key));
  assert.throws(() => verifiedRelease(source.envelope, "0.10.0"));
});

test("only redirects to the GitHub asset hosts reach a second request", async () => {
  for (const destination of ["http://objects.githubusercontent.com/file", "https://example.com/",
    "https://release-assets.githubusercontent.com.example.com/", "https://objects.githubusercontent.com/file"]) {
    const source = fakeRelease();
    const seen = [];
    const fetch = (url, options) => {
      if (url.startsWith("https://api.github.com/")) return source.fetch(url, options);
      seen.push(url);
      if (seen.length === 1) return Response.redirect(destination);
      assert.equal(options.redirect, "error");
      return Response.json(source.envelope);
    };
    const allowed = destination === "https://objects.githubusercontent.com/file";
    const { command } = updater(undefined, source, { fetch });
    assert.equal((await command("check")).stage, allowed ? "available" : "error");
    assert.equal(seen.length, allowed ? 2 : 1);
  }
});

test("untrusted and stale requests cannot download or install, and Later discards verified bytes", async (t) => {
  const temp = await isolated(t);
  const source = fakeRelease();
  const { command, handle, opened } = updater(temp, source);
  assert.equal(await handle({}, "check"), null);
  const old = await command("check");
  const { token } = await command("check");
  assert.notEqual(token, old.token);
  assert.equal((await command("download", old.token)).stage, "available");
  assert.equal((await command("install", token)).stage, "available");
  assert.equal(source.calls.length, 4);
  assert.equal((await command("download", token)).stage, "ready");
  assert.equal(await handle({}, "install", token), null);
  assert.equal((await command("install", old.token)).stage, "ready");
  assert.equal((await command("later", token)).deferred, true);
  assert.equal((await command("install", token)).stage, "available");
  assert.deepEqual(opened, []);
});

test("no handoff after truncation, excess bytes, an equal-size substitution or a change after verification", async (t) => {
  const temp = await isolated(t);
  const source = fakeRelease(), original = source.download;
  const { command, opened } = updater(temp, source);
  const { token } = await command("check");
  for (const body of ["Mac", "Mac package!", "Mac packagg"]) {
    source.download = () => new Response(body);
    assert.ok((await command("download", token)).error);
    assert.deepEqual(await readdir(temp), []);
  }
  source.download = original;
  assert.equal((await command("download", token)).stage, "ready");
  const [dir] = await readdir(temp);
  await writeFile(join(temp, dir, macInstaller), "Mac packagg");
  assert.equal((await command("install", token)).stage, "error");
  assert.deepEqual(opened, []);
  assert.deepEqual(await readdir(temp), []);
});

test("a cancelled transfer arriving late cannot become ready, and double-clicking installs once", async (t) => {
  const temp = await isolated(t);
  const source = fakeRelease();
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  const { command, opened } = updater(temp, source);
  const { token } = await command("check");
  const original = source.download;
  source.download = () => { started.resolve(); return response.promise; };
  const pending = command("download", token);
  await started.promise;
  assert.equal((await command("cancel", token)).stage, "cancelling");
  response.resolve(original());
  assert.equal((await pending).stage, "available");
  assert.deepEqual(await readdir(temp), []);
  source.download = original;
  await command("download", token);
  const applied = command("install", token);
  assert.equal((await command("install", token)).stage, "installing");
  assert.equal((await applied).stage, "opened");
  assert.deepEqual(opened, ["Mac package"]);
});

test("changing the active Fedora build prevents selecting a stale update", async (t) => {
  const temp = await isolated(t), home = join(temp, "user");
  await mkdir(home);
  const source = fakeRelease(fedoraInstaller, await fakeFedora(temp, home));
  const { command } = updater(temp, source, { platform: "linux", arch: "x64", home, revision: "c".repeat(40) });
  const { token } = await command("check");
  await command("download", token);
  assert.equal((await command("install", token)).stage, "error");
  assert.equal(await readlink(join(home, ".local/share/syl-code-next/current")), "builds/" + revision);
});

test("release verification binds all three files to the reviewed commit and public notes", async (t) => {
  const folder = await isolated(t);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const details = { version: "0.2.0", revision, notes: "New release" };
  for (const file of releaseFiles) await writeFile(join(folder, file), file);
  await signBundle(folder, details, privateKey, publicKey);
  const check = (id = revision) => checkBundle(folder, details.version, id, publicKey);
  assert.equal((await check()).notes, details.notes);
  await assert.rejects(check("d".repeat(40)), /commit/);
  await assert.rejects(checkBundle(folder, details.version, revision), /signed release/);
  for (const file of [...releaseFiles, "SHA256SUMS", manifestName]) {
    const path = join(folder, file), original = await readFile(path);
    await writeFile(path, "changed");
    await assert.rejects(check());
    await writeFile(path, original);
  }
  const release = await check();
  const calls = [];
  const attempt = (prior) => publish(folder, release, (program, args) => {
    if (program === "git") return revision + "\trefs/tags/v" + prior;
    calls.push([program, ...args]);
  });
  assert.throws(() => attempt("0.2.0"), /higher version/);
  assert.throws(() => attempt("0.10.0"), /higher version/);
  attempt("0.1.9");
  assert.deepEqual(calls, [["gh", "release", "create", "v0.2.0", "--repo", "github.com/" + repository,
    "--target", revision, "--latest", "--title", "Syl Code Next 0.2.0", "--notes=New release",
    ...[...releaseFiles, manifestName, "SHA256SUMS"].map((file) => join(folder, file))]]);
});
