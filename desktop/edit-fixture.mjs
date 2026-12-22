import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { signInAnswer } from "./sign-in-fixture.mjs";

export async function installEditFixture(dir, editScript) {
  const bin = join(dir, "agent-fixture");
  await mkdir(bin);
  // The only executable names on PATH are these stand-ins. Only an Auto or
  // Full access launch with a fixture marker can receive the real write below.
  const script = `#!${process.execPath}
${signInAnswer}const fs = require("node:fs");
const args = process.argv.slice(2);
const claude = process.argv[1].endsWith("/claude");
const text = fs.readFileSync(0, "utf8");
const flag = (key) => args[args.indexOf(key) + 1];
const edit = claude ? ["auto", "bypassPermissions"].includes(flag("--permission-mode")) && !args.includes("--tools") :
  args.includes("--approve-for-me") || args.includes("--dangerously-bypass-approvals-and-sandbox");
const session = claude ? "3e547b76-6c60-45ad-90bc-61198c636001" : "1657dc53-2040-489a-9d79-e66dcd6bc002";
const record = { cwd: process.cwd(), edit, args, input: text, account: process.env[claude ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"] };
fs.appendFileSync(__dirname + "/calls", JSON.stringify(record) + "\\n");
const emit = (value) => console.log(JSON.stringify(value));
const message = (value, phase) => emit({ type: "item.completed", item: { type: "agent_message", text: value, phase } });
if (claude) {
  emit({ type: "system", subtype: "init", session_id: session });
  emit({ type: "stream_event", event: { type: "content_block_delta", index: 0,
    delta: { type: "text_delta", text: "Reading the sample" } } });
} else {
  emit({ type: "thread.started", thread_id: session });
  message("Reading the sample", "commentary");
}
function finish() {
  let reply = edit ? "Updated sample.txt" : "Read only";
  if (edit) {
    if (fs.readFileSync(".fixture", "utf8") !== __dirname) process.exit(5);
    ${editScript ?? `fs.writeFileSync("sample.txt", claude ? "Claude edit" : "Codex edit");`}
  }
  if (claude) emit({ type: "result", subtype: "success", is_error: false, result: reply, session_id: session });
  else {
    message(reply, "final_answer");
    emit({ type: "turn.completed", usage: {} });
  }
}
if (fs.existsSync(__dirname + "/fail")) {
  console.error("Private failure detail");
  process.exit(3);
}
const gate = __dirname + "/hold";
if (!fs.existsSync(gate)) finish();
else {
  fs.watchFile(gate, {interval: 25}, (stat) => {
    if (stat.nlink) return;
    fs.unwatchFile(gate);
    finish();
  });
  setTimeout(() => process.exit(4), 15000).unref();
}`;
  for (const name of ["claude", "codex"]) await writeFile(join(bin, name), script, { mode: 0o700 });
  return bin;
}
