import { createRequire } from "node:module";
import { join } from "node:path";
import { _electron as electron } from "playwright";

// Every check that needs the real app starts it here, with its windows hidden.
export const launchApp = (profile, env) => electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: ["-r", join(import.meta.dirname, "hidden-app.cjs"), "--user-data-dir=" + profile, join(import.meta.dirname, "main.mjs")],
  env,
  timeout: 15000,
});
