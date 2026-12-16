#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const execute = (command, args) => spawnSync(command, args, {
  cwd: root, encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
});
function git(...args) {
  const result = execute("git", args);
  if (result.status !== 0) throw new Error(result.stderr || String(result.error));
  return result.stdout.trim();
}

function verify(ref) {
  const base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
  const head = git("rev-parse", "HEAD");
  const range = base + "..." + head;
  const checks = [], observations = [], gaps = [];
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  const changes = git("diff", "--name-only", "--no-renames", "-z", range).split("\0");
  function clean() {
    if (git("rev-parse", "HEAD") !== head || git("status", "--porcelain", "-uall")) {
      throw new Error("The checkout changed or contains uncommitted work. Verify a clean commit.");
    }
  }
  function check(cmd, args) {
    const result = execute(cmd, args);
    const command = [cmd, ...args].join(" ");
    checks.push({command, exit: result.status});
    if (result.status !== 0) {
      console.error(result.stdout, result.stderr);
      throw new Error(command + " failed. " + (result.error ?? ""));
    }
    return result.stdout;
  }
  clean();
  const product = files.filter(f => f.startsWith("src/"));
  const changedCode = changes.filter(f => f.startsWith("src/"));
  const suites = files.filter(f => /^test\/.+\.test\.mjs$/.test(f));
  if (changedCode.length && !product.length) throw new Error("Product removal needs explicit behavioral verification.");
  check("git", ["diff", "--check", range]);
  const tested = new Set();
  for (const suite of suites) {
    const tap = check(process.execPath, ["--test", "--test-reporter=tap", suite]);
    const counts = {};
    for (const field of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) {
      const match = tap.match(new RegExp("^# " + field + " ([0-9]+)$", "m"));
      if (!match) throw new Error("Missing test count for " + suite + " " + field);
      counts[field] = Number(match[1]);
    }
    // Node emits a synthetic file-level success when no tests register.
    const fileOnly = counts.tests === 1 && tap.split("\n").some(line =>
      line === "ok 1 - " + suite || line === "ok 1 - " + join(root, suite));
    if (fileOnly || !counts.pass || counts.pass !== counts.tests || counts.skipped || counts.todo) {
      throw new Error("Empty or incomplete suite " + suite);
    }
    observations.push({suite, ...counts});
    tested.add(suite);
  }
  if (!tested.size) throw new Error("No verification suites found.");
  for (const path of ["destination", "chats", "session"]) {
    if (product.includes("src/" + path + ".mjs") && !tested.has("test/" + path + ".test.mjs")) {
      throw new Error("Missing required " + path + " suite.");
    }
  }
  const known = ["src/chats.mjs", "src/destination.mjs"];
  if (changedCode.some(f => !known.includes(f) && f !== "src/session.mjs")) {
    gaps.push("New or changed modules need a documented behavior probe before publication.");
  }
  if (known.every(f => product.includes(f))) {
    const session = product.includes("src/session.mjs");
    check(process.execPath, ["scripts/check-chat-flow.mjs", ...(session ? ["--session"] : [])]);
    if (session) observations.push("An offline reply kept the draft. Retry reopened its original chat and cleared the draft.");
    observations.push("Resolved three machines and settled and reopened same-ID chats on each. Offline and implicit Pi choices were rejected.");
  } else {
    gaps.push("Cross-module chat flow requires both routing and sidebar code.");
  }
  if (!product.length) gaps.push("No product code in this commit. Only verification infrastructure was tested.");
  gaps.push("No network delivery, storage, user interface or live device was exercised.");
  clean();
  const data = {version: 2, base, head, status: "passed", node: process.version,
    verifiedAt: new Date().toISOString(), checks, observations, gaps};
  const dir = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "verify");
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const path = join(dir, head + ".json");
  const tmp = path + "." + process.pid;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", {flag: "wx", mode: 0o600});
  renameSync(tmp, path);
  console.log(JSON.stringify({path, ...data}, null, 2));
}

try {
  verify(process.argv[2] ?? "origin/main");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
