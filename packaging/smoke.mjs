import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { headlessDesktop } from "../desktop/headless.mjs";
import { config, id, name, root } from "./stage.mjs";
import { digest, fedoraInstaller, macInstaller } from "../src/releases.mjs";

const run = (program, args, options = {}) => execFileSync(program, args, { encoding: "utf8", ...options }).trim();

export async function dependencies(resources) {
  const base = join(resources, "node_modules");
  const files = [];
  for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = relative(base, join(entry.parentPath, entry.name));
    assert.ok(entry.isFile(), "Expected a regular file at " + file);
    if (!/^(?:@novnc\/novnc\/(?:core|vendor\/pako\/lib)|diff\/libesm)\/[\w/-]+\.js$/.test(file)) files.push(file);
  }
  assert.deepEqual(files.sort(), [
    "@novnc/novnc/AUTHORS", "@novnc/novnc/LICENSE.txt", "@novnc/novnc/vendor/pako/LICENSE",
    "@novnc/novnc/docs/LICENSE.BSD-2-Clause", "@novnc/novnc/docs/LICENSE.BSD-3-Clause",
    "@novnc/novnc/docs/LICENSE.MPL-2.0", "@novnc/novnc/docs/LICENSE.OFL-1.1",
    "@xterm/addon-fit/LICENSE", "@xterm/addon-fit/lib/addon-fit.mjs",
    "@xterm/xterm/LICENSE", "@xterm/xterm/lib/xterm.mjs", "@xterm/xterm/css/xterm.css",
    "diff/LICENSE", "diff/package.json",
    "markdown-it/LICENSE", "markdown-it/dist/browser/markdown-it.esm.min.mjs",
    "markdown-it/licenses/entities/LICENSE", "markdown-it/licenses/linkify-it/LICENSE", "markdown-it/licenses/mdurl/LICENSE",
    "markdown-it/licenses/punycode.js/LICENSE-MIT.txt", "markdown-it/licenses/uc.micro/LICENSE.txt",
  ].sort());
  const { markdown } = await import(pathToFileURL(join(resources, "prototype/messages.mjs")));
  assert.match(markdown("A **bold** word"), /<strong>bold<\/strong>/);
  const { lineChanges } = await import(pathToFileURL(join(resources, "src/change-diff.mjs")));
  assert.deepEqual(lineChanges("old\n", "new\n").rows.map((row) => row.kind), ["remove", "add"]);
}

async function renderer(resources, revision, temp, target) {
  const metadata = JSON.parse(await readFile(join(resources, "package.json"), "utf8"));
  assert.deepEqual(metadata, { ...config, revision });
  for (const asset of [
    "desktop/main.mjs", "src/pty_host.py", "src/change_files.py", "src/mkdir_at.py", "src/clone_at.py",
    "src/branch_git.py", "desktop/branch-ipc.mjs", "desktop/legacy-ipc.mjs", "src/sidebar.mjs",
    "desktop/dictation-permission.mjs", "desktop/branch.css", "desktop/legacy.css",
    "desktop/change-review.mjs", "src/handoff.mjs", "desktop/transfer-ipc.mjs", "desktop/chat-files.mjs",
    "desktop/agent-accounts.mjs", "desktop/task-ipc.mjs", "desktop/remote-files.mjs", "prototype/attachments.mjs",
    "desktop/feedback.mjs", "desktop/media-viewer.mjs", "desktop/computer-screen.mjs",
    "desktop/computer-ipc.mjs", "desktop/computer-view.mjs", "src/computer.mjs",
    "desktop/updates.css", "desktop/updates.mjs", "desktop/release-download.mjs", "src/update-key.mjs",
    "node_modules/diff/libesm/index.js", "phone/join.html",
    "node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs", "node_modules/markdown-it/licenses/entities/LICENSE",
  ]) await access(join(resources, asset));
  for (const absent of ["test", ".git", "dist", "desktop/headless.mjs", "desktop/agent-smoke.mjs", "node_modules/playwright"]) {
    await assert.rejects(access(join(resources, absent)), { code: "ENOENT" });
  }
  await dependencies(resources);
  const platform = target === "mac" ? "darwin" : "linux";
  const { attachUpdates } = await import(pathToFileURL(join(resources, "desktop/update-ipc.mjs")));
  for (const width of [1170, 681, 390]) {
    const profile = join(temp, target + "-" + width);
    await mkdir(profile);
    let check;
    const setup = (bridge) => {
      check = attachUpdates({
        ...bridge, platform, arch: target === "mac" ? "arm64" : "x64", packaged: true,
        version: metadata.version, revision, fetch: async () => new Response(null, { status: 404 }),
      });
    };
    await headlessDesktop({ resources, profile, width, platform, setup }, async ({ page, restart, capture }) => {
      assert.equal(await page.locator("header .host").innerText(), target === "mac" ? "This Mac" : "This computer");
      const dialog = page.locator("#update-dialog");
      await dialog.waitFor({ state: "attached" });
      check();
      await dialog.getByText("You’re running Syl Code Next " + config.version + ".").waitFor();
      await dialog.getByText("Close", { exact: true }).click();
      assert.equal(await page.locator("#check-updates, .update-tip:visible").count(), 0);
      console.log("Checked the packaged", target, "update command at", width, "against an empty offline feed.");
      const draft = page.locator("#compose textarea");
      await draft.fill("Keep this draft after reopening");
      await restart();
      assert.equal(await draft.inputValue(), "Keep this draft after reopening");
      await page.evaluate(async () => {
        await import("/prototype/attachments.mjs");
        await import("/desktop/terminal-view.mjs");
        await import("/desktop/feedback.mjs");
        await import("/desktop/media-viewer.mjs");
        await import("/desktop/computer-screen.mjs");
      });
      await capture(target + "-package");
      const modifier = platform === "darwin" ? "Meta" : "Control";
      const search = page.locator("#search");
      await page.keyboard.press(modifier + "+k");
      assert.ok(await search.evaluate((input) => input === document.activeElement));
      await page.locator("#shelf [data-remote]").first().waitFor();
      await search.fill("draft");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+Tab");
      const hints = page.locator("#new kbd, #search + kbd");
      assert.deepEqual(await hints.allTextContents(), target === "mac"
        ? ["⇧ ⌘ O", "⌘ K"] : ["Ctrl+Shift+O", "Ctrl+K"]);
      // The narrower sidebar has no room for the search hint.
      assert.deepEqual(await hints.filter({ visible: true }).allTextContents(),
        width <= 680 ? [] : target === "mac" ? ["⇧ ⌘ O"] : ["Ctrl+Shift+O"]);
      assert.ok(await page.locator("#new .clip").evaluate((label) => label.scrollWidth <= label.clientWidth),
        "The New chat label must fit beside its shortcut");
      await page.keyboard.press(modifier + "+Shift+o");
      assert.equal(await draft.inputValue(), "");
    });
    console.log("Checked draft recovery, shortcut labels and key presses in the packaged", target, "renderer at", width);
  }
}

export async function inspect(out, revision) {
  const temp = await mkdtemp(join(tmpdir(), "syl-installer-"));
  try {
    const mac = macInstaller, linux = fedoraInstaller;
    const sums = await readFile(join(out, "SHA256SUMS"), "utf8");
    for (const file of [mac, linux]) assert.ok(sums.includes(await digest(join(out, file)) + "  " + file + "\n"));
    const expanded = join(temp, "expanded");
    run("pkgutil", ["--expand-full", join(out, mac), expanded]);
    const info = await readFile(join(expanded, "PackageInfo"), "utf8");
    assert.match(info, /relocatable="false"/);
    assert.match(info, /install-location="\/Applications"/);
    assert.ok(info.includes('identifier="' + id + '.pkg"'));
    const app = join(expanded, "Payload", name + ".app");
    const contents = join(app, "Contents");
    run("codesign", ["--verify", "--deep", "--strict", app]);
    assert.match(run("file", [join(contents, "MacOS", name)]), /arm64/);
    const plist = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", join(contents, "Info.plist")]));
    assert.equal(plist.CFBundleIdentifier, id);
    assert.equal(plist.CFBundleShortVersionString, config.version);
    assert.equal(plist.NSSpeechRecognitionUsageDescription, undefined);
    for (const file of [plist.CFBundleIconFile, "LICENSE", "LICENSES.chromium.html"])
      await access(join(contents, "Resources", file));
    console.log("Checked the fixed Mac destination, bundle identity, architecture, license files and ad hoc signature.");
    await renderer(join(contents, "Resources/app"), revision, temp, "mac");

    run("tar", ["-xzf", join(out, linux), "-C", temp]);
    const home = join(temp, "Isolated user");
    await mkdir(home);
    const installer = join(temp, config.name, "install.py");
    run("/usr/bin/python3", [installer], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
    const current = join(home, ".local/share/syl-code-next/current");
    assert.equal(await readlink(current), "builds/" + revision);
    assert.match(run("file", [join(current, "app/syl-code-next")]), /ELF 64-bit.*x86-64/);
    assert.doesNotMatch(await readFile(join(home, ".local/bin/syl-code-next"), "utf8"), /--no-sandbox/);
    console.log("Installed and verified the Fedora payload in a temporary home without launching its binary.");
    await renderer(join(current, "app/resources/app"), revision, temp, "fedora");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const revision = run("git", ["rev-parse", "HEAD"], { cwd: root });
  await inspect(join(root, "dist/installers", revision.slice(0, 12) + "-all"), revision);
}
