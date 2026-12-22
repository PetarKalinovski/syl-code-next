import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts } from "./agent-accounts.mjs";
import { attachAgents } from "./agent-ipc.mjs";
import { headlessDesktop } from "./headless.mjs";
import { openComputers, remoteFixture } from "./remote-fixture.mjs";
import { attachRemotes } from "./remote-ipc.mjs";

// Holds each reply until the test removes the file named after its first word.
const agent = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const word = fs.readFileSync(0, "utf8").match(/Water the roses|Fail on purpose|Prune the hedge/g)?.at(-1).split(" ")[0];
const emit = (value) => console.log(JSON.stringify(value));
emit({ type: "thread.started", thread_id: "1657dc53-2040-489a-9d79-e66dcd6bc002" });
const timer = setInterval(() => {
  if (fs.existsSync(path.join(process.env.HOME, "hold-" + word))) return;
  clearInterval(timer);
  if (word === "Fail") { emit({ type: "turn.failed", error: { message: "The test agent failed." } }); process.exit(1); }
  emit({ type: "item.completed", item: { id: "a", type: "agent_message", text: "Done with " + word } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
}, 20);
`;

for (const width of [1170, 390]) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "syl-home-")));
  const bin = join(home, "bin"), profile = join(home, "profile"), garden = join(home, "Garden");
  for (const path of [bin, profile, garden, join(home, ".codex")]) await mkdir(path);
  await symlink(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  await writeFile(join(home, ".codex/auth.json"), "{}");
  await writeFile(join(bin, "codex"), agent);
  await chmod(join(bin, "codex"), 0o755);
  const remote = remoteFixture();
  const env = process.env;
  process.env = { ...env, HOME: home, PATH: bin };
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[key];
  try {
    await headlessDesktop({ profile, width, choose: () => garden, setup(bridge) {
      attachRemotes({ ...bridge, ...remote });
      attachAgents({ ...bridge, accounts: agentAccounts(profile) });
    } }, async ({ page, capture, restart }) => {
      const compact = width < 680;
      const find = (selector) => page.locator(selector);
      const click = (selector) => find(selector).click();
      const nav = async () => { if (!await find("aside").isVisible()) await click("main:visible [data-action=show]"); };
      const hide = async () => { if (compact && await find("aside").isVisible()) await click("aside [data-action=hide]"); };
      const fresh = async () => { await hide(); await click(compact ? "main:visible header [data-action=new]" : "#new"); };
      const hold = (word) => writeFile(join(home, "hold-" + word), "");
      const release = (word) => rm(join(home, "hold-" + word));
      const send = async (text) => {
        await find("#compose textarea").fill(text);
        await click(".send");
        await find(".byline.working").waitFor();
      };
      const top = (name) => find("nav .now .row").filter({ hasText: name });
      const below = (name) => find("nav .tree .row").filter({ hasText: name });
      const is = (name, state) => find(`nav .now .row[data-top=${state}]`).filter({ hasText: name }).waitFor({ state: "attached" });
      const open = async (row) => { await nav(); await row.locator("[data-action=open], [data-remote=open]").click(); };
      const homeRows = () => find(".home-chats button").allInnerTexts().then((rows) => rows.map((text) => text.split(/\s*\n\s*/)));
      const fits = async (name) => {
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#app, aside, nav, #shelf, .search-line, main, #feed, .home-chats")]
          .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.id || e.localName)), []);
        await capture("home-" + name);
      };

      // A first start shows no empty lists, and the view never covers the header.
      await find(".backdrop canvas").waitFor();
      assert.deepEqual(await homeRows(), []);
      const host = await find("header .host").boundingBox();
      assert.ok(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y).closest("header")),
        { x: host.x + host.width / 2, y: host.y + host.height / 2 }));
      assert.ok(await find(".backdrop canvas").evaluate((canvas) => {
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, 200);
        return new Set(data).size > 20;
      }), "Nothing was painted");
      await nav();
      assert.equal(await find("nav .row, nav .now, nav .missions").count(), 0);
      assert.equal(await find("nav").getByText("No project").count(), 0);
      await fits("first");

      // Two chats work. A new chat lists them, and so does the top of the sidebar.
      await hold("Water");
      await hold("Fail");
      await hide();
      await click("#feed [data-action=projects]");
      await click("[data-view=open]");
      await click("#project-picker .confirm");
      await send("Water the roses");
      await fresh();
      await send("Fail on purpose");
      await fresh();
      await nav();
      await is("Water the roses", "working");
      await is("Fail on purpose", "working");
      assert.match(await top("Water the roses").innerText(), /Working[\s·]*Garden/);
      assert.equal(await below("Water the roses").count(), 0, "A chat is listed once");
      await hide();
      assert.deepEqual((await homeRows()).map(([title]) => title).sort(), ["Fail on purpose", "Water the roses"]);
      // Folding the project keeps its work in view.
      await nav();
      const folder = find("[data-action=fold]").filter({ hasText: "Garden" });
      await folder.click();
      assert.ok(await top("Water the roses").isVisible());
      await folder.click();

      // One finishes and one fails out of sight. Both ask for a look.
      await release("Water");
      await release("Fail");
      await is("Water the roses", "attention");
      await is("Fail on purpose", "attention");
      await hide();
      assert.deepEqual((await homeRows()).sort(), [["Fail on purpose", "Failed · Draft"], ["Water the roses", "Finished · Garden"]]);
      await nav();
      await fits("attention");
      await hide();

      // Opening one from the new chat keeps its place. Leaving returns it to its project.
      await find(".home-chats button").filter({ hasText: "Water the roses" }).click();
      await find(".response").filter({ hasText: "Done with Water" }).waitFor();
      await nav();
      await is("Water the roses", "open");
      await open(top("Fail on purpose"));
      await nav();
      await is("Fail on purpose", "open");
      await below("Water the roses").waitFor();
      assert.equal(await top("Water the roses").count(), 0);
      await open(below("Water the roses"));
      await nav();
      await below("Fail on purpose").waitFor();
      assert.equal(await find("nav .now").count(), 0, "Nothing is left at the top");
      assert.equal(await below("Water the roses").locator(".turn-status").innerText(), "Finished");
      assert.match(await below("Fail on purpose").innerText(), /Failed/);

      // Quiet mode covers the new list as well.
      await hold("Prune");
      await fresh();
      await send("Prune the hedge");
      await fresh();
      await nav();
      await is("Prune the hedge", "working");
      await click("[data-action=quiet]");
      await hide();
      assert.match((await homeRows())[0][0], /^(Chat|Draft) \d+$/);
      assert.doesNotMatch(await find("#app").innerText(), /hedge/);
      await nav();
      await click("[data-action=quiet]");

      // Computers open from one row. A live chat joins the same list.
      assert.equal(await find("nav [data-machine]").count(), 0);
      await openComputers(page);
      const connect = (machine) => find(`#shelf [data-remote=connect][data-machine="${machine.id}"]`);
      await fits("computers");
      await connect(remote.fedora).click();
      const shoreline = find(`nav [data-remote=open][data-machine="${remote.fedora.id}"][data-chat="chat-1"]`);
      await shoreline.waitFor();
      assert.equal(await find("#computer-list").count(), 0, "Choosing a computer closes the list");
      await openComputers(page);
      assert.equal(await connect(remote.fedora).count(), 0, "A connected computer moves to the list above");
      assert.equal(await find("#shelf .lights").getAttribute("aria-label"), "1 of 3 connected");
      remote.fedora.append("chat-1", "assistant", "The tide is out.");
      const source = remote.fedora.histories.get("chat-1");
      source.thread.latestVisibleMessage = source.messages.at(-1);
      remote.fedora.emit(source.thread);
      await is("Map the shoreline", "attention");
      await click("[data-remote=computers]");
      assert.equal(await find("#computer-list").count(), 0);
      await hide();
      await find(".home-chats button").filter({ hasText: "Map the shoreline" }).click();
      await find("#remote-feed").getByText("The tide is out.").waitFor();
      await nav();
      await is("Map the shoreline", "open");
      await click("nav [data-remote=home]");
      await nav();
      assert.equal(await top("Map the shoreline").count(), 0);
      assert.ok(await shoreline.isVisible());

      // A lost connection stays in the list with its reason.
      for (const socket of remote.fedora.sockets) socket.drop();
      await find("nav .connection-error").waitFor();
      await find(`nav [data-remote=connect][data-machine="${remote.fedora.id}"]`).waitFor();
      await release("Prune");
      await is("Prune the hedge", "attention");
      await restart();
      await nav();
      await is("Prune the hedge", "attention");
      assert.equal(await below("Fail on purpose").count(), 1);
      assert.deepEqual(remote.commands, []);
      console.log(width, "Working, finished and failed chats moved to the top once, stayed while open and went back after. A new chat listed them over the painted view. Quiet mode hid their names, and a connected computer’s reply joined them.");
    });
  } finally {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  }
}
