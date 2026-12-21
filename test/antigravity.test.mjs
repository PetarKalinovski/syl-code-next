import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentAccounts, profileKey } from "../desktop/agent-accounts.mjs";
import { installAntigravity } from "../desktop/antigravity-fixture.mjs";
import { modelSuggestions, runAgent } from "../src/agents.mjs";

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-agy-")));
  const bin = join(dir, "bin");
  const cwd = join(dir, "project");
  const home = join(dir, ".gemini", "antigravity-cli");
  for (const folder of [bin, cwd, home]) await fs.mkdir(folder, { recursive: true });
  const original = process.env;
  process.env = { PATH: bin, HOME: dir };
  t.after(async () => {
    process.env = original;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await installAntigravity(bin);
  const log = async (name) => (await fs.readFile(join(bin, name), "utf8")).trim().split("\n").map(JSON.parse);
  const flag = (name) => fs.writeFile(join(bin, name), "");
  const send = (options) => runAgent({
    provider: "Antigravity", cwd, editable: "auto", model: "orchard", effort: "low", persist: true,
    history: [{ role: "user", text: "Previous" }], text: "New message", ...options,
  });
  return { dir, home, bin, cwd, log, flag, send };
}

test("Antigravity confirms model and effort, streams one session, attaches images and resumes only its own ID", async (t) => {
  const { log, send, cwd } = await fixture(t);
  const progress = [], edits = [];
  const token = "a".repeat(64);
  const first = await send({
    tools: { url: "http://127.0.0.1:5000/mcp", token, timeout: 60 }, brief: "Coordinate",
    files: [{ name: "one.png", mimeType: "image/png", type: "image", bytes: Uint8Array.of(1), sizeBytes: 1 }],
    onProgress: (update) => progress.push(update), onFileEdit: (path) => edits.push(path),
  });
  assert.equal(first.answer, "Ready 🌱 orchard");
  assert.deepEqual(edits, ["doc.md"]);
  assert.equal(progress.map((item) => item.delta).join(""), first.answer);
  assert.deepEqual(await log("permissions"), [{ outcome: "selected", optionId: "once" }, { outcome: "cancelled" }]);
  const [call] = await log("agy-calls");
  assert.equal(call.cwd, cwd);
  assert.deepEqual(call.args, ["acp", "--stdio", "--disable-telemetry", "--sandbox"]);
  assert.equal(call.tools, true);
  assert.equal(call.envToken, false);
  assert.deepEqual(call.config, { mode: "auto", model: "orchard", thought_level: "low" });
  assert.equal(call.image, "image/png");
  assert.match(call.input, /<brief>\nCoordinate/);
  assert.match(call.input, /Previous/);
  assert.doesNotMatch(call.input, new RegExp(token));
  const resumed = await send({ sessionId: first.sessionId });
  assert.deepEqual(resumed, first);
  assert.doesNotMatch((await log("agy-calls"))[1].input, /Previous/);
  await assert.rejects(send({ sessionId: randomUUID() }), /different session/);
  const ephemeral = await send({ editable: "full", persist: false });
  assert.deepEqual(ephemeral, { answer: "Ready 🌱 orchard" });
  assert.ok((await log("agy-calls"))[2].args.includes("--dangerously-skip-permissions"));
});

test("unavailable models, a changed sign-in, unsupported access or a different CLI never receive the prompt", async (t) => {
  const { log, send, flag } = await fixture(t);
  await assert.rejects(send({ provider: "OpenRouter" }), /Choose Codex/);
  await assert.rejects(send({ provider: "Pi" }), /Choose Codex/);
  await assert.rejects(send({ accountHome: "/other" }), /current Antigravity/);
  await assert.rejects(send({ editable: false }), /Read only/);
  await assert.rejects(send({ model: "missing" }), /model or effort is unavailable/);
  let checks = 0;
  await assert.rejects(send({ beforeStart: () => ++checks === 1 }), /changed before sending/);
  await flag("ignore");
  await assert.rejects(send(), /did not confirm/);
  await assert.rejects(log("agy-calls"), { code: "ENOENT" });
});

test("failed, canceled and interrupted Antigravity turns cannot publish partial replies or diagnostics", async (t) => {
  const { flag, bin, send } = await fixture(t);
  await flag("fail");
  await assert.rejects(send(), (error) => !error.message.includes("PRIVATE") && /agy login/.test(error.message));
  await fs.unlink(join(bin, "fail"));
  await flag("partial");
  await assert.rejects(send(), /without a complete reply/);
  await flag("hold-agy");
  const stop = new AbortController();
  await assert.rejects(send({
    signal: stop.signal, onProgress: ({ delta }) => { if (delta) stop.abort(); },
  }), (error) => error === stop.signal.reason);
});

test("the native CLI account and model lists stay separate from Claude and Codex", async (t) => {
  const { dir, home } = await fixture(t);
  const accounts = agentAccounts(dir);
  assert.deepEqual(await accounts.list("Antigravity"), []);
  await assert.rejects(accounts.resolve("Antigravity", "Work"), /unavailable/);
  assert.deepEqual(await modelSuggestions("Antigravity"), [{ id: "garden", name: "Garden" }, { id: "orchard", name: "Orchard" }]);
  const profile = profileKey("Antigravity", "");
  const claude = profileKey("Claude Code", "");
  await fs.writeFile(join(home, "settings.json"), "{}");
  assert.notEqual(profileKey("Antigravity", ""), profile);
  assert.equal(profileKey("Claude Code", ""), claude);
  await fs.mkdir(join(dir, ".codex"));
  await fs.writeFile(join(dir, ".codex", "models_cache.json"), JSON.stringify({ models: [
    { slug: "shown", display_name: "Shown model", visibility: "list" }, { slug: "hidden", visibility: "hide" },
    { slug: "shown", display_name: "Repeated", visibility: "list" },
    { slug: "safe", display_name: "Name\nSpoof", visibility: "list" },
    { slug: "<other>", visibility: "list" },
  ] }));
  assert.deepEqual(await modelSuggestions("Codex"), [{ id: "shown", name: "Shown model" }, { id: "safe", name: "safe" }]);
  assert.deepEqual(await modelSuggestions("Claude Code"), [
    { id: "sonnet", name: "Sonnet" }, { id: "opus", name: "Opus" }, { id: "haiku", name: "Haiku" },
  ]);
});
