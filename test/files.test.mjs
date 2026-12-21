import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachFolders } from "../desktop/folder-ipc.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { browseProject } from "../src/change-files.mjs";

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-files-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const path = join(root, "garden");
  const at = (name) => join(path, name);
  await fs.mkdir(path);
  await fs.mkdir(at("src"));
  await fs.writeFile(at("src/site.js"), "const plant = '🌱';");
  const access = projectAccess();
  await access.choose(root);
  await access.perform("open", root, path);
  const grant = await access.verifyGrant(root, path);
  return { root, path, at, access, grant };
}

test("Files lists one folder at a time and previews bounded text or raster images within its grant", async (t) => {
  const { root, path, at, grant } = await fixture(t);
  const browse = (name) => browseProject(grant, name, false);
  await fs.writeFile(join(root, "outside"), "outside");
  await fs.symlink(root, at("escape"));
  await fs.symlink(at("src/site.js"), at("link"));
  await fs.link(join(root, "outside"), at("hard"));
  await fs.writeFile(at(".env"), "example");
  await fs.writeFile(at("credentials.json"), "private");
  await fs.writeFile(at("A.md"), "<script>");
  assert.deepEqual((await browseProject(grant, "", true)).entries.map((e) => e.name), ["src", "A.md"]);
  assert.deepEqual(await browse("src/site.js"), { contents: "const plant = '🌱';" });
  assert.deepEqual(await browse("A.md"), { contents: "<script>" });
  await fs.writeFile(at("large"), Buffer.alloc(256 * 1024 + 1, "a"));
  await fs.writeFile(at("binary"), Buffer.of(1, 0));
  await fs.writeFile(at("invalid.png"), "<svg></svg>");
  await fs.writeFile(at("photo.jpg"), Buffer.from([255, 216, 255, 217]));
  assert.deepEqual(await browse("photo.jpg"), { image: "data:image/jpeg;base64,/9j/2Q==" });
  for (const name of ["../outside", "escape/outside", "link", "hard", ".env", "credentials.json",
    "src/../A.md", "/outside", "binary", "large", "invalid.png", "src", ""]) {
    await assert.rejects(browse(name), /Preview unavailable/);
  }
  await assert.rejects(browseProject(grant, "escape", true), /Cannot open/);
  await fs.rename(path, path + ".old");
  await fs.mkdir(path);
  await fs.writeFile(at("A.md"), "other folder");
  await assert.rejects(browse("A.md"), /Preview unavailable/);
});

test("the bridge requires both the active window and the same folder grant at delivery", async (t) => {
  const { root, path, access } = await fixture(t);
  const trusted = {};
  let invoke;
  let regrant = false;
  let checks = 0;
  const guarded = { async verifyGrant(...args) {
    if (++checks === 2 && regrant) await access.perform("open", root, path);
    return access.verifyGrant(...args);
  } };
  attachFolders({
    win: { webContents: new EventEmitter() }, trusted: (event) => event === trusted, access: () => guarded,
    ipcMain: { handle: (_, operation) => { invoke = operation; } },
  });
  const read = (event = trusted, project = path) => invoke(event, "browse", root, project,
    { relative: "src/site.js", directory: false });
  assert.match((await read({})).error, /unavailable/);
  assert.match((await read(trusted, root)).error, /Open folder/);
  assert.equal((await read()).value.contents, "const plant = '🌱';");
  checks = 0;
  regrant = true;
  assert.deepEqual(await read(), { error: "Project access changed. Reopen Files." });
});
