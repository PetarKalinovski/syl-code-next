import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { captureFiles, changedFiles, undoFile } from "../src/change-files.mjs";

async function project(t) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-review-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const path = join(root, "work");
  await fs.mkdir(path);
  const info = await fs.stat(path, { bigint: true });
  const grant = { root, path, device: String(info.dev), inode: String(info.ino) };
  return { grant, at: (name) => join(path, name) };
}

test("reviews only reported edits and restores dirty text, empty files and mode without staging", async (t) => {
  const { grant, at } = await project(t);
  const git = (...args) => execFileSync("git", args, {
    cwd: grant.path, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  git("init", "--quiet", "--template=");
  await fs.writeFile(at("script"), "staged\n");
  git("add", "script");
  const index = await fs.readFile(at(".git/index"));
  const dirty = "\uFEFF🪴\r\nunfinished";
  await fs.writeFile(at("script"), dirty);
  await fs.chmod(at("script"), 0o751);
  await fs.writeFile(at("empty"), "");
  await fs.writeFile(at("same"), "unchanged");
  const snapshot = await captureFiles(grant);
  await fs.writeFile(at("script"), "edited\n");
  await fs.chmod(at("script"), 0o644);
  await fs.unlink(at("empty"));
  await fs.mkdir(at("new"));
  await fs.writeFile(at("new/file"), "");
  await fs.writeFile(at("other"), "unreported");
  const paths = ["script", "new/file", "empty", "same", "script"];
  const { files, partial } = await changedFiles(grant, snapshot, paths);
  assert.equal(partial, false);
  assert.deepEqual(files.map(({ path, before, after }) => [path, before, after]), [
    ["script", dirty, "edited\n"], ["new/file", null, ""], ["empty", "", null],
  ]);
  for (const file of files) await undoFile(grant, JSON.parse(JSON.stringify(file)));
  assert.equal(await fs.readFile(at("script"), "utf8"), dirty);
  assert.equal((await fs.stat(at("script"))).mode & 0o777, 0o751);
  assert.equal(await fs.readFile(at("empty"), "utf8"), "");
  assert.deepEqual(await fs.readdir(at("new")), []);
  assert.equal(await fs.readFile(at("other"), "utf8"), "unreported");
  assert.deepEqual(await fs.readFile(at(".git/index")), index);
  assert.deepEqual(await changedFiles(grant, snapshot, paths), { files: [], partial: false });
});

test("skips aliases, private paths, links, traversal, oversize and binary files even after replacement", async (t) => {
  const { grant, at } = await project(t);
  const outside = join(grant.root, "outside");
  await fs.writeFile(outside, "private material");
  await fs.symlink(outside, at("link"));
  await fs.link(outside, at("hard"));
  await fs.symlink(grant.root, at("folder"));
  await fs.mkdir(at("node_modules"));
  await fs.writeFile(at("node_modules/code"), "private material");
  await fs.writeFile(at(".env"), "private material");
  await fs.writeFile(at("credentials.json"), "private material");
  await fs.writeFile(at("huge"), "x".repeat(256 * 1024 + 1));
  await fs.writeFile(at("binary"), Buffer.from([0, 97]));
  await fs.writeFile(at("invalid"), Buffer.from([0xff]));
  await fs.writeFile(at("Title"), "old");
  const snapshot = await captureFiles(grant);
  assert.ok(!snapshot.includes("private material"));
  await fs.rename(at("Title"), at("title"));
  await fs.unlink(at("link"));
  await fs.unlink(at("hard"));
  for (const name of ["link", "hard", "huge", "binary", "invalid", "title"]) {
    await fs.writeFile(at(name), "replacement");
  }
  const paths = ["link", "hard", "huge", "binary", "invalid", "title", "../outside", outside,
    "folder/outside", "folder/../.env", ".env", "node_modules/code", "credentials.json", "\ud800"];
  assert.deepEqual(await changedFiles(grant, snapshot, paths), { files: [], partial: true });
  assert.equal(await fs.readFile(outside, "utf8"), "private material");
});

test("a file missed by the snapshot byte limit cannot become an addition", async (t) => {
  const { grant, at } = await project(t);
  const chunk = "x".repeat(256 * 1024);
  for (let i = 0; i < 32; i++) await fs.writeFile(at(String(i)), chunk);
  await fs.writeFile(at("z"), "prior");
  const snapshot = await captureFiles(grant);
  await fs.writeFile(at("z"), "edited");
  assert.deepEqual(await changedFiles(grant, snapshot, ["z"]), { files: [], partial: true });
  const paths = Array.from({ length: 9 }, (_, index) => String(index));
  for (const path of paths) await fs.unlink(at(path));
  const limited = await changedFiles(grant, snapshot, paths);
  assert.equal(limited.files.length, 8);
  assert.equal(limited.partial, true);
});

test("undo refuses later edits, same-text replacements, links and recreated deletions", async (t) => {
  const { grant, at } = await project(t);
  const paths = ["edited", "replaced", "symlink", "hard", "deleted", "mode"];
  await fs.writeFile(at("deleted"), "previous");
  const snapshot = await captureFiles(grant);
  await fs.unlink(at("deleted"));
  for (const name of paths.filter((name) => name !== "deleted")) await fs.writeFile(at(name), "new");
  const { files } = await changedFiles(grant, snapshot, paths);
  assert.equal(files.length, paths.length);
  await fs.writeFile(at("edited"), "later");
  await fs.rename(at("replaced"), at("moved"));
  await fs.writeFile(at("replaced"), "new");
  await fs.unlink(at("symlink"));
  await fs.symlink(at("edited"), at("symlink"));
  await fs.link(at("hard"), at("alias"));
  await fs.writeFile(at("deleted"), "recreated");
  await fs.chmod(at("mode"), 0o700);
  for (const file of files) await assert.rejects(undoFile(grant, file), /newer changes/);
  assert.equal(await fs.readFile(at("edited"), "utf8"), "later");
  assert.equal(await fs.readFile(at("deleted"), "utf8"), "recreated");
  assert.equal(await fs.readFile(at("replaced"), "utf8"), "new");
  assert.equal((await fs.stat(at("hard"))).nlink, 2);
  assert.ok((await fs.lstat(at("symlink"))).isSymbolicLink());
});

test("refuses replaced parent and project folders, invalid grants and cancelled requests", async (t) => {
  const { grant, at } = await project(t);
  await fs.mkdir(at("parent"));
  await fs.writeFile(at("parent/doc"), "old");
  const snapshot = await captureFiles(grant);
  await fs.unlink(at("parent/doc"));
  await fs.writeFile(at("addition"), "new");
  const paths = ["parent/doc", "addition"];
  const { files } = await changedFiles(grant, snapshot, paths);
  assert.equal(files.length, 2);
  await fs.rename(at("parent"), at("moved"));
  await fs.mkdir(at("parent"));
  await assert.rejects(undoFile(grant, files[0]), /newer changes/);
  assert.deepEqual(await fs.readdir(at("parent")), []);
  const partial = await changedFiles(grant, snapshot, paths);
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.files.map((file) => file.path), ["addition"]);
  await assert.rejects(captureFiles({ ...grant, root: at("sibling") }), /Cannot review/);
  await fs.rename(grant.path, grant.path + "-old");
  await assert.rejects(undoFile({ ...grant, path: grant.path + "-old" }, files[1]), /changed/);
  await fs.mkdir(grant.path);
  await assert.rejects(undoFile(grant, files[1]), /newer changes/);
  assert.deepEqual(await changedFiles(grant, snapshot, paths), { files: [], partial: true });
  await assert.rejects(captureFiles(grant, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(changedFiles(grant, snapshot, paths, AbortSignal.abort()), { name: "AbortError" });
});

// Replace the path at the rename syscall boundary instead of relying on scheduler timing.
const interruptUndo = `
import json, os, runpy, sys
undo = runpy.run_path(sys.argv[1])["undo"]
grant, file, phase = json.load(sys.stdin)
move = undo.__globals__["move"]
def competing_move(source, name, destination, target):
    if phase == "take" and target == "current":
        os.rename(name, "moved", src_dir_fd=source, dst_dir_fd=source)
        with open(os.path.join(grant["path"], name), "w") as writer:
            writer.write("later")
    if phase == "publish" and name == "restore":
        with open(os.path.join(grant["path"], target), "x") as writer:
            writer.write("later")
    if phase == "parent" and name == "restore":
        os.rename(os.path.join(grant["path"], "src"), os.path.join(grant["root"], "outside"))
        os.mkdir(os.path.join(grant["path"], "src"))
    move(source, name, destination, target)
undo.__globals__["move"] = competing_move
try:
    result = undo(grant, file)
except ValueError:
    result = {"error": "changed"}
print(json.dumps(result))
`;

test("a competing writer wins during undo and a displaced file remains recoverable", async (t) => {
  const { grant, at } = await project(t);
  const helper = fileURLToPath(new URL("../src/change_files.py", import.meta.url));
  for (const phase of ["take", "publish"]) {
    await fs.writeFile(at(phase), "old");
    const snapshot = await captureFiles(grant);
    await fs.writeFile(at(phase), "edited");
    const { files: [file] } = await changedFiles(grant, snapshot, [phase]);
    const { error } = JSON.parse(execFileSync("/usr/bin/python3",
      ["-I", "-S", "-B", "-c", interruptUndo, helper], { input: JSON.stringify([grant, file, phase]) }));
    assert.ok(error);
    assert.equal(await fs.readFile(at(phase), "utf8"), "later");
    if (phase === "publish") {
      const [recovery] = error.match(/\.syl-undo-[a-f0-9]+\/current/);
      assert.equal(await fs.readFile(at(recovery), "utf8"), "edited");
    }
  }
});

test("moving the parent outside the project during publication rolls back the restore", async (t) => {
  const { grant, at } = await project(t);
  const helper = fileURLToPath(new URL("../src/change_files.py", import.meta.url));
  await fs.mkdir(at("src"));
  await fs.writeFile(at("src/title"), "old");
  await fs.writeFile(at("src/missing"), "deleted");
  const snapshot = await captureFiles(grant);
  await fs.writeFile(at("src/title"), "edited");
  await fs.unlink(at("src/missing"));
  const { files } = await changedFiles(grant, snapshot, ["src/title", "src/missing"]);
  assert.equal(files.length, 2);
  for (const file of files) {
    const { error } = JSON.parse(execFileSync("/usr/bin/python3",
      ["-I", "-S", "-B", "-c", interruptUndo, helper], { input: JSON.stringify([grant, file, "parent"]) }));
    assert.ok(error, "Undo reported success after the parent left the project");
    assert.deepEqual(await fs.readdir(at("src")), []);
    const outside = join(grant.root, "outside");
    assert.deepEqual(await fs.readdir(outside), ["title"]);
    assert.equal(await fs.readFile(join(outside, "title"), "utf8"), "edited");
    await fs.rmdir(at("src"));
    await fs.rename(outside, at("src"));
  }
});
