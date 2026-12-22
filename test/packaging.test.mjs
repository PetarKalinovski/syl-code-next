import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { licenseComment } from "../packaging/licenses.mjs";
import { dependencies } from "../packaging/smoke.mjs";
import { stage } from "../packaging/stage.mjs";

test("the packaged app holds exactly the outside code it uses, with its licenses", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "syl-stage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await stage(dir, "test");
  await dependencies(dir);
  const license = join(dir, "node_modules/markdown-it/licenses/entities/LICENSE");
  await rm(license);
  await assert.rejects(dependencies(dir), { code: "ERR_ASSERTION" });
  await writeFile(license, "");
  await writeFile(join(dir, "node_modules/markdown-it/extra.mjs"), "");
  await assert.rejects(dependencies(dir), { code: "ERR_ASSERTION" });
});

test("a page in a single file carries the licenses of the Markdown library", async (t) => {
  const comment = await licenseComment();
  for (const name of ["markdown-it", "entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"])
    assert.match(comment, new RegExp("\\n" + name.replace(".", "\\.") + "\\n\\n[^]*?Copyright"));
  assert.match(comment, /^<!--\n[^]*\n-->$/);
  // Built apart from the checkout, so the pages there stay as they are.
  const root = join(import.meta.dirname, ".."), folder = await mkdtemp(join(tmpdir(), "syl-pages-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["phone", "prototype", "src", "package.json", "node_modules"]) await symlink(join(root, name), join(folder, name));
  for (const [build, page] of [["phone", "phone-workspace"], ["prototype", "syl"]]) {
    const result = spawnSync(process.execPath, [join(root, build, "build.mjs")], { cwd: folder, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const html = await readFile(join(folder, "dist", page + ".html"), "utf8");
    assert.ok(html.endsWith("</html>\n" + comment), page);
    assert.match(html, /markdown-it 1[0-9.]+|Wrong `markdown-it` preset/, page);
    // Installed phones look for a new version in the first 1,024 characters, so the licenses come last.
    if (build === "phone") assert.match(html.slice(0, 1024), /<meta name="syl-workspace-version" content="\d+\.\d+\.\d+">/);
  }
});
