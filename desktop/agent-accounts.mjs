import { readFile, lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { agentDefaults, validOptions } from "../src/agent-options.mjs";

// Only labels cross the renderer boundary. Syl never reads the profiles’ credentials.
export function agentAccounts(directory) {
  async function profiles(provider) {
    let data;
    try {
      data = JSON.parse(await readFile(join(directory, "agent-accounts.json"), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw new Error("Check agent-accounts.json in the Syl Code Next profile.");
    }
    const values = data?.[provider] ?? {};
    if (typeof values !== "object" || Array.isArray(values) ||
        Object.entries(values).some(([account, home]) =>
          !account.trim() || !validOptions({ ...agentDefaults, account }) ||
          typeof home !== "string" || !isAbsolute(home))) {
      throw new Error("Use account names and absolute profile folder paths in agent-accounts.json.");
    }
    return values;
  }

  return {
    async list(provider) {
      return Object.keys(await profiles(provider));
    },
    async resolve(provider, account) {
      if (!account) return;
      const values = await profiles(provider);
      if (Object.hasOwn(values, account)) {
        const path = values[account];
        const info = await lstat(path).catch(() => null);
        if (info?.isDirectory()) return path;
      }
      throw new Error("This account profile is unavailable. Choose another sign-in.");
    },
  };
}
