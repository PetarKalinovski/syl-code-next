import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { readFile, lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { agentDefaults, validOptions } from "../src/agent-options.mjs";

// Environment credentials can differ at the next launch. Scope them to this
// process without inspecting or persisting the values.
const launch = randomUUID();

// Bind linked work to the effective CLI directory and login cache without
// reading credentials. A keychain or environment sign-in needs host consent.
export function linkedProfile(provider, account, env = process.env) {
  const codex = provider === "Codex";
  const agy = provider === "Antigravity";
  const key = codex ? "CODEX_HOME" : agy ? "GEMINI_HOME" : "CLAUDE_CONFIG_DIR";
  const home = env.HOME || homedir();
  const path = agy ? join(env[key] || join(home, ".gemini"), "antigravity-cli")
    : account?.path ?? (env[key] || join(home, codex ? ".codex" : ".claude"));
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
  const login = agy ? undefined : metadata(codex ? "auth.json" : ".credentials.json");
  const override = !account && Object.keys(env).some((name) => name !== key &&
    (codex ? /^(CODEX_API_KEY|OPENAI_|AZURE_OPENAI_|CHATGPT_)/ : agy ? /^(GEMINI_|GOOGLE_|ANTIGRAVITY_)/ :
      /^(ANTHROPIC_|CLAUDE_)/).test(name));
  return {
    path,
    directory: dir && [dir.dev, dir.ino, dir.birthtimeNs],
    config: metadata(codex ? "config.toml" : "settings.json"),
    login,
    environment: override ? launch : undefined,
    confirmLogin: !login?.size || override || (!codex && process.platform === "darwin"),
  };
}

// A label can be remapped and a CLI can replace the login in the same folder.
// Keep the paths and file metadata in the host process.
export function profileKey(provider, label, account, env) {
  let profile;
  try {
    profile = linkedProfile(provider, account, env);
  } catch {
    throw new Error("Check the CLI profile folder and sign-in.");
  }
  const metadata = JSON.stringify([provider, label, profile], (_, value) =>
    typeof value === "bigint" ? String(value) : value);
  return createHash("sha256").update(metadata).digest("hex");
}

// Who a CLI says is signed in, without the name itself. Saved chats hold it.
export const ownerKey = (provider, who) => createHash("sha256").update(JSON.stringify([provider, who])).digest("hex");

export function agentAccounts(directory) {
  const reports = new Map();

  async function profiles(provider) {
    if (provider === "Antigravity") return {};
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
          account !== account.trim() || !account || !validOptions({ ...agentDefaults, account }) ||
          typeof home !== "string" || !isAbsolute(home))) {
      throw new Error("Use account names and absolute profile folder paths in agent-accounts.json.");
    }
    // Names that look the same on screen would hide which account is meant.
    const labels = Object.keys(values).map((name) => name.toLowerCase().replace(/ +/g, " "));
    if (new Set(labels).size !== labels.length || labels.includes("current cli sign-in"))
      throw new Error("Give each CLI account a distinct name in agent-accounts.json.");
    return values;
  }

  return {
    report(profile) {
      return reports.get(profile);
    },
    recordUsage(profile, usage) {
      reports.delete(profile);
      if (!usage) return;
      reports.set(profile, { ...usage, time: Date.now() });
      if (reports.size > 64) reports.delete(reports.keys().next().value);
    },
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
          for (const [other, folder] of Object.entries(values)) {
            if (other === account) continue;
            const entry = await lstat(folder, { bigint: true }).catch(() => null);
            if (entry?.dev === info.dev && entry.ino === info.ino)
              throw new Error("Use a separate profile folder for each CLI account.");
          }
          const identity = { path, device: String(info.dev), inode: String(info.ino) };
          if (!expected || (expected.path === path && expected.device === identity.device &&
              expected.inode === identity.inode)) return identity;
        }
      }
      throw new Error("This account profile is unavailable. Choose another sign-in.");
    },
  };
}
