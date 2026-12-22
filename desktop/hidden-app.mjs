import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { _electron as electron } from "playwright";

export const appArguments = (profile) =>
  ["-r", join(import.meta.dirname, "hidden-app.cjs"), "--user-data-dir=" + profile, join(import.meta.dirname, "main.mjs")];

// Every check that needs the real app starts it here, with its windows hidden.
export async function launchApp(profile, env) {
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron"), args: appArguments(profile), env, timeout: 15000,
  });
  const close = app.close.bind(app);
  app.close = async () => {
    const running = app.process().exitCode === null && app.process().signalCode === null;
    const seen = running ? await app.evaluate(() => globalThis.lookForWindows?.()).catch((error) => error.message) : 0;
    await close();
    assert.equal(seen, 0, "The app's windows must stay hidden while a check runs.");
  };
  return app;
}
