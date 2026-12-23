import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createWorkspaceStore } from "../src/workspace.mjs";
import { projectAccess } from "./projects.mjs";
import { attachFolders } from "./folder-ipc.mjs";

// Projects that list no chat open from one row below the others.
export async function openProjects(page) {
  const row = page.locator("nav [data-action=more-projects]");
  if (await row.getAttribute("aria-expanded") !== "true") await row.click();
}

// Load the same renderer and preload in a windowless, offline browser. Only the
// Electron transport, synchronous workspace handoff and native chooser are simulated.
export async function headlessDesktop({
  profile, width, choose, setup, mediaOrigin, resources = join(import.meta.dirname, ".."), platform = process.platform,
}, exercise) {
  const browser = await chromium.launch({ headless: true });
  const contents = new EventEmitter();
  try {
    const page = await browser.newPage({
      viewport: { width, height: 820 },
      hasTouch: width <= 680,
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const origin = mediaOrigin ?? "https://syl.invalid";
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (mediaOrigin && url.origin === mediaOrigin && url.pathname.startsWith("/preview/"))
        return route.continue();
      if (mediaOrigin && url.origin === mediaOrigin && url.pathname === "/desktop/index.html") {
        const html = await readFile(join(resources, "desktop/index.html"), "utf8");
        return route.fulfill({ contentType: "text/html", body: html.replaceAll("syl-media:", "'self'") });
      }
      if (url.origin !== origin || !/\.(html|css|mjs|js)$/.test(url.pathname)) {
        errors.push(url.href);
        return route.abort();
      }
      await route.fulfill({ path: join(resources, url.pathname) });
    });

    const callbacks = new Map();
    const event = { sender: contents };
    const store = createWorkspaceStore(profile);
    let access = projectAccess();
    const bridge = {
      win: { webContents: contents },
      contents,
      ipcMain: { handle: (name, callback) => callbacks.set(name, callback) },
      trusted: (sender) => sender === event,
      dialog: { showOpenDialog: async () => {
        const path = await choose();
        return path ? { filePaths: [path] } : { canceled: true };
      } },
      access: () => access,
      load: store.load,
      previous: async (id) => (await snapshot()).rows.find(({ chat }) => chat.id === id)?.chat.agentSession,
      verifyGrant: (root, path) => access.verifyGrant(root, path),
    };
    attachFolders(bridge);
    bridge.ipcMain.handle("syl:updates", () => null);
    let destroyed = false;
    contents.isDestroyed = () => destroyed;
    contents.on("destroyed", () => { destroyed = true; });
    contents.send = (name, ...args) => {
      if (destroyed) return;
      page.evaluate(([name, args]) => window.deliver(name, args), [name, args]).catch((error) => {
        if (!destroyed) errors.push(error.message);
      });
    };
    bridge.ipcMain.handle("syl:tasks", (_, action) => action === "list"
      ? { revision: 0, tasks: [], warning: "" }
      : { error: "Tasks unavailable in this fixture." });
    setup?.(bridge);
    if (bridge.saved || bridge.saving) await page.exposeFunction("persist", (snapshot, switchKey) => {
      const data = { ...snapshot, version: 1, grants: access.remember(snapshot.projects) };
      const switched = bridge.saving?.(data, switchKey);
      store.save(data);
      switched?.();
      bridge.saved?.(data);
    });
    await page.exposeFunction("invoke", (name, ...args) => callbacks.get(name)(event, ...args));
    const preload = await readFile(join(resources, "desktop/preload.cjs"), "utf8");
    await page.addInitScript({ content: `(() => {
      const process = { platform: ${JSON.stringify(platform)} };
      const contextBridge = { exposeInMainWorld(name, value) { window[name] = value; } };
      const listeners = new Map();
      window.deliver = (name, args) => {
        for (const handler of listeners.get(name) ?? []) handler({}, ...args);
      };
      let saved;
      const ipcRenderer = {
        invoke: window.persist ? async (...args) => {
          await saved;
          return window.invoke(...args);
        } : window.invoke,
        on(name, handler) {
          if (!listeners.has(name)) listeners.set(name, new Set());
          listeners.get(name).add(handler);
        },
        removeListener(name, handler) { listeners.get(name)?.delete(handler); },
        sendSync(channel, action, value, switchKey) {
          if (channel !== "syl:workspace") throw Error(channel);
          if (action === "load") return { value: JSON.parse(sessionStorage.getItem(channel)) };
          sessionStorage.setItem(channel, JSON.stringify(value));
          if (window.persist) saved = window.persist(value, switchKey);
          return {};
        },
      };
      const require = () => ({ contextBridge, ipcRenderer });
      (() => {
        ${preload}
      })();
    })();` });
    const snapshot = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("syl:workspace")));
    const restart = async () => {
      const saved = await snapshot();
      store.save({ ...saved, version: 1, grants: access.remember(saved.projects) });
      const { grants, rows, selected, projects, legacyProjects, quiet, folded, choices, elsewhere, sidebarWidth } = store.load();
      access = projectAccess(grants);
      contents.emit("did-start-navigation", { isMainFrame: true });
      await page.evaluate((data) => sessionStorage.setItem("syl:workspace", JSON.stringify(data)),
        { rows, selected, projects, legacyProjects, quiet, folded, choices, elsewhere, sidebarWidth });
      await page.reload();
      await page.locator("#compose textarea").waitFor();
    };
    const capture = async (name) => {
      const output = process.env.SYL_SCREENSHOTS;
      if (!output) return;
      await mkdir(output, { recursive: true });
      await page.screenshot({ path: join(output, width + "-" + name + ".png"), animations: "disabled" });
    };
    await page.goto(origin + "/desktop/index.html");
    await page.locator("#compose textarea").waitFor();
    await exercise({ page, capture, restart, snapshot });
    assert.deepEqual(errors, []);
  } finally {
    contents.emit("destroyed");
    await browser.close();
  }
}

// The icons for files and the terminal are in the header. A narrow window has them in the menu
// beside the title, with everything else the open chat can do.
export async function fromHeader(page, name) {
  const icon = page.locator(`main:visible header [data-action=${name}]`);
  if (await icon.isVisible()) return icon.click();
  await page.locator("main:visible header [data-action=more]").click();
  const label = { files: "Project files", terminal: /^(Terminal|Hide terminal)$/, delegate: "Delegate a task…",
    "branch-review": "Review branch and pull request", computer: "Open Pi screen" }[name];
  await page.locator("dialog[open]").getByRole("button", { name: label }).click();
}
