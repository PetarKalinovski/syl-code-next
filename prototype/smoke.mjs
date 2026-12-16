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
  const open = async (text) => {
    await nav();
    await click(".row:has-text(" + JSON.stringify(text) + ")");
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
  await click("button[data-action=hide]");
  assert.equal(await find("aside").isVisible(), false);
  await nav();

  await open("Color tokens");
  await find("textarea").fill("keep Fedora draft");
  const history = await find("article").innerText();
  await click("[data-action=finish]");
  await nav();
  assert.equal(await find('.row:has-text("Color tokens")').count(), 0);
  await click("[data-action=settled]");
  await open("Color tokens");
  assert.equal(await find("article").innerText(), history);
  assert.equal(await find("textarea").inputValue(), "keep Fedora draft");
  assert.equal(await host(), "Fedora");
  await click("[data-action=finish]");
  await open("Portfolio typography");
  assert.equal(await host(), "MacBook Pro");
  assert.equal(await find("textarea").inputValue(), "");
  await find("textarea").fill("Mac draft with the same chat ID");
  await open("Color tokens");
  assert.equal(await find("textarea").inputValue(), "keep Fedora draft");
  await click("[data-action=finish]");
  await nav();
  await find("#search").fill("neutral scale");
  assert.match(await find(".row").innerText(), /Settled/);
  await open("Color tokens");
  await click(".send");
  assert.equal(await find("[data-action=finish]").getAttribute("aria-label"), "Settle");
  assert.equal(await find(".sent").last().innerText(), "keep Fedora draft");

  await fresh();
  assert.equal(await host(), "Fedora");
  assert.match(await find(".choose").innerText(), /No project/);
  await save("new");
  await choose("[data-action=projects]", "Daybreak");
  await choose("[data-action=projects]", "No project");
  await choose("[data-action=models]", "GPT-5.5");
  await choose("[data-action=mode]", "Allow edits");
  assert.equal(await host(), "Fedora");
  const text = 'Retained draft </textarea><img src=x> & "test"';
  await find("textarea").fill(text);
  await open("Portfolio typography");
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
  await click("header [data-action=terminal]");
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
  const openTerminal = () => tap("header [data-action=terminal]");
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
