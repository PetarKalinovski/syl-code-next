import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function withCloneFixture(exercise) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-clone-")));
  const remote = join(dir, "remotes", "studio", "canvas.git");
  const root = join(dir, "Projects");
  const parent = join(root, "Work");
  const target = join(parent, "My canvas");
  const original = { ...process.env };
  try {
    await mkdir(remote, { recursive: true });
    await mkdir(join(parent, "Existing"), { recursive: true });
    await writeFile(join(parent, "Existing", "note"), "untouched");
    const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: remote });
    for (const key of Object.keys(process.env)) {
      if (/^(GIT|GH|GITHUB)_/.test(key)) delete process.env[key];
    }
    Object.assign(process.env, {
      HOME: dir,
      PATH: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(dir, ".gitconfig"),
      GIT_ALLOW_PROTOCOL: "file",
      GH_CONFIG_DIR: dir,
    });
    git("init", "--quiet");
    git("config", "--file", join(dir, ".gitconfig"), "url." + pathToFileURL(join(dir, "remotes")).href + "/.insteadOf",
      "https://github.com/");
    await writeFile(join(remote, "README.md"), "Start here");
    await writeFile(join(remote, "sample.txt"), "Original");
    git("add", "README.md", "sample.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");

    const failure = join(dir, "offline");
    const repos = [...Array.from({ length: 55 }, (_, i) => "personal/test-" + i), "studio/canvas"];
    await writeFile(join(dir, "gh"), `#!/bin/sh
[ "$1" = api ] && [ ! -f "$HOME/offline" ] || { echo "private detail" >&2; exit 1; }
printf '%s\\n' '${repos.join("\n")}'
`, { mode: 0o700 });
    await writeFile(join(dir, "git"), `#!/bin/sh
if [ -f "$HOME/pause" ]; then exec /bin/sleep 15; fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });

    return await exercise({ dir, root, parent, target, failure });
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name];
    Object.assign(process.env, original);
    await rm(dir, { recursive: true, force: true });
  }
}
