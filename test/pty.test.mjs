import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openPty } from "../src/pty.mjs";

const limits = { timeout: 10_000 };

// A killed process stays listed until the system collects it. The bound is
// shorter than any job here lasts, so one that wasn't killed still fails.
async function gone(pid) {
  const deadline = Date.now() + 2000;
  while (true) {
    try {
      process.kill(Number(pid), 0);
    } catch (error) {
      assert.equal(error.code, "ESRCH");
      return;
    }
    assert.ok(Date.now() < deadline, "The process is still running");
    await pause(10);
  }
}

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "syl-pty-")));
  const cwd = join(home, "a project 🌱");
  mkdirSync(cwd);
  const info = lstatSync(cwd, { bigint: true });
  const previous = { ...process.env };
  const env = {
    HOME: home, SHELL: "/bin/sh", ENV: "/dev/null", HISTFILE: "/dev/null",
    PATH: "/usr/bin:/bin", PS1: "syl> ", LANG: "en_US.UTF-8",
  };

  for (const name of Object.keys(previous)) delete process.env[name];
  Object.assign(process.env, env);
  let terminal;
  const events = new EventEmitter();
  const exits = [];
  let output = "";
  const options = {
    cwd, device: String(info.dev), inode: String(info.ino), cols: 89, rows: 26,
    onData(text) {
      output += text;
      events.emit("change");
    },
    onExit(result) {
      exits.push(result);
      events.emit("change");
    },
  };
  t.after(async () => {
    await terminal?.close();
    for (const name of Object.keys(env)) delete process.env[name];
    Object.assign(process.env, previous);
    rmSync(home, { recursive: true, force: true });
  });

  async function until(pattern) {
    while (!pattern.test(output) && !exits.length) await once(events, "change", { signal: t.signal });
    assert.match(output, pattern);
    return output.match(pattern);
  }

  async function open() {
    terminal = await openPty(options);
    terminal.write("stty -echo; printf 'start%s\\n' ed\r");
    await until(/started\r\n/);
    return terminal;
  }

  return { env, options, open, until, exits, events, output: () => output };
}

test("opens a controlling TTY in the approved project, resizes it and drains output on exit", limits,
  async (t) => {
    const { options, open, until, exits, output, events } = fixture(t);
    const terminal = await open();
    terminal.write("test -t 0 && test -t 1 && test -t 2 && tty && pwd -P && stty size\r");
    await until(/26 89\r\n/);
    assert.match(output(), /\/dev\/\S+\r\n/);
    assert.ok(output().includes(options.cwd + "\r\n"));
    terminal.resize(120, 37);
    // Sizes and typed text use separate channels, so let the new size arrive.
    terminal.write("until stty size | grep -q '^37 '; do sleep 0.01; done; stty size; printf 'start-\\360\\237'; read line; printf '\\221\\213-end\\n'; exit 17\r");
    await until(/37 120\r\nstart-/);
    terminal.write("\r");
    while (!exits.length) await once(events, "change", { signal: t.signal });
    assert.match(output(), /start-👋-end\r\n/);
    assert.deepEqual(exits, [{ code: 17, error: null }]);
    assert.throws(() => terminal.write("exit\r"), /closed/);
    await terminal.close();
    assert.equal(exits.length, 1);
  });

test("Ctrl+C interrupts the foreground job and leaves the interactive shell usable", limits, async (t) => {
  const { open, until } = fixture(t);
  const terminal = await open();
  terminal.write("/bin/sh -c 'echo working-$$; exec sleep 30'; printf 'status-%s\\n' $?\r");
  await until(/working-\d+\r\n/);
  terminal.write("\x03");
  await until(/status-130\r\n/);
  terminal.write("printf 'still%s\\n' here\r");
  await until(/stillhere\r\n/);
});

test("pause and resume preserve output and limit oversized or queued input", limits, async (t) => {
  const { options, open, until, output } = fixture(t);
  const terminal = await open();
  for (const size of [[1, 24], [1001, 24], [80, 0], [80, 501], [80, 2.5]]) {
    assert.throws(() => terminal.resize(...size), /size/);
  }
  assert.throws(() => terminal.write("a".repeat(65_537)), /65,536/);
  const file = join(options.cwd, "sent");
  writeFileSync(file, "");
  terminal.pause();
  const before = output();
  terminal.write("printf 'after%s\\n' pause; printf ack >sent\r");
  // Read the file itself. A change notice can be lost right after watching starts.
  while (readFileSync(file, "utf8") !== "ack") await pause(10, undefined, { signal: t.signal });
  assert.equal(output(), before);
  terminal.resume();
  await until(/afterpause\r\n/);
  terminal.write("/bin/sh -c 'echo blocked-$$; exec sleep 30'\r");
  await until(/blocked-\d+\r\n/);
  terminal.pause();
  assert.throws(() => {
    const text = "a".repeat(65_536);
    for (let i = 0; i < 128; i++) terminal.write(text);
  }, /busy/);
  await terminal.close();
});

test("closing a busy shell releases the terminal even with unread output", limits, async (t) => {
  const { open, until, exits } = fixture(t);
  const terminal = await open();
  terminal.write("/bin/sh -c 'echo flooded-$$; exec yes filling-the-terminal'\r");
  const [, pid] = await until(/flooded-(\d+)\r\n/);
  await until(/filling-the-terminal\r\n/);
  terminal.pause();
  await terminal.close();
  assert.deepEqual(exits, [{ code: null, error: null }]);
  await gone(pid);
});

for (const mode of ["-m", "+m"]) {
  test("close stops a paused foreground group once with set " + mode, limits, async (t) => {
    const { open, until, exits } = fixture(t);
    const terminal = await open();
    terminal.write(`set ${mode}; /bin/sh -c 'trap "" HUP TERM; echo worker-$$; exec sleep 5'\r`);
    const [, pid] = await until(/worker-(\d+)\r\n/);
    process.kill(Number(pid), 0);
    terminal.pause();
    await Promise.all([terminal.close(), terminal.close()]);
    await gone(pid);
    assert.deepEqual(exits, [{ code: null, error: null }]);
  });
}

test("losing the desktop's pipe closes the session even with a foreground job", limits, async (t) => {
  const { env, options, until } = fixture(t);
  const helper = fileURLToPath(new URL("../src/pty_host.py", import.meta.url));
  const child = spawn("/usr/bin/python3", [
    "-I", "-S", "-B", "-X", "utf8", helper, options.cwd, options.device, options.inode, "80", "24",
  ], { env, stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"] });
  t.after(() => child.stdio[3].destroy());
  const closed = once(child, "close", { signal: t.signal });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", options.onData);
  child.stdin.write("/bin/sh -c 'echo detached-$$; exec sleep 30'\r");
  const [, pid] = await until(/detached-(\d+)\r\n/);
  child.stdin.end();
  const [code] = await closed;
  assert.equal(code, 0);
  await gone(pid);
});

test("rejects invalid grants, replaced projects and links to the original project", limits, async (t) => {
  const { options, exits } = fixture(t);
  for (const change of [
    { cwd: "." }, { device: undefined }, { device: "1e6" }, { inode: 1 },
    { device: options.device + "1" }, { inode: options.inode + "1" },
  ]) {
    await assert.rejects(openPty({ ...options, ...change }), /folder/);
  }
  renameSync(options.cwd, options.cwd + "-original");
  mkdirSync(options.cwd);
  await assert.rejects(openPty(options), /folder/);
  const link = options.cwd + "-link";
  symlinkSync(options.cwd + "-original", link);
  await assert.rejects(openPty({ ...options, cwd: link }), /folder/);
  await assert.rejects(openPty({ ...options, cwd: link + "/" }), /folder/);
  assert.deepEqual(exits, []);
});
