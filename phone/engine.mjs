import { chromium, webkit } from "playwright";

export const phoneBrowser = process.argv.includes("--webkit") ? webkit : chromium;

// WebKit's Playwright screenshots inject a "body {}" style blocked by the phone page.
export const phoneShots = phoneBrowser === chromium ? process.env.SYL_SCREENSHOTS : undefined;
if (process.env.SYL_SCREENSHOTS && !phoneShots)
  console.log("Run the Chromium check to capture phone screenshots. WebKit runs without captures.");
