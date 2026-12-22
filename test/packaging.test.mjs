import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
