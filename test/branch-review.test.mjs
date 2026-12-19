import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withBranchFixture } from "../desktop/branch-fixture.mjs";
import { attachReviews } from "../desktop/change-review.mjs";
import { attachBranchReviews } from "../desktop/branch-ipc.mjs";
import { projectAccess } from "../desktop/projects.mjs";
import { inspectCheckout, mergeReviewed, readPullRequest } from "../src/branch-review.mjs";

async function fixture(check) {
  await withBranchFixture(async (repo) => {
    const { project: path } = repo;
    const contents = new EventEmitter();
    const access = projectAccess();
    const event = { sender: contents };
    const project = { path, root: await access.choose(path), machineId: "local" };
    await access.perform("open", path, path);
    const grant = await access.verifyGrant(path, path);
    let handler;
    const prompts = [];
    const owner = { allow: false };
    const reviews = attachReviews({ ipcMain: { handle() {} }, trusted: (value) => value === event });
    attachBranchReviews({
      contents, reserveProject: reviews.reserveProject, verifyGrant: access.verifyGrant, trusted: (value) => value === event,
      ipcMain: { handle(name, invoke) { assert.equal(name, "syl:branch"); handler = invoke; } },
      dialog: { async showMessageBox(_window, info) {
        prompts.push(info);
        await owner.intervene?.();
        return owner.allow === true ? { response: 1, checkboxChecked: true } : owner.allow || { response: 0 };
      } },
    });
    const invoke = (...args) => handler(event, ...args);
    const inspect = () => invoke("inspect", project);
    const merge = (view) => invoke("merge", project, view.token);
    const choose = (view, side, index = 0) => invoke("resolve", project, view.token, index, side);
    await check({ ...repo, project, grant, contents, owner, prompts, reviews, handler, invoke, inspect, merge, choose });
  });
}

test("branch review requires an explicitly granted local checkout, active trusted sender and live review", () =>
  fixture(async ({ contents, handler, invoke, inspect, merge, project, prompts, requests }) => {
    assert.ok((await handler({}, "inspect", project)).error);
    assert.ok((await invoke("inspect", { ...project, machineId: "pi" })).error);
    assert.ok((await invoke("inspect", { ...project, root: "/" })).error);
    assert.ok((await invoke("inspect", { ...project, path: project.path + "/src" })).error);
    assert.ok((await invoke("merge", project, "forged", true)).error);
    assert.equal(requests().length, 0);
    const view = await inspect();
    assert.ok(view.canMerge);
    assert.equal(view.pull.target, undefined);
    assert.ok((await invoke("merge", { ...project, path: "/" }, view.token)).error);
    await invoke("close", project, view.token);
    assert.ok((await merge(view)).error);
    const next = await inspect();
    contents.emit("did-start-navigation", { isMainFrame: true });
    assert.ok((await merge(next)).error);
    assert.equal(prompts.length, 0);
  }));

test("merge needs one owner decision per operation and verifies the exact merged and closed PR", () =>
  fixture(async ({ owner, prompts, inspect, merge, requests, head, git, base }) => {
    const view = await inspect();
    assert.equal(view.pull.state, "Open");
    assert.equal(view.pull.review.summary, "Approved by @cora");
    owner.allow = { response: 1 };
    assert.deepEqual(await merge(view), { cancelled: true });
    assert.ok((await merge(view)).error);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].defaultId, 0);
    assert.equal(prompts[0].cancelId, 0);
    assert.equal(prompts[0].checkboxChecked, false);
    assert.equal(prompts[0].buttons[0], "Cancel");
    owner.allow = { response: 1, checkboxChecked: false };
    assert.ok((await merge(await inspect())).cancelled);
    assert.match(prompts[0].message, /studio\/canvas #14 as @studio/);
    assert.ok(prompts[0].detail.includes(head) && prompts[0].detail.includes(base));
    assert.match(prompts[0].checkboxLabel, /owner/);
    assert.equal(requests().filter((r) => r.command === "merge").length, 0);
    owner.allow = true;
    const fresh = await inspect();
    assert.deepEqual(await merge(fresh), { merged: 14 });
    assert.ok((await merge(fresh)).error);
    assert.deepEqual(requests().slice(-2), [
      { command: "merge", variables: { id: "pull_14", head } },
      { command: "verify", variables: { owner: "studio", name: "canvas", number: 14 } },
    ]);
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal((await inspect()).canMerge, false);
  }));

test("unavailable, ambiguous, stale or failed evidence and unverified identities never expose a merge target", () =>
  fixture(async ({ grant, state, save, requests }) => {
    const local = await inspectCheckout(grant);
    const clean = structuredClone(state);
    for (const [name, change] of Object.entries({
      "offline": () => state.offline = true,
      "multiple PRs": (pr) => state.repository.pullRequests.nodes.push(pr),
      "wrong origin": () => state.repository.nameWithOwner = "studio/other",
      "another repo": (pr) => pr.headRepository.id = "elsewhere",
      "head moved": (pr) => pr.headRefOid = "f".repeat(40),
      "wrong check head": (pr) => pr.commits.nodes[0].commit.oid = "e".repeat(40),
      "closed without merge": (pr) => Object.assign(pr, { state: "CLOSED", closed: true }),
      "draft": (pr) => pr.isDraft = true,
      "queue": (pr) => pr.autoMergeRequest = {},
      "conflict": (pr) => pr.mergeable = "CONFLICTING",
      "unknown merge state": (pr) => pr.mergeStateStatus = "UNKNOWN",
      "wrong owner": () => state.viewer = { login: "studio", id: "other" },
      "organization": () => state.repository.owner.__typename = "Organization",
      "limited sign-in": () => state.repository.viewerPermission = "WRITE",
      "same author": (pr, review) => pr.author = review.author,
      "unrelated approval": (_, review) => review.commit.oid = "f".repeat(40),
      "dismissed": (_, review) => review.state = "DISMISSED",
      "bot": (_, review) => review.author.__typename = "Bot",
      "minimized": (_, review) => review.isMinimized = true,
      "changes requested": (pr) => pr.reviewDecision = "CHANGES_REQUESTED",
      "later objection": (pr) => pr.latestReviews.nodes.push({ state: "CHANGES_REQUESTED" }),
      "reviewer lost access": () => state.rights.permission = "read",
      "different reviewer": () => state.rights.user.node_id = "wrong",
      "incomplete reviews": (pr) => pr.latestReviews.pageInfo.hasNextPage = true,
      "failed check": (_, __, rollup) => rollup.contexts.nodes[0].conclusion = "FAILURE",
      "invalid check status": (_, __, rollup) => rollup.contexts.nodes[0].status = "SUCCESS",
      "missing file": (pr) => pr.files.nodes[0] = {},
      "incomplete files": (pr) => pr.files.pageInfo.hasNextPage = true,
      "pending check": (_, __, rollup) => rollup.contexts.nodes[1].state = "PENDING",
      "missing checks": (pr) => pr.commits.nodes[0].commit.statusCheckRollup = null,
      "incomplete checks": (_, __, rollup) => rollup.contexts.pageInfo.hasNextPage = true,
      "failed aggregate": (_, __, rollup) => rollup.state = "FAILURE",
    })) {
      Object.assign(state, structuredClone(clean), { offline: false });
      const pr = state.repository.pullRequests.nodes[0];
      change(pr, pr.latestReviews.nodes[0], pr.commits.nodes[0].commit.statusCheckRollup);
      save();
      const result = await readPullRequest(local);
      assert.equal(result.target, undefined, name);
      assert.ok(result.reason, name);
      assert.doesNotMatch(JSON.stringify(result), /private server detail/);
    }
    assert.equal(requests().filter((r) => r.command === "merge").length, 0);
  }));

test("automatic branch deletion must be explicitly off before offering a merge", () =>
  fixture(async ({ owner, prompts, inspect, merge, state, save, requests }) => {
    owner.allow = true;
    for (const setting of [true, undefined, null, "false", 0]) {
      state.repository.deleteBranchOnMerge = setting;
      save();
      const view = await inspect();
      assert.equal(view.canMerge, false, String(setting));
      assert.match(view.pull.reason, setting === true ? /Automatic branch deletion is on/ : /verify.*branch deletion/);
      assert.ok((await merge(view)).error);
    }
    assert.equal(prompts.length, 0);
    assert.equal(requests().filter(({ command }) => command === "merge").length, 0);
  }));

test("enabling or losing the branch deletion setting during owner confirmation stops the merge", () =>
  fixture(async ({ owner, inspect, merge, state, save, requests }) => {
    owner.allow = true;
    for (const setting of [true, undefined]) {
      state.repository.deleteBranchOnMerge = false;
      save();
      const view = await inspect();
      assert.ok(view.canMerge);
      owner.intervene = () => { state.repository.deleteBranchOnMerge = setting; save(); };
      const result = await merge(view);
      assert.equal(requests().filter(({ command }) => command === "merge").length, 0);
      assert.match(result.error, /changed/);
    }
  }));

test("a changed base, owner, review, check or branch deletion setting during reviewer verification stops the merge", () =>
  fixture(async ({ owner, state, save, inspect, merge, requests }) => {
    owner.allow = true;
    for (const change of ["base", "viewer", "checks", "review", "deletion", "unknown deletion"]) {
      delete state.duringRights;
      save();
      const ready = await inspect();
      assert.ok(ready.canMerge);
      owner.intervene = () => { state.duringRights = change; save(); };
      const result = await merge(ready);
      assert.equal(requests().filter(({ command }) => command === "merge").length, 0, change);
      assert.match(result.error, /changed/);
    }
  }));

for (const change of ["project", "branch", "edit"]) {
  test("the final PR read cannot race a local " + change + " change", () =>
    fixture(async ({ owner, state, save, inspect, merge, requests, project, git, path }) => {
      const ready = await inspect();
      assert.ok(ready.canMerge);
      owner.allow = true;
      owner.intervene = () => { state.duringFinalRead = change; save(); };
      const result = await merge(ready);
      if (change === "project") assert.ok(statSync(project.path + "-old").isDirectory());
      if (change === "branch") assert.equal(git("branch", "--show-current"), "main");
      if (change === "edit") assert.equal(readFileSync(path, "utf8"), "Changed locally");
      assert.equal(requests().filter(({ command }) => command === "merge").length, 0);
      assert.match(result.error, /changed/);
    }));
}

test("an independent writer can approve alongside a reader in either order", () =>
  fixture(async ({ owner, pr, state, save, inspect, merge, requests }) => {
    const writer = pr.latestReviews.nodes[0];
    const reader = { ...writer, id: "other", author: { __typename: "User", login: "reader", id: "user_reader" } };
    for (const approvals of [[reader, writer], [writer, reader]]) {
      pr.latestReviews.nodes = approvals;
      save();
      const ready = await inspect();
      assert.ok(ready.canMerge);
      assert.equal(ready.pull.review.record, writer.id);
    }
    owner.allow = true;
    pr.latestReviews.nodes = [reader, writer];
    save();
    const ready = await inspect();
    owner.intervene = () => { state.rights.permission = "read"; save(); };
    assert.match((await merge(ready)).error, /changed/);
    assert.equal(requests().filter(({ command }) => command === "merge").length, 0);
    state.rights.permission = "write";
    owner.intervene = undefined;
    save();
    assert.deepEqual(await merge(await inspect()), { merged: 14 });
  }));

test("partial reviews and duplicate paths cannot authorize a merge", () =>
  fixture(async ({ owner, state, save, inspect, merge, requests }) => {
    owner.allow = true;
    const clean = structuredClone(state);
    for (const change of [
      (pr) => pr.latestReviews.nodes.push({}),
      (pr) => pr.latestReviews.nodes.push({ id: "other", state: "UNKNOWN" }),
      (pr) => { pr.files.nodes.push({ ...pr.files.nodes[0] }); pr.changedFiles++; },
    ]) {
      Object.assign(state, structuredClone(clean));
      change(state.repository.pullRequests.nodes[0]);
      save();
      const view = await inspect();
      assert.equal(view.canMerge, false);
      assert.ok((await merge(view)).error);
    }
    assert.equal(requests().filter(({ command }) => command === "merge").length, 0);
  }));

test("merge reads back exactly once even after a refused, non-merged, ambiguous or lost response", () =>
  fixture(async ({ grant, state, save, requests }) => {
    const local = await inspectCheckout(grant);
    const pull = await readPullRequest(local);
    for (const result of ["denied", "unchanged", "lost", "missing", "open", "closed", "different", "moved",
      "wrong base", "wrong head", "wrong count", "wrong owner", "unverified base", "unknown owner"]) {
      state.result = result;
      save();
      const before = requests().length;
      const outcome = await mergeReviewed(local, pull, () => true);
      assert.ok(outcome.unverified && !outcome.merged, result);
      assert.deepEqual(requests().slice(before).map((r) => r.command), ["inspect", "merge", "verify"]);
    }
  }));

test("owner authorization is bound to the current PR, head, base, checks, reviewer, sign-in and origin", () =>
  fixture(async ({ git, owner, inspect, merge, state, save, requests }) => {
    const clean = structuredClone(state);
    owner.allow = true;
    for (const change of [
      (pr) => pr.number++, (pr) => pr.id = "other", (pr) => pr.headRefOid = "1".repeat(40),
      (pr) => pr.baseRefOid = "2".repeat(40), (pr) => pr.baseRefName = "other",
      (pr) => pr.commits.nodes[0].commit.statusCheckRollup.state = "FAILURE",
      (pr) => pr.latestReviews.nodes[0].id = "another",
      () => state.rights.permission = "read", () => state.viewer.id = "different",
      () => git("remote", "set-url", "origin", "https://github.com/studio/canvas.git"),
    ]) {
      Object.assign(state, structuredClone(clean));
      save();
      const ready = await inspect();
      assert.ok(ready.canMerge);
      owner.intervene = () => { change(state.repository.pullRequests.nodes[0]); save(); };
      assert.match((await merge(ready)).error, /changed/);
    }
    const active = await inspect();
    owner.intervene = () => git("commit", "--allow-empty", "-qm", "changed head");
    assert.match((await merge(active)).error, /changed/);
    assert.equal(requests().filter((r) => r.command === "merge").length, 0);
  }));

test("matching local repo-flow proof needs separate owner attestation and does not excuse stale or failing checks", () =>
  fixture(async ({ owner, inspect, merge, pr, tip, recordRun, prompts, requests, save }) => {
    pr.latestReviews.nodes = [];
    const rollup = tip.statusCheckRollup;
    tip.statusCheckRollup = null;
    save();
    assert.equal((await inspect()).canMerge, false);
    const report = recordRun();
    const view = await inspect();
    assert.ok(view.canMerge);
    assert.match(view.pull.checks.summary, /2 local/);
    assert.equal(view.pull.review.source, "local");
    assert.ok((await merge(view)).cancelled);
    assert.match(prompts[0].checkboxLabel, /independent reviewer/);
    tip.statusCheckRollup = { ...rollup, state: "PENDING" };
    save();
    assert.equal((await inspect()).canMerge, false);
    tip.statusCheckRollup = null;
    save();
    owner.allow = true;
    owner.intervene = () => writeFileSync(report, "Verdict: changes requested\n");
    assert.match((await merge(await inspect())).error, /changed/);
    assert.equal((await inspect()).canMerge, false);
    assert.equal(requests().filter((r) => r.command === "merge").length, 0);
    recordRun();
    owner.intervene = undefined;
    assert.deepEqual(await merge(await inspect()), { merged: 14 });
  }));

test("a conflict choice stages one exact side and preserves the other side, working content and unrelated edits", () =>
  fixture(async ({ conflict, path, project, git, inspect, invoke, choose, owner, prompts }) => {
    conflict();
    const other = join(project.path, "unrelated.md");
    writeFileSync(other, "Earlier stage\n");
    git("add", "unrelated.md");
    writeFileSync(other, "Later edit\n");
    const original = readFileSync(path, "utf8");
    const local = git("show", ":2:src/palette.js");
    const incoming = git("show", ":3:src/palette.js");
    const index = join(project.path, ".git", "index");
    const before = readFileSync(index);
    const view = await inspect();
    assert.equal(view.conflicts, 1);
    assert.equal(view.total, 2);
    assert.equal(view.canMerge, false);
    assert.equal(view.changes[0].path, "src/palette.js");
    assert.doesNotMatch(JSON.stringify(view), /cerulean|apricot/);
    assert.ok((await invoke("compare", project, view.token, 1)).error);
    const compared = await invoke("compare", project, view.token, 0);
    assert.deepEqual(compared.diff.rows.map((row) => row.text), [local, incoming]);
    assert.equal(prompts.length, 0);
    assert.ok((await choose(view, "2")).cancelled);
    assert.match(prompts[0].detail, /src\/palette.js/);
    assert.deepEqual(readFileSync(index), before);
    assert.equal(readFileSync(path, "utf8"), original);
    owner.allow = true;
    assert.ok((await choose(view, "2")).error);
    assert.ok((await choose(await inspect(), "1")).error);
    assert.ok((await choose(await inspect(), "2", 1)).error);
    const result = await choose(await inspect(), "2");
    assert.equal(result.resolved, "src/palette.js");
    assert.equal(readFileSync(path, "utf8"), local + "\n");
    assert.equal(git("show", ":src/palette.js"), local);
    assert.equal(git("show", ":unrelated.md"), "Earlier stage");
    assert.equal(readFileSync(other, "utf8"), "Later edit\n");
    assert.equal(statSync(result.recovery).mode & 0o777, 0o700);
    for (const [name, content] of [["working", original], ["current", local + "\n"], ["incoming", incoming + "\n"]]) {
      assert.equal(readFileSync(join(result.recovery, name), "utf8"), content);
    }
    assert.equal((await inspect()).canMerge, false);
  }));

test("changes to a file or folder and a competing Git lock prevent resolution without losing data", () =>
  fixture(async ({ conflict, path, project, git, inspect, choose, owner, dir }) => {
    conflict();
    const lock = join(project.path, ".git", "index.lock");
    const before = git("ls-files", "--unmerged");
    owner.allow = true;
    owner.intervene = () => writeFileSync(path, "Newer changes\n");
    assert.ok((await choose(await inspect(), "3")).error);
    assert.equal(readFileSync(path, "utf8"), "Newer changes\n");
    owner.intervene = () => writeFileSync(lock, "My lock");
    assert.ok((await choose(await inspect(), "2")).error);
    assert.equal(readFileSync(lock, "utf8"), "My lock");
    renameSync(lock, join(dir, "lock"));
    owner.intervene = () => {
      renameSync(join(project.path, "src"), join(dir, "elsewhere"));
      symlinkSync(join(dir, "elsewhere"), join(project.path, "src"));
    };
    assert.ok((await choose(await inspect(), "3")).error);
    assert.equal(readFileSync(path, "utf8"), "Newer changes\n");
    assert.equal(git("ls-files", "--unmerged"), before);
    assert.equal(readdirSync(join(project.path, ".git")).some((name) => name.startsWith("syl-recovery-")), false);
    assert.equal((await inspect()).changes.some((file) => file.current), false);
  }));

test("a replaced project or navigation during the owner decision invalidates a merge", () =>
  fixture(async ({ project, contents, owner, inspect, merge, requests }) => {
    owner.allow = true;
    owner.intervene = () => contents.emit("render-process-gone");
    assert.ok((await merge(await inspect())).error);
    owner.intervene = () => {
      renameSync(project.path, project.path + "-old");
      mkdirSync(project.path);
    };
    assert.ok((await merge(await inspect())).error);
    assert.equal(requests().filter((r) => r.command === "merge").length, 0);
  }));

test("branch actions and local agent edits cannot race one another, and cancellation releases the project", () =>
  fixture(async ({ grant, inspect, merge, reviews, prompts, owner }) => {
    const start = () => reviews.begin(grant, new AbortController().signal);
    const edit = await start();
    assert.match((await merge(await inspect())).error, /Wait/);
    assert.equal(prompts.length, 0);
    edit.release();
    owner.intervene = async () => {
      await assert.rejects(start(), /Wait/);
      assert.equal(reviews.reserveProject(grant.path + "/src"), undefined);
    };
    assert.ok((await merge(await inspect())).cancelled);
    (await start()).release();
  }));

test("no remote or sign-in still shows committed files and working changes without sending local URLs", () =>
  fixture(async ({ inspect, path, git, requests, state, save }) => {
    git("remote", "set-url", "origin", "https://user:credential@example.invalid/team/project.git");
    writeFileSync(path, "Unstaged edit\n");
    const local = await inspect();
    assert.equal(local.repository, null);
    assert.equal(local.committed.target, "origin/main");
    assert.deepEqual(local.committed.files, [{ path: "src/palette.js", state: "M" }]);
    assert.equal(local.changes[0].state, " M");
    assert.equal(local.canMerge, false);
    assert.equal(requests().length, 0);
    assert.doesNotMatch(JSON.stringify(local), /credential|example.invalid|Unstaged edit/);
    git("remote", "set-url", "origin", "https://github.com/studio/canvas.git");
    state.offline = true;
    save();
    const offline = await inspect();
    assert.match(offline.pull.reason, /unavailable/);
    assert.equal(offline.committed.total, 1);
    git("remote", "set-url", "--push", "origin", "git@github.com:other/canvas.git");
    assert.equal((await inspect()).repository, null);
  }));

test("a registered task checkout needs its own folder grant and a matching Git back-reference", () =>
  fixture(async ({ dir, project, path, invoke, git, head }) => {
    const child = join(dir, "Task");
    const metadata = join(project.path, ".git", "worktrees", "task-fixture");
    mkdirSync(join(child, "src"), { recursive: true });
    mkdirSync(metadata, { recursive: true });
    git("update-ref", "refs/heads/syl/task-fixture", head);
    writeFileSync(join(child, "src/palette.js"), readFileSync(path));
    writeFileSync(join(child, ".git"), "gitdir: " + metadata + "\n");
    writeFileSync(join(metadata, "HEAD"), "ref: refs/heads/syl/task-fixture\n");
    writeFileSync(join(metadata, "index"), readFileSync(join(project.path, ".git", "index")));
    writeFileSync(join(metadata, "commondir"), "../..\n");
    const back = join(metadata, "gitdir");
    writeFileSync(back, join(child, ".git") + "\n");
    assert.ok((await invoke("inspect", { ...project, root: child, path: child })).error);
    const access = projectAccess();
    await access.choose(child);
    await access.perform("open", child, child);
    const grant = await access.verifyGrant(child, child);
    const local = await inspectCheckout(grant);
    assert.equal(local.branch, "syl/task-fixture");
    assert.equal(local.head, head);
    assert.equal(local.total, 0);
    writeFileSync(back, join(project.path, ".git") + "\n");
    assert.ok((await inspectCheckout(grant)).error);
  }));

test("inspection does not invoke project clean filters or write to the index", () =>
  fixture(async ({ inspect, project, path, git }) => {
    const index = join(project.path, ".git", "index");
    const before = readFileSync(index);
    git("config", "filter.local.clean", "echo should-not-run > filter-marker && /bin/cat");
    git("config", "filter.local.required", "true");
    writeFileSync(join(project.path, ".gitattributes"), "*.js filter=local\n");
    writeFileSync(path, "A local change\n");
    const view = await inspect();
    assert.equal(view.total, 2);
    assert.equal(view.canMerge, false);
    assert.equal(readdirSync(project.path).includes("filter-marker"), false);
    assert.deepEqual(readFileSync(index), before);
  }));
