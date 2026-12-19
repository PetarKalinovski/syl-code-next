import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { projectAccess } from "../desktop/projects.mjs";
import { cloneRepository, listRepositories } from "../src/git-clone.mjs";

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "syl-git-")));
  const root = join(home, "chosen");
  const bin = join(home, "bin");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, join(bin, "node"));
  const environment = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: home, TMPDIR: home, PATH: bin,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, "config"), GIT_ALLOW_PROTOCOL: "file",
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, environment);
    fs.rmSync(home, { recursive: true, force: true });
  });
  function install(command, body) {
    fs.writeFileSync(join(bin, command), `#!/usr/bin/env node
      const fs = require("node:fs");
      const home = process.env.HOME;
      const args = process.argv.slice(2);
      ${body}
    `, { mode: 0o700 });
  }
  function realGit() {
    const path = execFileSync("/usr/bin/which", ["git"], {
      encoding: "utf8", env: { PATH: environment.PATH },
    }).trim();
    const git = (...args) => execFileSync(path, args, { cwd: home, encoding: "utf8" }).trim();
    fs.symlinkSync(path, join(bin, "git"));
    const source = join(home, "sources", "org", "shared.git");
    git("init", "-q", "-b", "main", source);
    fs.writeFileSync(join(source, "tracked"), "real checkout");
    git("-C", source, "add", "tracked");
    git("-C", source, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "seed");
    const base = pathToFileURL(join(home, "sources")).href + "/";
    for (const address of ["https://github.com/", "https://example.org/team/", "git@example.org:"]) {
      git("config", "--file", join(home, "config"), "--add", "url." + base + ".insteadOf", address);
    }
    return git;
  }
  const clone = (options = {}) => cloneRepository({ parent: root, repository: "org/shared", ...options });
  return { home, root, install, realGit, clone };
}

test("discovery spans accounts, collaborators and organizations, with no demo or error data", async (t) => {
  const { install } = fixture(t);
  await assert.rejects(listRepositories(), /gh auth status/);
  install("gh", `
    if (args[0] !== "api" || !args.includes("--paginate") || !args.includes("github.com") ||
        !args.some(a => a.includes("affiliation=owner,collaborator,organization_member")) ||
        process.env.GH_PROMPT_DISABLED !== "1") process.exit(1);
    console.log("owner/repo\\nteam/shared.app\\norg/project\\nteam/shared.app");
  `);
  assert.deepEqual(await listRepositories(), ["owner/repo", "team/shared.app", "org/project"]);
  install("gh", "");
  assert.deepEqual(await listRepositories(), []);
  for (const body of [
    'console.log("private/project"); console.error("private token"); process.exitCode = 1;',
    'console.log("private/project\\n<private>");',
  ]) {
    install("gh", body);
    await assert.rejects(listRepositories(), (error) => {
      assert.doesNotMatch(error.message, /private|token/);
      assert.match(error.message, /gh auth status|invalid repository/);
      return true;
    });
  }
});

test("real Git checks out each supported address offline and grants the requested nested project", async (t) => {
  const { root, realGit } = fixture(t);
  const git = realGit();
  const parent = join(root, "Nested");
  fs.mkdirSync(parent);
  const access = projectAccess();
  await access.choose(root);
  for (const [repository, name, origin] of [
    ["org/shared", undefined, "https://github.com/org/shared.git"],
    ["https://example.org/team/org/shared.git/", "Field Notes $(test)", "https://example.org/team/org/shared.git"],
    ["git@example.org:org/shared.git", "--other", "git@example.org:org/shared.git"],
  ]) {
    const path = await access.perform("clone", root, parent, { repository, name });
    assert.equal(path, join(parent, name ?? "shared"));
    assert.equal(fs.readFileSync(join(path, "tracked"), "utf8"), "real checkout");
    assert.equal(git("-C", path, "config", "remote.origin.url"), origin);
    assert.equal(git("-C", path, "status", "--porcelain"), "");
    assert.equal(await access.verify(root, path), path);
    const restored = projectAccess(access.remember([{ root, path }]));
    assert.equal(await restored.verify(root, path), path);
    fs.renameSync(path, path + "-moved");
    fs.mkdirSync(path);
    await assert.rejects(restored.verify(root, path), /changed/);
  }
  await assert.rejects(access.perform("clone", root, parent, { repository: "org/missing" }), /Could not clone/);
  await assert.rejects(access.verify(root, join(parent, "missing")), /choose this project/i);
  assert.ok(!fs.readdirSync(parent).some((name) => name.startsWith(".syl-clone-") || name === "missing"));
});

test("rejects untrusted sources, destinations, parents and stale selections before running Git", async (t) => {
  const { root, home, clone, install } = fixture(t);
  install("git", 'fs.writeFileSync(home + "/unexpected", "");');
  for (const repository of [
    undefined, null, {}, "", "file:///private/project", "/tmp/repo", "owner/repo/extra", "-org/repo",
    "ext::run", "https://token@example.org/o/p", "https://host/o/p?access=secret", "https://host/../p",
    "git@-host:o/p", "git@host:-o/p", "git@host:o/p\n", "org/repo;touch", "owner/.git",
  ]) {
    await assert.rejects(clone({ repository, name: "Custom" }), /Enter owner/);
  }
  for (const name of ["", "No project", "..", "one/two", "a\\b", "\0", "A".repeat(81)]) {
    await assert.rejects(clone({ name }), /folder name/);
  }
  await assert.rejects(clone({ signal: {} }), /start the clone/);
  const access = projectAccess();
  const request = { repository: "owner/example" };
  await assert.rejects(access.perform("clone", root, root, request), /Choose a folder/);
  await access.choose(root);
  await assert.rejects(access.perform("clone", root, home, request), /selected location/);
  fs.symlinkSync(home, join(root, "link"));
  await assert.rejects(access.perform("clone", root, join(root, "link"), request), /symbolic link/);
  fs.renameSync(root, root + "-old");
  fs.mkdirSync(root);
  await assert.rejects(access.perform("clone", root, root, request), /changed/);
  assert.equal(fs.existsSync(join(home, "unexpected")), false);
});

test("Git runs noninteractively and the GitHub credential helper stays scoped to GitHub", async (t) => {
  const { clone, home, install } = fixture(t);
  await assert.rejects(clone(), /Install Git/);
  install("gh", "process.exit(1)");
  install("git", `
    fs.writeFileSync(home + "/args", JSON.stringify({ args, env: process.env }));
    fs.mkdirSync("work");
    fs.writeFileSync("work/partial", "");
    console.error("private diagnostics and credentials");
    process.exitCode = 1;
  `);
  for (const repository of ["org/private", "https://example.org/org/private", "git@example.org:org/private"]) {
    await assert.rejects(clone({ repository }), (error) => {
      assert.match(error.message, /Could not clone/);
      assert.doesNotMatch(error.message, /private|diagnostics|credentials/);
      return true;
    });
    const { args, env } = JSON.parse(fs.readFileSync(join(home, "args"), "utf8"));
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
    assert.match(env.GIT_SSH_COMMAND, /BatchMode=yes/);
    assert.equal(env.GIT_ASKPASS, "/usr/bin/false");
    assert.equal(args.includes("credential.https://github.com.helper=!gh auth git-credential"), repository === "org/private");
    assert.equal(args.at(-3), "--");
    assert.equal(args.at(-2), repository === "org/private" ? "https://github.com/org/private.git" : repository);
    assert.deepEqual(fs.readdirSync(join(home, "chosen")), []);
  }
});

test("a discovered repository uses the GitHub CLI account even when Git saved a different login", async (t) => {
  const { clone, home, install } = fixture(t);
  // A real Git resolver, but two synthetic sign-ins and no network or system configuration.
  fs.writeFileSync(join(home, "config"), "[credential]\n  helper = !other-login\n");
  install("other-login", 'console.log("username=ordinary\\npassword=fixture");');
  install("gh", 'console.log("username=discovery\\npassword=fixture");');
  install("git", `
    const result = require("node:child_process").execFileSync("/usr/bin/git",
      [...args.slice(0, args.indexOf("clone")), "credential", "fill"],
      { input: "protocol=https\\nhost=github.com\\n\\n", encoding: "utf8" });
    fs.mkdirSync("work");
    fs.writeFileSync("work/account", result.match(/username=(.+)/)[1]);
  `);
  for (const [repository, expected] of [
    ["org/shared", "discovery"], ["https://github.com/org/shared.git", "ordinary"],
  ]) {
    const path = await clone({ repository, name: expected });
    assert.equal(fs.readFileSync(join(path, "account"), "utf8"), expected);
  }
});

test("never adopts or replaces a file, link or empty directory, even one created during clone", async (t) => {
  const { root, home, clone, install } = fixture(t);
  fs.mkdirSync(join(root, "empty"));
  fs.writeFileSync(join(root, "file"), "keep");
  fs.symlinkSync(home, join(root, "link"));
  install("git", `
    fs.mkdirSync(home + "/chosen/race");
    fs.mkdirSync("work");
    fs.writeFileSync("work/partial", "");
  `);
  for (const name of ["empty", "file", "link", "race"]) await assert.rejects(clone({ name }), /already exists/);
  assert.deepEqual(fs.readdirSync(root).sort(), ["empty", "file", "link", "race"]);
  assert.equal(fs.readFileSync(join(root, "file"), "utf8"), "keep");
  assert.equal(fs.readlinkSync(join(root, "link")), home);
  assert.deepEqual(fs.readdirSync(join(root, "empty")), []);
  assert.deepEqual(fs.readdirSync(join(root, "race")), []);
});

test("a parent swapped during checkout cannot redirect publication or cleanup", async (t) => {
  const { root, home, install } = fixture(t);
  const parent = join(root, "parent");
  const outside = join(home, "outside");
  fs.mkdirSync(parent);
  fs.mkdirSync(outside);
  install("git", `
    const parent = home + "/chosen/parent";
    fs.renameSync(parent, parent + "-moved");
    fs.symlinkSync(home + "/outside", parent);
    fs.mkdirSync("work");
    fs.writeFileSync("work/tracked", "new");
  `);
  const access = projectAccess();
  await access.choose(root);
  await assert.rejects(access.perform("clone", root, parent, { repository: "org/repo" }), /changed|symbolic link/);
  assert.deepEqual(fs.readdirSync(parent + "-moved"), []);
  assert.deepEqual(fs.readdirSync(outside), []);
});

for (const command of ["gh", "git"]) {
  test("aborting " + command + " leaves no partial result", { timeout: 10_000 }, async (t) => {
    const { root, home, clone, install } = fixture(t);
    install(command, `
      if (args.includes("clone")) {
        fs.mkdirSync("work");
        fs.writeFileSync("work/partial", "unfinished");
      }
      fs.writeFileSync(home + "/ready", "");
      setTimeout(() => process.exit(1), 12_000);
    `);
    const controller = new AbortController();
    const { signal } = controller;
    const file = join(home, "ready");
    const ready = new Promise((resolve) => {
      fs.watchFile(file, { interval: 20 }, (stat) => {
        if (stat.nlink) resolve();
      });
    });
    t.after(() => {
      fs.unwatchFile(file);
      controller.abort();
    });
    const run = () => command === "git" ? clone({ signal }) : listRepositories(signal);
    const request = run();
    await Promise.race([ready, request]);
    controller.abort(new Error("private reason"));
    await assert.rejects(request, { name: "AbortError", message: "Request cancelled." });
    await assert.rejects(run(), { name: "AbortError" });
    assert.deepEqual(fs.readdirSync(root), []);
  });
}
