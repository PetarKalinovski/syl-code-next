import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../prototype/build.mjs", import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "syl-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = (name) => join(cwd, name);
  mkdirSync(path("prototype"));
  writeFileSync(path("prototype/chat.mjs"), "window.repositories = __GITHUB_REPOS__;");
  writeFileSync(path("prototype/styles.css"), "");
  writeFileSync(path("prototype/messages.css"), "");
  writeFileSync(path("gh"), `#!/bin/sh
printf '%s\\n' "$@" > args
printf '%s' "$RESPONSE"
echo "sensitive diagnostic" >&2
exit "$STATUS"
`, { mode: 0o700 });

  function build(response, status = 0) {
    const args = response === undefined ? [script] : [script, "--github"];
    return spawnSync(process.execPath, args, {
      cwd,
      env: { PATH: cwd, RESPONSE: response, STATUS: String(status) },
      encoding: "utf8",
    });
  }
  return { build, path };
}

test("only the opt-in build requests GitHub names and writes them to an owner-only file", (t) => {
  const { build, path } = fixture(t);
  const shared = path("dist/syl.html");
  const personal = path("dist/syl-github.html");
  const sample = build();
  assert.equal(sample.status, 0, sample.stderr);
  assert.equal(existsSync(path("args")), false);
  assert.equal(existsSync(personal), false);
  const original = readFileSync(shared, "utf8");
  assert.equal(sample.stdout, `dist/syl.html ${Buffer.byteLength(original)} bytes\n`);
  assert.match(original, /window.repositories = null/);

  writeFileSync(personal, "old file", { mode: 0o644 });
  const result = build("org/first\nowner/second.app\norg/first\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, "");
  const args = readFileSync(path("args"), "utf8").trim().split("\n");
  assert.equal(args[0], "api");
  assert.equal(args[args.indexOf("--hostname") + 1], "github.com");
  assert.ok(args.includes("--paginate"));
  assert.equal(args[args.indexOf("--jq") + 1], ".[].full_name");
  const query = new URL(args.find((arg) => arg.startsWith("user/repos?")), "https://api.github.com");
  assert.equal(query.searchParams.get("visibility"), "all");
  assert.equal(query.searchParams.get("affiliation"), "owner,collaborator,organization_member");
  assert.equal(readFileSync(shared, "utf8"), original);
  assert.equal(statSync(personal).mode & 0o777, 0o600);
  const html = readFileSync(personal, "utf8");
  assert.match(html, /"org\/first", "owner\/second.app"/);
  assert.equal(html.match(/org\/first/g).length, 1);
  assert.doesNotMatch(html, /sensitive diagnostic/);
});

test("failed, empty and invalid GitHub responses are reported without disclosing data", (t) => {
  const { build, path } = fixture(t);
  for (const [response, status, message] of [
    ["org/private", 1, /gh auth status/],
    ["", 0, /No repositories/],
    ["org/private\n</script>", 0, /invalid repository/],
  ]) {
    const result = build(response, status);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout + result.stderr, /org\/private|sensitive diagnostic|<\/script>/);
    assert.equal(existsSync(path("dist/syl-github.html")), false);
    assert.equal(existsSync(path("dist/syl.html")), false);
  }
});

test("symbolic links cannot redirect or expose the personal build", (t) => {
  for (const [target, link] of [
    ["dist/syl.html", "dist/syl-github.html"],
    ["dist/syl-github.html", "dist/syl.html"],
    ["prototype", "dist"],
  ]) {
    const { build, path } = fixture(t);
    if (link !== "dist") {
      mkdirSync(path("dist"));
      writeFileSync(path(target), "safe");
    }
    symlinkSync(path(target), path(link));
    const result = build("org/private");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /symbolic link/);
    assert.equal(existsSync(path("args")), false);
    if (link !== "dist") assert.equal(readFileSync(path(target), "utf8"), "safe");
  }
});
