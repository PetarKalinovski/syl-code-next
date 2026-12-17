import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { headlessDesktop } from "./headless.mjs";

async function check(width) {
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
    git("add", "README.md");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");

    const failure = join(dir, "offline");
    await writeFile(failure, "");
    const repos = [...Array.from({ length: 55 }, (_, i) => "personal/test-" + i), "studio/canvas"];
    await writeFile(join(dir, "gh"), `#!/bin/sh
[ "$1" = api ] && [ ! -f "$HOME/offline" ] || { echo "private detail" >&2; exit 1; }
printf '%s\\n' '${repos.join("\n")}'
`, { mode: 0o700 });
    await writeFile(join(dir, "git"), `#!/bin/sh
if [ -f "$HOME/pause" ]; then exec /bin/sleep 15; fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });

    let choice;
    await headlessDesktop({ profile: dir, width, choose: () => choice },
      async ({ page, capture, restart }) => {
        const draft = page.locator("#compose textarea");
        const project = page.locator("[data-action=projects]");
        const picker = page.locator("#project-picker");
        const click = (selector) => picker.locator(selector).click();
        const name = picker.locator("[name=folder]");
        const alert = picker.locator(":scope > [role=alert]");
        const ready = () => page.locator("#project-picker:not([aria-busy])").waitFor();
        const open = async () => {
          await project.click();
          await click("[data-view=clone]");
        };
        const choose = async () => {
          await click(".parent");
          await click('[data-folder="Work"]');
          await picker.locator('[data-folder="Existing"]').waitFor();
          await click(".confirm");
        };
        await draft.fill("Keep this draft");
        await open();
        await picker.locator(".repo-status [role=alert]").waitFor();
        assert.doesNotMatch(await picker.innerText(), /private detail|Sample repositories/);
        await click("[data-manual]");
        await picker.locator("[name=repository]").fill("https://github.com/studio/missing.git");
        assert.equal(await name.inputValue(), "missing");
        await click(".parent");
        await ready();
        assert.ok(await picker.locator(".confirm").isDisabled());
        choice = root;
        await choose();
        await click(".confirm");
        await ready();
        assert.match(await alert.innerText(), /could not clone/i);
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "detached" });
        assert.equal(await draft.inputValue(), "Keep this draft");
        assert.deepEqual(await readdir(parent), ["Existing"]);
        await open();
        await picker.locator("[data-refresh]").waitFor();
        await rm(failure);
        await click("[data-refresh]");
        await picker.locator("[data-more]").waitFor();
        assert.equal(await picker.locator("[data-repo]").count(), 50);
        await picker.locator("[type=search]").fill("CANVAS");
        await capture("github-search");
        await click('[data-repo="studio/canvas"]');
        assert.equal(await name.inputValue(), "canvas");
        await choose();
        await name.fill("Existing");
        await click(".confirm");
        assert.match(await alert.innerText(), /exists/);
        assert.equal(await readFile(join(parent, "Existing", "note"), "utf8"), "untouched");
        await name.fill("My canvas");
        await click(".parent");
        await click('[aria-label="Up one folder"]');
        await picker.locator('[data-folder="Work"]').waitFor();
        await click('.picker-title [data-view=checkout]');
        assert.equal(await picker.locator(".clone-path").innerText(), target);
        assert.match(await picker.locator(".fixed-host").innerText(), /This (Mac|computer)/);
        await rename(parent, join(root, "Moved"));
        await click(".parent");
        await picker.locator('[data-folder="Moved"]').waitFor();
        await click('.picker-title [data-view=checkout]');
        assert.equal(await name.inputValue(), "My canvas");
        await rename(join(root, "Moved"), parent);
        await capture("github-destination");
        await writeFile(join(dir, "pause"), "");
        await click(".confirm");
        await picker.locator("footer [data-cancel]").click();
        await ready();
        assert.match(await alert.innerText(), /cancel/i);
        assert.deepEqual(await readdir(parent), ["Existing"]);
        await rm(join(dir, "pause"));
        await click(".confirm");
        await picker.waitFor({ state: "detached" });
        assert.equal(await readFile(join(target, "README.md"), "utf8"), "Start here");
        assert.equal(await project.getAttribute("title"), target);
        assert.equal(await draft.inputValue(), "Keep this draft");
        await restart();
        assert.equal(await project.getAttribute("title"), target);
        assert.equal(await draft.inputValue(), "Keep this draft");
        await project.click();
        await click('[data-project]:not([data-project=""])');
        await picker.waitFor({ state: "detached" });
        assert.equal(await project.getAttribute("title"), target);
        console.log(width, "GitHub retry and search, manual URL, cancelled chooser, Git failure, conflict, cancelled clone, real clone, restored grant and draft passed.");
      });
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in original)) delete process.env[name];
    Object.assign(process.env, original);
    await rm(dir, { recursive: true, force: true });
  }
}

for (const width of [1170, 390]) await check(width);
