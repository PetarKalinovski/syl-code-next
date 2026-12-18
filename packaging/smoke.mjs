import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { headlessDesktop } from "../desktop/headless.mjs";
import { config, digest, id, name, root } from "./stage.mjs";

const run = (program, args, options = {}) => execFileSync(program, args, { encoding: "utf8", ...options }).trim();

async function renderer(resources, revision, temp, target) {
  const metadata = JSON.parse(await readFile(join(resources, "package.json"), "utf8"));
  assert.deepEqual(metadata, { ...config, revision });
  for (const asset of [
    "desktop/main.mjs", "src/pty_host.py", "src/change_files.py", "src/mkdir_at.py", "src/clone_at.py",
    "desktop/change-review.mjs", "src/handoff.mjs", "desktop/transfer-ipc.mjs", "desktop/chat-files.mjs",
    "desktop/agent-accounts.mjs", "desktop/task-ipc.mjs", "desktop/remote-files.mjs", "prototype/attachments.mjs",
    "desktop/feedback.mjs", "desktop/media-viewer.mjs", "desktop/computer-screen.mjs",
    "node_modules/@novnc/novnc/LICENSE.txt", "node_modules/diff/libesm/index.js",
    "node_modules/@xterm/xterm/LICENSE", "phone/join.html",
  ]) await access(join(resources, asset));
  for (const absent of ["test", ".git", "dist", "desktop/headless.mjs", "desktop/agent-smoke.mjs", "node_modules/playwright"]) {
    await assert.rejects(access(join(resources, absent)), { code: "ENOENT" });
  }
  const platform = target === "mac" ? "darwin" : "linux";
  for (const width of [1170, 681, 390]) {
    const profile = join(temp, target + "-" + width);
    await mkdir(profile);
    await headlessDesktop({ resources, profile, width, platform }, async ({ page, restart, capture }) => {
      assert.equal(await page.locator("header .host").innerText(), target === "mac" ? "This Mac" : "This computer");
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
      await page.locator("nav [data-remote]").first().waitFor();
      await search.fill("draft");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Shift+Tab");
      const hints = page.locator("#new kbd, #search + kbd");
      assert.deepEqual(await hints.allTextContents(), target === "mac"
        ? ["⇧ ⌘ O", "⌘ K"] : ["Ctrl+Shift+O", "Ctrl+K"]);
      assert.equal(await hints.filter({ visible: true }).count(), width <= 680 ? 0 : 2);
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
    const mac = "Syl-Code-Next-mac-arm64.pkg", linux = "syl-code-next-fedora-x64.tar.gz";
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
