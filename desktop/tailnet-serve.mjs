import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { delimiter, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isNextOrigin } from "../src/next-link.mjs";

const unavailable = "Check that Tailscale is installed, connected and allows you to use Serve with HTTPS.";
const unsupported = "Can’t verify Tailscale Serve. Check your CLI version and run tailscale serve status.";
const busy = "Port 8899 is already in use. Check tailscale serve status before trying again.";

function executable() {
  const mac = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  if (process.platform === "darwin" && existsSync(mac)) return mac;
  const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  return directories.map((dir) => join(dir, "tailscale")).find(existsSync) ?? "/usr/bin/tailscale";
}

function entries(map) {
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error(unsupported);
  return Object.entries(map);
}

function checkPorts(config, expected, section = "root") {
  let found = false;
  for (const [name, map] of entries(config)) {
    if (name === "Tun" && section === "Services" && typeof map === "boolean") continue;
    if (section === "root" && (name === "Foreground" || name === "Services")) {
      for (const [, child] of entries(map)) {
        if (expected && name === "Foreground" && isDeepStrictEqual(child, expected)) {
          if (found) throw new Error(busy);
          found = true;
        } else {
          checkPorts(child, undefined, name);
        }
      }
      continue;
    }
    if (!["TCP", "Web", "AllowFunnel"].includes(name)) throw new Error(unsupported);
    for (const [key] of entries(map)) {
      const port = name === "TCP" ? key : /^.+:(\d+)$/.exec(key)?.[1];
      if (!port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
        throw new Error(unsupported);
      if (port === "8899") throw new Error(busy);
    }
  }
  if (expected && !found) throw new Error(unsupported);
}

async function checkStatus(start, expected) {
  const child = start(["status", "--json"]);
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    if (output.length > 1024 * 1024) child.kill("SIGKILL");
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(unavailable);
  let config;
  try {
    config = JSON.parse(output);
  } catch {
    throw new Error(unsupported);
  }
  checkPorts(config, expected);
}

function foreground(start, target, onClose) {
  const child = start(["--https=8899", target]);
  return new Promise((resolve, reject) => {
    function closed() {
      reject(new Error(unavailable));
      onClose();
    }
    child.on("error", closed);
    child.once("exit", closed);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (output === null) return;
      output += chunk;
      if (output.length > 4096) return reject(new Error(unsupported));
      const lines = output.split(/\r?\n/);
      const header = "Available within your tailnet:";
      if (lines.length > 1 && lines[0] !== header) return reject(new Error(unsupported));
      if (lines.length < 7) return;
      const origin = lines[2].slice(0, -1);
      const expected = [header, "", origin + "/", "|-- proxy " + target, "", "Press Ctrl+C to exit.", ""];
      if (!isNextOrigin(origin) || !isDeepStrictEqual(lines, expected)) return reject(new Error(unsupported));
      output = null;
      resolve(origin);
    });
  });
}

export async function serveTailnet(port, { signal, onExit }, { launch = spawn, timeout = 15_000 } = {}) {
  signal.throwIfAborted();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local port.");
  const target = "http://127.0.0.1:" + port;
  const command = executable();
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, stop.signal]);
  const timedOut = new Error("Tailscale Serve timed out. Check your connection and HTTPS settings.");
  const timer = setTimeout(() => stop.abort(timedOut), timeout);
  let ready = false;

  function start(args) {
    lifetime.throwIfAborted();
    const child = launch(command, ["serve", ...args], {
      env: { ...process.env, TAILSCALE_BE_CLI: "1" },
      stdio: ["ignore", "pipe", "ignore"],
      signal: lifetime,
      killSignal: "SIGKILL",
    });
    child.stdout.on("error", () => child.kill("SIGKILL"));
    return child;
  }

  try {
    await checkStatus(start);
    const origin = await foreground(start, target, () => {
      if (lifetime.aborted) return;
      stop.abort();
      if (ready) onExit();
    });
    // Another client could claim the port between our check and the CLI’s own read.
    await checkStatus(start, {
      TCP: { 8899: { HTTPS: true } },
      Web: { [new URL(origin).host]: { Handlers: { "/": { Proxy: target } } } },
    });
    lifetime.throwIfAborted();
    ready = true;
    return origin;
  } catch (error) {
    stop.abort();
    signal.throwIfAborted();
    if (stop.signal.reason === timedOut) throw timedOut;
    throw new Error([busy, unsupported].includes(error.message) ? error.message : unavailable);
  } finally {
    clearTimeout(timer);
  }
}
