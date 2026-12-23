import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fedoraInstaller, macInstaller } from "../src/releases.mjs";
import { headlessDesktop } from "./headless.mjs";
import { fakeFedora, fakeRelease, revision } from "./update-fixture.mjs";
import { attachUpdates } from "./update-ipc.mjs";

async function earlyCheck() {
  const profile = await mkdtemp(join(tmpdir(), "syl-menu-"));
  const source = fakeRelease();
  try {
    await headlessDesktop({
      profile, width: 1170, platform: "darwin", setup(bridge) {
        const check = attachUpdates({
          ...bridge, revision, platform: "darwin", arch: "arm64", packaged: true, version: "0.2.0",
          fetch: source.fetch, key: source.key,
        });
        check();
        bridge.contents.on("did-start-navigation", check);
      },
    }, async ({ page, restart }) => {
      const dialog = page.locator("#update-dialog");
      const draft = page.locator("#compose textarea");
      await page.locator(".update-tip:visible, #update-dialog[open]").first().waitFor();
      assert.ok(await dialog.isVisible(), "first menu request was lost before the updater mounted");
      await dialog.getByText(/Keep drafts/).waitFor();
      assert.equal(source.calls.length, 2);
      await dialog.getByText("Later").click();
      await draft.fill("Keep through reload");
      source.info.tag_name = "v0.2.0";
      await restart();
      await dialog.getByText("No newer release").waitFor();
      assert.equal(source.calls.length, 3);
      await dialog.getByText("Close", { exact: true }).click();
      assert.equal(await draft.inputValue(), "Keep through reload");
      console.log("The first menu request at startup and reload each opened the dialog with a single check.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

for (const width of [1170, 681, 390]) {
  const temp = await mkdtemp(join(tmpdir(), "syl-updates-"));
  try {
    const profile = join(temp, "profile"), home = join(temp, "home");
    await mkdir(profile);
    await mkdir(home);
    const mac = width === 1170;
    const platform = mac ? "darwin" : "linux";
    const name = mac ? macInstaller : fedoraInstaller;
    const source = fakeRelease(name, mac ? undefined : await fakeFedora(temp, home));
    const { download, key, fetch, calls } = source;
    const current = () => readlink(join(home, ".local/share/syl-code-next/current"));
    const opened = [];
    let check;
    await headlessDesktop({
      profile, width, platform, setup(bridge) {
        check = attachUpdates({
          ...bridge, fetch, key, revision, home, temp, platform, arch: mac ? "arm64" : "x64",
          packaged: true, version: "0.2.0", openPackage: async (file) => {
            opened.push(await readFile(file, "utf8"));
            return "";
          },
        });
      },
    }, async ({ page, capture }) => {
      const tip = page.locator(".update-tip:visible");
      const dialog = page.locator("#update-dialog");
      const button = (name) => page.getByRole("button", { name, exact: true });
      const draft = page.locator("#compose textarea");
      async function clearSidebar() {
        await tip.waitFor({ state: "hidden" });
        assert.equal(await page.locator("#check-updates").count(), 0);
        assert.ok(await page.locator("aside nav").isVisible());
        const gap = await page.evaluate(() =>
          document.querySelector("#shelf").getBoundingClientRect().top -
          document.querySelector("aside nav").getBoundingClientRect().bottom);
        assert.equal(gap, 0, "idle updater must leave every pixel for chats");
      }
      await draft.fill("Keep this draft");
      await tip.waitFor();
      assert.equal(await tip.count(), 1);
      assert.equal(await dialog.isVisible(), false);
      assert.equal(calls.length, 2, "no automatic installer download");
      await capture("update-invite");
      if (width <= 680) {
        await page.setViewportSize({ width: 360, height: 390 });
        await page.keyboard.press("Control+k");
        assert.ok((await page.locator("aside nav").boundingBox()).height >= 44);
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width, height: 820 });
      }
      if (mac) {
        const quiet = button("Quiet mode");
        await quiet.click();
        await capture("update-quiet");
        await clearSidebar();
        source.info.tag_name = "v0.2.0";
        check();
        await dialog.waitFor();
        await page.evaluate(() => window.sylUpdates.command("status"));
        assert.equal(calls.length, 3, "manual check must refresh a cached offer in Quiet mode");
        await dialog.getByText("No newer release").waitFor();
        assert.equal(await button("Download update").count(), 0);
        await dialog.getByText("Close", { exact: true }).click();
        await quiet.click();
        source.info.tag_name = "v0.10.0";
        console.log("Quiet mode checked the feed again and removed the withdrawn offer.");
      } else if (width === 681) {
        await tip.getByText("View update").click();
        await dialog.getByText(/Keep drafts/).waitFor();
        await dialog.getByText("Later").click();
      } else await tip.getByText("Later").click();
      assert.equal(calls.length, mac ? 3 : 2);
      if (width <= 680) await page.keyboard.press("Control+k");
      await clearSidebar();
      await capture("update-idle");
      if (width === 681) {
        const signature = source.envelope.signature;
        source.envelope.signature = "";
        check();
        await dialog.getByText("Update unavailable").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await clearSidebar();
        source.envelope.signature = signature;
      }
      check();
      await dialog.getByText(/Keep drafts/).waitFor();
      assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
      await capture("update-details");
      source.download = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      await button("Download update").click();
      await button("Cancel download").click();
      await page.waitForFunction(async () => (await window.sylUpdates.command("status")).stage === "available");
      await clearSidebar();
      check();
      source.download = () => new Response("damaged");
      await button("Download update").click();
      await dialog.getByText(/didn’t match/).waitFor();
      source.download = download;
      await button("Retry download").click();
      const install = button(mac ? "Open Installer" : "Install update");
      await install.waitFor();
      assert.deepEqual(opened, []);
      if (!mac) assert.equal(await current(), "builds/" + revision);
      await capture("update-ready");
      await install.click();
      await dialog.getByText(mac ? "Installer opened" : "Syl 0.10.0 is installed", { exact: true }).waitFor();
      if (mac) assert.deepEqual(opened, ["Mac package"]);
      else {
        assert.equal(await current(), "builds/" + source.envelope.release.revision);
        assert.equal(await readlink(join(home, ".local/share/syl-code-next/previous")), "builds/" + revision);
      }
      await dialog.getByText("Close", { exact: true }).click();
      await clearSidebar();
      assert.equal(await draft.inputValue(), "Keep this draft");
      console.log(width, "No idle row or gap. Opened from the menu, cancelled, rejected damaged bytes and retried.",
        mac ? "Handed one verified package to the simulated Mac opener." : "Updated an isolated Fedora installation with rollback intact.",
        "The draft stayed open.");
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

await earlyCheck();
