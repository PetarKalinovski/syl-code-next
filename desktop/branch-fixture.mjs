import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const digest = (text) => createHash("sha256").update(text).digest("hex");
const actor = (login) => ({ login, id: "user_" + login, __typename: "User" });
const list = (...nodes) => ({ nodes, pageInfo: { hasNextPage: false } });

// The only executable on PATH is an offline gh. No network, tokens, signed-in home or system Git config.
const fake = `#!${process.execPath}
const fs = require("node:fs");
const path = __dirname + "/state.json";
const state = JSON.parse(fs.readFileSync(path));
const args = process.argv.slice(2);
if (args[0] !== "api" || args[1] !== "--hostname" || args[2] !== "github.com") process.exit(10);
const input = fs.readFileSync(0, "utf8");
const { query, variables } = input ? JSON.parse(input) : {};
const send = (value) => process.stdout.write(JSON.stringify(value));
const record = (command) => fs.appendFileSync(__dirname + "/requests", JSON.stringify({command, variables}) + "\\n");
if (state.offline) { console.error("private server detail"); process.exit(9); }
const repo = state.repository;
const pr = repo.pullRequests.nodes[0];
if (args[3] === "repos/studio/canvas/collaborators/cora/permission") {
  record("rights");
  if (state.duringFinalRead) {
    state.permissionChecked = true;
    fs.writeFileSync(path, JSON.stringify(state));
  }
  if (state.duringRights) {
    if (state.duringRights === "base") pr.baseRefOid = "d".repeat(40);
    if (state.duringRights === "viewer") state.viewer.id = "other";
    if (state.duringRights === "checks") pr.commits.nodes[0].commit.statusCheckRollup.state = "FAILURE";
    if (state.duringRights === "review") pr.latestReviews.nodes[0].state = "CHANGES_REQUESTED";
    if (state.duringRights === "deletion") repo.deleteBranchOnMerge = true;
    if (state.duringRights === "unknown deletion") delete repo.deleteBranchOnMerge;
    fs.writeFileSync(path, JSON.stringify(state));
  }
  send(state.rights);
} else if (args[3] === "repos/studio/canvas/collaborators/reader/permission") {
  record("reader");
  send({user:{login:"reader", node_id:"user_reader"}, permission:"read"});
} else if (args[3] !== "graphql" || !args.includes("--input")) process.exit(11);
else if (query.startsWith("query InspectBranch")) {
  record("inspect");
  if (variables.owner !== "studio" || variables.name !== "canvas") process.exit(12);
  if (state.permissionChecked) {
    const cwd = __dirname + "/Canvas";
    if (state.duringFinalRead === "project") {
      fs.renameSync(cwd, cwd + "-old");
      fs.mkdirSync(cwd);
    }
    if (state.duringFinalRead === "branch")
      require("node:child_process").execFileSync("/usr/bin/git", ["switch", "-q", "main"], { cwd });
    if (state.duringFinalRead === "edit") fs.writeFileSync(cwd + "/src/palette.js", "Changed locally");
  }
  if (!query.includes("deleteBranchOnMerge")) delete repo.deleteBranchOnMerge;
  send({data:{repository:repo,viewer:state.viewer}});
} else if (query.startsWith("mutation MergeReviewed")) {
  record("merge");
  if (!query.includes("expectedHeadOid:$head") || !query.includes("mergeMethod:MERGE") ||
      variables.id !== pr.id || variables.head !== pr.headRefOid) process.exit(13);
  if (state.result === "denied") { send({errors:[{message:"denied"}]}); process.exit(0); }
  if (state.result !== "unchanged") {
    const parents = { totalCount: 2, nodes: [{oid:pr.baseRefOid}, {oid:pr.headRefOid}] };
    if (state.result === "wrong base") parents.nodes[0].oid = "e".repeat(40);
    if (state.result === "wrong head") parents.nodes[1].oid = "f".repeat(40);
    if (state.result === "wrong count") parents.totalCount++;
    Object.assign(pr, { state:"MERGED", merged:true, closed:true, mergedBy:state.viewer,
      mergeCommit:{oid:"c".repeat(40), parents} });
    if (state.result === "wrong owner") pr.mergedBy = { ...state.viewer, id:"other" };
  }
  fs.writeFileSync(path, JSON.stringify(state));
  if (state.result === "lost") process.exit(14);
  send({data:{mergePullRequest:{pullRequest:pr}}});
} else if (query.startsWith("query VerifyClosure")) {
  record("verify");
  if (variables.number !== pr.number || variables.owner !== "studio" || variables.name !== "canvas") process.exit(15);
  if (state.result === "missing") process.exit(16);
  if (state.result === "open") pr.closed = false;
  if (state.result === "closed") Object.assign(pr, { state:"CLOSED", merged:false });
  if (state.result === "different") pr.mergeCommit.oid = "d".repeat(40);
  if (state.result === "moved") pr.headRefOid = "d".repeat(40);
  if (state.result === "unverified base") pr.mergeCommit.parents.nodes[0].oid = "a".repeat(40);
  if (state.result === "unknown owner") pr.mergedBy = null;
  send({data:{repository:{id:repo.id,pullRequest:pr}}});
} else process.exit(17);
`;

export async function withBranchFixture(exercise) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "syl-branch-")));
  const project = join(dir, "Canvas");
  const original = { ...process.env };
  try {
    mkdirSync(project);
    for (const key of Object.keys(process.env)) if (/^(GIT|GH|GITHUB)_/.test(key)) delete process.env[key];
    Object.assign(process.env, {
      HOME: dir, PATH: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: dir,
    });
    writeFileSync(join(dir, "gh"), fake, { mode: 0o700 });
    writeFileSync(join(dir, "requests"), "");
    const git = (...args) => execFileSync("/usr/bin/git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args,
    ], { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
    const path = join(project, "src", "palette.js");
    const commit = (name) => {
      writeFileSync(path, "export const accent = '" + name + "';\n");
      git("add", "src/palette.js");
      git("commit", "-qm", name);
    };
    git("init", "-q", "-b", "main");
    mkdirSync(join(project, "src"));
    commit("violet");
    const base = git("rev-parse", "HEAD");
    const origin = "git@github.com:studio/canvas.git";
    git("remote", "add", "origin", origin);
    git("update-ref", "refs/remotes/origin/main", base);
    const branch = "feature/palette";
    git("switch", "-qc", branch);
    commit("cerulean");
    const head = git("rev-parse", "HEAD");
    const reviewer = actor("cora");
    const owner = actor("studio");
    const checks = list({ __typename: "CheckRun", name: "Unit tests", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "StatusContext", context: "Desktop", state: "SUCCESS" });
    const tip = { oid: head, statusCheckRollup: { state: "SUCCESS", contexts: checks } };
    const review = { id: "approval1", state: "APPROVED", isMinimized: false, author: reviewer, commit: { oid: head } };
    const pr = {
      id: "pull_14", number: 14, state: "OPEN", closed: false, merged: false, isDraft: false,
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, autoMergeRequest: null,
      author: owner, headRefOid: head, headRefName: branch, headRepository: { id: "studio_canvas" },
      baseRefOid: base, baseRefName: "main", changedFiles: 1, files: list({ path: "src/palette.js", changeType: "MODIFIED" }),
      latestReviews: list(review), commits: list({ commit: tip }),
    };
    const state = {
      viewer: owner, rights: { user: { login: reviewer.login, node_id: reviewer.id }, permission: "write" },
      repository: { id: "studio_canvas", nameWithOwner: "studio/canvas", owner, viewerPermission: "ADMIN",
        mergeCommitAllowed: true, deleteBranchOnMerge: false, pullRequests: list(pr) },
    };
    const save = () => writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    const requests = () => readFileSync(join(dir, "requests"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
    const conflict = () => {
      git("switch", "-q", "main");
      commit("apricot");
      git("switch", "-q", branch);
      try { git("merge", "--no-edit", "main"); } catch (error) {
        if (!git("ls-files", "--unmerged").includes("src/palette.js")) throw error;
      }
    };
    function recordRun() {
      const scope = { head, base, target: "origin/main" };
      const key = digest(`{"base": "${base}", "head": "${head}", "target": "origin/main"}`);
      const write = (path, value) => {
        const data = typeof value === "string" ? value : JSON.stringify(value);
        writeFileSync(path, data, { mode: 0o600 });
        return digest(data);
      };
      const location = (path) => {
        const folder = join(project, ".git", path);
        mkdirSync(folder, { recursive: true });
        return folder;
      };
      const run = "a".repeat(32);
      const proof = write(join(location("verify"), head + ".json"), {
        ...scope, run, status: "passed", checks: [
          { kind: "check", command: "node --test", exit: 0 },
          { kind: "behavior", command: "node probe.mjs", exit: 0 },
        ], observations: ["Observed an updated palette"], gaps: [],
      });
      const records = location("conventions-v2/" + key);
      const report = join(records, "report.md");
      const record = write(join(records, "review.json"), {
        scope, action: "record", reviewer: "independent agent", verdict: "approve", evidence: proof,
        report: write(report, "Verdict: approve\nSummary: Reviewed the palette.\n## Important\nNone.\n"),
      });
      write(join(location("repo-flow/" + digest(branch)), "current.json"),
        { ...scope, phase: "published", id: run, branch, remote: digest(origin), proof, review: record });
      return report;
    }
    save();
    return await exercise({ dir, project, path, git, conflict, head, base, branch, recordRun, state, pr, tip, checks,
      review, save, requests });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    rmSync(dir, { recursive: true, force: true });
  }
}
