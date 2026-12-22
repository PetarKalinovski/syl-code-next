import { build } from "esbuild";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { licenseComment } from "../packaging/licenses.mjs";
import { stableVersion } from "../src/versions.mjs";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
if (!stableVersion(version)) throw new Error("Expected a stable workspace version.");

const css =
  (await readFile("phone/styles.css", "utf8")) + (await readFile("prototype/handoff.css", "utf8")) +
  (await readFile("prototype/messages.css", "utf8"));
const licenses = await licenseComment(".");
const hash = (text) => "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";
await mkdir("dist", { recursive: true });
if (!(await lstat("dist")).isDirectory()) throw new Error("Expected a local dist directory.");
const stage = await mkdtemp("dist/.phone-");
try {
  for (const demo of [false, true]) {
    const { outputFiles } = await build({
      entryPoints: ["phone/app.mjs"],
      bundle: true,
      write: false,
      target: "es2022",
      minify: true,
      define: { __DEMO__: String(demo) },
    });
    const js = outputFiles[0].text;
    // WebKit adds this exact inline style to the native project selector.
    const selectStyle = hash("text-overflow:inherit");
    const policy =
      "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src " +
      (demo
        ? "'none'"
        : "'self' https://*.ts.net:8897 https://*.ts.net:8898 wss://*.ts.net:8894 wss://*.ts.net:8897 wss://*.ts.net:8898") +
      "; script-src " +
      hash(js) +
      "; style-src " +
      hash(css) +
      "; style-src-attr 'unsafe-hashes' " +
      selectStyle;
    const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="syl-workspace-version" content="${version}">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="theme-color" content="#19191f">
<title>Syl · Saved chats${demo ? " · Preview" : ""}</title>
<style>${css}</style>
</head>
<body><main></main><script>${js}</script></body></html>
${licenses}`;
    const file = demo ? "phone-demo.html" : "phone.html";
    await writeFile(stage + "/" + file, page);
    await rename(stage + "/" + file, "dist/" + file);
    console.log(file, Buffer.byteLength(page), "bytes");
    if (!demo) {
      await writeFile(stage + "/phone-workspace.html", page);
      await rename(stage + "/phone-workspace.html", "dist/phone-workspace.html");
      console.log("phone-workspace.html", Buffer.byteLength(page), "bytes");
    }
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
