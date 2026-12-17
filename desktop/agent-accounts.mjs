import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { readFile, lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { agentDefaults, validOptions } from "../src/agent-options.mjs";

// Bind linked work to the effective CLI directory and login cache without
// reading credentials. A keychain or environment sign-in needs host consent.
export function linkedProfile(provider, account, env = process.env) {
  const codex = provider === "Codex";
  const key = codex ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
  const home = env.HOME || homedir();
  const path = account?.path ?? (env[key] || join(home, codex ? ".codex" : ".claude"));
  if (!isAbsolute(path)) throw new Error("Use an absolute profile path.");
  const stat = (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
  const dir = stat(path);
  if (dir && !dir.isDirectory()) throw new Error("Check the agent profile folder.");
  const metadata = (name) => {
    const file = dir && stat(join(path, name));
    if (file && !file.isFile()) throw new Error("Check the agent sign-in.");
    if (!file) return;
    const { dev, ino, size, ctimeNs, mtimeNs } = file;
    return { dev, ino, size, ctimeNs, mtimeNs };
  };
  const login = metadata(codex ? "auth.json" : ".credentials.json");
  const override = !account && Object.keys(env).some((name) => name !== key &&
    (codex ? /^(CODEX_API_KEY|OPENAI_|AZURE_OPENAI_|CHATGPT_)/ : /^(ANTHROPIC_|CLAUDE_)/).test(name));
  return {
    path,
    directory: dir && [dir.dev, dir.ino, dir.birthtimeNs],
    config: metadata(codex ? "config.toml" : "settings.json"),
    login,
    confirmLogin: !login?.size || override || (!codex && process.platform === "darwin"),
  };
}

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
    async resolve(provider, account, expected) {
      if (!account) return;
      const values = await profiles(provider);
      if (Object.hasOwn(values, account)) {
        const path = values[account];
        const info = await lstat(path, { bigint: true }).catch(() => null);
        if (info?.isDirectory()) {
          const identity = { path, device: String(info.dev), inode: String(info.ino) };
          if (!expected || (expected.path === path && expected.device === identity.device &&
              expected.inode === identity.inode)) return identity;
        }
      }
      throw new Error("This account profile is unavailable. Choose another sign-in.");
    },
  };
}
