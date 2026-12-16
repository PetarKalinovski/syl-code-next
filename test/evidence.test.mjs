import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function fixture(t, suite) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "syl-evidence-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  run("git", "init", "--quiet");
  mkdirSync(join(cwd, "scripts"));
  for (const file of ["verify.mjs", "counts.mjs"]) {
    copyFileSync(new URL("../scripts/" + file, import.meta.url), join(cwd, "scripts", file));
  }
  mkdirSync(join(cwd, "test"));
  writeFileSync(join(cwd, "test/example.test.mjs"), 'import test from "node:test"; ' + suite);
  run("git", "add", "scripts", "test");
  run("git", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
  const head = run("git", "rev-parse", "HEAD");
  const verify = () => JSON.parse(run(process.execPath, "scripts/verify.mjs", head));
  return { head, verify, env, record: join(cwd, ".git", "verify", head + ".json") };
}

test("a second verifier run preserves the runner record and returns separate fresh evidence", (t) => {
  const { head, verify, record } = fixture(t, 'test("example", () => {});');
  const first = verify();
  assert.equal(first.path, record);
  assert.equal(first.observations[0].pass, 1);
  const frozen = JSON.stringify({ version: 3, head, run: "protected" });
  writeFileSync(record, frozen);
  const fresh = verify();
  assert.equal(readFileSync(record, "utf8"), frozen, "rerun replaced the runner record");
  assert.notEqual(fresh.path, record);
  const saved = JSON.parse(readFileSync(fresh.path, "utf8"));
  assert.equal(saved.head, head);
  assert.equal(saved.base, head);
  assert.equal(saved.status, "passed");
  assert.equal(saved.observations[0].pass, 1);
});

test("an inherited filter cannot hide a failing test from verification", (t) => {
  const { env, verify } = fixture(t, 'test("ok", () => {}); test("hidden", () => { throw Error("hidden failure"); });');
  env.NODE_OPTIONS = "--test-skip-pattern=hidden";
  assert.throws(verify, (error) => error.status === 1 && /hidden failure/.test(error.stderr));
});

test("a clean process exit cannot hide unfinished tests", (t) => {
  const { verify } = fixture(t, `
    import { setImmediate } from "node:timers/promises";
    test("first", () => {});
    test("exits early", async () => { await setImmediate(); process.exit(0); });
    test("last", () => { throw Error("unreached"); });
  `);
  assert.throws(verify, (error) => error.status === 1 && /incomplete suite/.test(error.stderr));
});

test("a complete group with nested tests passes without counting file or group events", (t) => {
  const { verify } = fixture(t, `
    import { describe } from "node:test";
    describe("group", () => {
      test("one", () => {});
      test("two", () => {});
    });
  `);
  const counts = verify().observations[0];
  assert.equal(counts.pass, 2);
  assert.equal(counts.tests, 2);
});
