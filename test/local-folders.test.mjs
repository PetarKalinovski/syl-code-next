import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalFolders } from "../src/local-folders.mjs";

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-folders-")));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, "work");
  const sibling = join(base, "work-other");
  await fs.mkdir(root);
  await fs.mkdir(sibling);
  return { base, sibling, folders: await createLocalFolders(root) };
}

async function rejectsPath(folders, path, reason) {
  await assert.rejects(folders.list(path), reason);
  await assert.rejects(folders.open(path), reason);
  await assert.rejects(folders.create(path, ["New"]), reason);
}

test("a chosen root can have linked system ancestors but cannot itself be a link or file", async (t) => {
  const {
    base,
    folders: { root },
  } = await fixture(t);
  const alias = join(base, "alias");
  const file = join(base, "file");
  await fs.symlink(base, alias);
  await fs.writeFile(file, "");
  const folders = await createLocalFolders(join(alias, "work"));
  assert.equal(folders.root, root);
  assert.equal(await folders.open(root), root);
  await assert.rejects(createLocalFolders(alias + "/"), /symbolic link/);
  await assert.rejects(createLocalFolders(file), /file/);
  await assert.rejects(createLocalFolders(join(base, "missing")), /available/);
  for (const path of [undefined, null, 1, "", ".", "work", root + "/../work", root + "\0"]) {
    await assert.rejects(createLocalFolders(path), /selected location/);
  }
});

test("list returns just direct directories and open accepts existing names longer than 80", async (t) => {
  const { folders, sibling } = await fixture(t);
  const { root } = folders;
  const parent = join(root, "Notes");
  const child = join(parent, "x".repeat(81));
  await fs.mkdir(parent);
  await fs.mkdir(child);
  await fs.writeFile(join(root, "file"), "untouched");
  await fs.symlink(parent, join(root, "inside"));
  await fs.symlink(sibling, join(root, "outside"));
  assert.deepEqual(await folders.list(root), [parent]);
  assert.deepEqual(await folders.list(parent), [child]);
  assert.equal(await folders.open(child), child);
  assert.deepEqual(await folders.list(child), []);
  await rejectsPath(folders, join(root, "file"), /file/);
  await rejectsPath(folders, join(root, "inside"), /symbolic link/);
  await rejectsPath(folders, join(root, "outside"), /symbolic link/);
  assert.deepEqual(await fs.readdir(sibling), []);
});

test("rejects relative, malformed, traversing and similarly prefixed paths before use", async (t) => {
  const { folders, base, sibling } = await fixture(t);
  const { root } = folders;
  for (const path of [
    null,
    [],
    "",
    "work",
    root + "\0",
    root + "/\ud800",
    base,
    sibling,
    root + "/../work-other",
    root + "/../work",
    root + "/missing/..",
  ]) {
    await rejectsPath(folders, path, /selected location/);
  }
  assert.deepEqual(await fs.readdir(sibling), []);
  assert.deepEqual(await fs.readdir(root), []);
});

test("rechecks missing parents, replaced ancestors and the identity of the chosen root", async (t) => {
  const { folders, base, sibling } = await fixture(t);
  const { root } = folders;
  const parent = join(root, "parent");
  const child = join(parent, "child");
  await fs.mkdir(parent);
  await fs.mkdir(child);
  assert.equal(await folders.open(child), child);
  await fs.rename(parent, join(sibling, "moved"));
  await rejectsPath(folders, child, /available/);
  await fs.symlink(join(sibling, "moved"), parent);
  await rejectsPath(folders, child, /symbolic link/);
  assert.deepEqual(await fs.readdir(join(sibling, "moved", "child")), []);

  await fs.rename(root, join(base, "old"));
  await rejectsPath(folders, root, /available/);
  await fs.symlink(sibling, root);
  await rejectsPath(folders, root, /symbolic link/);
  await fs.unlink(root);
  await fs.mkdir(root);
  await rejectsPath(folders, root, /changed/);
  assert.deepEqual(await fs.readdir(root), []);
});

test("create trims each name and makes only the requested chain under the given parent", async (t) => {
  const { folders } = await fixture(t);
  const { root } = folders;
  const parent = join(root, "Existing");
  await fs.mkdir(parent);
  const name = "x".repeat(80);
  const result = await folders.create(parent, ["  Field Notes  ", "  " + name]);
  assert.equal(result, join(parent, "Field Notes", name));
  assert.deepEqual(await fs.readdir(root), ["Existing"]);
  assert.deepEqual(await fs.readdir(parent), ["Field Notes"]);
  assert.deepEqual(await fs.readdir(join(parent, "Field Notes")), [name]);
  assert.deepEqual(await fs.readdir(result), []);
  assert.equal(await folders.open(result), result);
});

test("validates the entire chain before creating any folders", async (t) => {
  const { folders } = await fixture(t);
  const { root } = folders;
  for (const names of [null, [], "Name", Array(1)]) {
    await assert.rejects(folders.create(root, names), /folder name/);
  }
  for (const name of [
    1,
    null,
    "",
    " ",
    ".",
    " .. ",
    " No Project ",
    "a/b",
    "a\\b",
    "a:b",
    "x\n",
    "x\0",
    "x\u0085",
    "x\u2028",
    "x\ud800",
    "x".repeat(81),
  ]) {
    await assert.rejects(folders.create(root, ["Valid", name]), /folder name/);
  }
  await assert.rejects(folders.create(root, Array(60).fill("x".repeat(80))), /too long/);
  assert.deepEqual(await fs.readdir(root), []);
});

test("never reuses a directory, file or link and does not merge competing creates", async (t) => {
  const { folders, sibling } = await fixture(t);
  const { root } = folders;
  await fs.mkdir(join(root, "Existing"));
  await fs.writeFile(join(root, "File"), "keep");
  await fs.symlink(sibling, join(root, "Link"));
  for (const name of ["Existing", "File", "Link"]) {
    await assert.rejects(folders.create(root, [name, "New"]), /already exists/);
  }
  assert.deepEqual(await fs.readdir(join(root, "Existing")), []);
  assert.deepEqual(await fs.readdir(sibling), []);
  assert.equal(await fs.readFile(join(root, "File"), "utf8"), "keep");

  const results = await Promise.allSettled(
    ["A", "B"].map((name) => folders.create(root, ["Race", name])),
  );
  const won = results.filter((result) => result.status === "fulfilled");
  assert.equal(won.length, 1);
  assert.match(results.find((result) => result.status === "rejected").reason.message, /already exists/);
  assert.deepEqual(await folders.list(join(root, "Race")), [won[0].value]);
});

test("reports partial creation and leaves another writer’s files in place", async (t) => {
  const { folders } = await fixture(t);
  const { root } = folders;
  const realpath = fs.realpath;
  const conflict = join(root, "First", "Second");
  t.mock.method(fs, "realpath", async (path) => {
    const result = await realpath(path);
    if (path === join(root, "First")) await fs.writeFile(conflict, "keep");
    return result;
  });
  await assert.rejects(
    folders.create(root, ["First", "Second", "Last"]),
    /already exists.*left in place/,
  );
  assert.equal(await fs.readFile(conflict, "utf8"), "keep");
});

test("permission errors do not expose raw paths or operating system errors", async (t) => {
  const { folders } = await fixture(t);
  t.mock.method(fs, "readdir", async () => {
    throw Object.assign(new Error("EACCES " + folders.root), { code: "EACCES" });
  });
  await assert.rejects(folders.list(folders.root), (error) => {
    assert.match(error.message, /permission/);
    assert.ok(!error.message.includes(folders.root));
    assert.doesNotMatch(error.message, /EACCES/);
    return true;
  });
});

test("revalidates each created directory before adding the next child", async (t) => {
  const { folders, sibling } = await fixture(t);
  const { root } = folders;
  const realpath = fs.realpath;
  t.mock.method(fs, "realpath", async (path) => {
    const result = await realpath(path);
    if (path === join(root, "First")) {
      await fs.rename(path, join(root, "Moved"));
      await fs.symlink(sibling, path);
    }
    return result;
  });
  await assert.rejects(folders.create(root, ["First", "Last"]), /symbolic link.*left in place/);
  assert.deepEqual(await fs.readdir(sibling), []);
  assert.deepEqual(await fs.readdir(join(root, "Moved")), []);
});

test("a link swapped in after opening the parent cannot redirect mkdir", async (t) => {
  const {
    folders: { root },
    sibling,
  } = await fixture(t);
  const parent = join(root, "Parent");
  const moved = join(root, "Moved");
  await fs.mkdir(parent);
  const script = fileURLToPath(new URL("./swap-parent.py", import.meta.url));
  execFileSync("/usr/bin/python3", ["-I", "-S", "-B", script, root, sibling]);
  assert.deepEqual(await fs.readdir(sibling), []);
  assert.deepEqual(await fs.readdir(moved), ["New"]);
});
