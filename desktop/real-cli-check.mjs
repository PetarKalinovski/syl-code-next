// Runs the installed Claude Code and Codex in throwaway profiles against a
// model server on this computer. No account, network or real message is used.
// It checks what stand-ins can only assume about the CLIs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, promises as fs, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const real = Object.fromEntries(["claude", "codex"].map((name) => {
  try {
    return [name, realpathSync(execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim())];
  } catch {
    throw Object.assign(new Error("Install " + name + " to run this check."), { missing: name });
  }
}));

// Note every file this process opens. The CLIs open their own.
const opened = [];
for (const name of ["open", "readFile", "copyFile"]) {
  const original = fs[name];
  fs[name] = (path, ...rest) => { opened.push(basename(String(path))); return original.call(fs, path, ...rest); };
}
syncBuiltinESMExports();
const { readOwner, readStatus } = await import("../src/agent-status.mjs");
const { runAgent } = await import("../src/agents.mjs");

const root = realpathSync(await fs.mkdtemp(join(tmpdir(), "syl-real-")));
const at = (...path) => join(root, ...path);
const sent = [];
// Every request that sends something, also one without tools such as a side
// question for a title. Codex fetches its list of models with a plain GET.
const requests = [];
// Each conversation the model gets, and a command it answers with instead of a text.
const heard = [];
let order;
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; }).on("end", () => {
    if (request.method !== "GET") requests.push(request.method + " " + request.url);
    let data;
    try { data = JSON.parse(body); } catch { data = {}; }
    const stream = (...events) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    };
    if (request.url.includes("/v1/messages") && !request.url.includes("count_tokens")) {
      if (data.tools?.length) {
        sent.push([data.model, data.output_config?.effort ?? ""]);
        heard.push(JSON.stringify(data.messages));
      }
      if (order && data.tools?.length) return stream(
        { type: "message_start", message: { id: "o", type: "message", role: "assistant", model: data.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "Bash", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: order, description: "Wait" }) } },
        { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } }, { type: "message_stop" });
      return stream({ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: data.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Noted." } }, { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" });
    }
    if (request.url.endsWith("/responses")) {
      sent.push([data.model, data.reasoning?.effort ?? ""]);
      heard.push(JSON.stringify(data.input));
      if (order) {
        const names = (data.tools ?? []).map(({ name }) => name);
        const [name, input] = names.includes("exec_command") ? ["exec_command", { cmd: order }] : ["shell_command", { command: order }];
        return stream({ type: "response.created", response: { id: "r" } },
          { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id: "f", call_id: "c1", name, arguments: JSON.stringify(input) } },
          { type: "response.completed", response: { id: "r", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      }
      return stream({ type: "response.created", response: { id: "r" } },
        { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text: "Noted." }] } },
        { type: "response.completed", response: { id: "r", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    }
    response.writeHead(404).end("{}");
  });
});

try {
  for (const name of ["bin", "home", "claude", "codex", "project"]) await fs.mkdir(at(name));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  await fs.writeFile(at("bin/claude"), `#!/bin/sh\nexport HOME="${at("home")}" ANTHROPIC_BASE_URL="${base}" ANTHROPIC_API_KEY=stand-in CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec "${real.claude}" "$@"\n`, { mode: 0o755 });
  // Read only leaves out the user's configuration, so there the local server has to come with the command.
  const wrapCodex = (...args) => fs.writeFile(at("bin/codex"), `#!/bin/sh\nexport HOME="${at("home")}"\nexec "${real.codex}" ${args.map((arg) => `-c '${arg}'`).join(" ")} "$@"\n`, { mode: 0o755 });
  await wrapCodex();
  process.env.PATH = at("bin") + ":/usr/bin:/bin:/usr/sbin:/sbin";

  const ran = at("hook-ran");
  const config = (provider = "local") => fs.writeFile(at("codex/config.toml"), `model = "test-model"\nmodel_reasoning_effort = "high"\nmodel_provider = "${provider}"\n` +
    `notify = ["/usr/bin/touch", "${ran}"]\ncheck_for_update_on_startup = false\n[analytics]\nenabled = false\n` +
    `[model_providers.local]\nname = "local"\nbase_url = "${base}/v1"\nwire_api = "responses"\n`);
  await config();
  await fs.writeFile(at("codex/auth.json"), "{}");
  await fs.writeFile(at("claude/.credentials.json"), "{}");
  const run = async (provider, home, options) => {
    const from = sent.length;
    await runAgent({ provider, cwd: at("project"), history: [], text: "Hello", accountHome: at(home), ...options });
    return sent[from];
  };
  // The hook of a normal run shows that this one would have been noticed.
  const quietly = async (provider, home) => {
    rmSync(ran, { force: true });
    const from = requests.length;
    const status = await readStatus(provider, at(home));
    assert.equal(existsSync(ran), false, provider + " started a hook while reading its status");
    assert.deepEqual(requests.slice(from), [], provider + " sent the model server something while reading its status");
    return status;
  };
  const control = async (provider) => {
    for (let i = 0; i < 40 && !existsSync(ran); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(existsSync(ran), "The hook of a normal " + provider + " run didn’t start, so this check proves nothing");
  };

  const hooks = { SessionStart: [{ hooks: [{ type: "command", command: "/usr/bin/touch " + ran }] }] };
  for (const settings of [{}, { model: "sonnet", effortLevel: "low" }, { modelSettings: { opus: { effortLevel: "low" } } },
    { model: "sonnet", modelSettings: { "claude-sonnet-5-6": { effortLevel: "high" } } }]) {
    await fs.writeFile(at("claude/settings.json"), JSON.stringify({ ...settings, hooks }));
    const { standard, models } = await quietly("Claude Code", "claude");
    assert.ok(models.length > 1);
    for (const [access, editable] of [["Auto", "auto"], ["Full access", "full"], ["Read only", false]]) {
      const { model, effort } = standard[editable ? "edit" : "read"];
      assert.ok(model && effort);
      rmSync(ran, { force: true });
      const usual = await run("Claude Code", "claude", { editable });
      if (editable) await control("Claude Code");
      assert.deepEqual(await run("Claude Code", "claude", { editable, model, effort }), usual, "The default shown isn’t the one used");
      console.log(`Claude Code, ${JSON.stringify(settings)}, ${access}: shows ${model} ${effort}, sent ${usual.join(" ")}`);
    }
  }
  const { standard, models } = await quietly("Codex", "codex");
  for (const [access, editable] of [["Auto", "auto"], ["Full access", "full"]]) {
    rmSync(ran, { force: true });
    const usual = await run("Codex", "codex", { editable });
    await control("Codex");
    assert.deepEqual([standard.edit.model, standard.edit.effort], usual, "The default shown isn’t the one used");
    console.log(`Codex, ${access}: shows ${standard.edit.model} ${standard.edit.effort}, sent ${usual.join(" ")}`);
  }
  await wrapCodex(`model_provider="local"`, `model_providers.local={name="local",base_url="${base}/v1",wire_api="responses"}`);
  const plain = [standard.read.model, models.find(({ id }) => id === standard.read.model)?.effort];
  assert.ok(plain[0] && plain[0] !== standard.edit.model);
  assert.deepEqual(await run("Codex", "codex", { editable: false }), plain, "The Read only default shown isn’t the one used");
  console.log(`Codex, Read only: shows ${plain.join(" ")}, sent the same`);
  await wrapCodex();
  console.log("Neither CLI started a hook or sent the model server anything while its status was read. A normal run of each did start it.");

  assert.equal(await readOwner("Claude Code", at("claude")), "ANTHROPIC_API_KEY");
  assert.equal(await readOwner("Codex", at("codex")), "", "Nobody is signed in here");
  assert.ok(!opened.includes("auth.json") && !opened.includes(".credentials.json"), "Syl opened a sign-in file");
  await fs.readFile(at("codex/auth.json"));
  assert.ok(opened.includes("auth.json"), "The record of opened files doesn’t work");
  console.log("Syl opened no sign-in file. Opening one on purpose was noticed.");

  // Stopped in the middle of a command, the next message goes on in the same session and nothing keeps running.
  for (const [provider, home] of [["Claude Code", "claude"], ["Codex", "codex"]]) {
    const stop = new AbortController();
    const started = at("started-" + home), pid = at("pid-" + home);
    order = `echo $$ > ${pid}; echo river-notes; touch ${started}; sleep 45; true`;
    let session;
    const target = { provider, cwd: at("project"), accountHome: at(home), history: [], editable: "full", persist: true };
    const running = runAgent({ ...target, text: "Look for the river", signal: stop.signal, onSession(id) { session = id; } });
    running.catch(() => {});
    for (let i = 0; i < 400 && !existsSync(started); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(existsSync(started), provider + " never ran the command");
    stop.abort();
    await assert.rejects(running, (error) => error === stop.signal.reason);
    order = undefined;
    const shell = Number(await fs.readFile(pid, "utf8"));
    assert.throws(() => process.kill(shell, 0), { code: "ESRCH" }, "The command still runs");
    const { sessionId } = await runAgent({ ...target, text: "Steer to the garden", sessionId: session });
    assert.equal(sessionId, session);
    for (const text of ["Look for the river", "river-notes", "Steer to the garden"]) assert.ok(heard.at(-1).includes(text), provider + " forgot: " + text);
  }
  console.log("Both CLIs were stopped in the middle of a command, went on in the same session with the next message, and left nothing running.");

  const gone = { persist: true, sessionId: "0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee", editable: "auto" };
  for (const [provider, home] of [["Claude Code", "claude"], ["Codex", "codex"]]) {
    const from = sent.length;
    await assert.rejects(run(provider, home, gone), (error) => error.unopened === true && /no longer has this chat’s session/.test(error.message));
    assert.equal(sent.length, from);
  }
  await config("missing");
  await assert.rejects(run("Codex", "codex", gone), (error) => !error.unopened && /Check your CLI sign-in/.test(error.message));
  console.log("Both CLIs name a missing session. A broken Codex setup isn’t mistaken for one.");
} finally {
  server.close();
  server.closeAllConnections();
  await fs.rm(root, { recursive: true, force: true });
}
