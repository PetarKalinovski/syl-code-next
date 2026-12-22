import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

test("checks never open a window on the computer that runs them", async () => {
  const root = join(import.meta.dirname, "..");
  const starts = [];
  for (const folder of ["desktop", "phone", "prototype", "packaging", "scripts", "test"])
    for (const name of await readdir(join(root, folder), { recursive: true })) {
      if (!/\.[cm]?js$/.test(name) || name === "hidden-app.test.mjs") continue;
      const text = await readFile(join(root, folder, name), "utf8");
      if (/\b_electron\b|require\("electron"\)\s*[,;)]|headless:\s*false/.test(text)) starts.push(folder + "/" + name);
    }
  assert.deepEqual(starts.filter((name) => !/preload\.cjs$/.test(name)).sort(), ["desktop/hidden-app.cjs", "desktop/hidden-app.mjs"],
    "Start the app with launchApp from desktop/hidden-app.mjs.");
});
