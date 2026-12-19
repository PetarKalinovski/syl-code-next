import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [, , worker, output] = process.argv;
if (!worker || !output) throw new Error("Supply a copy of the gateway worker and a new staging directory.");

const original = await readFile(worker, "utf8");
const handler = 'self.addEventListener("fetch", (e) => {';
const guard = '  if (e.request.mode === "navigate" && new URL(e.request.url).pathname.startsWith("/syl-phone/")) return;';
if (original.split(handler).length !== 2 || original.includes(guard) ||
    !original.includes('if (req.mode === "navigate")') || !original.includes('.put("/",')) {
  throw new Error("Unexpected gateway worker. Review its navigation and cache rules before staging.");
}
const protectedWorker = original.replace(handler, handler + "\n" + guard);
const page = await readFile("dist/phone-workspace.html");
const files = { "original-sw.js": original, "sw.js": protectedWorker, "phone-workspace.html": page };

// Refuse an existing directory, including a running gateway's static root.
await mkdir(output, { mode: 0o700 });
const hashes = [];
for (const [name, value] of Object.entries(files)) {
  await writeFile(join(output, name), value, { flag: "wx", mode: 0o600 });
  hashes.push(createHash("sha256").update(value).digest("hex") + "  " + name);
}
await writeFile(join(output, "SHA256SUMS"), hashes.join("\n") + "\n", { flag: "wx", mode: 0o600 });
console.log("Staged a worker, recovery copy and phone page locally. Review the worker before installing either file.");
