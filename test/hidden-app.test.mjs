import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { appArguments } from "../desktop/hidden-app.mjs";

const root = join(import.meta.dirname, "..");

// Programs that never open a window. A check that needs another one adds it here.
const programs = new Set(["process.execPath", ...["git", "/usr/bin/git", "/usr/bin/python3", "/usr/bin/tar", "/usr/bin/which",
  "codesign", "file", "iconutil", "pkgbuild", "pkgutil", "plutil", "tar"].map((name) => JSON.stringify(name))]);
// Tailscale's and GitHub's command lines, ffmpeg and stand-ins the tests write themselves.
// One test watches every start, and one hands its helper on within the file.
const known = {
  "test/agent-ipc.test.mjs": ["ChildProcess", "spawn"],
  "desktop/media-smoke.mjs": ['"ffmpeg"'], "desktop/tailnet-serve.mjs": ["command"],
  "packaging/release.mjs": ['"gh"'], "test/git-clone.test.mjs": ["path"], "test/installers.test.mjs": ["bin", "run"], "test/task-folder.test.mjs": ['"/bin/sh"'],
};

// Every program a file starts, as written, also through a function that passes it on.
// A starter used in any way that can't be read here is reported by its own name.
const starters = ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"];
function started(text) {
  const names = new Set();
  let code = text.replace(/import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g, (_, list) => {
    for (const item of list.split(",")) if (item.trim()) names.add(item.trim().split(/\s+as\s+/).at(-1));
    return "";
  }).replace(/require\(\s*["'](?:node:)?child_process["']\s*\)\s*\.\s*(?=\w+\()/g, () => {
    for (const name of starters) names.add(name);
    return "\n";
  });
  // Any other way to reach it can't be followed.
  const found = code.includes("child_process") ? ["child_process"] : [];
  // What passes its first argument on to a starter is one too.
  for (const name of names)
    for (const passes of [`(?<alias>\\w+)\\s*=\\s*(?:promisify\\(\\s*)?${name}\\b(?!\\s*[(.?])`, `(?<alias>\\w+)\\s*=\\s*\\((?<first>\\w+)[^)]*\\)\\s*=>\\s*${name}\\(\\s*\\k<first>\\b`,
      `function\\s+(?<alias>\\w+)\\((?<first>\\w+)[^{]*\\{[^}]*?\\b${name}\\(\\s*\\k<first>\\b`])
      code = code.replace(new RegExp(`(?<shared>export\\s[\\w\\s]*)?${passes}`, "g"), (...match) => {
        const { shared, alias } = match.at(-1);
        names.add(alias);
        // Another file can use one that is exported.
        if (shared) found.push(alias);
        // Whatever else it starts before that is still read.
        return match[0].slice(0, match[0].lastIndexOf(name)).replace(new RegExp(`\\b${alias}\\b`), "");
      });
  const call = /\w+\(\s*((?:"[^"]*"|'[^']*'|`[^`]*`|\([^()]*\)|[^,()"'`])+)/y;
  for (const { 0: word, index } of code.matchAll(/\/\*[^]*?\*\/|(?<!:)\/\/.*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|(?<![\w$.])\w+(?!\s*:)/g)) {
    if (!names.has(word)) continue;
    call.lastIndex = index;
    found.push(call.exec(code)?.[1].trim() ?? word);
  }
  return found;
}

test("checks never open a window on the computer that runs them", async () => {
  // Any way to start the app names Electron or its launcher, or starts a program that isn't
  // known here, and any visible browser has to ask for one.
  const folders = ["desktop", "phone", "prototype", "packaging", "scripts", "test"];
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const launchers = (list) => Object.keys(list).filter((name) => !new RegExp(`^node (?:--test|(?:${folders.join("|")})/[\\w/-]+\\.mjs)(?: [\\w-]+)*$`).test(list[name]));
  assert.deepEqual(launchers(scripts), ["desktop"], "A script only runs Node on a file read below, and only one starts the app.");
  assert.deepEqual(launchers({ a: "pnpm desktop", b: "node a.mjs && open b", c: "syl-code-next", d: "node desktop/smoke.mjs --all", e: "node --test",
    f: "node smoke.mjs", g: "node ./smoke.mjs", h: "node src/smoke.mjs", i: "node desktop/../smoke.mjs", j: "node --test smoke.mjs", k: "node -e 1" }), ["a", "b", "c", "f", "g", "h", "i", "j", "k"]);
  const signs = [/(?<!@|versions\.|devDependencies\.)\belectron\b/, /_electron(?![A-Za-z0-9])/, /Electron\.app|Syl Code Next\.(?:command|app)/,
    /\bheadless["']?\s*(?:[,}=]|:(?!\s*true\b))/, /devtools["']?:\s*true/, /\bexecutablePath\b/, /\bsubprocess\b|\bos\.(?:system|popen|exec|spawn|posix_spawn)|\bfrom (?:os|pty) import\b|\bimport (?:pty|webbrowser)$/m];
  // A shell script starts whatever it names, so only the app's own launcher is one.
  const opens = (text, file = "a.mjs") => !/\.(?:[cm]?[jt]s|py)$/.test(file) || signs.some((sign) => sign.test(text)) ||
    started(text).some((program) => !programs.has(program) && !known[file]?.includes(program));
  const load = 'import { exec, execFile, execSync, spawn } from "node:child_process";\n';
  for (const text of ['import electron from "electron";\nspawn(electron, ["desktop/main.mjs"]);', 'import { _electron } from "playwright";',
    'import playwright from "playwright";\nplaywright._electron.launch({ args: ["desktop/main.mjs"] });', 'playwright["_electron"].launch({});',
    'playwright?._electron', 'createRequire(url)("electron")', "chromium.launch({ headless })", "const headless = false;", "chromium.launch({ devtools: true })",
    "chromium.launch({ headless: false })", "chromium.launch({ headless: !shown })", 'chromium.launch({ executablePath: "syl-code-next" })', 'import subprocess\nsubprocess.run(["open", "a"])', 'os.system("open a")', 'from os import system\nsystem("open a")', 'import webbrowser\nwebbrowser.open("a")',
    ...['spawn("npx", ["electron", "."]);', 'execSync("npx electron .");', 'execFile("node_modules/.bin/electron");', 'spawn(join(dist, "Electron.app/Contents/MacOS/Electron"));',
      'spawn("pnpm", ["desktop"]);', 'spawn("pnpm", [\n  "desktop",\n]);', 'spawn(\n  "pnpm",\n  ["desktop"],\n);', 'execSync("pnpm desktop");', 'execSync("pnpm smoke:desktop")', 'spawn("npm", ["run", "desktop"]);',
      'spawn("syl-code-next");', 'spawn(join(home, ".local/bin/syl-code-next"));', "spawn(launcher, []);", 'execFile("desktop/Syl Code Next.command");',
      'execSync("open -a \'Syl Code Next.app\'")', 'spawn("open", ["dist/syl.html"]);', 'spawn("/usr/bin/open", []);', 'spawn("/bin/sh", ["-c", "syl-code-next"]);', 'execSync("git status; syl-code-next")',
      "const run = promisify(execFile);\nawait run(\n  'syl-code-next');", 'const run = (program, args) => spawn(program, args);\nrun("syl-code-next", []);',
      'function run(file, args = []) {\n  return spawn(file, args);\n}\nrun("syl-code-next");', 'const start = spawn;\nstart("syl-code-next");'].map((text) => load + text),
    'import { spawn as start } from "node:child_process";\nstart("syl-code-next");', 'import * as child from "node:child_process";', 'const { spawn } = await import("node:child_process");',
    ...['await once(spawn("syl-code-next"), "exit");', 'await once(spawn("pnpm", ["desktop"]), "exit");', 'await Promise.all([once(spawn("git"), "exit"), once(spawn("syl-code-next"), "exit")]);',
      'await once(\n  spawn("syl-code-next"),\n  "exit");', 'log(await text(spawn("syl-code-next").stdout));', 'spawn("git", [String(execSync("syl-code-next"))]);', 'const run = promisify(execFile);\nawait Promise.all([run("syl-code-next")]);',
      'spawn ("syl-code-next");', 'spawn?.("syl-code-next");', 'spawn.call(null, "syl-code-next");', 'const start = spawn.bind(null, "syl-code-next");\nstart();', 'const tools = { spawn };\ntools.spawn("syl-code-next");',
      '["syl-code-next"].forEach(spawn);', '[spawn][0]("syl-code-next");', "export { spawn };", "export const run = (program, args) => spawn(program, args);", "export function run(file) {\n  return spawn(file);\n}",
      'function run(name) { spawn("syl-code-next"); return spawn(name); }\nrun("git");', 'function run(name) {\n  spawn(name);\n  return spawn("syl-code-next");\n}\nrun("git");',
      'const run = (name, child = spawn("syl-code-next")) => spawn(name);\nrun("git");'].map((text) => load + text),
    'import { ChildProcess } from "node:child_process";\nnew ChildProcess().spawn({ file: "syl-code-next" });',
    'require("node:child_process").spawn("syl-code-next");', 'process.getBuiltinModule("child_process").spawn("syl-code-next");'])
    assert.ok(opens(text), text);
  for (const text of ["syl-code-next\n", "pnpm desktop\n", "#!/bin/sh\nexec ./start\n"])
    for (const file of ["desktop/check.sh", "desktop/check.command", "desktop/check.zsh", "desktop/check"]) assert.ok(opens(text, file), file);
  for (const text of ["chromium.launch({ headless: true })", "chromium.launch()", "if (process.versions.electron) return;", 'tasks.spawn("Check the project")', "/a/.exec(text)",
    ...['execFile("git", ["status"])', 'spawn(process.execPath, ["desktop/build.mjs"])', 'const run = promisify(execFile);\nrun("git", []);',
      'const run = (program, args) => spawn(program, args);\nrun("git", []);', 'await once(spawn("git"), "exit"); // spawn a copy', 'const text = "spawn(it)";'].map((text) => load + text), 'require("node:child_process").spawn(process.execPath, []);'])
    assert.ok(!opens(text), text);

  const found = [];
  const list = async (folder) => (await readdir(join(root, folder), { recursive: true })).map((name) => folder + "/" + name);
  // Node's test runner also takes tests from src, and any script can stand in the root.
  const others = [...(await list("src")).filter((file) => /\/test[-./]|[-._]test\./.test(file)), ...(await readdir(root)).filter((file) => /\.(?:[cm]?[jt]s|sh|py|command)$/.test(file))];
  for (const file of [...(await Promise.all(folders.map(list))).flat(), ...others]) {
    if (file === "test/hidden-app.test.mjs" || /\.(?:css|html|json|md|png|svg)$|\/(?:\.DS_Store|__pycache__(?:\/.*)?)$/.test(file)) continue;
    if ((await stat(join(root, file))).isFile() && opens(await readFile(join(root, file), "utf8"), file)) found.push(file);
  }
  // The app itself, the launcher for checks, and the installer build, which never starts the app.
  assert.deepEqual(found.sort(), ["desktop/Syl Code Next.command", "desktop/fedora.mjs", "desktop/hidden-app.cjs", "desktop/hidden-app.mjs", "desktop/main.mjs",
    "desktop/preload.cjs", "packaging/build.mjs", "packaging/stage.mjs"], "Start the app with launchApp from desktop/hidden-app.mjs, and add other programs above.");
});

test("the launcher for checks hides the app before it starts", async () => {
  const hidden = (args) => {
    const at = args.indexOf("-r");
    return at === 0 && args[1] === join(root, "desktop/hidden-app.cjs") && args.at(-1) === join(root, "desktop/main.mjs");
  };
  const args = appArguments("/tmp/profile");
  assert.ok(hidden(args));
  assert.ok(!hidden(args.slice(2)));

  // Stands in for Electron, so a window that does open can be tried without one.
  const code = await readFile(join(root, "desktop/hidden-app.cjs"), "utf8");
  const start = () => {
    const calls = [], windows = [], events = [];
    class BrowserWindow {
      static getAllWindows() { return windows; }
      constructor() { windows.push(this); }
      show() { this.visible = true; }
      showInactive() { this.visible = true; }
      focus() { this.focused = true; }
      isVisible() { return Boolean(this.visible); }
      isFocused() { return Boolean(this.focused); }
      emit(name) { events.push(name); }
    }
    const scope = {};
    const fake = { app: { setActivationPolicy: (policy) => calls.push(policy) }, BrowserWindow, dialog: {}, shell: {} };
    new Function("require", "globalThis", "setInterval", "process", code)(() => fake, scope, () => ({ unref() {} }), { platform: "darwin" });
    return { calls, events, scope, win: new BrowserWindow(), ...fake };
  };
  const app = start();
  assert.deepEqual(app.calls, ["prohibited"]);
  app.win.show();
  app.win.focus();
  assert.equal(app.win.isVisible(), true, "The app believes its window is shown.");
  assert.deepEqual(app.events, ["show"]);
  assert.equal(app.scope.lookForWindows(), 0, "The system never showed it.");
  assert.throws(() => app.shell.openExternal("https://example.org"), /did not replace openExternal/);
  for (const state of ["visible", "focused"]) {
    const { scope, win } = start();
    win[state] = true;
    assert.equal(scope.lookForWindows(), 1, "A window that is really " + state + " must be reported.");
    win[state] = false;
    assert.equal(scope.lookForWindows(), 1, "And stay reported.");
  }
});
