import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export async function git(cwd, ...args) {
  return (await exec("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  })).stdout.trim();
}
export async function taskFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "syl-task-")));
  const project = join(root, "Notes");
  const profile = join(root, "Profile");
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    await mkdir(project);
    await mkdir(profile);
    await git(project, "init", "-b", "main");
    await writeFile(join(project, "notes.txt"), "Committed material\n");
    await git(project, "add", "notes.txt");
    await git(project, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-m", "start");
    await writeFile(join(project, "notes.txt"), "Private unsaved work\n");
    assert.equal(await git(project, "status", "--porcelain"), "M notes.txt");
    return { project, profile, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
