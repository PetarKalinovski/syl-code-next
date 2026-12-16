import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const out = process.env.SYL_SCREENSHOTS;
if (out) await mkdir(out, { recursive: true });
const snap = async (page, name) => {
  if (out) await page.screenshot({ path: join(out, "phone-" + name + ".png"), scale: "css" });
};
const errors = [];
const browser = await chromium.launch();
async function phone(width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().startsWith("Failed to load resource:")) errors.push(m.text());
  });
  page.setDefaultTimeout(5000);
  return page;
}
const noOverflow = async (p) => {
  assert.ok(
    await p.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll("section,header,article,#results,.chat"),
      ].every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
    "horizontal overflow",
  );
};

export { browser, phone, snap, noOverflow, errors };
