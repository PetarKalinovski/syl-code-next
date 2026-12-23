import { readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

// The browser build of markdown-it contains the packages after it.
export async function markdownLicenses() {
  const reader = await realpath(join(import.meta.dirname, "../node_modules/markdown-it"));
  const found = [];
  for (const name of ["markdown-it", "entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"]) {
    const files = (await readdir(join(reader, "..", name))).filter((file) => /^LICENSE/i.test(file));
    if (!files.length) throw new Error("Expected a license for " + name);
    for (const file of files) found.push({ name, file, path: join(reader, "..", name, file) });
  }
  return found;
}

// A page in a single file carries them itself.
export async function licenseComment() {
  const texts = [];
  for (const { name, path } of await markdownLicenses()) texts.push(name + "\n\n" + (await readFile(path, "utf8")).trim());
  const text = texts.join("\n\n");
  if (text.includes("-->")) throw new Error("A license can't end the comment that holds it.");
  return "<!--\n" + text + "\n-->";
}
