import { openComputers } from "./remote-fixture.mjs";
import assert from "node:assert/strict";

// Start and finish with the image viewer open in the loopback media fixture.
export async function checkFeedback({ page, capture, width, fixture, video, image }) {
  const viewer = page.locator(".media-viewer[open]");
  const editor = page.locator(".feedback[open]");
  const canvas = editor.locator("canvas");
  const input = editor.locator("textarea");
  const attachments = () => page.locator("#remote-chat .file-tray .file-row bdi").allTextContents();
  const message = page.getByLabel("Remote message", { exact: true });
  const original = await message.inputValue();
  assert.ok(original, "Start annotation with a draft");
  const button = (name) => editor.getByRole("button", { name, exact: true });
  const annotate = () => viewer.getByRole("button", { name: "Annotate" }).click();
  const add = () => button("Add to draft").click();
  const open = (name) => page.locator("[data-media-message]").filter({ hasText: name }).click();
  const check = async (name) => {
    assert.equal(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1), true);
    await capture("feedback-" + name);
  };
  async function point() {
    const rect = await canvas.boundingBox();
    const x = rect.x + rect.width / 4, y = rect.y + rect.height / 3;
    if (width < 680) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  async function area() {
    const { x, y, width, height } = await canvas.boundingBox();
    await page.mouse.move(x + width * 0.8, y + height * 0.7);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.5, y + height * 0.5, { steps: 3 });
    await page.mouse.up();
  }

  await page.evaluate(() => {
    window.File = class extends File {
      constructor(...args) {
        super(...args);
        if (this.name.startsWith("notes-")) window.markedCopy = this;
      }
    };
  });
  const pixels = () => page.evaluate(async () => {
    const file = window.markedCopy;
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixel = (x, y) => [...context.getImageData(x, y, 1, 1).data];
    return { name: file.name, type: file.type, width, height, source: pixel(19, 12),
      point: pixel(width / 4, height / 3), area: pixel(width * 0.65, height / 2) };
  });
  const gold = [255, 207, 114, 255];
  const { thread } = fixture.fedora.histories.get("chat-1");
  const reopen = page.locator("#remote-chat [data-remote=reopen]");
  const readOnly = "This chat is read only.";
  async function setClosed(closed) {
    thread.settledOverride = closed ? "settled" : null;
    fixture.fedora.emit(thread);
    await reopen.waitFor({ state: closed ? "attached" : "detached" });
  }
  async function rename(title) {
    thread.title = title;
    fixture.fedora.emit(thread);
    await page.locator("#remote-chat h1").filter({ hasText: title }).waitFor({ state: "attached" });
  }
  await rename("See the harbor");
  await annotate();
  assert.equal(await button("Add to draft").isDisabled(), true);
  assert.match(await editor.innerText(), /Fedora\s+See the harbor/);
  await check("start");
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Enter");
  await button("Area 1").waitFor();
  await input.fill("Drop this.");
  await page.keyboard.press("Escape");
  await editor.waitFor({ state: "detached" });
  assert.equal(await message.inputValue(), original);
  await viewer.getByLabel("Close preview").click();

  await rename("Map the shoreline");
  await setClosed(true);
  await open(image);
  await viewer.locator("img").waitFor();
  assert.equal(await viewer.locator(".annotate").isVisible(), false, "Closed chat offered image annotation");
  await viewer.getByText("Reopen the chat to annotate.").waitFor();
  await capture("feedback-closed-image");
  // Replay the open catalog with a permission change on the same live watch.
  await page.evaluate(() => {
    const stop = window.sylRemote.onChange((event) => {
      if (!event.catalog) return;
      stop();
      window.restrictChat = () => {
        const update = structuredClone(event);
        update.catalog.chats.find((chat) => chat.id === "chat-1").readOnly = true;
        window.deliver("syl:remote-event", [update]);
      };
    });
  });
  await setClosed(false);
  await annotate();
  assert.match(await editor.innerText(), /Fedora\s+Map the shoreline/);
  await point();
  await input.fill("Keep the bend.");
  await area();
  await button("Undo").click();
  assert.equal(await input.inputValue(), "Keep the bend.");
  await area();
  await input.fill("Move this label.");
  const bounds = await canvas.boundingBox();
  await page.mouse.click(bounds.x + bounds.width / 4 + 22, bounds.y + bounds.height / 3 - 22);
  assert.equal(await input.inputValue(), "Keep the bend.");
  await button("Remove").click();
  assert.equal(await input.inputValue(), "Move this label.");
  await point();
  await input.fill("Keep the bend.");
  await check("image");
  await canvas.evaluate((el) => {
    el.toBlob = (callback) => {
      delete el.toBlob;
      callback(null);
    };
  });
  await add();
  await editor.getByText(/Couldn’t attach/).waitFor();
  assert.equal(await input.inputValue(), "Keep the bend.");
  assert.equal(await message.inputValue(), original);
  await page.evaluate(() => window.restrictChat());
  await add();
  await editor.getByRole("alert").filter({ hasText: /chat/ }).waitFor();
  assert.equal(await editor.getByRole("alert").innerText(), readOnly);
  assert.equal(await input.inputValue(), "Keep the bend.");
  assert.equal(await message.inputValue(), original);
  assert.deepEqual(await attachments(), []);
  await check("read-only-editor");
  await setClosed(true);
  await add();
  await editor.getByRole("alert").filter({ hasText: /chat/ }).waitFor();
  assert.match(await editor.getByRole("alert").innerText(), /Reopen this chat/);
  assert.equal(await input.inputValue(), "Keep the bend.");
  assert.deepEqual(await attachments(), []);
  assert.equal(await message.inputValue(), original);
  await check("closed-editor");
  await setClosed(false);
  await add();
  await viewer.waitFor({ state: "detached" });
  const draft = await message.inputValue();
  assert.ok(draft.startsWith(original));
  assert.match(draft.slice(original.length), /^\s+Feedback on trail\.png\n1\. Area .*Move this label\.\n2\. Point .*Keep the bend\.$/);
  const marked = await pixels();
  assert.equal(marked.name, "notes-trail.png");
  assert.deepEqual(await attachments(), [marked.name]);
  assert.equal(marked.type, "image/png");
  assert.deepEqual([marked.width, marked.height], [1440, 810]);
  assert.deepEqual(marked.point, gold);
  assert.deepEqual(marked.area, gold);

  if (width < 680) {
    const viewport = page.viewportSize();
    await page.setViewportSize({ ...viewport, width: 360 });
    assert.ok(await page.locator("#remote-chat .pick-file svg").isVisible(), "Show the attachment icon on narrow drafts");
    await page.setViewportSize(viewport);
  }
  const filler = Array.from({ length: 7 }, (_, i) => "draft-" + i + ".txt");
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"), page.locator("#remote-chat .pick-file").click(),
  ]);
  await picker.setFiles(
    filler.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })),
  );
  assert.deepEqual(await attachments(), [marked.name, ...filler]);
  await open(video);
  const player = viewer.locator("video");
  await viewer.locator(".annotate:visible").waitFor();
  await player.evaluate((v) => v.play());
  await setClosed(true);
  assert.equal(await viewer.locator(".annotate").isVisible(), false, "Closed chat offered frame annotation");
  await viewer.getByText("Reopen the chat to annotate.").waitFor();
  assert.ok(await player.evaluate((v) => !v.paused && v.readyState >= 2));
  await setClosed(false);
  assert.equal(await message.inputValue(), draft);
  assert.deepEqual(await attachments(), [marked.name, ...filler]);
  console.log(width + "px rename, closed-chat viewing and playback, retained notes and draft after reopening verified.");
  await annotate();
  assert.equal(await player.evaluate((v) => v.paused), true);
  await button("Cancel").click();
  const source = await player.evaluate(async (v) => {
    v.pause();
    v.currentTime = 3.125;
    await new Promise((resolve) => v.addEventListener("seeked", resolve, { once: true }));
    const ctx = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext("2d");
    ctx.drawImage(v, 0, 0);
    return [...ctx.getImageData(19, 12, 1, 1).data];
  });
  await annotate();
  assert.equal(await editor.locator("time").innerText(), "0:03.125");
  const changed = await player.evaluate(async (v) => {
    v.currentTime = 1;
    await new Promise((resolve) => v.addEventListener("seeked", resolve, { once: true }));
    const ctx = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext("2d");
    ctx.drawImage(v, 0, 0);
    return [...ctx.getImageData(19, 12, 1, 1).data];
  });
  assert.notDeepEqual(changed, source);
  await point();
  await input.fill("Trim here.");
  await check("frame");
  await add();
  await editor.getByText(/up to eight files/).waitFor();
  assert.equal(await editor.getByRole("checkbox").count(), 8);
  await editor.getByRole("checkbox", { name: /draft-6.txt/ }).check();
  assert.equal(await input.inputValue(), "Trim here.");
  assert.equal(await message.inputValue(), draft);
  assert.deepEqual(await attachments(), [marked.name, ...filler]);
  await check("make-room");
  await add();
  await viewer.waitFor({ state: "detached" });
  assert.deepEqual(await attachments(), [marked.name, ...filler.slice(0, 6), "notes-coast-3.125s.png"]);
  assert.ok(await page.locator("#remote-chat .file-row").last().evaluate((row) => {
    const tray = row.parentElement.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    return rect.top >= tray.top && rect.bottom <= tray.bottom;
  }));
  for (const name of filler.slice(0, 6))
    await page.getByRole("button", { name: "Remove " + name, exact: true }).click();
  const text = await message.inputValue();
  assert.ok(text.startsWith(draft));
  assert.match(text, /Feedback on coast\.webm at 0:03\.125\n1\. Point .*Trim here\.$/);
  const frame = await pixels();
  assert.equal(frame.name, "notes-coast-3.125s.png");
  assert.deepEqual(await attachments(), [marked.name, frame.name]);
  assert.deepEqual(frame.source, source);
  assert.deepEqual(frame.point, gold);
  await capture("feedback-draft");

  async function delayedAdd() {
    await open(image);
    await annotate();
    await point();
    await input.fill("Must stay out.");
    await canvas.evaluate((el) => {
      const encode = el.toBlob.bind(el);
      el.toBlob = (callback) => {
        window.finishEncoding = () => new Promise((resolve) => encode((blob) => {
          callback(blob);
          resolve();
        }));
      };
    });
    await add();
  }
  await delayedAdd();
  await button("Cancel").click();
  await page.evaluate(() => window.finishEncoding());
  assert.equal(await message.inputValue(), text);
  await viewer.getByLabel("Close preview").click();
  if (width >= 680) {
    const row = (machine) => page.locator('[data-remote=open][data-chat=chat-1][data-machine="' + machine + '"]');
    await openComputers(page);
    await page.locator('[data-remote=connect][data-machine="petars-macbook-pro"]').click();
    await row("petars-macbook-pro").waitFor();
    await delayedAdd();
    // Drive the actual sidebar handler even though the modal blocks direct clicks.
    await row("petars-macbook-pro").evaluate((el) => el.click());
    await editor.waitFor({ state: "detached" });
    await page.evaluate(() => window.finishEncoding());
    assert.equal(await message.inputValue(), "");
    assert.deepEqual(await attachments(), []);
    await row("fedora-1").click();
    assert.equal(await message.inputValue(), text);
    console.log("Switching to MacBook with the same chat ID canceled the pending Fedora attachment.");
  }
  async function reconnectWithProvider(enabled) {
    fixture.fedora.config.providers[0].enabled = enabled;
    [...fixture.fedora.sockets].find((s) => s.stream === "shell").drop();
    await editor.waitFor({ state: "detached" });
    await viewer.getByRole("button", { name: "Reconnect" }).click();
    await viewer.locator("img").waitFor();
  }
  await delayedAdd();
  await reconnectWithProvider(false);
  assert.match(await page.locator("#remote-chat .notice").innerText(), /Read only/);
  assert.equal(await viewer.locator(".annotate").isVisible(), false, "Read-only chat offered image annotation");
  await viewer.getByText(readOnly).waitFor();
  await capture("feedback-read-only-image");
  await page.evaluate(() => window.finishEncoding());
  await viewer.getByLabel("Close preview").click();
  await open(video);
  await player.evaluate((v) => v.play());
  await viewer.getByText(readOnly).waitFor();
  assert.equal(await viewer.locator(".annotate").isVisible(), false, "Read-only chat offered frame annotation");
  assert.ok(await player.evaluate((v) => !v.paused && v.readyState >= 2));
  await capture("feedback-read-only-video");
  await viewer.getByLabel("Close preview").click();
  await open(image);
  await viewer.locator("img").waitFor();
  await reconnectWithProvider(true);
  await viewer.getByRole("button", { name: "Annotate" }).waitFor();
  assert.equal(await message.inputValue(), text);
  assert.deepEqual(await attachments(), [marked.name, frame.name]);
  assert.ok(fixture.commands.every((command) => command.tag === "assets.createUrl"));
  console.log(width + "px marked PNG and 0:03.125 frame verified. Cancel and reconnect kept the draft unsent.");
  return text;
}

// Both controls can occupy the same spot in a short window.
export async function checkRepeatedAdd(page, fixture, width) {
  const touch = width < 680;
  if (touch) await page.locator("main:visible [data-action=show]").click();
  await openComputers(page);
  await page.locator('[data-machine="fedora-1"][data-remote="connect"]').click();
  await page.locator('[data-machine="fedora-1"][data-chat="chat-1"][data-remote="open"]').click();
  const message = page.locator("#remote-chat textarea");
  const send = page.locator("#remote-chat .send");
  const original = "Hold this draft at " + width + "px.";
  await message.fill(original);
  await page.locator('[data-media-message][title="trail.png"]').click();
  const viewport = page.viewportSize();
  await page.setViewportSize(touch ? { width: 390, height: 440 } : { width: 980, height: 720 });
  await page.getByRole("button", { name: "Annotate" }).click();
  const editor = page.locator(".feedback[open]");
  await editor.locator("canvas").press("Enter");
  await editor.locator("textarea").fill("Check before sending.");
  const add = editor.locator(".add");
  const a = await add.boundingBox(), b = await send.boundingBox();
  const x = Math.round((Math.max(a.x, b.x) + Math.min(a.x + a.width, b.x + b.width)) / 2);
  const y = Math.round((Math.max(a.y, b.y) + Math.min(a.y + a.height, b.y + b.height)) / 2);
  const hit = (el, [x, y]) => el.contains(document.elementFromPoint(x, y));
  assert.ok(await add.evaluate(hit, [x, y]));
  const before = fixture.commands.length, uploads = fixture.uploads.length;
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await editor.waitFor({ state: "detached" });
  assert.ok(await send.evaluate(hit, [x + 3, y + 2]));
  if (touch) await page.touchscreen.tap(x + 3, y + 2);
  else {
    // The second press can start over Send and finish after the duplicate-tap window.
    await page.mouse.click(x + 3, y + 2, { delay: 600 });
    assert.ok(await message.isEditable(), "A held second press sent the draft on release");
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
  }
  assert.ok(await message.isEditable(), "The repeated Add click started sending the draft");
  const text = await message.inputValue();
  assert.ok(text.startsWith(original));
  assert.match(text, /Check before sending\.$/);
  assert.equal(fixture.uploads.length, uploads);
  assert.equal(fixture.commands.length, before);

  await page.setViewportSize(viewport);
  await send.click();
  await page.locator("#remote-feed .sent").filter({ hasText: original }).waitFor();
  assert.equal(fixture.uploads.length, uploads + 1);
  assert.equal(fixture.uploads.at(-1).name, "notes-trail.png");
  const sends = fixture.commands.slice(before).filter((c) => c.payload.type === "message.dispatch");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].machine, fixture.fedora.id);
  assert.equal(sends[0].payload.text, text);
  assert.equal(await message.inputValue(), "");
  console.log((touch ? "390px tap" : "980px click") + " repeated Add stayed local. Only the later Send uploaded and sent once.");
}
