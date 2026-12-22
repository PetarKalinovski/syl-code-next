import { cp, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

export const root = resolve(import.meta.dirname, "..");
export const name = "Syl Code Next";
export const id = "com.sylcode.next";
export const manifest = JSON.parse(await readFile(join(root, "package.json")));
export const config = {
  name: "syl-code-next",
  productName: name,
  desktopName: "syl-code-next.desktop",
  version: manifest.version,
  type: "module",
  main: "desktop/main.mjs",
};
const vendors = {
  "@novnc/novnc": [
    "AUTHORS", "LICENSE.txt", "vendor/pako/LICENSE", "docs/LICENSE.MPL-2.0",
    "docs/LICENSE.OFL-1.1", "docs/LICENSE.BSD-2-Clause", "docs/LICENSE.BSD-3-Clause",
  ],
  "@xterm/xterm": ["LICENSE"],
  "@xterm/addon-fit": ["LICENSE"],
  diff: ["LICENSE", "package.json"],
  "markdown-it": ["LICENSE"],
};
// The browser build of markdown-it contains these.
const bundled = ["entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"];

// Use the module graph as an allowlist while keeping import.meta.url and the
// on-disk locations that Python helpers and linked-chat assets depend on.
export async function stage(dir, revision) {
  const { metafile } = await build({
    absWorkingDir: root, platform: "node", format: "esm", bundle: true, write: false, metafile: true,
    outdir: dir, external: ["electron"], preserveSymlinks: true,
    entryPoints: ["desktop/main.mjs", "desktop/preload.cjs", "desktop/renderer.mjs", "phone/join.mjs"],
  });
  const paths = new Set(Object.keys(metafile.inputs));
  for (const html of ["desktop/index.html", "phone/join.html"]) {
    paths.add(html);
    for (const [, ref] of (await readFile(join(root, html), "utf8")).matchAll(/href="([^"]+\.css)"/g)) {
      const file = ref.startsWith("/") ? join(root, ref) : resolve(root, dirname(html), ref);
      paths.add(relative(root, file));
    }
  }
  for (const file of ["branch_git.py", "change_files.py", "clone_at.py", "mkdir_at.py", "pty_host.py"]) {
    paths.add("src/" + file);
  }
  const vendorRoots = Object.keys(vendors).map((name) => "node_modules/" + name + "/");
  for (const file of paths) {
    const dependency = /\.(?:m?js|css)$/.test(file) && vendorRoots.some((prefix) => file.startsWith(prefix));
    if (!dependency && !/^(?:desktop|src|prototype|phone)\/[\w.-]+\.(?:mjs|cjs|py|html|css)$/.test(file)) {
      throw new Error("Unexpected resource in app graph: " + file);
    }
    await cp(join(root, file), join(dir, file));
  }
  for (const [vendor, files] of Object.entries(vendors)) {
    const base = join("node_modules", vendor);
    const { version } = JSON.parse(await readFile(join(root, base, "package.json")));
    if (version !== manifest.devDependencies[vendor]) throw new Error("Install the locked version of " + vendor);
    for (const file of files) await cp(join(root, base, file), join(dir, base, file));
  }
  const reader = await realpath(join(root, "node_modules/markdown-it"));
  for (const name of bundled) {
    const licenses = (await readdir(join(reader, "..", name))).filter((file) => /^LICENSE/i.test(file));
    if (!licenses.length) throw new Error("Expected a license for " + name);
    for (const file of licenses) await cp(join(reader, "..", name, file), join(dir, "node_modules/markdown-it/licenses", name, file));
  }
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...config, revision }, null, 2) + "\n");
  return [...paths];
}

// Keep the same serif wordmark on the two launchers until a mark is chosen.
export async function wordmark(dir) {
  const icons = join(dir, "Syl.iconset");
  await mkdir(icons);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const png = await page.evaluate((pixels) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = pixels;
          const c = canvas.getContext("2d");
          c.scale(pixels / 512, pixels / 512);
          c.fillStyle = "#1c1c24";
          c.beginPath();
          c.roundRect(26, 26, 460, 460, 105);
          c.fill();
          c.font = 'italic 242px Georgia, "Times New Roman", serif';
          c.textAlign = "center";
          const m = c.measureText("Syl");
          c.fillStyle = "#e3d8ff";
          c.fillText("Syl", 256 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2,
            256 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2, 398);
          return canvas.toDataURL().split(",")[1];
        }, size * scale);
        await writeFile(join(icons, "icon_" + size + "x" + size + (scale === 2 ? "@2x" : "") + ".png"),
          Buffer.from(png, "base64"));
      }
    }
  } finally {
    await browser.close();
  }
  return icons;
}
