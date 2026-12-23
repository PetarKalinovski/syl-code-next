import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { signInAnswer } from "./sign-in-fixture.mjs";

export async function offlineEnv(dir, { recordPrompts = false } = {}) {
  // Only test executables are on PATH, so a failed setup cannot reach a signed-in CLI.
  const bin = join(dir, "test-tools");
  await mkdir(bin, { recursive: true });
  const script = `#!${process.execPath}
${signInAnswer}// Other questions carry no prompt either. These programs don't answer them.
if (process.argv.includes("--setting-sources")) process.exit(1);
// The CLIs name their session in every turn.
const session = "1657dc53-2040-489a-9d79-e66dcd6bc002";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", async () => {
  const claude = process.argv[1].endsWith("/claude");
  const fs = require("node:fs");
  if (${recordPrompts}) fs.appendFileSync(__dirname + "/prompts", JSON.stringify(input) + "\\n");
  if (process.argv.some(arg=>arg.includes("PRIVATE_TEXT"))) process.exit(4);
  if (input.includes("Wait for release")) {
    const suffix = Array.from(input.matchAll(/Wait for release(-[0-9]+)?/g)).at(-1)[1] || "";
    const watcher = fs.watch(__dirname, () => {
      if (fs.existsSync(__dirname + "/release" + suffix)) {
        watcher.close();
        console.log(JSON.stringify({type:"thread.started",thread_id:session}));
        console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Background answer"}}));
        console.log(JSON.stringify({type:"turn.completed",usage:{}}));
      }
    });
    fs.writeFileSync(__dirname + "/ready" + suffix, "ok");
    return;
  }
  if (input.includes("Wait for stop")) {
    fs.writeFileSync(__dirname + "/waiting", "ready");
    setInterval(() => {}, 10000);
    return;
  }
  if (input.includes("Simulate failure")) { console.error("Hidden provider error"); process.exit(1); }
  const result = (claude ? "Claude" : "Codex") + " in " + (fs.existsSync("test-marker") ? "Project" : "No project") +
    (input.includes("Follow up") && input.includes("PRIVATE_TEXT") ? " with history" : "") + " <strong>text</strong>";
  if (claude) console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result,session_id:session}));
  else {
    console.log(JSON.stringify({type:"thread.started",thread_id:session}));
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:result}}));
    console.log(JSON.stringify({type:"turn.completed",usage:{}}));
  }
});`;
  for (const name of ["codex", "claude"]) await writeFile(join(bin, name), script, { mode: 0o700 });
  const env = { ...process.env, PATH: bin };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
