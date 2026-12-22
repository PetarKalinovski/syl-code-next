import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("a page in a single file carries the licenses of the Markdown library", async () => {
  const comment = await licenseComment(join(import.meta.dirname, ".."));
  for (const name of ["markdown-it", "entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"])
    assert.match(comment, new RegExp("\\n" + name.replace(".", "\\.") + "\\n\\n[^]*?Copyright"));
  assert.match(comment, /^<!--\n[^]*\n-->$/);
  // Installed phones look for a new version in the first 1,024 characters, so the licenses come last.
  for (const build of ["phone/build.mjs", "prototype/build.mjs"])
    assert.match(await readFile(join(import.meta.dirname, "..", build), "utf8"), /<!doctype html>\n<html [^]*<\/html>\n\$\{licenses\}`/);
});
