import { offlineEnv } from "./fixture.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const require = createRequire(import.meta.url);
const dir = await realpath(await mkdtemp(join(tmpdir(), "syl-restore-")));
const profile = join(dir, "profile");
const file = join(profile, "workspace.json");
const project = join(dir, "Workspace");
let app, page;
const errors = [];
const click = (selector) => page.locator(selector).click();
const draft = () => page.locator("textarea");
const read = async () => JSON.parse(await readFile(file, "utf8"));
const loaded = async () => {
  await draft().waitFor();
  assert.equal(await page.locator("#saving").textContent(), "");
};
async function launch(data = profile) {
  const env = await offlineEnv(dir);
  app = await electron.launch({
    executablePath: require("electron"),
    args: ["--user-data-dir=" + data, join(import.meta.dirname, "main.mjs")],
    env,
    timeout: 15000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(4500);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await draft().waitFor();
}
async function quit() {
  await app.close();
  app = undefined;
}

try {
  await mkdir(project);
  await launch();
  await loaded();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, project);
  await click("[data-action=projects]");
  await click("[data-view=open]");
  await click("#project-picker .confirm");
  await draft().fill("Refine the project picker");
  await click(".send");
  await page.locator(".response").waitFor();
  await draft().fill("Draft reply");
  await click("[data-action=close]");
  await click("#new");
  await draft().fill("Local message");
  await click(".send");
  await page.locator(".response").waitFor();
  await click("#new");
  await draft().fill("Unsent follow-up");
  await click("#new");
  await draft().fill("Resume here");
  await click("[data-action=models]");
  await click('[data-provider="Claude Code"]');
  await click('[data-model="sonnet"]');
  const sections = () => page.locator("[data-action=fold-section]");
  assert.equal(await sections().count(), 3);
  for (const section of await sections().all()) await section.click();
  await page.reload();
  await loaded();
  assert.equal(await draft().inputValue(), "Resume here");
  const restoredPicker = async () => {
    assert.equal(await page.locator("[data-action=models]").innerText(), "Claude Code · Sonnet");
    assert.equal(await page.locator('[data-action=fold-section][aria-expanded="false"]').count(), 3);
    await click("[data-action=models]");
    await page.locator('[data-model="sonnet"][aria-pressed=true]').waitFor();
    await page.keyboard.press("Escape");
  };
  await restoredPicker();
  await draft().fill("Just before quit");
  await quit();
  const saved = await read();
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(saved.rows.length, 4);
  assert.equal(saved.rows.find((row) => row.chat.id === saved.selected).draft, "Just before quit");
  assert.equal(saved.grants.length, 1);

  await launch();
  await loaded();
  assert.equal(await draft().inputValue(), "Just before quit");
  await restoredPicker();
  for (const section of await sections().all()) await section.click();
  assert.equal(await page.locator(".row").count(), 3);
  await page.getByText("Unsent follow-up", { exact: true }).click();
  assert.equal(await draft().inputValue(), "Unsent follow-up");
  await page.getByText("Local message", { exact: true }).click();
  assert.equal(await page.locator(".sent").innerText(), "Local message");
  const checkProjectScope = async () => {
    for (const action of ["list", "create"]) {
      await assert.rejects(
        page.evaluate(
          ({ action, project }) => window.sylFolders[action](project, project, ["Do not create"]),
          { action, project },
        ),
        /Choose a folder on this computer first/,
      );
    }
  };
  await checkProjectScope();
  await click("[data-action=closed]");
  await click(".row [data-action=open]");
  assert.equal(await page.locator(".sent").innerText(), "Refine the project picker");
  assert.equal(await draft().inputValue(), "Draft reply");
  assert.doesNotMatch(await page.locator(".byline").innerText(), /undefined/);
  assert.equal(await page.locator(".project-link").getAttribute("title"), project);
  await click("[data-action=closed]");
  await click("[data-action=reopen]");
  await click("[data-action=closed]");
  assert.equal(await page.locator(".row").count(), 4);
  const name = "New chat in " + project + " on ";
  const plus = () => page.getByRole("button", { name, exact: false });
  await plus().click();
  await page.locator("[data-action=projects]").waitFor();
  assert.equal(await page.locator("[data-action=projects]").getAttribute("title"), project);
  await checkProjectScope();
  await draft().fill("A different draft");
  await page.reload();
  await loaded();
  assert.equal(await draft().inputValue(), "A different draft");
  assert.equal((await read()).rows.length, 5);
  assert.equal(
    (await read()).rows.some((row) => row.settled),
    false,
  );
  if (process.env.SYL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.SYL_SCREENSHOTS, "restart.png"), scale: "css" });
  console.log(
    "Reload and full quit restored the project, local chat, closed chat with draft reply, two unsent messages, selected Sonnet model and three collapsed sections. Reopen and a new draft survived reload.",
  );
  await quit();
  await rename(project, project + "-old");
  await mkdir(project);
  await launch();
  await plus().click();
  await page
    .locator("#compose .notice")
    .getByText(/folder has changed/)
    .waitFor();
  assert.equal(await draft().inputValue(), "A different draft");
  await quit();
  const broken = "{invalid workspace";
  await writeFile(file, broken);
  await launch();
  await page
    .locator("#saving")
    .getByText(/paused/)
    .waitFor();
  await draft().fill("Do not overwrite");
  await click(".send");
  await page
    .locator("#compose .notice")
    .getByText(/restore saving/i)
    .waitFor();
  assert.doesNotMatch(
    await page.locator("main").innerText(),
    /Stored on this computer|are saved on this computer/,
  );
  assert.match(await page.locator("#saving").innerText(), /paused/);
  await click("#new");
  await click("[data-action=projects]");
  assert.doesNotMatch(await page.locator("#project-picker").innerText(), /until you reload or quit/);
  await quit();
  assert.equal(await readFile(file, "utf8"), broken);
  await launch(join(dir, "separate"));
  await loaded();
  assert.equal(await page.locator(".row").count(), 0);
  assert.equal(await draft().inputValue(), "");
  assert.deepEqual(errors, []);
  console.log(
    "A replaced directory was refused. The damaged file stayed intact with a visible warning. A second profile opened empty. No renderer errors.",
  );
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
