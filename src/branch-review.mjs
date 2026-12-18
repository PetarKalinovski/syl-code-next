import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { gitEnvironment } from "./git-clone.mjs";

const run = promisify(execFile);
const helper = fileURLToPath(new URL("./branch_git.py", import.meta.url));
const oid = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const login = (value) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(value);
const id = (value) => typeof value === "string" && /^[a-zA-Z0-9_=-]{1,128}$/.test(value);
const text = (value) => typeof value === "string" && value.length > 0 &&
  value.length < 1024 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

async function json(command, args, input, options) {
  const job = run(command, args, { maxBuffer: 2 * 1024 * 1024, timeout: 20_000, ...options });
  job.child.stdin.on("error", () => {});
  job.child.stdin.end(input && JSON.stringify(input));
  const value = JSON.parse((await job).stdout);
  if (!value || value.errors) throw new Error("Incomplete response.");
  return value;
}

export async function inspectCheckout(grant, change) {
  try {
    const result = await json("/usr/bin/python3", ["-I", "-S", "-B", "-X", "utf8", helper],
      { grant, ...change }, {
        // The helper bounds Git subprocesses. Never interrupt a file replacement.
        timeout: change?.side ? 0 : 20_000,
      });
    if (!result.error && !change && result.branch && !text(result.branch)) throw new Error();
    return result;
  } catch {
    return { error: change ? "Check the file and index before retrying." : "Couldn’t read this checkout." };
  }
}

const github = (path, body) => json("gh", ["api", "--hostname", "github.com", path,
  ...(body ? ["--method", "POST", "--input", "-"] : [])], body, { env: gitEnvironment() });

const inspect = `query InspectBranch($owner:String!, $name:String!, $branch:String!) {
  viewer { id login }
  repository(owner:$owner, name:$name) {
    id nameWithOwner owner { __typename id login } viewerPermission mergeCommitAllowed deleteBranchOnMerge
    pullRequests(headRefName:$branch, first:5, orderBy:{field:UPDATED_AT, direction:DESC}) {
      pageInfo { hasNextPage }
      nodes {
        id number state closed merged isDraft mergeable mergeStateStatus reviewDecision
        autoMergeRequest { mergeMethod }
        author { __typename login ... on User { id } }
        headRefOid headRefName headRepository { id } baseRefOid baseRefName
        changedFiles files(first:50) { nodes { path changeType } pageInfo { hasNextPage } }
        latestReviews(first:100) {
          pageInfo { hasNextPage }
          nodes { id state isMinimized commit { oid } author { __typename login ... on User { id } } }
        }
        commits(last:1) {
          nodes { commit { oid statusCheckRollup { state contexts(first:100) {
            pageInfo { hasNextPage }
            nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } }
          } } } }
        }
      }
    }
  }
}`;

const complete = (result) => result?.pageInfo?.hasNextPage === false && Array.isArray(result.nodes) &&
  result.nodes.every(Boolean);

function checkResults(pr, run) {
  const commits = pr.commits?.nodes;
  const tip = commits?.length === 1 && commits[0]?.commit;
  if (!tip || tip.oid !== pr.headRefOid) return { summary: "Head unavailable" };
  const rollup = tip.statusCheckRollup;
  if (rollup === null) return run ? { passed: true, summary: run.checks + " local checks passed" }
    : { summary: "No checks reported" };
  if (!complete(rollup?.contexts) || !rollup.contexts.nodes.length) return { summary: "Incomplete checks" };
  const checks = rollup.contexts.nodes.map((item) => item.__typename === "CheckRun"
    ? { name: item.name, state: item.status === "COMPLETED" ? item.conclusion : item.status }
    : item.__typename === "StatusContext" ? { name: item.context, state: item.state } : {});
  const passed = rollup.state === "SUCCESS" && checks.every(({ name, state }, i) => {
    const context = rollup.contexts.nodes[i];
    return text(name) && state === "SUCCESS" &&
      (context.__typename === "StatusContext" || context.status === "COMPLETED");
  });
  return { passed, checks, summary: passed ? checks.length + " passed" : "Incomplete or failed" };
}

const reviewStates = new Set(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"]);

async function independentReview(pr, repository, run, verified) {
  const latest = pr.latestReviews;
  if (!complete(latest) || !latest.nodes.every((review) =>
      id(review.id) && reviewStates.has(review.state) && typeof review.isMinimized === "boolean") ||
      new Set(latest.nodes.map((review) => review.id)).size !== latest.nodes.length)
    return { summary: "Incomplete reviews" };
  if (![null, "APPROVED"].includes(pr.reviewDecision) ||
      latest.nodes.some((review) => review.state === "CHANGES_REQUESTED")) {
    return { summary: pr.reviewDecision === "REVIEW_REQUIRED" ? "Required on GitHub" : "Changes requested" };
  }
  if (run) return { source: "local", record: run.record, summary: "Local repo-flow approval" };
  const candidates = latest.nodes.filter(({ author, state, isMinimized, commit, id: review }) =>
    state === "APPROVED" && isMinimized === false && id(review) && commit?.oid === pr.headRefOid &&
    author?.__typename === "User" && login(author.login) && id(author.id) &&
    pr.author?.__typename === "User" && id(pr.author.id) && author.id !== pr.author.id &&
    author.id !== repository.owner.id);
  if (!candidates.length) return { summary: "No independent approval on this commit" };
  for (const candidate of candidates) {
    const reviewer = { id: candidate.author.id, login: candidate.author.login };
    const decision = { source: "github", record: candidate.id, reviewer, summary: "Approved by @" + reviewer.login };
    if (verified) {
      if (isDeepStrictEqual(verified, decision)) return decision;
      continue;
    }
    const rights = await github(`repos/${repository.nameWithOwner}/collaborators/${reviewer.login}/permission`)
      .catch(() => null);
    if (rights?.user?.node_id !== reviewer.id || rights.user.login !== reviewer.login) break;
    if (["admin", "write", "maintain"].includes(rights.permission)) return decision;
    if (!["read", "triage", "none"].includes(rights.permission)) break;
  }
  return { summary: "Reviewer’s write access unverified" };
}

function stateOf(pr) {
  if (pr.closed === true && pr.merged === true && pr.state === "MERGED") return "Merged";
  if (pr.closed === true && pr.merged === false && pr.state === "CLOSED") return "Closed without merging";
  if (pr.closed === false && pr.merged === false && pr.state === "OPEN") {
    if (pr.isDraft === true) return "Draft";
    if (pr.isDraft === false) return "Open";
  }
  return "Unknown";
}

async function inspectPullRequest(local, verified) {
  if (!local.repository) return { reason: "No single GitHub origin for this checkout." };
  if (!local.branch || !oid(local.head)) return { reason: "Choose a branch with a commit first." };
  try {
    const [owner, name] = local.repository.split("/");
    const variables = { owner, name, branch: local.branch };
    const { data: { repository, viewer } } = await github("graphql", { query: inspect, variables });
    const pulls = repository.pullRequests;
    if (!id(repository.id) || repository.nameWithOwner.toLowerCase() !== local.repository.toLowerCase() ||
        !complete(pulls)) return { reason: "Couldn’t identify a unique pull request. Check GitHub." };
    const related = pulls.nodes.filter((pr) =>
      pr.headRefName === local.branch && pr.headRepository?.id === repository.id);
    const active = related.filter((pr) => pr.state === "OPEN");
    if (active.length > 1) return { reason: "Several open pull requests. Review them on GitHub." };
    const pr = active[0] ?? related[0];
    if (!pr) return { reason: "No pull request for this branch on origin." };
    if (!id(pr.id) || !Number.isSafeInteger(pr.number) || pr.number < 1 || !oid(pr.headRefOid) ||
        !oid(pr.baseRefOid) || !text(pr.baseRefName)) throw new Error();
    const same = local.head === pr.headRefOid;
    const run = same && local.run?.base === pr.baseRefOid && local.run.target === "origin/" + pr.baseRefName
      ? local.run : null;
    const checks = checkResults(pr, run);
    const review = await independentReview(pr, repository, run, verified);
    const state = stateOf(pr);
    const ownerVerified = repository.owner?.__typename === "User" && id(viewer?.id) &&
      viewer.id === repository.owner.id && login(viewer.login) && viewer.login === repository.owner.login &&
      viewer.login.toLowerCase() === owner.toLowerCase() && repository.viewerPermission === "ADMIN";
    const files = pr.files?.nodes?.map(({ path, changeType }) => ({ path, changeType })) ?? [];
    const conflicts = pr.mergeable === "CONFLICTING" ? "Conflicts on GitHub" :
      pr.mergeable === "MERGEABLE" ? "None on GitHub" : "Unknown on GitHub";
    const reason = state !== "Open" ? state === "Draft" ? "This pull request is a draft." : state
      : !same ? "The pull request head differs from the local commit."
      : local.total || local.conflicts || local.operations.length ? "Finish local changes before merging."
      : pr.mergeable !== "MERGEABLE" || pr.mergeStateStatus !== "CLEAN" || pr.autoMergeRequest !== null ||
        repository.mergeCommitAllowed !== true ? "GitHub hasn’t confirmed a clean, direct merge."
      : repository.deleteBranchOnMerge === true ? "Automatic branch deletion is on for this repository. Syl won’t merge this branch."
      : repository.deleteBranchOnMerge !== false ? "Syl couldn’t verify that automatic branch deletion is off on GitHub."
      : !ownerVerified ? "Only the signed-in personal repository owner can authorize a merge."
      : !checks.passed ? "Passing checks are required."
      : !review.source ? "A current independent approval is required."
      : !Number.isSafeInteger(pr.changedFiles) || pr.changedFiles < 1 ||
        pr.changedFiles !== files.length || !complete(pr.files) ||
        new Set(files.map((file) => file.path)).size !== files.length ||
        !files.every((file) => text(file.path) && text(file.changeType)) ? "Review the full file list on GitHub."
      : null;
    return {
      reason, number: pr.number, base: pr.baseRefName, baseOid: pr.baseRefOid, head: pr.headRefOid,
      state, checks, review, conflicts, files, total: pr.changedFiles,
      ...(reason ? {} : { target: { id: pr.id, repository: repository.id, owner: viewer.id, login: viewer.login } }),
    };
  } catch {
    return { reason: "GitHub unavailable. Check gh and your sign-in, then refresh." };
  }
}

export async function readPullRequest(local) {
  return inspectPullRequest(local);
}

const outcome = `id number headRefOid headRefName baseRefName state merged closed
  mergedBy { __typename login ... on User { id } }
  mergeCommit { oid parents(first:2) { totalCount nodes { oid } } }`;
const merge = `mutation MergeReviewed($id:ID!, $head:GitObjectID!) {
  mergePullRequest(input:{pullRequestId:$id, expectedHeadOid:$head, mergeMethod:MERGE}) {
    pullRequest { ${outcome} }
  }
}`;
const verify = `query VerifyClosure($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) { id pullRequest(number:$number) { ${outcome} } }
}`;

export async function mergeReviewed(local, pull, verifyCheckout) {
  // Pin the verified reviewer through the last PR read, then check local state.
  // Only the head is enforced atomically by the mutation.
  if (!pull.target || !isDeepStrictEqual(pull, await inspectPullRequest(local, pull.review)) ||
      await verifyCheckout() !== true)
    return { error: "The checkout, pull request or sign-in changed. Refresh before continuing." };
  const { number, target } = pull;
  const [owner, name] = local.repository.split("/");
  const merged = (pr) => pr?.id === target.id && pr.number === number && pr.headRefOid === local.head &&
    pr.headRefName === local.branch && pr.baseRefName === pull.base && stateOf(pr) === "Merged" &&
    pr.mergedBy?.__typename === "User" && pr.mergedBy.id === target.owner && pr.mergedBy.login === target.login &&
    oid(pr.mergeCommit?.oid) && pr.mergeCommit.parents?.totalCount === 2 &&
    isDeepStrictEqual(pr.mergeCommit.parents.nodes, [{ oid: pull.baseOid }, { oid: local.head }]);
  // A transport failure may arrive after the server merged. Read back once, never retry the write.
  const response = await github("graphql", {
    query: merge, variables: { id: target.id, head: local.head },
  }).catch(() => null);
  const accepted = response?.data?.mergePullRequest?.pullRequest;
  const status = await github("graphql", { query: verify, variables: { owner, name, number } }).catch(() => null);
  const repo = status?.data?.repository;
  const actual = repo?.pullRequest;
  if (repo?.id === target.repository && merged(accepted) && merged(actual) &&
      actual.mergeCommit.oid === accepted.mergeCommit.oid) return { merged: number };
  return { unverified: true, error: "Couldn’t verify the outcome for PR #" + number + ". Check GitHub before trying again." };
}
