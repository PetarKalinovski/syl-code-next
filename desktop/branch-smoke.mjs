import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachReviews } from "./change-review.mjs";
import { attachBranchReviews } from "./branch-ipc.mjs";
import { withBranchFixture } from "./branch-fixture.mjs";
import { fromHeader, headlessDesktop } from "./headless.mjs";

for (const width of [1170, 390]) {
  await withBranchFixture(async ({ project, dir, git, path, conflict, state, pr, checks, save, requests, head }) => {
    let allow = false;
    let intervene;
    const approvals = [];
    await headlessDesktop({
      width, profile: dir, choose: () => project,
      setup(bridge) {
        const { reserveProject } = attachReviews(bridge);
        bridge.dialog.showMessageBox = (_window, info) => {
          approvals.push(info);
          intervene?.();
          return { response: allow ? 1 : 0, checkboxChecked: allow };
        };
        attachBranchReviews({ ...bridge, reserveProject });
      },
    }, async ({ page, capture, snapshot }) => {
      const click = (s) => page.locator(s).click();
      const open = { click: () => fromHeader(page, "branch-review") };
      const panel = page.locator("#branch-review");
      const ready = () => panel.locator("[data-refresh]:enabled").waitFor();
      const content = (text) => panel.locator(".branch-card").filter({ hasText: text }).waitFor();
      const refresh = async () => {
        await click("#branch-review [data-refresh]");
        await ready();
      };
      const fits = async () => {
        for (const element of [panel, panel.locator(".branch-scroll"), panel.locator(".branch-card"),
          page.locator("main header")]) {
          assert.ok(await element.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        }
      };
      const draft = page.locator("#compose textarea");
      await click("header [data-action=more]");
      assert.equal(await page.getByRole("button", { name: "Review branch and pull request" }).count(), 0, "Without a project there is no branch");
      await page.keyboard.press("Escape");
      await click("[data-action=projects]");
      await click("[data-view=open]");
      await page.locator("#project-picker").waitFor({ state: "detached" });
      await draft.fill("Keep the warm colors, too.");
      assert.equal(requests().length, 0);
      await open.click();
      await content("Approved by @cora");
      await fits();
      assert.match(await panel.innerText(), /feature\/palette/);
      assert.match(await panel.innerText(), /src\/palette.js/);
      await capture("branch-review");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert.ok(await page.locator("header [data-action=more]").evaluate((el) => el === document.activeElement));
      assert.equal(await draft.inputValue(), "Keep the warm colors, too.");
      await open.click();
      await click("[data-merge]");
      await ready();
      assert.match(await panel.innerText(), /Cancelled/);
      assert.match(approvals[0].detail, new RegExp(head));
      assert.ok(approvals[0].checkboxLabel);
      allow = true;
      intervene = () => { state.repository.deleteBranchOnMerge = true; save(); };
      await click("[data-merge]");
      await ready();
      assert.equal(requests().filter((r) => r.command === "merge").length, 0);
      assert.match(await panel.innerText(), /Automatic branch deletion is on/);
      assert.equal(await panel.locator("[data-merge]").count(), 0);
      await fits();
      await capture("branch-deletion-enabled");
      delete state.repository.deleteBranchOnMerge;
      save();
      await refresh();
      assert.match(await panel.innerText(), /verify.*branch deletion/);
      assert.equal(await panel.locator("[data-merge]").count(), 0);
      await fits();
      await capture("branch-deletion-unknown");
      state.repository.deleteBranchOnMerge = false;
      save();
      await refresh();
      intervene = () => { checks.nodes[0].conclusion = "FAILURE"; save(); };
      await click("[data-merge]");
      await content("Incomplete or failed");
      assert.match(await panel.innerText(), /review changed/);
      assert.equal(requests().filter((r) => r.command === "merge").length, 0);
      intervene = undefined;
      await panel.locator("summary").filter({ hasText: "Check results" }).click();
      await capture("branch-stale-checks");
      checks.nodes[0].conclusion = "SUCCESS";
      state.result = "closed";
      save();
      await refresh();
      await click("[data-merge]");
      await ready();
      assert.match(await panel.innerText(), /Couldn’t verify/);
      assert.doesNotMatch(await panel.innerText(), /PR #14 merged and closed/);
      state.result = "merged";
      save();
      await refresh();
      await click("[data-merge]");
      await ready();
      assert.match(await panel.innerText(), /PR #14 merged and closed/);
      assert.equal(await panel.locator("[data-merge]").count(), 0);
      await capture("branch-merged");
      pr.mergeable = "CONFLICTING";
      save();
      conflict();
      const original = readFileSync(path, "utf8");
      const current = git("show", ":2:src/palette.js") + "\n";
      const incoming = git("show", ":3:src/palette.js") + "\n";
      await refresh();
      await content("1 local");
      await click("#branch-review [data-compare] summary");
      await content("cerulean");
      assert.match(await panel.innerText(), /apricot/);
      await fits();
      await capture("branch-conflict");
      allow = false;
      await click('[data-side="3"]');
      await ready();
      assert.equal(readFileSync(path, "utf8"), original);
      allow = true;
      intervene = () => writeFileSync(path, original + "// an edit while confirming\n");
      await click('[data-side="3"]');
      await ready();
      assert.match(readFileSync(path, "utf8"), /an edit while confirming/);
      assert.ok(git("ls-files", "--unmerged"));
      const edited = readFileSync(path, "utf8");
      intervene = undefined;
      await click('[data-side="3"]');
      await ready();
      const status = await panel.getByRole("status").innerText();
      const recovery = status.split("Recovery copies in ")[1];
      assert.equal(readFileSync(join(recovery, "working"), "utf8"), edited);
      assert.equal(readFileSync(join(recovery, "current"), "utf8"), current);
      assert.equal(readFileSync(join(recovery, "incoming"), "utf8"), incoming);
      assert.equal(readFileSync(path, "utf8"), incoming);
      assert.equal(git("show", ":src/palette.js") + "\n", incoming);
      assert.equal(git("ls-files", "--unmerged"), "");
      await fits();
      await capture("branch-recovery");
      await click("#branch-review [data-close]");
      await panel.waitFor({ state: "detached" });
      assert.equal(await draft.inputValue(), "Keep the warm colors, too.");
      assert.doesNotMatch(JSON.stringify(await snapshot()), /palette.js|syl-recovery|approval1/);
      console.log(width, "Opened a real local branch. Cancelled, blocked enabled or unknown automatic branch deletion, rejected a stale check, distinguished closed from merged, confirmed the pinned merge via fake gh. Cancelled a conflict choice, preserved a newer edit, staged one side and verified three recovery files. Draft retained.");
    });
  });
}
