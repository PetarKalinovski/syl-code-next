import { build } from "esbuild";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { licenseComment } from "../packaging/licenses.mjs";
import { githubRepositories } from "./repositories.mjs";

const github = process.argv.includes("--github");
const shared = "dist/syl.html";
const personal = "dist/syl-github.html";
const isLink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
await mkdir("dist", { recursive: true });
if (!lstatSync("dist").isDirectory() || isLink(shared) || (github && isLink(personal))) {
  throw new Error("Refusing to build through a symbolic link.");
}

const { outputFiles } = await build({
  entryPoints: ["prototype/chat.mjs"],
  define: { __GITHUB_REPOS__: JSON.stringify(github ? await githubRepositories() : null) },
  bundle: true,
  write: false,
  format: "iife",
  target: "es2023",
});
const css = (await readFile("prototype/styles.css", "utf8")) +
  (await readFile("prototype/messages.css", "utf8"));
const licenses = await licenseComment(".");
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
  <meta name="color-scheme" content="dark">
  <title>Syl · Chat prototype</title>
  <style>${css}</style>
</head>
<body><div id="app"></div><script>${outputFiles[0].text}</script></body>
</html>
${licenses}`;

// A fresh file keeps the private mode even when replacing a previously shared file.
const staging = await mkdtemp("dist/.syl-");
try {
  await writeFile(`${staging}/index.html`, html, { mode: github ? 0o600 : 0o644 });
  const target = github ? personal : shared;
  await rename(`${staging}/index.html`, target);
  if (!github) console.log(target, Buffer.byteLength(html), "bytes");
} finally {
  await rm(staging, { recursive: true, force: true });
}
