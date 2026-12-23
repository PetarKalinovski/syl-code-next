import { execFile, spawn } from "node:child_process";
import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { agentDefaults, claudeModels, editLevels, localProviders, sinceAnswer, validBrief, validOptions, validSessionId } from "./agent-options.mjs";
import { antigravityTurn, AntigravityError } from "./antigravity.mjs";
import { withAgentFiles } from "./agent-files.mjs";
import { agentOutput } from "./agent-output.mjs";
import { quotedText, validQuotes } from "./chat-references.mjs";

// The CLI reads the key from its environment, so it stays out of the command line.
export const toolKey = "SYL_TASK_TOKEN";

function commandLine({ provider, editable, model, effort, persist, sessionId, imagePaths, streamInput, tools }) {
  if (provider === "Antigravity")
    return ["agy", "acp", "--stdio", "--disable-telemetry",
      editable === "full" ? "--dangerously-skip-permissions" : "--sandbox"];
  const selection = model ? ["--model", model] : [];
  if (provider === "Codex") {
    const access = {
      auto: ["--approve-for-me"],
      full: ["--dangerously-bypass-approvals-and-sandbox"],
    }[editable] ?? ["--ignore-user-config", "--ignore-rules", "--sandbox", "read-only"];
    // --sandbox belongs to exec, including when the subcommand is resume.
    return [
      "codex", ...(editable ? [] : ["-a", "never"]), "exec", ...(!persist ? ["--ephemeral"] : []),
      ...access, "--skip-git-repo-check", "--json", ...selection,
      ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []),
      ...(tools ? ["-c", `mcp_servers.syl.url=${JSON.stringify(tools.url)}`, "-c", `mcp_servers.syl.bearer_token_env_var="${toolKey}"`,
        "-c", `mcp_servers.syl.tool_timeout_sec=${tools.timeout}`] : []),
      ...(sessionId ? ["resume", sessionId] : []), ...imagePaths.flatMap((path) => ["--image", path]), "-",
    ];
  }
  // Read only keeps the restricted file tools. Auto and Full access run the
  // CLI with the user's own tools, MCP servers and skills.
  const readOnly = !editable;
  return [
    "claude", ...(readOnly ? ["--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep"] : []),
    "--permission-mode", { auto: "auto", full: "bypassPermissions" }[editable] ?? "dontAsk",
    "--permission-prompts", "none",
    "--print", ...(streamInput ? ["--input-format", "stream-json"] : []), ...(!persist ? ["--no-session-persistence"] : []),
    "--verbose", "--output-format", "stream-json", "--include-partial-messages",
    ...(readOnly ? ["--disable-slash-commands"] : []), ...selection, ...(effort ? ["--effort", effort] : []),
    ...(tools ? ["--mcp-config", JSON.stringify({ mcpServers: { syl: {
      type: "http", url: tools.url, headers: { Authorization: `Bearer \${${toolKey}}` }, timeout: tools.timeout * 1000,
    } } })] : []),
    ...(sessionId ? ["--resume", sessionId] : []),
  ];
}

export function environment(provider, accountHome) {
  const env = { ...process.env };
  delete env[toolKey];
  if (provider === "Antigravity") {
    if (accountHome !== undefined) throw new Error("Use the current Antigravity CLI sign-in.");
    return { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true", BROWSER: "/usr/bin/false" };
  }
  if (accountHome !== undefined) {
    try {
      if (!isAbsolute(accountHome) || !lstatSync(accountHome).isDirectory()) throw new Error();
      accessSync(accountHome, constants.R_OK | constants.X_OK);
    } catch {
      throw new Error("The selected account folder is unavailable. Check its location and permissions.");
    }
    // Environment credentials and provider overrides can supersede the selected profile.
    for (const key of Object.keys(env)) {
      if (/^(CODEX_|OPENAI_|AZURE_OPENAI_|CHATGPT_|ANTHROPIC_|CLAUDE_|CLAUDECODE$)/i.test(key)) {
        delete env[key];
      }
    }
    env[provider === "Codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = accountHome;
  }
  return env;
}

export function executable(command, directories) {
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

// Suggestions only. Keep custom IDs available when a CLI has no local catalog.
export async function modelSuggestions(provider, accountHome) {
  if (provider === "Claude Code") return claudeModels;
  const env = environment(provider, accountHome);
  const models = new Map();
  function add(id, label) {
    if (!id || !validOptions({ ...agentDefaults, model: id }) || models.has(id) || models.size >= 128) return;
    const name = typeof label === "string" && label.trim() && label.length <= 100 &&
      !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(label) ? label.trim() : id;
    models.set(id, { id, name });
  }
  if (provider === "Codex") {
    const home = env.CODEX_HOME || join(env.HOME, ".codex");
    if (!isAbsolute(home)) return [];
    const file = await open(join(home, "models_cache.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 8 * 1024 * 1024) return [];
      for (const item of JSON.parse(await file.readFile("utf8")).models)
        if (item?.visibility === "list") add(item.slug, item.display_name);
    } finally {
      await file.close();
    }
  } else if (provider === "Antigravity") {
    const path = executable("agy", (env.PATH ?? "").split(delimiter).filter(isAbsolute));
    if (!path) return [];
    const { stdout } = await promisify(execFile)(path, ["models"], {
      env, cwd: env.HOME, timeout: 10_000, maxBuffer: 256 * 1024,
    });
    // `agy models` combines an ACP model and its thought level in a single slug.
    for (const line of stdout.split(/\r?\n/)) {
      const [slug, label] = line.split("\t");
      if (label) add(slug.replace(/-(?:low|medium|high|xhigh|max)$/, ""),
        label.replace(/ \((?:low|medium|high|xhigh|max)\)$/i, ""));
    }
  } else return [];
  return [...models.values()];
}

// Sent before every turn of a mission's coordinator, with the mission's brief.
const coordinator = "You coordinate a mission in this project. Work toward its brief across replies: plan the work, " +
  "run independent parts as tasks with the syl task tools, follow them with wait_for_tasks, then check and merge " +
  "their branches. Do small or tightly coupled steps yourself. Keep the user posted in short updates and ask when " +
  "a decision is theirs.";

function prompt(history, text, editable, brief, quotes) {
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
  const access = editable ? "You may edit files in this project for this request." : "You have read-only access.";
  const mission = brief ? `${coordinator}\n<brief>\n${brief}\n</brief>\n\n` : "";
  return mission + `Answer the last user message in this conversation. ${access}\n` + JSON.stringify(messages) +
    (quotes ? quotedText(quotes) : "");
}

function stillGranted(path, grant) {
  if (!grant) return true;
  try {
    const info = lstatSync(path, { bigint: true });
    return path === grant.path && info.isDirectory() &&
      grant.device === String(info.dev) && grant.inode === String(info.ino);
  } catch {
    return false;
  }
}

const lostSession = (provider) =>
  `${provider} no longer has this chat’s session. Send again to continue from its recent messages.`;

function execute(options, cwd, input, env) {
  const { provider, signal } = options;
  const [command, ...args] = commandLine(options);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const unavailable = new Error(
      `Cannot start ${provider}. Check that ${command} is installed on PATH and the folder is available.`,
    );
    let child;
    const group = process.platform !== "win32";
    const resumesCodex = provider === "Codex" && Boolean(options.sessionId);
    try {
      const directories = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
      const path = executable(command, directories);
      if (!path) return reject(unavailable);
      // Both paths can change while the user decides or the other path is
      // being resolved. Do not yield between the last identity checks and spawn.
      if (!stillGranted(options.accountHome, options.accountGrant)) {
        return reject(new Error("The account profile changed. Check your sign-in and try again."));
      }
      if (!stillGranted(cwd, options.projectGrant)) {
        return reject(new Error("The project folder changed. Use Open folder to choose it again."));
      }
      if (options.beforeStart?.(env) === false)
        return reject(new Error("The account sign-in changed. Check the account before sending."));
      if (signal?.aborted) return reject(signal.reason);
      child = spawn(path, args, {
        cwd,
        env: { ...env, PATH: directories.join(delimiter), PWD: cwd },
        detached: group,
        stdio: ["pipe", "pipe", resumesCodex ? "pipe" : "ignore"],
      });
    } catch {
      return reject(unavailable);
    }
    // Codex names a missing session only here. The rest can be private and is dropped.
    let complaint = "";
    child.stderr?.setEncoding("utf8").on("data", (text) => {
      if (complaint.length < 16_384) complaint += text;
    }).on("error", () => {});

    const failed = new Error(
      `${provider} couldn’t reply. Check your CLI sign-in and connection, then try again.`,
    );
    const incomplete = new Error(`${provider} returned no complete answer. Check the CLI version and try again.`);
    const output = provider === "Antigravity"
      ? antigravityTurn(options, cwd, input, child.stdin, async (send) => {
          try {
            await options.preparePrompt?.();
            if (failure || exited || signal?.aborted) return;
            if (stillGranted(cwd, options.projectGrant) && options.beforeStart?.(env) !== false) {
              options.onSent?.();
              return send();
            }
          } catch {
            // Profile lookups and permission errors can include private paths.
          }
          if (!exited && !signal?.aborted)
            stop(new AntigravityError("The project or sign-in changed before sending. Check your selection."));
        })
      : agentOutput(options);
    let bytes = 0;
    let failure;
    let cancelSent = false;
    let force;
    let exited = false;
    let exitFailed = false;
    let idle, settle;
    function terminate(how = "SIGKILL") {
      if (!child.pid) return false;
      // CLI launchers may leave a worker holding the output pipe open.
      try {
        if (group) return process.kill(-child.pid, how);
      } catch {
        // The process group may already be gone.
      }
      return child.kill(how);
    }
    function stop(error) {
      if (failure) return;
      failure = error;
      if (!cancelSent) terminate();
      decided();
    }
    const abort = () => {
      if (!failure) {
        // Asked to end, a CLI first stores the session, so that the next message can go on from there.
        cancelSent = terminate(options.persist ? "SIGTERM" : "SIGKILL");
        if (cancelSent && options.persist) force = setTimeout(terminate, 1_500);
      }
      decided();
    };
    // Auto and Full access turns can run long jobs and wait for tasks. Stop ends them.
    const timeout = !options.editable && setTimeout(
      () => stop(new Error(`${provider} timed out. Try a shorter request.`)),
      5 * 60_000,
    );
    signal?.addEventListener("abort", abort, { once: true });
    child.once("spawn", () => {
      options.onStart?.();
      // Antigravity first agrees on the model and access. The others get the message right away.
      if (!output.start) options.onSent?.();
    });
    child.on("error", () => stop(unavailable));
    child.stdin.on("error", () => stop(failed));
    child.stdout.on("error", () => stop(failed));
    child.stdout.on("data", (chunk) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) {
        stop(new Error(`${provider} returned too much output. Ask for a shorter reply.`));
        return;
      }
      try {
        output.write(chunk);
      } catch (error) {
        // Decoder and JSON errors can include private text from the CLI.
        stop(error instanceof AntigravityError ? error : incomplete);
      }
      decided();
    });
    // A worker can hold stdout open after the CLI exits. Stop accepting
    // replacements at exit, but keep collecting output and own the chat until
    // close. Auto and Full access have no time limit, so after exit a holder
    // gets five minutes, or 30 seconds once the answer is complete, the CLI
    // exited unsuccessfully, an error is recorded or a cancel is sent. Output
    // never extends either deadline.
    // Releasing the pipe lets close settle as usual even when the holder is
    // in another process group.
    function release() {
      clearTimeout(idle);
      clearTimeout(settle);
      terminate();
      child.stdout.destroy();
    }
    let quiet;
    function decided() {
      if (exited && options.editable && !settle && (failure || cancelSent || exitFailed || output.done()))
        settle = setTimeout(release, 30_000);
    }
    child.once("exit", (code) => {
      exited = true;
      exitFailed = code !== 0;
      // Whatever it had started ends with it.
      if (force) {
        clearTimeout(force);
        terminate();
      }
      options.onExit?.();
      // A worker that only holds this open has nothing to add.
      if (child.stderr) quiet = setTimeout(() => child.stderr.destroy(), 1_000);
      if (options.editable) idle = setTimeout(release, 5 * 60_000);
      decided();
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      clearTimeout(idle);
      clearTimeout(settle);
      clearTimeout(quiet);
      signal?.removeEventListener("abort", abort);
      // A complete answer can win the race against Stop.
      if (cancelSent && (failure || code !== 0)) return reject(signal.reason);
      // CLIs delete old sessions. One that says the saved one is missing ran nothing.
      if (!failure && code !== 0 && options.sessionId &&
          (output.lost?.() || complaint.includes("no rollout found for thread id " + options.sessionId)))
        return reject(Object.assign(new Error(lostSession(provider)), { unopened: true }));
      if (failure || code !== 0) return reject(failure ?? failed);
      try {
        const reply = output.finish();
        if (reply) return resolve(reply);
      } catch {
        // A truncated last line or UTF-8 sequence also invalidates the turn.
      }
      reject(cancelSent ? signal.reason : incomplete);
    });
    if (output.start) output.start();
    else child.stdin.end(input);
  });
}

export async function runAgent({
  provider, cwd, history, text, signal, editable = false, model = "", effort = "",
  accountHome, persist = false, sessionId, files, onTool, onProgress, onStart, onSent, onSession, onExit, onFileEdit, projectGrant, accountGrant, beforeStart, preparePrompt,
  tools, brief, quotes, chooseSession,
}) {
  if (!localProviders.includes(provider)) throw new Error("Choose Codex, Claude Code or Antigravity.");
  if (provider === "Antigravity" && (!editable || cwd === null))
    throw new Error("Antigravity needs a project with Auto or Full access. Choose another provider for Read only.");
  if (!editLevels.includes(editable) || !validOptions({ ...agentDefaults, model, effort, remember: persist })) {
    throw new Error("Check your model, effort and permission settings.");
  }
  if (cwd === null && (editable || persist || sessionId !== undefined)) {
    throw new Error("Choose a project folder to edit files or use a saved session.");
  }
  if (sessionId !== undefined && (!persist || !validSessionId(sessionId))) {
    throw new Error("Choose a valid saved session or start a new one.");
  }
  if (tools !== undefined && (!editable || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(tools.url) ||
      !/^[a-f\d]{64}$/.test(tools.token) || !Number.isInteger(tools.timeout))) {
    throw new Error("Task tools need Auto or Full access.");
  }
  if (brief !== undefined && (!editable || !validBrief(brief))) {
    throw new Error("A mission needs Auto or Full access and a brief up to 16 KiB.");
  }
  if (quotes !== undefined && !validQuotes(quotes)) throw new Error("Remove the quoted chats, then add them again.");
  const options = { provider, editable, model, effort, persist, sessionId, signal, onTool, onProgress, tools,
    accountHome, accountGrant, projectGrant, beforeStart, preparePrompt, onStart, onSent, onSession, onExit, onFileEdit: editable ? onFileEdit : undefined };
  const env = environment(provider, accountHome);
  if (tools && provider !== "Antigravity") env[toolKey] = tools.token;
  // Copying files and making a folder takes a while. Which session goes on is
  // decided after that, and nothing else waits between the answer and the CLI.
  const input = async () => {
    Object.assign(options, await chooseSession?.());
    return prompt(options.sessionId ? sinceAnswer(history) : history, text, editable, brief, quotes);
  };
  const run = (directory) => withAgentFiles(provider, files, input, signal, (stdin, imagePaths, streamInput) =>
    execute({ ...options, imagePaths, streamInput }, directory, stdin, env));
  if (cwd !== null) {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("Choose the project folder again.");
    return run(cwd);
  }

  const scratch = await mkdtemp(join(tmpdir(), "syl-chat-")).catch(() => {
    throw new Error("Cannot create a temporary chat folder. Check free space and permissions.");
  });
  try {
    return await run(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {
      throw new Error("Cannot remove the temporary chat folder. Check folder permissions.");
    });
  }
}
