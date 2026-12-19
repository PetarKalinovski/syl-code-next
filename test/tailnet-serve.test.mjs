import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { serveTailnet } from "../desktop/tailnet-serve.mjs";
import { isNextOrigin, parseNextLink } from "../src/next-link.mjs";

const host = "work-laptop.test-tail.ts.net:8899";
const origin = "https://" + host;
const token = "aA0-_" + "z".repeat(38);
const link = origin + "/#join=" + token;
const target = "http://127.0.0.1:49152";
const banner = "Available within your tailnet:\n\n" + origin + "/\n|-- proxy " + target +
  "\n\nPress Ctrl+C to exit.\n";
const mapping = {
  TCP: { 8899: { HTTPS: true } },
  Web: { [host]: { Handlers: { "/": { Proxy: target } } } },
};
const active = { Foreground: { session: mapping } };

test("Next links accept only the literal private HTTPS origin and one join fragment", () => {
  assert.equal(isNextOrigin(origin), true);
  assert.equal(isNextOrigin("https://a." + "x".repeat(63) + ".ts.net:8899"), true);
  assert.deepEqual(parseNextLink(link), { origin, token });
  for (const bad of [
    "", origin + "/", link, origin + "\n", " " + origin, origin.toUpperCase(),
    "http://" + host, "https://foo@" + host, "https://@" + host,
    origin.replace("8899", "08899"), origin.replace("8899", "8898"),
    origin.replace("work", "foo.work"), origin.replace("work", "-work"),
    origin.replace("laptop", "laptop-"), origin.replace("work", "%77ork"),
    origin.replace("work", "w\no\trk"), origin.replace("work", "w_ork"),
    origin.replace("work-laptop", "x".repeat(64)), "https://tail.ts.net:8899",
    "https://127.0.0.1:8899", origin + ".example.com", origin + "?a", origin + "/..",
  ]) {
    assert.equal(isNextOrigin(bad), false);
    assert.equal(parseNextLink(bad + "/#join=" + token), null);
  }
  for (const bad of [
    null, 42, [link], new URL(link), link + "\n", link + "=", link + "x", link.slice(0, -1),
    link + "&join=" + token, link.replace("/#", "#"), link.replace("#", "?"),
    link.replace("_", "/"), link.replace("-", "+"), link.replace("-", "%2D"),
  ]) assert.equal(parseNextLink(bad), null);
});

// Exercise Node's real child-process and signal handling without running Tailscale.
function fixture(t, { before = {}, after = active, report = banner, hang, abortAt, timeout } = {}) {
  const controller = new AbortController();
  const calls = [], children = [], closed = [];
  const checking = Promise.withResolvers();
  let exits = 0;
  function launch(command, args, options) {
    const step = calls.length + 1;
    calls.push({ command, args, options });
    const output = [JSON.stringify(before), report, JSON.stringify(after)][step - 1];
    const source = step === hang ? "" : "process.stdout.write(" + JSON.stringify(output) + ");";
    const keepAlive = step === 2 || step === hang ? "setInterval(() => {}, 60000);" : "";
    const child = spawn(process.execPath, ["-e", source + keepAlive], options);
    children.push(child);
    if (step === 3) checking.resolve();
    closed.push(new Promise((resolve) => child.once("close", resolve)));
    if (abortAt === step) child.once("spawn", () => controller.abort());
    return child;
  }
  t.after(async () => {
    controller.abort();
    for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await Promise.all(closed);
  });
  return {
    calls, children, closed, checking: checking.promise,
    abort: () => controller.abort(),
    get exits() { return exits; },
    start: (port = 49152) => serveTailnet(port, {
      signal: controller.signal, onExit: () => exits++,
    }, { launch, timeout }),
  };
}

test("Serve uses one temporary HTTPS route, leaves other ports alone and stops on abort", async (t) => {
  const other = { TCP: { 443: { HTTPS: true } } };
  const f = fixture(t, { before: other, after: { ...other, ...active } });
  assert.equal(await f.start(), origin);
  assert.deepEqual(f.calls.map(({ args }) => args), [
    ["serve", "status", "--json"],
    ["serve", "--https=8899", target],
    ["serve", "status", "--json"],
  ]);
  for (const { command, options } of f.calls) {
    assert.match(command, /^\/.*\/tailscale$/i);
    assert.equal(options.env.TAILSCALE_BE_CLI, "1");
    assert.ok(!options.shell && !options.detached);
  }
  assert.equal(f.children[1].killed, false);
  f.abort();
  await f.closed[1];
  assert.equal(f.children[1].signalCode, "SIGKILL");
  assert.equal(f.exits, 0);
  assert.equal(f.calls.length, 3);
});

test("an unexpected exit after startup is reported once", async (t) => {
  const f = fixture(t);
  assert.equal(await f.start(), origin);
  f.children[1].kill("SIGTERM");
  await f.closed[1];
  f.abort();
  assert.equal(f.exits, 1);
});

test("a busy port or unknown Serve status prevents startup", async (t) => {
  for (const before of [
    mapping, active, { Web: mapping.Web }, { AllowFunnel: { [host]: true } },
    { Foreground: { other: { AllowFunnel: { [host]: true } } } },
    { Services: { "svc:test": mapping } },
    null, [], { Foreground: [] }, { TCP: "unsupported" }, { Other: {} },
  ]) {
    const f = fixture(t, { before });
    await assert.rejects(f.start(), /tailscale serve status/);
    assert.equal(f.calls.length, 1);
    assert.equal(f.exits, 0);
  }
});

test("Funnel, wrong targets and conflicting or missing foreground sessions never return a link", async (t) => {
  for (const config of [
    { report: banner.replace("within your tailnet", "on the internet") },
    { report: banner.replace(target, target + "0") },
    { report: banner.replace(host, "evil.example:8899") },
    { report: banner.replace("Press Ctrl+C to exit.", "Serve started in the background.") },
    { after: { ...active, AllowFunnel: { [host]: true } } },
    { after: { Foreground: { first: mapping, second: mapping } } },
    { after: {} },
  ]) {
    const f = fixture(t, config);
    await assert.rejects(f.start(), /tailscale serve status/);
    await f.closed[1];
    assert.equal(f.children[1].signalCode, "SIGKILL");
    assert.equal(f.exits, 0);
  }
});

test("abort works before startup and during either check or the foreground launch", async (t) => {
  for (const abortAt of [0, 1, 2, 3]) {
    const f = fixture(t, { abortAt });
    if (abortAt === 0) f.abort();
    await assert.rejects(f.start(), { name: "AbortError" });
    await Promise.all(f.closed);
    assert.equal(f.calls.length, abortAt);
    assert.equal(f.exits, 0);
  }
});

test("losing the foreground child during verification cancels startup without a ready event", async (t) => {
  const f = fixture(t, { hang: 3 });
  const started = f.start();
  await f.checking;
  assert.equal(f.calls.length, 3);
  f.children[1].kill("SIGTERM");
  await assert.rejects(started, /Tailscale/);
  await f.closed[2];
  assert.equal(f.children[2].signalCode, "SIGKILL");
  assert.equal(f.exits, 0);
});

test("a stalled CLI has a deadline and command failures never leak raw output", async (t) => {
  const f = fixture(t, { hang: 1, timeout: 100 });
  await assert.rejects(f.start(), /Tailscale Serve timed out/);
  await f.closed[0];
  assert.equal(f.children[0].signalCode, "SIGKILL");
  assert.equal(f.exits, 0);

  const signal = new AbortController().signal;
  await assert.rejects(serveTailnet(49152, { signal }, {
    launch() { throw new Error("private-machine-name"); },
  }), (error) => error.message.includes("Tailscale") && !error.message.includes("private-machine-name"));
  const invalid = fixture(t);
  for (const port of [0, "443", 1234.5, 65536]) await assert.rejects(invalid.start(port), /port/);
  assert.equal(invalid.calls.length, 0);
});
