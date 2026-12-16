import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const { outputFiles } = await build({
  entryPoints: ["prototype/chat.mjs"],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2023",
});
const css = await readFile("prototype/styles.css", "utf8");
await mkdir("dist", { recursive: true });
await writeFile(
  "dist/syl.html",
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
  <meta name="color-scheme" content="dark">
  <title>Syl · Chat prototype</title>
  <style>${css}</style>
</head>
<body><div id="app"></div><script>${outputFiles[0].text}</script></body>
</html>`,
);
