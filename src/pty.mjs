import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const host = fileURLToPath(new URL("./pty_host.py", import.meta.url));
const folderError = "The project folder changed. Use Open folder to choose it again.";
const shellError = "Cannot start your shell. Check your shell path and permissions.";
const hostError = "Cannot open the terminal. Check that /usr/bin/python3 is installed.";

function checkSize(cols, rows) {
  if (!Number.isInteger(cols) || cols < 2 || cols > 1000 ||
      !Number.isInteger(rows) || rows < 1 || rows > 500) {
    throw new Error("Invalid terminal size.");
  }
}

export async function openPty({ cwd, device, inode, cols, rows, onData, onExit }) {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || cwd !== resolve(cwd) ||
      !cwd.isWellFormed() || cwd.includes("\0") ||
      ![device, inode].every((n) => typeof n === "string" && /^\d{1,20}$/.test(n))) {
    throw new Error(folderError);
  }
  checkSize(cols, rows);
  const shell = process.env.SHELL ?? userInfo().shell;
  if (!shell || !isAbsolute(shell)) throw new Error(shellError);

  // Keep terminal data raw in both directions. A separate control pipe lets
  // close and resize through even if the shell is blocked on a large paste.
  const child = spawn("/usr/bin/python3", [
    "-I", "-S", "-B", "-X", "utf8", host, cwd, device, inode, String(cols), String(rows),
  ], {
    env: { ...process.env, SHELL: shell, TERM: "xterm-256color", COLORTERM: "truecolor" },
    stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"],
  });
  const [input, output, , control, status] = child.stdio;
  const opened = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let ready = false;
  let exited = false;
  let closing = false;
  let closeTimeout;
  let forced = false;
  let paused = false;

  function send(pipe, chunk) {
    if (closing || !pipe.writable) throw new Error("This terminal has closed.");
    if (pipe.writableLength + Buffer.byteLength(chunk) > 1024 * 1024) {
      throw new Error("The terminal is busy. Wait before sending more input.");
    }
    pipe.write(chunk);
  }

  function close() {
    if (!closing) {
      closing = true;
      input.destroy();
      control.destroy();
      output.resume();
      // Bound shutdown if the platform hangs while releasing a busy PTY.
      closeTimeout = setTimeout(() => {
        forced = child.kill("SIGKILL");
      }, 3000).unref();
    }
    return closed.promise;
  }

  const terminal = {
    write(text) {
      if (typeof text !== "string" || text.length > 65_536) {
        throw new Error("Send up to 65,536 characters to the terminal at once.");
      }
      if (text) send(input, text);
    },
    resize(cols, rows) {
      checkSize(cols, rows);
      const size = Buffer.alloc(4);
      size.writeUInt16BE(cols);
      size.writeUInt16BE(rows, 2);
      send(control, size);
    },
    pause() {
      paused = true;
      if (!closing) output.pause();
    },
    resume() {
      paused = false;
      output.resume();
    },
    close,
  };

  const timeout = setTimeout(() => {
    opened.reject(new Error("The terminal took too long to start. Try again."));
    close();
    child.kill("SIGTERM");
  }, 10_000);
  output.setEncoding("utf8").pause();
  output.on("data", (text) => {
    if (!closing) onData(text);
  });
  status.on("data", (chunk) => {
    // R follows a successful exec. X distinguishes a shell exit (including
    // nonzero statuses) from a bridge failure. No shell text uses this pipe.
    if (chunk.includes("R") && !ready && !closing) {
      clearTimeout(timeout);
      ready = true;
      opened.resolve(terminal);
      setImmediate(() => {
        if (!paused) output.resume();
      });
    }
    if (chunk.includes("X")) exited = true;
  });
  child.on("error", () => opened.reject(new Error(hostError)));
  // EPIPE is expected if the user exits while input is still arriving.
  for (const pipe of [input, output, control, status]) pipe.on("error", () => pipe.destroy());
  child.once("close", (code) => {
    clearTimeout(timeout);
    clearTimeout(closeTimeout);
    const cancelled = closing;
    closing = true;
    closed.resolve();
    if (!ready) {
      opened.reject(new Error(code === 2 ? folderError : code === 3 ? shellError : hostError));
    } else {
      onExit({
        code: exited && !cancelled ? code : null,
        error: forced ? "The shell didn’t close cleanly. Check for running commands." :
          exited || cancelled ? null : "The terminal stopped unexpectedly. Open a new terminal.",
      });
    }
  });
  return opened.promise;
}
