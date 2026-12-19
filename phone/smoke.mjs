import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { browser, phone, snap, noOverflow, errors } from "./touch.mjs";

try {
  for (const [width, height] of [
    [390, 812],
    [320, 640],
    [640, 320],
    [360, 400],
  ]) {
    const page = await phone(width, height);
    await page.route("**/*", (route) => {
      if (route.request().url().startsWith("file:")) return route.continue();
      errors.push("Preview made a network request");
      return route.abort();
    });
    await page.goto(pathToFileURL("dist/phone-demo.html").href);
    await page.locator(".chat").first().waitFor();
    await noOverflow(page);
    assert.equal(await page.locator("nav button svg").count(), 3);
    assert.ok(await page.locator("nav").evaluate((nav) => nav.scrollWidth <= nav.clientWidth + 1));
    await snap(page, "all-" + width);
    await page.getByRole("button", { name: "Fedora", exact: true }).tap();
    await page.locator("select").selectOption({ label: "Gallery" });
    assert.equal(await page.locator(".chat").count(), 2);
    await page.locator("input").fill("video");
    assert.equal(await page.locator(".chat").count(), 1);
    await snap(page, "filter-" + width);
    await page.locator(".chat").tap();
    await page.locator("article .assistant").first().waitFor();
    assert.match(await page.locator("#identity").innerText(), /Fedora/);
    await noOverflow(page);
    await snap(page, "read-" + width);
    await page.locator("#identity").tap();
    const details = page.locator("#chat-info");
    await details.waitFor();
    assert.equal(await details.locator("#info-project").innerText(), "Gallery");
    await snap(page, "info-" + width);
    await page.goBack();
    await details.waitFor({ state: "hidden" });
    assert.ok(await page.locator("#reader").isVisible());
    await page.goForward();
    await details.waitFor();
    await page.getByRole("button", { name: "Close chat details" }).tap();
    await page.waitForFunction(() => history.state?.reading && !history.state.action);
    assert.ok(await page.locator("#reader").isVisible());
    await page.locator("#back").tap();
    await page.locator("#inbox").waitFor();
    assert.equal(await page.locator("input").inputValue(), "video");
    assert.equal(await page.locator("select").inputValue(), "Gallery");
    assert.equal(await page.locator('[aria-pressed="true"]').innerText(), "Fedora");
    await page.locator("#clear").tap();
    await page.locator("input").fill("no match");
    await page.getByText("Clear filters").tap();
    assert.equal(await page.locator(".chat").count(), 5);
    await page.getByRole("button", { name: "Pi", exact: true }).tap();
    assert.match(await page.locator("#count").innerText(), /Offline/);
    await page.locator(".chat").first().tap();
    await page.locator("article .assistant").first().waitFor();
    assert.match(await page.locator("#identity").innerText(), /Pi · Offline/);
    assert.match(await page.locator("#identity").getAttribute("aria-description"), /Offline/);
    await page.goBack();
    await page.locator("#inbox").waitFor();
    await page.locator("#refresh").tap();
    await page.locator(".chat").first().waitFor();
    assert.equal(await page.locator(".chat").count(), 2);
    await page.close();
    console.log(
      width +
        " × " +
        height +
        " touch preview passed offline search, machine and project selection, saved messages, Back, reset and refresh.",
    );
  }

  const page = await phone(390, 770);
  const address = "https://gateway.example.test/syl-phone/phone.html";
  const html = await readFile("dist/phone.html", "utf8");
  assert.ok(!html.includes("Smooth out video playback"), "sample data leaked into gateway build");
  const same = { id: "worker:demo%2Fsame", title: "Camera <img> sync", project: "Media" };
  const others = Array.from({ length: 110 }, (_, i) => ({
    id: "other-" + i,
    title: "Camera " + i,
    project: "Media",
  }));
  const fedora = { id: "fedora-1", label: "Fedora", connected: false, chats: [...others, same] };
  const mac = { id: "mac", label: "MacBook", connected: true, chats: [same] };
  let machines = [fedora, mac];
  let deny = true,
    failRead = false;
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const reads = [];
  let attempts = 0;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.url() === address) return route.fulfill({ contentType: "text/html", body: html });
    if (req.method() !== "GET" || url.origin !== new URL(address).origin || req.headers().referer) {
      errors.push("unexpected request or referrer");
      return route.abort();
    }
    if (url.pathname === "/syl-phone/api/machines") {
      attempts++;
      if (deny) return route.fulfill({ status: 403, body: "private reason" });
      return route.fulfill({ json: { machines } });
    }
    if (url.pathname !== "/syl-phone/api/chat") {
      errors.push("unexpected path");
      return route.abort();
    }
    const machine = url.searchParams.get("machine"),
      id = url.searchParams.get("chat");
    reads.push([machine, id]);
    if (failRead) return route.fulfill({ status: 503, body: "private error" });
    if (id === "other-0") {
      started.resolve();
      await release.promise;
    }
    return route.fulfill({
      json: {
        messages: id === "other-1" ? [] : [{ role: "assistant", text: machine + " <img> " + id }],
      },
    });
  });
  await page.goto(address);
  await page.getByText(/isn’t authorized/).waitFor();
  assert.doesNotMatch(await page.locator("main").innerText(), /private reason/);
  deny = false;
  await page.getByText("Try again").tap();
  const search = page.locator("input");
  const fedoraTab = page.locator('[data-machine="fedora-1"]');
  await fedoraTab.waitFor();
  await search.fill("camera sync media");
  assert.equal(await page.locator(".chat").count(), 2);
  await search.fill("camera macbook");
  assert.equal(await page.locator(".chat").count(), 1);
  await search.fill("camera");
  await fedoraTab.tap();
  assert.equal(await page.locator(".chat").count(), 111);
  const last = page.locator(".chat").last();
  await last.scrollIntoViewIfNeeded();
  const scroll = () => page.locator("#results").evaluate((el) => el.scrollTop);
  const offset = await scroll();
  assert.ok(offset > 0);
  assert.deepEqual(reads, []);
  assert.equal(attempts, 2);
  await last.tap();
  await page.locator("article .assistant").waitFor();
  assert.equal(await page.locator(".assistant p").innerText(), "fedora-1 <img> " + same.id);
  assert.equal(await page.locator("img").count(), 0);
  assert.match(await page.locator("#identity").innerText(), /Fedora · Offline/);
  assert.equal(page.url(), address);
  await page.goBack();
  await page.locator("#inbox").waitFor();
  assert.equal(await scroll(), offset);
  assert.ok(await last.evaluate((el) => el === document.activeElement));
  assert.equal(await search.inputValue(), "camera");
  await page.goForward();
  await page.locator("article .assistant").waitFor();
  await page.locator("#back").tap();
  await page.locator("#inbox").waitFor();
  await page.locator(".chat").first().tap();
  await started.promise;
  const canceled = page.waitForEvent("requestfailed", (req) => req.url().includes("chat=other-0"));
  await page.locator("#back").tap();
  await page.locator('[data-machine="mac"]').tap();
  failRead = true;
  await page.locator(".chat").tap();
  await page.getByText("Retry", { exact: true }).waitFor();
  failRead = false;
  await page.getByText("Retry", { exact: true }).tap();
  await page.locator("article .assistant").waitFor();
  release.resolve();
  await canceled;
  assert.equal(await page.locator(".assistant p").innerText(), "mac <img> " + same.id);
  assert.deepEqual(reads, [
    ["fedora-1", same.id],
    ["fedora-1", same.id],
    ["fedora-1", "other-0"],
    ["mac", same.id],
    ["mac", same.id],
  ]);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.equal(await page.evaluate(() => JSON.stringify(history.state)), '{"reading":true}');
  await page.locator("#back").tap();
  await page.locator("#inbox").waitFor();
  // Forward after a filter change has no valid chat to reopen.
  const prior = reads.length;
  await fedoraTab.tap();
  await search.fill("Camera 2");
  await page.goForward();
  await page.locator("#inbox").waitFor();
  await page.locator(".chat").first().tap();
  await page.locator("article .assistant").waitFor();
  await page.goBack();
  assert.ok(await page.locator("#inbox").isVisible(), "one Back must restore the filtered list");
  assert.equal(await search.inputValue(), "Camera 2");
  assert.deepEqual(reads.slice(prior), [["fedora-1", "other-2"]]);

  // Tap a visible sliver directly. Locator.tap() would scroll it into view first.
  await search.fill("camera");
  const clipped = page.locator(".chat").nth(23);
  const point = await clipped.evaluate((el) => {
    const list = el.parentElement;
    const top = list.getBoundingClientRect().top;
    list.scrollTop += el.getBoundingClientRect().bottom - top - 27;
    const row = el.getBoundingClientRect();
    if (row.top >= top || row.bottom <= top) throw Error("Expected a partially visible row");
    return { x: row.left + row.width / 2, y: row.bottom - 12 };
  });
  const before = await scroll();
  await page.touchscreen.tap(point.x, point.y);
  await page.locator("article .assistant").waitFor();
  assert.deepEqual(reads.at(-1), ["fedora-1", "other-23"]);
  await page.locator("#back").tap();
  await page.locator("#inbox").waitFor();
  assert.equal(await scroll(), before, "partly visible row moved on Back");
  assert.ok(await clipped.evaluate((el) => el === document.activeElement));

  await page.goForward();
  await page.locator("article .assistant").waitFor();
  const beforeReload = reads.length;
  await page.reload();
  await fedoraTab.waitFor();
  assert.equal(await page.evaluate(() => history.state?.reading), undefined);
  assert.equal(reads.length, beforeReload);
  await page.locator('[data-machine="mac"]').tap();
  machines = [fedora, { ...mac, chats: [same, same] }];
  await page.locator("#refresh").tap();
  await page.locator(".notice").waitFor();
  assert.equal(await page.locator(".chat").count(), 0);
  await fedoraTab.tap();
  await page.locator(".chat").nth(1).tap();
  await page.getByText("No saved messages yet.").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#inbox").waitFor();
  machines = [mac];
  await page.locator("#refresh").tap();
  await page.locator('[data-machine="mac"]').waitFor();
  assert.equal(await page.locator(".chat").count(), 0, "missing machine silently switched");
  assert.match(await page.locator("#results").innerText(), /machine is unavailable/);
  await page.locator('[data-machine="mac"]').tap();
  assert.equal(await page.locator(".chat").count(), 1);
  await page.setViewportSize({ width: 320, height: 640 });
  const longName = "MacBook Pro in the upstairs studio on the shared network";
  machines = [
    { ...mac, label: longName },
    { ...fedora, label: longName, chats: [same] },
  ];
  await page.locator("#refresh").tap();
  await fedoraTab.waitFor();
  assert.ok((await fedoraTab.innerText()).startsWith("fedora-1"));
  assert.ok((await page.locator('[data-machine="mac"]').innerText()).startsWith("mac"));
  await page.getByRole("button", { name: "All", exact: true }).tap();
  const labels = page.locator(".chat small bdi:first-child");
  assert.equal(await labels.count(), 2);
  assert.ok((await labels.first().innerText()).startsWith("mac"));
  assert.ok((await labels.last().innerText()).startsWith("fedora-1"));
  await noOverflow(page);
  await snap(page, "names-320");
  await page.locator(".chat").last().tap();
  await page.locator("article .assistant").waitFor();
  assert.ok((await page.locator("#identity strong").innerText()).startsWith("fedora-1"));
  await snap(page, "identity-320");
  await noOverflow(page);
  await page.locator("#back").tap();
  await page.locator("#inbox").waitFor();
  const longFedora = "Studio development computer in the office";
  const longMac = "Studio development computer on the road";
  const project = "A workspace for photos, audio and the final video";
  const projectChat = { ...same, project };
  machines = [
    { ...fedora, connected: true, label: longFedora, chats: [projectChat] },
    { ...mac, id: "petars-macbook-pro", label: longMac, chats: [projectChat] },
    { id: "pi", label: "Home server", connected: false, chats: [projectChat] },
  ];
  await page.locator("#refresh").tap();
  await fedoraTab.waitFor();
  await snap(page, "destinations");
  assert.deepEqual(
    await labels.allTextContents(),
    ["Fedora", "MacBook", "Pi"],
    "long labels hid the machine",
  );
  assert.deepEqual(await page.locator("nav button").allTextContents(), [
    "All",
    "Fedora",
    "MacBook",
    "Pi",
  ]);
  assert.ok(
    await labels.evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
  );
  assert.equal(await page.locator(".chat .device.laptop").count(), 1);
  const searchBox = page.locator(".search input");
  await searchBox.fill("on the road");
  assert.deepEqual(await labels.allTextContents(), ["MacBook"]);
  await searchBox.fill("fedora-1");
  assert.deepEqual(await labels.allTextContents(), ["Fedora"]);
  await page.locator(".chat").tap();
  await page.locator("article .assistant").waitFor();
  assert.equal(await page.locator("#identity strong").innerText(), "Fedora");
  const editor = page.locator("textarea");
  assert.ok(
    await editor.evaluate((n) => n.rows === 1 && n.clientHeight <= 45),
    "empty editor grew for the machine name",
  );
  await editor.fill("Local phone draft");
  const requests = reads.length;
  const info = page.locator("#chat-info");
  await page.locator("#identity").tap();
  await info.waitFor();
  assert.ok((await info.innerText()).includes(longFedora));
  assert.ok((await info.innerText()).includes("fedora-1"));
  assert.ok((await info.innerText()).includes(project));
  assert.ok((await info.innerText()).includes(same.title));
  assert.equal(await info.locator("img").count(), 0);
  assert.ok(await info.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await snap(page, "details");
  await page.keyboard.press("Escape");
  await info.waitFor({ state: "hidden" });
  assert.equal(await editor.inputValue(), "Local phone draft");
  assert.ok(await page.locator("#reader").isVisible());
  await page.locator("#identity").tap();
  await info.getByRole("button", { name: "Show Fedora chats" }).tap();
  await page.locator("#inbox").waitFor();
  assert.equal(await fedoraTab.getAttribute("aria-pressed"), "true");
  assert.equal(await searchBox.inputValue(), "");
  assert.equal(await page.locator(".draft").count(), 1);
  assert.equal(reads.length, requests);
  await page.locator(".chat").tap();
  await page.locator("article .assistant").waitFor();
  assert.equal(await editor.inputValue(), "Local phone draft");
  await noOverflow(page);
  console.log(
    "Long shared names and identical chat IDs stayed distinct at 320 px. Full names and IDs were searchable. Details and browsing this computer kept the draft without extra reads.",
  );
  assert.deepEqual(errors, []);
  console.log(
    "The gateway build requested only saved reads. Verified 111 filtered chats, equal IDs on distinct machines, inert markup, denial and retry, cancellation, Back after Forward and reload, partial-row offset, focus, long duplicate names and missing machine recovery.",
  );
} finally {
  await browser.close();
}
