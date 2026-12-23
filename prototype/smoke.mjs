import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const url = new URL("../dist/syl.html", import.meta.url).href;
const output = process.env.SYL_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });

async function exercise(browser, width, height) {
  const phone = width <= 680;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, offline: true });
  page.setDefaultTimeout(3000);
  const failures = [];
  page.on("pageerror", (error) => failures.push(String(error)));
  page.on("console", (msg) => {
    if (msg.type() === "error") failures.push(msg.text());
  });
  page.on("request", (request) => {
    if (request.url() !== url) failures.push(request.url());
  });
  const find = (selector) => page.locator(selector);
  const click = async (selector) => {
    if (phone) await find(selector).tap();
    else await find(selector).click();
  };
  const save = async (name) => {
    if (output) await page.screenshot({ path: join(output, width + "-" + name + ".png") });
  };
  const host = async () => (await find("header .host").textContent()).trim();
  const nav = async () => {
    if (!(await find("aside").isVisible())) await click('[data-action="show"]');
  };
  const row = (text) => ".row:has-text(" + JSON.stringify(text) + ")";
  const open = async (text) => {
    await nav();
    await click(row(text) + " [data-action=open]");
  };
  const rowAction = async (text, action) => {
    if (!phone) await find(row(text)).hover();
    await click(row(text) + " [data-action=" + action + "]");
    assert.ok(await find("aside").isVisible());
  };
  const fresh = () => click(phone ? "header [data-action=new]" : "#new");
  const choose = async (button, label) => {
    await click(button);
    await click('.option[data-value="' + label + '"]');
  };
  async function checkLayout() {
    for (const selector of ["body", "header", "#feed", "#compose", ".controls", ".tools", ".location"]) {
      const element = find(selector).first();
      if (!(await element.isVisible())) continue;
      const overflow = await element.evaluate((e) => e.scrollWidth - e.clientWidth);
      assert.ok(overflow <= 1, selector + " overflowed horizontally at " + width);
    }
    const rect = await find(".send").boundingBox();
    assert.ok(rect.y + rect.height <= height && rect.x + rect.width <= width);
  }

  await page.goto(url);
  assert.equal(await host(), "Fedora");
  assert.equal(await find("aside").isVisible(), !phone);
  await checkLayout();
  await save("chat");
  await click("[data-name=Morning]");
  assert.match(await find("figcaption").innerText(), /morning/);
  await click("[data-action=expand]");
  await click("#zoom [data-name=Night]");
  await page.keyboard.press("Escape");
  assert.equal(await find("#zoom").isVisible(), false);
  assert.match(await find("article figcaption").innerText(), /night/);
  await nav();
  await save("chats");
  if (phone) assert.match(await find(".row").first().innerText(), /Fedora/);
  assert.equal(
    await find("header [data-action=close], header [data-action=reopen], header .finish").count(),
    0,
  );
  const switchList = async () => {
    await find("#shelf button").press("Enter");
    const first = find(".row [data-action=open]").first();
    assert.ok(await first.evaluate((button) => button === document.activeElement), "Focus first chat");
  };
  await switchList();
  await page.keyboard.press("Tab");
  assert.equal(await find(".row button:focus").getAttribute("data-action"), "reopen");
  await page.keyboard.press("Escape");
  assert.equal(await find(".row button:focus .clip").innerText(), "Adaptive welcome screen");
  await find("#search").fill("neutral scale");
  await page.keyboard.press("Escape");
  assert.equal(await find("#search").inputValue(), "");
  assert.ok(await find("#search").evaluate((input) => input === document.activeElement));
  await switchList();
  await switchList();
  const color = row("Color tokens");
  const close = find(color + " [data-action=close]");
  const opacity = (button) => button.evaluate((el) => getComputedStyle(el).opacity);
  assert.equal(await opacity(find(".row [aria-current=true] + [data-action=close]")), "1");
  assert.equal(await close.getAttribute("aria-label"), "Close Color tokens on Fedora");
  if (phone) {
    assert.equal(await opacity(close), "1");
    const target = await close.boundingBox();
    assert.ok(target.width >= 44 && target.height >= 44);
  } else {
    assert.equal(await opacity(close), "0");
    assert.ok(await find(color + " time").isVisible());
    await find(color + " [data-action=open]").focus();
    assert.equal(await opacity(close), "1");
    await page.keyboard.press("Tab");
    assert.ok(await close.evaluate((el) => el === document.activeElement));
    assert.equal(await find(color + " time").isVisible(), false);
    await page.keyboard.press("Enter");
    assert.equal(await find(color).count(), 0);
    assert.equal(await find(".row button:focus .clip").innerText(), "Keyboard navigation");
    assert.equal(await find("h1").innerText(), "Adaptive welcome screen");
    await click("[data-action=closed]");
    await rowAction("Color tokens", "reopen");
    await click("[data-action=closed]");
  }
  await click("button[data-action=hide]");
  assert.equal(await find("aside").isVisible(), false);
  await nav();

  await open("Color tokens");
  await find("textarea").fill("keep Fedora draft");
  const history = await find("article").innerText();
  await open("Portfolio typography");
  assert.equal(await host(), "MacBook Pro");
  assert.equal(await find("textarea").inputValue(), "");
  await find("textarea").fill("Mac draft with the same chat ID");
  await nav();
  await rowAction("Color tokens", "close");
  assert.equal(await find(color).count(), 0);
  assert.equal(await host(), "MacBook Pro");
  assert.equal(await find("textarea").inputValue(), "Mac draft with the same chat ID");
  assert.match(await find("#shelf").innerText(), /Closed\s*4/);
  await click("[data-action=closed]");
  assert.equal(await find(".results strong").innerText(), "Closed chats");
  assert.equal(
    await find(color + " [data-action=reopen]").getAttribute("aria-label"),
    "Reopen Color tokens on Fedora",
  );
  if (!phone) await find(color).hover();
  await save("closed");
  await rowAction("Color tokens", "reopen");
  assert.equal(await find(color).count(), 0);
  assert.equal(await find("h1").innerText(), "Portfolio typography");
  assert.equal(await find("textarea").inputValue(), "Mac draft with the same chat ID");
  await click("[data-action=closed]");
  await open("Color tokens");
  assert.equal(await host(), "Fedora");
  assert.equal(await find("article").innerText(), history);
  assert.equal(await find("textarea").inputValue(), "keep Fedora draft");
  await nav();
  await rowAction("Color tokens", "close");
  assert.equal(await find(color).count(), 0);
  assert.equal(await find("article").innerText(), history);
  assert.match(await find(".notice").innerText(), /Closed · Reply to reopen/);
  await find("#search").fill("neutral scale");
  assert.match(await find(".row").innerText(), /Closed/);
  await save("closed-search");
  await rowAction("Color tokens", "reopen");
  assert.equal(await find("#search").inputValue(), "neutral scale");
  assert.doesNotMatch(await find(".row").innerText(), /Closed/);
  assert.equal(await find(".notice").textContent(), "");
  await rowAction("Color tokens", "close");
  assert.equal(await find("#search").inputValue(), "neutral scale");
  await open("Color tokens");
  assert.match(await find(".notice").innerText(), /Closed/);
  assert.equal(await find("textarea").inputValue(), "keep Fedora draft");
  await save("closed-chat");
  await click(".send");
  assert.equal(await host(), "Fedora");
  assert.equal(await find(".notice").textContent(), "");
  assert.equal(await find(".sent").last().innerText(), "keep Fedora draft");
  await nav();
  assert.equal(await find(color + " [data-action=open]").getAttribute("aria-current"), "true");
  assert.equal(await close.count(), 1);
  if (phone) await click("button[data-action=hide]");

  await fresh();
  // A new chat stays on the computer and in the project that were open.
  assert.equal(await host(), "Fedora");
  assert.match(await find(".choose").innerText(), /Daybreak/);
  await save("new");
  await choose("[data-action=projects]", "Daybreak");
  await choose("[data-action=projects]", "No project");
  await choose("[data-action=models]", "GPT-5.5");
  await choose("[data-action=mode]", "Allow edits");
  assert.equal(await host(), "Fedora");
  const text = 'Retained draft </textarea><img src=x> & "test"';
  await find("textarea").fill(text);
  await nav();
  // A draft can't be closed, but its menu can delete it.
  assert.equal(await find(row("Retained draft") + " button").count(), 2);
  await open("Portfolio typography");
  assert.equal(await find("textarea").inputValue(), "Mac draft with the same chat ID");
  await open("Retained draft");
  assert.equal(await find("textarea").inputValue(), text);
  await click(".host");
  await click(".connection");
  await click(".send");
  assert.match(await find(".notice").innerText(), /offline/);
  assert.equal(await find("textarea").inputValue(), text);
  assert.match(await host(), /Fedora/);
  await checkLayout();
  await save("offline");
  await click(".notice button");
  await click(".connection");
  await click(".send");
  assert.equal(await host(), "Fedora");
  assert.equal(await find("h1").innerText(), text);
  assert.equal(await find("img").count(), 0);
  assert.match(await find(".controls").innerText(), /GPT-5.5/);
  await nav();
  assert.equal(
    await find("nav section").last().locator(".row").first().locator(".clip").innerText(),
    text,
  );
  await open("Portfolio typography");
  await fresh();
  assert.equal(await host(), "MacBook Pro");
  await find("textarea").fill("Mac only");
  await find("textarea").press("Shift+Enter");
  await find("textarea").press("Enter");
  assert.equal(await host(), "MacBook Pro");
  assert.equal(await find("h1").innerText(), "Mac only");

  await open("Kitchen radio");
  await find("textarea").fill("Keep my offline reply");
  await nav();
  await rowAction("Kitchen radio", "close");
  if (phone) await click("button[data-action=hide]");
  await click(".send");
  assert.match(await find(".notice").innerText(), /Closed.*offline/);
  await nav();
  await click("[data-action=closed]");
  await open("Kitchen radio");
  assert.match(await host(), /Raspberry Pi.*Offline/);
  assert.equal(await find("textarea").inputValue(), "Keep my offline reply");

  await fresh();
  await choose("[data-action=projects]", "Studio");
  await find("textarea").fill("Explicit Pi draft");
  await choose(".host", "Raspberry Pi");
  assert.match(await find(".choose").innerText(), /No project/);
  await click(".send");
  assert.match(await host(), /Raspberry Pi.*Offline/);
  assert.equal(await find("textarea").inputValue(), "Explicit Pi draft");
  await checkLayout();
  await click(".host");
  await click(".connection");
  await click(".send");
  assert.equal(await host(), "Raspberry Pi");
  await fresh();
  assert.equal(await host(), "MacBook Pro");

  await open("Adaptive welcome");
  if (phone) {
    await click("header [data-action=more]");
    await click("#chat-options >> text=/^Terminal$/");
  } else await click("header [data-action=terminal]");
  await find("#terminal input").fill("pwd");
  await find("#terminal input").press("Enter");
  assert.match(await find("pre").innerText(), /Daybreak/);
  await page.keyboard.press("Escape");
  assert.equal(await find("#terminal").isVisible(), false);
  await choose(".host", "MacBook Pro");
  assert.equal(await find("h1").innerText(), "New chat");
  await open("Adaptive welcome");
  assert.equal(await host(), "Fedora");

  await find("textarea").fill("x".repeat(1200));
  await click(".send");
  await checkLayout();

  await page.reload();
  await fresh();
  await find("textarea").fill("Keep this draft");
  await click("[data-action=projects]");
  const picker = "#project-picker ";
  const inside = (selector) => click(picker + selector);
  const field = find(picker + "[name=folder]");
  const repo = find(picker + "[name=repository]");
  const alert = find(picker + "[role=alert]");
  await save("picker");
  await inside("[data-view=open]");
  await inside("[data-folder=Atlas]");
  await inside(".confirm");
  assert.equal(await find(".choose .clip").innerText(), "Atlas");
  await click("[data-action=projects]");
  await inside("[data-view=create]");
  await field.fill("atlas");
  await inside(".confirm");
  assert.match(await alert.innerText(), /already/);
  await field.fill("Studio");
  await inside("[data-host=pi]");
  assert.match(await find(".unavailable").innerText(), /offline/);
  assert.equal(await find(picker + ".confirm").count(), 0);
  await inside("[data-host=fedora]");
  assert.equal(await field.inputValue(), "Studio");
  await field.press("Enter");
  assert.equal(await host(), "Fedora");
  assert.equal(await find(".choose .clip").innerText(), "Studio");
  await click("[data-action=projects]");
  await inside("[data-host=mac]");
  await inside("[data-view=clone]");
  await inside("[data-manual]");
  await repo.fill("https://example.org/team/river.git");
  await save("clone");
  assert.equal(await field.inputValue(), "river");
  await page.keyboard.press("Escape");
  assert.equal(await host(), "Fedora");
  assert.equal(await find(".choose .clip").innerText(), "Studio");
  assert.equal(await find("textarea").inputValue(), "Keep this draft");
  await click(".send");
  await nav();
  const groups = find("nav section").filter({ has: find('[data-action=fold]:has-text("Studio")') });
  assert.equal(await groups.count(), 2);
  const fedora = groups.filter({ hasText: "Fedora" });
  const mac = groups.filter({ hasText: "MacBook Pro" });
  assert.match(await fedora.innerText(), /Keep this draft/);
  assert.doesNotMatch(await mac.innerText(), /Keep this draft/);
  assert.match(await mac.innerText(), /Portfolio typography/);
  await click("[data-action=add-project]");
  await inside("[data-view=clone]");
  await inside("[data-manual]");
  await inside("[data-host=mac]");
  await repo.fill("file:///private/repo");
  await inside(".confirm");
  assert.match(await alert.innerText(), /repository/);
  await repo.fill("git@example.org:team/north.git");
  assert.equal(await field.inputValue(), "north");
  const name = 'Trail & "Tide" <b>';
  await field.fill(name);
  await repo.fill("team/north");
  assert.equal(await field.inputValue(), name);
  await inside(".confirm");
  assert.equal(await host(), "MacBook Pro");
  assert.equal(await find(".choose .clip").innerText(), name);
  await find("textarea").fill("A fresh start");
  await click(".send");
  const historyBefore = await find("article").innerText();
  assert.equal(await find(".project-link span").innerText(), name);
  await find("textarea").fill("An unsent follow-up");
  await click(".project-link");
  assert.equal(await find(picker + "[data-host]").count(), 0);
  await inside('[data-value="No project"]');
  assert.equal(await find(".project-link span").innerText(), "No project");
  await click(".project-link");
  await inside("[data-value=Studio]");
  assert.equal(await find(".project-link span").innerText(), "Studio");
  assert.equal(await find("article").innerText(), historyBefore);
  assert.equal(await find("textarea").inputValue(), "An unsent follow-up");
  assert.equal(await host(), "MacBook Pro");

  await fresh();
  await click("[data-action=projects]");
  await inside("[data-host=pi]");
  await inside("[data-reconnect]");
  await inside("[data-view=open]");
  await inside("[data-folder=Kitchen]");
  await inside(".confirm");
  assert.equal(await host(), "Raspberry Pi");
  await fresh();
  assert.equal(await host(), "MacBook Pro");
  await checkLayout();
  for (const name of ["One", "Two", "Three"]) {
    await click("[data-action=projects]");
    await inside("[data-view=create]");
    await field.fill(name);
    await field.press("Enter");
  }
  await choose("[data-action=projects]", "Studio");
  await click("[data-action=projects]");
  const selected = find(picker + ".option[aria-pressed=true]");
  assert.equal(await selected.innerText(), "Studio");
  assert.ok(
    await selected.evaluate((option) => {
      const list = option.parentElement.getBoundingClientRect();
      const row = option.getBoundingClientRect();
      return option === document.activeElement && row.top >= list.top && row.bottom <= list.bottom + 1;
    }),
    "The selected project must be focused and visible on reopening",
  );
  await page.keyboard.press("Escape");
  await click("[data-action=projects]");
  await inside("[data-view=clone]");
  const search = find(picker + "[type=search]");
  await search.fill("missing-owner/");
  assert.match(await find(picker + ".results").innerText(), /No matching/);
  await search.fill("WayFinder");
  assert.equal(await find(picker + "[data-repo]").count(), 2);
  await save("repositories");
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await find(picker + "[data-repo]:focus").getAttribute("data-repo"),
    "fieldwork/wayfinder",
  );
  await page.keyboard.press("Enter");
  await inside(".picker-title [data-view=clone]");
  assert.equal(await search.inputValue(), "WayFinder");
  await inside('[data-repo="fieldwork/wayfinder"]');
  assert.equal(await field.inputValue(), "wayfinder");
  await inside("[data-view=destination]");
  await inside("[data-folder=Weekends]");
  await inside(".picker-title [data-view=checkout]");
  assert.equal(
    await find(picker + ".parent span")
      .first()
      .innerText(),
    "/Users/petar/src",
  );
  await inside("[data-view=destination]");
  await inside("[data-folder=Weekends]");
  await inside("[data-folder=Maps]");
  await inside(".confirm");
  await inside(".confirm");
  const projectButton = find("[data-action=projects]");
  const clone = "/Users/petar/src/Weekends/Maps/wayfinder";
  assert.equal(await projectButton.getAttribute("title"), clone);
  await click("[data-action=projects]");
  await inside("[data-view=create]");
  await field.fill("wayfinder");
  await inside('.crumbs [data-path="/"]');
  for (const folder of ["Users", "petar", "Documents", "Projects"]) {
    await inside('[data-folder="' + folder + '"]');
  }
  await save("folders");
  assert.equal(await field.inputValue(), "wayfinder");
  await inside(".confirm");
  assert.equal(await projectButton.getAttribute("title"), "/Users/petar/Documents/Projects/wayfinder");
  await click("[data-action=projects]");
  assert.equal(await find(picker + "[data-value=wayfinder]").count(), 2);
  await inside('[data-project="' + clone + '"]');
  assert.equal(await projectButton.getAttribute("title"), clone);

  const enterFolder = async (name) => {
    await field.fill(name);
    await inside("[data-enter-folder]");
    assert.equal(await field.inputValue(), "");
    assert.ok(await field.evaluate((input) => input === document.activeElement));
  };
  await find("textarea").fill("Nested project draft");
  await click("[data-action=projects]");
  await inside("[data-view=create]");
  await enterFolder("Workshop");
  await inside(".picker-title [data-cancel]");
  assert.equal(await projectButton.getAttribute("title"), clone);
  assert.equal(await find("textarea").inputValue(), "Nested project draft");

  await click("[data-action=projects]");
  await inside("[data-view=create]");
  assert.equal(await find(picker + "[data-folder=Workshop]").count(), 0);
  await enterFolder("Workshop");
  await inside("[data-host=fedora]");
  assert.equal(await find(picker + "[data-folder=Workshop]").count(), 0);
  await inside("[data-host=mac]");
  await inside('[aria-label="Up one folder"]');
  await field.fill("workshop");
  await inside("[data-enter-folder]");
  assert.match(await alert.innerText(), /already/);
  await field.fill("");
  await inside("[data-folder=Workshop]");
  await enterFolder("Tools");
  if (phone) await page.setViewportSize({ width: 640, height: 320 });
  await field.fill("../invalid");
  await inside("[data-enter-folder]");
  assert.match(await alert.innerText(), /folder name/);
  assert.ok(
    await alert.evaluate((message) => {
      const bounds = message.closest("dialog").getBoundingClientRect();
      const text = message.getBoundingClientRect();
      return text.top >= bounds.top && text.bottom <= bounds.bottom;
    }),
    "Folder errors must be visible without scrolling",
  );
  if (phone) await page.setViewportSize({ width, height });
  await field.fill("");
  await inside(".confirm");
  assert.equal(await projectButton.getAttribute("title"), "/Users/petar/src/Workshop/Tools");
  await click("[data-action=projects]");
  assert.equal(await selected.innerText(), "Tools");
  assert.equal(await find(picker + "[data-value=Workshop]").count(), 0);
  await inside("[data-view=create]");
  await inside("[data-folder=Workshop]");
  await enterFolder("Sketches");
  await field.fill("Client");
  await inside(".confirm");
  assert.equal(await projectButton.getAttribute("title"), "/Users/petar/src/Workshop/Sketches/Client");
  assert.equal(await find("textarea").inputValue(), "Nested project draft");
  assert.deepEqual(failures, []);
  await page.close();
  console.log("Passed " + width + " × " + height + (phone ? " with touch" : " with mouse"));
}

async function terminalRegression(browser) {
  const page = await browser.newPage({
    viewport: { width: 640, height: 320 },
    hasTouch: true,
    offline: true,
  });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const tap = (selector) => page.locator(selector).tap();
  const input = page.locator("textarea");
  const openTerminal = async () => {
    await tap("header [data-action=more]");
    await tap("dialog[open] >> text=/^Terminal$/");
  };
  const choose = async (selector, value) => {
    await tap(selector);
    await tap('.option[data-value="' + value + '"]');
  };
  const pwd = async () => {
    await openTerminal();
    await page.locator("#terminal input").fill("pwd");
    await page.locator("#terminal input").press("Enter");
    const output = await page.locator("pre").innerText();
    await tap("#terminal [data-action=terminal]");
    return output;
  };
  await page.goto(url);
  await input.fill("Keep this draft editable");
  await tap("header [data-action=new]");
  await openTerminal();
  await tap("[data-action=show]");
  await tap('.row:has-text("Adaptive welcome")');
  assert.equal(await input.inputValue(), "Keep this draft editable");
  assert.ok(await input.isVisible(), "Switching chats in landscape must leave the draft visible");
  await input.tap();
  await input.press("End");
  await input.press("!");
  await page.setViewportSize({ width: 390, height: 790 });
  assert.equal(await input.inputValue(), "Keep this draft editable!");
  assert.ok(await input.isVisible());
  await tap("header [data-action=new]");
  await choose("[data-action=projects]", "Daybreak");
  await input.fill("Move only my draft");
  assert.match(await pwd(), /Daybreak/);
  await choose(".host", "MacBook Pro");
  assert.doesNotMatch(await pwd(), /Daybreak/);
  await choose("[data-action=projects]", "Studio");
  assert.match(await pwd(), /Studio/);
  await choose("[data-action=projects]", "No project");
  await tap(".send");
  assert.equal(await page.locator("h1").innerText(), "Move only my draft");
  assert.doesNotMatch(await pwd(), /Studio|Daybreak/);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("Passed landscape terminal switching and isolated draft terminal output");
}

const browser = await chromium.launch();
try {
  await terminalRegression(browser);
  for (const [width, height] of [
    [1366, 850],
    [390, 790],
    [320, 640],
    [712, 732],
  ]) {
    await exercise(browser, width, height);
  }
} finally {
  await browser.close();
}
