import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromHeader, headlessDesktop } from "./headless.mjs";

for (const width of [1170, 681, 390]) {
  const profile = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "syl-files-ui-")));
  const folder = join(profile, "Garden");
  try {
    await fs.mkdir(join(folder, "src"), { recursive: true });
    const file = join(folder, "src", "welcome.js");
    const text = 'const hello = "<script>unsafe()</script>";\nexport default hello;\n';
    await fs.writeFile(file, text);
    await fs.writeFile(join(folder, "README.md"), "# Garden");
    await fs.writeFile(join(folder, ".env"), "secret");
    await fs.writeFile(join(folder, "leaf.png"), Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"));
    await fs.symlink(profile, join(folder, "outside"));
    await headlessDesktop({ width, profile, choose: () => folder }, async ({ page, capture, snapshot }) => {
      const files = page.locator("header [data-action=files]");
      const panel = page.locator("#project-files");
      const entry = (name) => panel.getByRole("button", { name });
      const draft = page.locator("#compose textarea");
      assert.equal(await files.count(), 0);
      for (const selector of ["[data-action=projects]", "[data-view=open]"])
        await page.locator(selector).click();
      await draft.fill("Can you add a welcome screen?");
      await fromHeader(page, "files");
      await entry("src").waitFor();
      assert.equal(await panel.locator("[data-item]").count(), 3);
      for (const el of [panel, page.locator("main header"), page.locator("#compose")])
        assert.ok(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await capture("files-folder");
      const filter = panel.getByRole("searchbox");
      await filter.fill("src");
      assert.equal(await panel.locator("[data-item]").count(), 1);
      await entry("src").click();
      await entry("welcome.js").click();
      assert.equal(await panel.locator("code").textContent(), text);
      await capture("files-code");
      assert.ok(!JSON.stringify(await snapshot()).includes("unsafe()"));
      await fs.writeFile(file, "Welcome back");
      await entry("Refresh files").click();
      await panel.getByText("Welcome back").waitFor();
      await entry("Garden").click();
      await entry("leaf.png").click();
      await panel.locator("img").evaluate((img) => img.decode());
      await entry("Parent folder").click();
      await entry("README.md").click();
      await panel.locator("code").waitFor();
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert.equal(await draft.inputValue(), "Can you add a welcome screen?");
      await fromHeader(page, "files");
      await entry("Close files").click();
      await fs.rename(folder, folder + "-moved");
      await fs.mkdir(folder);
      await fs.writeFile(join(folder, "other.txt"), "replacement");
      await fromHeader(page, "files");
      await panel.getByText(/folder has changed/).waitFor();
      assert.doesNotMatch(await panel.innerText(), /other.txt/);
      if (width > 1030) await page.locator("#new").click();
      else await entry("Close files").click();
      await panel.waitFor({ state: "detached" });
    });
  } finally {
    await fs.rm(profile, { recursive: true, force: true });
  }
}
console.log("Project Files passed at desktop, tablet and phone widths.");
