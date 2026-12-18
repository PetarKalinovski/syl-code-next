import assert from "node:assert/strict";
import { attachmentFixture, photo } from "../desktop/attachment-fixture.mjs";
import { mount } from "./workspace-fixture.mjs";
import { browser, errors, noOverflow, phone, snap } from "./touch.mjs";

async function exercise(width, height) {
  const page = await phone(width, height);
  const { fedora, mac, uploads, commands, errors: hostErrors } = await mount(page, { fixture: attachmentFixture() });
  const find = (selector) => page.locator(selector);
  const tap = (selector) => find(selector).tap();
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function check(name) {
    await noOverflow(page);
    await snap(page, "files-" + width + "-" + name);
  }
  async function pick(name, picture = false) {
    await button("Attach files").tap();
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser"), button(picture ? "Photos" : "Files").tap(),
    ]);
    assert.equal(await picker.element().getAttribute("accept"), picture ? "image/*" : null);
    await picker.setFiles({
      name, mimeType: picture ? "image/png" : "text/plain", buffer: picture ? photo : Buffer.from("phone fixture"),
    });
    await button("Remove " + name).waitFor();
  }
  async function open() {
    await button("Live chats").tap();
    await button("Connect to Fedora").tap();
    await find("#live-rows .chat").filter({ hasText: "Map the shoreline" }).tap();
    await find("#send").waitFor();
  }
  await button("Drafts").tap();
  await tap("#enable-drafts");
  await page.goBack();
  await open();
  page.on("dialog", (dialog) => dialog.accept());
  await tap(".file-link");
  await find(".file-preview mark").waitFor();
  assert.match(await find(".file-preview p").innerText(), /Fedora/);
  await check("preview");
  await button("Close file preview").tap();
  await tap(".tool-output summary");
  await find(".tool-output pre").filter({ hasText: "2 tests passed" }).waitFor();
  const field = find("#compose textarea");
  await field.fill("Please review this frame");
  await pick("private-image.png", true);
  await pick("remove.txt");
  await button("Remove remove.txt").tap();
  assert.equal(uploads.length, 0);
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  assert.doesNotMatch(saved, /private-image|remove.txt|pending-|signature|iVBOR|secret-/);
  assert.match(saved, /Please review/);
  await page.reload();
  await open();
  assert.equal(await field.inputValue(), "Please review this frame");
  assert.ok(await find("#send").isDisabled());
  assert.equal(uploads.length, 0);
  await check("recovered");
  await pick("shoreline.png", true);
  fedora.failUpload = true;
  await tap("#send");
  await button("Retry send").waitFor();
  assert.equal(await field.inputValue(), "Please review this frame");
  assert.equal(commands.filter((c) => c.payload.type === "message.dispatch").length, 0);
  await check("retry");
  fedora.failUpload = false;
  await button("Retry send").tap();
  await find("article .sent-files").waitFor();
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every((u) => u.machine === fedora.id && u.bytes.equals(photo)));
  assert.equal(await field.inputValue(), "");
  await field.fill("Unsent after reconnect");
  await pick("field-notes.txt");
  await field.focus();
  const area = width === 390 ? 370 : 260;
  const bounds = await page.evaluate((height) => {
    Object.assign(visualViewport, { height, offsetTop: 12 });
    visualViewport.dispatchEvent(new Event("resize"));
    return ["#reader header", "#send"].map((s) => document.querySelector(s).getBoundingClientRect().toJSON());
  }, area);
  assert.ok(bounds[0].top >= 12 && bounds[1].bottom <= area + 12, JSON.stringify(bounds));
  await check("keyboard");
  await page.evaluate((height) => {
    Object.assign(visualViewport, { height, offsetTop: 0 });
    visualViewport.dispatchEvent(new Event("resize"));
  }, height);
  [...fedora.sockets].find((socket) => socket.stream === "thread").drop();
  await button("Reconnect").tap();
  await find("#send").waitFor();
  assert.equal(await field.inputValue(), "Unsent after reconnect");
  assert.equal(uploads.length, 2);
  await button("Remove field-notes.txt").tap();
  await tap("#back");
  await page.goBack();
  await button("New chat").tap();
  await button("New chat on MacBook").tap();
  await find("#new-project").selectOption({ index: 1 });
  await find("#new-model").selectOption({ index: 1 });
  await find("#workspace textarea").fill("A separate first message");
  await pick("notes.txt");
  assert.equal(uploads.length, 2);
  await check("new");
  await tap("#launch");
  await find("article .sent-files").waitFor();
  assert.equal(uploads.length, 3);
  assert.equal(uploads.at(-1).machine, mac.id);
  assert.equal(uploads.at(-1).bytes.toString(), "phone fixture");
  const launched = commands.filter((c) => c.tag === "orchestration.launchThread");
  assert.equal(launched.length, 1);
  assert.equal(launched[0].payload.initialMessage.attachments[0].name, "notes.txt");
  await page.reload();
  await open();
  const text = "Check this survey";
  await field.fill(text);
  await pick("survey.txt");
  const intercept = fedora.intercept;
  fedora.intercept = (command) => {
    if (command.payload.type !== "message.dispatch") return intercept(command);
    fedora.intercept = intercept;
    command.socket.drop();
    return true;
  };
  await tap("#send");
  await button("Reconnect").waitFor();
  const sends = () => commands.filter((c) => c.payload.type === "message.dispatch");
  const last = sends().at(-1).payload;
  assert.equal(last.attachments[0].name, "survey.txt");
  // A snapshot with identical ID and text, but no file, cannot confirm delivery.
  fedora.append(last.threadId, "user", text, last.messageId);
  await page.reload();
  await open();
  await find("article .user").filter({ hasText: text }).waitFor();
  assert.equal(await field.inputValue(), text);
  assert.ok(await find("#send").isDisabled());
  assert.ok(await field.evaluate((el) => el.readOnly));
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /survey\.txt|pending-|signature/);
  await check("unconfirmed");
  await button("Edit draft").tap();
  assert.ok(await find("#send").isDisabled());
  await button("Continue without files").tap();
  assert.ok(await find("#send").isEnabled());
  assert.equal(sends().length, 2);
  assert.equal(uploads.length, 4);
  assert.deepEqual(hostErrors, []);
  assert.deepEqual(errors, []);
  console.log(width, "Phone photo and file pickers, recovery, retry, read-only file preview, tool output, keyboard, reconnect, first-message attachment and incomplete receipts after reload passed.");
  await page.close();
}
try {
  await exercise(390, 812);
  await exercise(640, 320);
} finally {
  await browser.close();
}
