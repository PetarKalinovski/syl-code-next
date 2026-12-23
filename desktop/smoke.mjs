import { offlineEnv } from "./fixture.mjs";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchApp } from "./hidden-app.mjs";
import { openProjects } from "./headless.mjs";

const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-desktop-")));
const root = join(dir, "Projects");
const outside = join(dir, "Elsewhere");
const existing = join(root, "A & B");
const shots = process.env.SYL_SCREENSHOTS;
let app;
try {
  await mkdir(root);
  await mkdir(existing);
  await mkdir(outside);
  await symlink(outside, join(root, "shortcut"));
  await writeFile(join(root, "notes"), "unchanged");
  if (shots) await mkdir(shots, { recursive: true });
  const env = await offlineEnv(dir);
  app = await launchApp(join(dir, "profile"), env);
  const page = await app.firstWindow();
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const nativeChoice = (path) =>
    app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({
        canceled: !selected,
        filePaths: selected ? [selected] : [],
      });
    }, path);
  const click = (selector) => page.locator(selector).click();
  const picker = page.locator("#project-picker");
  const field = picker.locator("input[name=folder]");
  const alert = picker.locator("[role=alert]");
  const project = page.locator("[data-action=projects]");
  const draft = page.locator("textarea");
  const openPicker = () => project.click();
  const enter = async (name) => {
    await field.fill(name);
    await click("[data-enter-folder]");
    await page.waitForFunction(() => document.querySelector("[name=folder]")?.value === "");
  };
  const save = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), scale: "css" });
  };
  const done = () => picker.waitFor({ state: "detached" });
  const ready = () => page.waitForSelector("#project-picker:not([aria-busy])");
  await draft.waitFor();
  assert.equal(
    await page.locator("header .host").innerText(),
    process.platform === "darwin" ? "This Mac" : "This computer",
  );
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  assert.equal(await page.locator(".row").count(), 0);
  await save("start");
  await draft.fill("Keep this draft");
  await nativeChoice(null);
  await openPicker();
  assert.equal(await picker.locator("[data-host]").count(), 0);
  assert.ok(await picker.locator("[data-view=clone]").isVisible());
  await click("[data-view=create]");
  await ready();
  assert.ok(await picker.locator("[data-view=create]").isVisible());
  await click("[data-view=open]");
  await ready();
  assert.ok(await picker.locator("[data-view=open]").isVisible(), "Cancelling the folder window leaves the picker open");
  // The folder window already asked which folder, so it opens without another step.
  await nativeChoice(existing);
  await click("[data-view=open]");
  await done();
  assert.equal(await project.getAttribute("title"), existing);
  await nativeChoice(root);
  await openPicker();
  await click("[data-view=create]");
  await page.locator('[data-folder="A & B"]').waitFor();
  assert.deepEqual(await picker.locator("[data-folder]").allInnerTexts(), ["A & B"]);
  await enter("Discard");
  await page.keyboard.press("Escape");
  await done();
  assert.equal(await project.getAttribute("title"), existing);
  assert.equal(await draft.inputValue(), "Keep this draft");
  assert.deepEqual((await readdir(root)).sort(), ["A & B", "notes", "shortcut"]);
  console.log(
    "Desktop opened a real directory, ignored files and symlinks, and cancelled a new path without touching disk or the draft.",
  );
  await openPicker();
  await click("[data-view=create]");
  await field.fill("notes");
  await click("#project-picker .confirm");
  await alert.getByText(/already exists/).waitFor();
  assert.equal(await readFile(join(root, "notes"), "utf8"), "unchanged");
  await enter("Unused");
  await click('[aria-label="Up one folder"]');
  await ready();
  await enter("Studio");
  await enter("Web");
  await field.fill("Client");
  await save("nested");
  assert.ok(!(await readdir(root)).includes("Studio"));
  await field.press("Enter");
  await done();
  const created = join(root, "Studio", "Web", "Client");
  assert.ok((await stat(created)).isDirectory());
  assert.ok(!(await readdir(root)).includes("Unused"));
  assert.equal(await project.getAttribute("title"), created);
  assert.equal(await draft.inputValue(), "Keep this draft");
  await save("selected");
  await click(".send");
  await page.locator(".response").waitFor();
  assert.equal(await page.locator(".project-link").getAttribute("title"), created);
  await click(".project-link");
  assert.deepEqual(
    await picker.locator("[data-project]").evaluateAll((rows) => rows.map((row) => row.dataset.project)),
    ["", created, existing],
  );
  await save("recent");
  await click('[data-project="' + existing + '"]');
  await done();
  assert.equal(await page.locator(".project-link").getAttribute("title"), existing);
  assert.equal(await page.locator("h1").innerText(), "Keep this draft");
  await click(".project-link");
  await click("[data-view=create]");
  await click('[data-folder="A & B"]');
  await ready();
  await enter("Blocked");
  await rename(existing, join(root, "Moved"));
  await symlink(outside, existing);
  await click("#project-picker .confirm");
  await alert.getByText(/symbolic link/i).waitFor();
  assert.deepEqual(await readdir(outside), []);
  await page.keyboard.press("Escape");
  await done();
  assert.equal(await page.locator(".project-link").getAttribute("title"), existing);
  const shortcut = page.getByRole("button", { name: "New chat in " + existing + " on ", exact: false });
  // The project's only chat is under Now, so the project is in the closed row.
  await openProjects(page);
  await shortcut.click();
  await page
    .locator(".notice")
    .getByText(/symbolic link/i)
    .waitFor();
  assert.equal(await page.locator("h1").innerText(), "Keep this draft");
  await click(".project-link");
  await nativeChoice(outside);
  await click("[data-view=open]");
  await done();
  assert.equal(await page.locator(".project-link").getAttribute("title"), outside);
  await click(".project-link");
  await click('[data-value="No project"]');
  await done();
  assert.equal(await page.locator(".project-link").innerText(), "No project");
  const cr = join(outside, "Line\rBreak");
  const lf = join(outside, "Line\nBreak");
  await mkdir(cr);
  await mkdir(lf);
  const spaces = join(outside, "   ");
  await mkdir(spaces);
  const findExactPath = async (attribute, path) => {
    const rows = picker.locator("[" + attribute + "]");
    const values = await rows.evaluateAll(
      (items, key) => items.map((row) => row.getAttribute(key)),
      attribute,
    );
    assert.ok(values.includes(path), "The picker must preserve the exact on-disk name");
    return rows.nth(values.indexOf(path));
  };
  for (const path of [cr, spaces]) {
    await click(".project-link");
    await nativeChoice(outside);
    await click("[data-view=create]");
    await ready();
    const label = (await (await findExactPath("data-path", path)).innerText()).trim();
    assert.ok(label, "An existing folder needs a visible name");
    await click('#project-picker [data-view=list]');
    await nativeChoice(path);
    await click("[data-view=open]");
    await done();
    assert.equal(await page.locator(".project-link").getAttribute("title"), path);
    assert.equal(await page.locator(".project-link").innerText(), label);
    await click(".project-link");
    await click('[data-value="No project"]');
    await done();
    await click(".project-link");
    await (await findExactPath("data-project", path)).click();
    await done();
    assert.equal(await page.locator(".project-link").getAttribute("title"), path);
  }
  assert.deepEqual((await readdir(outside)).sort(), ["   ", "Line\nBreak", "Line\rBreak"]);
  console.log("Desktop attached a spaces-only folder and reopened its exact path from recent projects.");
  assert.deepEqual(errors, []);
  console.log(
    "Desktop confirmed Studio/Web/Client on disk, attached only Client, preserved a colliding file and refused a replaced parent. No renderer errors.",
  );
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
