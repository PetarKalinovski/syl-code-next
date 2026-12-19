import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const hash = (value) => createHash("sha256").update(value).digest("hex");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "syl-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, "Private Account");
  const profile = join(home, ".config", "Syl Code Next", "workspace.json");
  const bin = join(home, ".local/bin/syl-code-next");
  const installs = join(home, ".local/share/syl-code-next");
  const active = () => readlink(join(installs, "current"));
  await mkdir(join(profile, ".."), { recursive: true });
  await writeFile(profile, "unrelated chat");
  const env = { HOME: home, PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" };
  function run(file, args = [], success = true) {
    const result = spawnSync(file, args, { env, encoding: "utf8" });
    assert.equal(result.status, success ? 0 : 1, result.stderr);
    return success ? result.stdout : result.stderr;
  }
  async function release(version, id = version) {
    const folder = join(dir, version);
    const revision = id.repeat(40);
    const installer = join(folder, "install.py");
    const cli = join(folder, "app/syl-code-next");
    const icon = join(folder, "app/syl.png");
    const text = `#!/bin/sh
test -z "$ELECTRON_RUN_AS_NODE" || exit 2
echo "${version} $*"
`;
    await mkdir(join(folder, "app"), { recursive: true });
    await cp(new URL("../packaging/install.py", import.meta.url), installer);
    await writeFile(cli, text, { mode: 0o755 });
    await writeFile(icon, "icon");
    await writeFile(join(folder, "manifest.json"), JSON.stringify({
      revision, files: { "syl-code-next": [hash(text), true], "syl.png": [hash("icon"), false] },
    }));
    const interrupt = (when = "disk") => {
      const result = spawnSync("/usr/bin/python3", ["-c", `
import errno, os, runpy, sys
from pathlib import Path
point = sys.argv.pop(1)
replace = Path.replace
def fail_current(source, target):
    if target.name != "current":
        return replace(source, target)
    if point == "disk":
        raise OSError(errno.ENOSPC, "activation interrupted")
    if point == "after":
        replace(source, target)
    os._exit(73)
Path.replace = fail_current
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`, when, installer], { env, encoding: "utf8" });
      assert.equal(result.status, when === "disk" ? 1 : 73, result.stderr);
      return result.stderr;
    };
    return { cli, icon, interrupt, target: "builds/" + revision,
      install: (args = [], success = true) => run("/usr/bin/python3", [installer, ...args], success) };
  }
  return { release, run, home, bin, profile, active, installs };
}

test("Fedora installs one launcher, verifies updates, rolls back and leaves the profile alone", async (t) => {
  const { release, run, home, bin, profile, active, installs } = await fixture(t);
  const one = await release("a"), two = await release("b");
  one.install();
  await chmod(bin, 0o644);
  one.install();
  assert.equal(await active(), one.target);
  assert.equal(run(bin, ["project name"]), "a --class=syl-code-next project name\n");
  const entry = join(home, ".local/share/applications/syl-code-next.desktop");
  const shortcut = await readFile(entry, "utf8");
  assert.ok(shortcut.includes(`Exec="${bin}"`));
  assert.match(shortcut, /StartupWMClass=syl-code-next/);
  assert.match(one.install(["--rollback"], false), /No previous build/);
  two.install();
  assert.equal(await active(), two.target);
  assert.equal(run(bin), "b --class=syl-code-next\n");
  two.install(["--rollback"]);
  assert.equal(await active(), one.target);
  assert.equal(await readFile(entry, "utf8"), shortcut);
  await writeFile(join(installs, two.target, "app/syl-code-next"), "tampered");
  assert.match(one.install(["--rollback"], false), /contents changed/);
  assert.equal(await active(), one.target);
  assert.equal(await readFile(profile, "utf8"), "unrelated chat");
});

test("failed activation keeps the working launcher and the last rollback target", async (t) => {
  const { release, active, bin, home } = await fixture(t);
  const one = await release("a"), two = await release("b"), three = await release("c");
  const entry = join(home, ".local/share/applications/syl-code-next.desktop");
  assert.match(one.interrupt(), /activation interrupted/);
  for (const file of [entry, bin]) await assert.rejects(readFile(file), { code: "ENOENT" });
  one.install();
  two.install();
  assert.match(three.interrupt(), /activation interrupted/);
  assert.equal(await active(), two.target);
  three.install(["--rollback"]);
  assert.equal(await active(), one.target);
  three.install();
  assert.equal(await active(), three.target);
});

test("a reused build ID cannot select different files or displace a rollback", async (t) => {
  const { release, installs, active, run, bin } = await fixture(t);
  const one = await release("a"), two = await release("b");
  one.install();
  two.install();
  for (const other of [await release("c", "a"), await release("d", "b")]) {
    assert.match(other.install([], false), /different files/);
    assert.equal(await active(), two.target);
    assert.equal(await readlink(join(installs, "previous")), one.target);
    assert.equal(run(bin), "b --class=syl-code-next\n");
  }
  two.install(["--rollback"]);
  assert.equal(run(bin), "a --class=syl-code-next\n");
});

test("a process exit on either side of activation keeps rollback available", async (t) => {
  const { release, active, installs } = await fixture(t);
  const one = await release("a"), two = await release("b"), three = await release("c");
  one.install();
  two.install();
  three.interrupt("before");
  assert.equal(await active(), two.target);
  two.install(["--rollback"]);
  assert.equal(await active(), one.target);
  three.interrupt("after");
  assert.equal(await active(), three.target);
  three.install(["--rollback"]);
  assert.equal(await active(), one.target);
  assert.equal(await readlink(join(installs, "previous")), three.target);
});

test("a conflicting desktop entry leaves no broken launcher on a first install", async (t) => {
  const { release, home, bin } = await fixture(t);
  const entry = join(home, ".local/share/applications/syl-code-next.desktop");
  await mkdir(join(entry, ".."), { recursive: true });
  await writeFile(entry, "personal shortcut");
  const one = await release("a");
  assert.match(one.install([], false), /Refusing to replace/);
  assert.equal(await readFile(entry, "utf8"), "personal shortcut");
  await assert.rejects(readFile(bin), { code: "ENOENT" });
});

test("damaged updates, symlinks and an unrelated launcher cannot replace a working build", async (t) => {
  const { release, active, bin } = await fixture(t);
  const one = await release("a"), two = await release("b");
  one.install();
  await writeFile(two.cli, "changed");
  assert.match(two.install([], false), /contents changed/);
  await rm(two.icon);
  await symlink(one.icon, two.icon);
  assert.match(two.install([], false), /link/);
  await writeFile(bin, "private launcher");
  assert.match(one.install([], false), /Refusing to replace/);
  assert.equal(await readFile(bin, "utf8"), "private launcher");
  assert.equal(await active(), one.target);
});

test("staging keeps every helper a packaged module starts from beside it", async (t) => {
  const { stage } = await import("../packaging/stage.mjs");
  const dir = await mkdtemp(join(tmpdir(), "syl-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const staged = await stage(dir, "test");
  const helpers = [];
  for (const file of staged.filter((path) => /^(?:desktop|src|prototype|phone)\/[\w.-]+\.m?js$/.test(path))) {
    const source = await readFile(join(dir, file), "utf8");
    for (const [, helper] of source.matchAll(/new URL\("\.\/([\w.-]+\.py)", import\.meta\.url\)/g))
      helpers.push(join(dirname(file), helper));
  }
  assert.ok(helpers.includes("src/branch_git.py") && helpers.includes("src/pty_host.py"), helpers.join(", "));
  for (const helper of helpers) assert.ok(staged.includes(helper), helper + " is missing from the package");
});
