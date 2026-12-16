import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

const codex = [
  "codex", "-a", "never", "exec", "--ephemeral", "--ignore-user-config",
  "--sandbox", "read-only", "--skip-git-repo-check", "--json", "-",
];
const claude = [
  "claude", "--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep",
  "--permission-mode", "dontAsk", "--print", "--no-session-persistence",
  "--output-format", "json", "--disable-slash-commands",
];

function executable(command, directories) {
  // On macOS spawn can search the host's original PATH even with a custom child environment.
  for (const directory of directories) {
    const path = join(directory, command);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      continue;
    }
  }
}

function prompt(history, text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Write a message before sending.");
  if (Buffer.byteLength(text) > 128 * 1024) throw new Error("Shorten your message to 128 KiB or less.");
  const messages = [{ role: "user", text }];
  let remaining = 32_768;
  for (const message of history.slice(-20).reverse()) {
    if (remaining <= 0) break;
    const content = message.text.slice(0, remaining);
    messages.unshift({ role: message.role, text: content });
    remaining -= content.length;
  }
  return "Answer the last user message in this conversation. You have read-only access.\n" +
    JSON.stringify(messages);
}

function codexReply(output) {
  let reply;
  for (const line of output.trim().split("\n")) {
    if (!line.trim()) continue;
    const { type, item } = JSON.parse(line);
    if (type === "turn.failed") return;
    if (type === "turn.completed") return reply;
    if (type === "item.completed" && item?.type === "agent_message" && item.phase !== "commentary") {
      reply = item.text;
    }
  }
}

function claudeReply(output) {
  const event = JSON.parse(output);
  if (event.type === "result" && event.subtype === "success" && event.is_error === false) {
    return event.result;
  }
}

function cancelled() {
  return new DOMException("Reply cancelled.", "AbortError");
}

function execute(provider, cwd, input, signal) {
  const [command, ...args] = provider === "Codex" ? codex : claude;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const unavailable = new Error(
      `Cannot start ${provider}. Check that ${command} is installed on PATH and the folder is available.`,
    );
    let child;
    const group = process.platform !== "win32";
    try {
      const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
      const path = executable(command, directories);
      if (!path) return reject(unavailable);
      child = spawn(path, args, {
        cwd,
        env: { ...process.env, PATH: directories.join(delimiter), PWD: cwd },
        detached: group,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      return reject(unavailable);
    }

    const failed = new Error(
      `${provider} couldn’t reply. Check your CLI sign-in and connection, then try again.`,
    );
    const chunks = [];
    let bytes = 0;
    let failure;
    function stop(error) {
      if (failure) return;
      failure = error;
      if (!child.pid) return;
      // CLI launchers may leave a worker holding the output pipe open.
      try {
        if (group) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
    const abort = () => stop(cancelled());
    const timeout = setTimeout(
      () => stop(new Error(`${provider} timed out. Try a shorter request.`)),
      5 * 60_000,
    );
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", () => stop(unavailable));
    child.stdin.on("error", () => stop(failed));
    child.stdout.on("error", () => stop(failed));
    child.stdout.on("data", (chunk) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) {
        stop(new Error(`${provider} returned too much output. Ask for a shorter reply.`));
      } else chunks.push(chunk);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (failure || code !== 0) return reject(failure ?? failed);
      try {
        const output = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        const reply = provider === "Codex" ? codexReply(output) : claudeReply(output);
        if (typeof reply === "string" && reply.trim()) return resolve(reply);
      } catch {
        // JSON errors can include private text from the CLI.
      }
      reject(new Error(`${provider} returned no complete answer. Check the CLI version and try again.`));
    });
    child.stdin.end(input);
  });
}

export async function runAgent({ provider, cwd, history, text, signal }) {
  if (provider !== "Codex" && provider !== "Claude Code") {
    throw new Error("Choose Codex or Claude Code.");
  }
  const input = prompt(history, text);
  if (cwd !== null) {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("Choose the project folder again.");
    return execute(provider, cwd, input, signal);
  }

  const scratch = await mkdtemp(join(tmpdir(), "syl-chat-")).catch(() => {
    throw new Error("Cannot create a temporary chat folder. Check free space and permissions.");
  });
  try {
    return await execute(provider, scratch, input, signal);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {
      throw new Error("Cannot remove the temporary chat folder. Check folder permissions.");
    });
  }
}
