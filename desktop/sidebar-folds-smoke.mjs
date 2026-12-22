import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headlessDesktop } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

for (const width of [1170, 390]) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), "syl-folds-")));
  const fixture = remoteFixture();
  const parentKey = randomUUID();
  const key = "a".repeat(64);
  const source = [
    { title: "Garden mission", mission: { brief: "Plan the garden." }, taskKey: parentKey },
    { title: "Local garden chat" },
    { title: "Quiet mission", mission: { brief: "Nothing yet." } },
    { title: "Older garden chat", project: null, legacy: { key: "b".repeat(64), importedMessages: 1, project: key } },
  ];
  const project = join(profile, "Garden");
  const data = { selected: "chat-1", projects: [{ root: project, path: project }], legacyProjects: [{ key, name: "Garden" }],
    rows: source.map((item, i) => ({
      settled: false, draft: i === 0 ? "Keep my draft" : "",
      chat: { id: "chat-" + (i + 1), machineId: "local", project, history: [{ role: "user", text: "A note" }], ...item },
    })) };
  try {
    await headlessDesktop({ width, profile, setup(bridge) {
      attachRemotes({ ...bridge, ...fixture });
      bridge.ipcMain.handle("syl:tasks", (_, action) => {
        assert.equal(action, "list");
        return { revision: 1, warning: "", tasks: [{ id: randomUUID(), stage: "working",
          provider: "Codex", parentKey, instruction: "Check the garden" }] };
      });
    } }, async ({ page, snapshot, restart, capture }) => {
      const find = (selector) => page.locator(selector);
      const nav = async () => { if (!await find("aside").isVisible()) await find("main:visible [data-action=show]").click(); };
      const button = (id) => find('[data-action=fold-section][data-id="' + id + '"]');
      const mission = find(".now [data-action=fold-mission]");
      const folder = find("[data-action=fold]").filter({ hasText: "Garden" });
      const imported = find("[data-action=fold-import]");
      const computer = (machine) => find('[data-remote=fold][data-machine="' + machine.id + '"]');
      const connect = async (machine) => {
        await openComputers(page);
        await find('#shelf [data-remote=connect][data-machine="' + machine.id + '"]').click();
      };
      const remote = (machine) => find('[data-remote=open][data-machine="' + machine.id + '"][data-chat="chat-1"]');
      const open = async (el, value) => assert.equal(await el.getAttribute("aria-expanded"), String(value));
      await page.evaluate((data) => sessionStorage.setItem("syl:workspace", JSON.stringify(data)), data);
      await restart();
      await nav();
      await find(".child-row").waitFor();
      await mission.click();
      await open(mission, false);
      assert.equal(await find(".child-row").count(), 0);
      await folder.click();
      await imported.click();
      await connect(fixture.fedora);
      await remote(fixture.fedora).waitFor();
      await connect(fixture.mac);
      await remote(fixture.mac).waitFor();
      await computer(fixture.fedora).click();
      assert.equal(await remote(fixture.fedora).count(), 0);
      assert.ok(await remote(fixture.mac).isVisible());
      for (const id of ["missions", "projects"]) {
        const section = button(id);
        await open(section, true);
        await section.press("Enter");
        await open(section, false);
        assert.ok(await section.evaluate((el) => el === document.activeElement));
      }
      // What is happening now and connected computers stay in view.
      assert.equal(await find("nav .now .row").count(), 1);
      assert.equal(await find("nav .group [data-action]").count(), 0);
      assert.equal(await find("nav .tree .row").count(), await find("nav .computer .row").count());
      await capture("sidebar-compact");
      assert.equal((await snapshot()).selected, "chat-1");
      assert.equal((await snapshot()).rows[0].draft, "Keep my draft");
      const search = find("#search");
      await search.fill("garden");
      assert.equal(await find(".results [data-action=open]").count(), 4);
      assert.ok(await find(".results .child-row").isVisible());
      await search.fill("Map the shoreline");
      assert.ok(await remote(fixture.fedora).isVisible());
      await search.fill("");
      await open(computer(fixture.fedora), false);
      await open(computer(fixture.mac), true);
      await restart();
      await nav();
      for (const id of ["missions", "projects"]) {
        await open(button(id), false);
        await button(id).click();
      }
      for (const item of [mission, folder, imported]) await open(item, false);
      assert.equal(await find(".child-row").count(), 0);
      await mission.click();
      await find(".child-row").waitFor();
      await folder.click();
      await find("nav").getByText("Local garden chat").waitFor();
      await imported.click();
      await find("nav").getByText("Older garden chat").waitFor();
      await connect(fixture.fedora);
      await open(computer(fixture.fedora), false);
      await computer(fixture.fedora).click();
      await remote(fixture.fedora).waitFor();
      await capture("sidebar-expanded");
      assert.equal((await snapshot()).folded, undefined);
      assert.equal((await snapshot()).rows[0].sidebar, undefined);
      assert.equal(await find("#compose textarea").inputValue(), "Keep my draft");
      assert.deepEqual(fixture.commands, []);
      assert.ok(await find("nav").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      console.log(width, "Collapsed and restored sections, mission tasks, local and imported projects, and one of two live computers. Search bypassed folds and reload kept them.");
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
