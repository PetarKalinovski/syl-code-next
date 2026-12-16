import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runAgent } from "../src/agents.mjs";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "syl-agents-")));
  const bin = join(root, "bin");
  const project = join(root, "test project");
  const record = join(root, "request.json");
  fs.mkdirSync(bin);
  fs.mkdirSync(project);
  fs.symlinkSync(process.execPath, join(bin, "node"));
  const environment = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: root, PATH: bin, TMPDIR: root });
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, environment);
    fs.rmSync(root, { recursive: true, force: true });
  });

  function install(command, body) {
    fs.writeFileSync(join(bin, command), `#!/usr/bin/env node
      const fs = require("node:fs");
      const stdin = fs.readFileSync(0, "utf8");
      fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
        args: process.argv.slice(2), cwd: process.cwd(), mode: fs.statSync(".").mode & 0o777, stdin,
      }));
      ${body}
    `, { mode: 0o700 });
  }
  return {
    project,
    install,
    request: () => JSON.parse(fs.readFileSync(record, "utf8")),
    send: (options = {}) => runAgent({
      provider: "Codex", cwd: project, history: [], text: "Hello", ...options,
    }),
  };
}

const message = { type: "item.completed", item: { type: "agent_message", text: "Final 📝" } };
const completed = { type: "turn.completed" };
const result = { type: "result", subtype: "success", is_error: false, result: "Hello!" };

function emit(...events) {
  return events.map((event) => `console.log(JSON.stringify(${JSON.stringify(event)}));`).join("\n");
}

test("Codex runs read-only in the chosen project, sends context only by stdin and returns the final answer", async (t) => {
  const { project, install, send, request } = fixture(t);
  install("codex", emit(
    { type: "thread.started" },
    { type: "item.completed", item: { type: "agent_message", text: "Progress" } },
    { type: "item.completed", item: { type: "command_execution", text: "Private output" } },
    message, completed,
  ));
  const history = [
    { role: "user", text: "Remember the sky." },
    { role: "assistant", text: "Blue", provider: "Claude Code" },
  ];
  const text = "--help\n$(echo test) \"🌌\"";
  assert.equal(await send({ history, text }), "Final 📝");
  const { cwd, args, stdin } = request();
  assert.equal(cwd, project);
  assert.deepEqual(args, [
    "-a", "never", "exec", "--ephemeral", "--ignore-user-config", "--sandbox", "read-only",
    "--skip-git-repo-check", "--json", "-",
  ]);
  assert.deepEqual(JSON.parse(stdin.split("\n")[1]), [
    history[0], { role: "assistant", text: "Blue" }, { role: "user", text },
  ]);
  assert.equal(fs.existsSync(project), true);
});

test("Claude Code uses read tools only and leaves no scratch project or session behind", async (t) => {
  const { install, send, request } = fixture(t);
  install("claude", emit(result));
  assert.equal(await send({ provider: "Claude Code", cwd: null }), "Hello!");
  const { args, cwd, mode, stdin } = request();
  assert.deepEqual(args, [
    "--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep", "--permission-mode",
    "dontAsk", "--print", "--no-session-persistence", "--output-format", "json",
    "--disable-slash-commands",
  ]);
  assert.match(stdin, /Hello/);
  assert.equal(mode, 0o700);
  assert.equal(fs.existsSync(cwd), false);
});

test("bounds recent history without cutting off the user's request", async (t) => {
  const { install, send, request } = fixture(t);
  install("codex", emit(message, completed));
  const history = [
    { role: "user", text: "Oldest" },
    { role: "assistant", text: "x".repeat(100_000) },
    { role: "user", text: "Recent" },
  ];
  await send({ history, text: "Current" });
  const { stdin } = request();
  assert.doesNotMatch(stdin, /Oldest/);
  assert.match(stdin, /Recent.*Current/);
  assert.ok(stdin.length < 34_000);
  await assert.rejects(send({ text: "x".repeat(131_073) }), /Shorten/);
});

test("refuses unavailable or unrecognized providers and relative projects without falling back", async (t) => {
  const { project, install, send } = fixture(t);
  install("claude", emit(result));
  await assert.rejects(send(), /codex.*PATH/);
  fs.copyFileSync(join(process.env.PATH, "claude"), join(project, "codex"));
  fs.writeFileSync(join(project, "node"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  process.env.PATH = ".:" + process.env.PATH;
  await assert.rejects(send(), /codex.*PATH/);
  assert.equal(await send({ provider: "Claude Code" }), "Hello!");
  await assert.rejects(send({ provider: "claude" }), /Choose Codex or Claude Code/);
  await assert.rejects(send({ cwd: "." }), /project folder/);
});

test("rejects incomplete, failed, malformed and oversized output without exposing private data", async (t) => {
  const { install, send, request } = fixture(t);
  for (const body of [
    emit(message),
    emit(message, { type: "turn.failed" }, completed),
    emit({ ...message, item: { ...message.item, phase: "commentary" } }, completed),
    'console.log("PRIVATE invalid JSON")',
    emit(message, completed) + '; console.error("PRIVATE error"); process.exitCode = 1;',
  ]) {
    install("codex", body);
    await assert.rejects(send({ cwd: null }), (error) => {
      assert.match(error.message, /Codex/);
      assert.doesNotMatch(error.message, /PRIVATE|Final/);
      return true;
    });
    assert.equal(fs.existsSync(request().cwd), false);
  }
  install("codex", 'console.log("x".repeat(4 * 1024 * 1024));');
  await assert.rejects(send(), /too much output/);

  for (const patch of [{ type: "tool" }, { subtype: "failure" }, { is_error: true }, { result: " " }]) {
    install("claude", emit({ ...result, ...patch }));
    await assert.rejects(send({ provider: "Claude Code" }), /Claude Code.*no complete answer/);
  }
});

for (const reason of ["abort", "timeout"]) {
  test(`${reason} stops a running CLI and its worker`, { timeout: 10_000 }, async (t) => {
    const { project, install, send } = fixture(t);
    const worker = 'require("node:fs").writeFileSync("ready", ""); setTimeout(() => {}, 15000)';
    install("codex", `
      require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(worker)}], {
        stdio: "inherit",
      });
    `);
    const file = join(project, "ready");
    const ready = new Promise((resolve) => {
      fs.watchFile(file, { interval: 20 }, (stat) => {
        if (stat.nlink) resolve();
      });
    });
    t.after(() => fs.unwatchFile(file));
    const controller = new AbortController();
    if (reason === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    const promise = send({ signal: controller.signal });
    await Promise.race([ready, promise]);
    if (reason === "abort") {
      controller.abort();
      await assert.rejects(promise, { name: "AbortError" });
    } else {
      t.mock.timers.tick(300_000);
      await assert.rejects(promise, /timed out/);
    }
  });
}
