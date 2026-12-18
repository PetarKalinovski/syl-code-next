import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { lineChanges } from "../src/change-diff.mjs";
import { inspectCheckout, mergeReviewed, readPullRequest } from "../src/branch-review.mjs";

const stale = "The branch, project or review changed. Refresh before continuing.";
const denied = "Branch review requires a local project on this computer.";

export function attachBranchReviews({ win, contents, ipcMain, trusted, verifyGrant, reserveProject, dialog }) {
  async function confirmBranch({ message, detail, button, checkboxLabel }) {
    const answer = await dialog.showMessageBox(win, {
      type: "warning", message, detail, buttons: ["Cancel", button], defaultId: 0, cancelId: 0,
      ...(checkboxLabel && { checkboxLabel, checkboxChecked: false }),
    });
    return answer.response === 1 && (!checkboxLabel || answer.checkboxChecked === true);
  }

  let current;
  let generation = 0;
  let busy = false;
  function clear() {
    current = undefined;
    generation++;
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) clear();
  });
  contents.on("destroyed", clear);
  contents.on("render-process-gone", clear);

  ipcMain.handle("syl:branch", async (event, action, project, token, index, side) => {
    if (!trusted(event) || project?.machineId !== "local" ||
        !["inspect", "compare", "merge", "resolve", "close"].includes(action)) return { error: denied };
    if (action === "close") {
      if (current?.token === token) clear();
      return {};
    }
    if (busy) return { error: "Wait for the branch operation to finish." };
    const snapshot = current;
    if (action !== "inspect" && (!snapshot || token !== snapshot.token ||
        snapshot.grant.path !== project.path || snapshot.grant.root !== project.root)) return { error: stale };
    if (action !== "compare") clear();
    const request = generation;
    let release;
    const active = () => generation === request && trusted(event);
    async function verify() {
      const grant = await verifyGrant(project.root, project.path);
      if (!active() || (action !== "inspect" && !isDeepStrictEqual(snapshot.grant, grant))) throw new Error();
      return grant;
    }
    try {
      if (action === "inspect") {
        const grant = await verify();
        const local = await inspectCheckout(grant);
        if (local.error) return local;
        if (!isDeepStrictEqual(grant, await verify())) return { error: stale };
        const pull = await readPullRequest(local);
        if (!isDeepStrictEqual(grant, await verify())) return { error: stale };
        current = { grant, local, pull, token: randomUUID() };
        const { branch, head, changes, total, conflicts, operations, repository, run } = local;
        const { target, ...summary } = pull;
        return {
          branch, head, total, conflicts, operations, repository, localChecks: run?.checks,
          committed: local.committed,
          changes: changes.map(({ path, state, conflict, current, incoming }) => ({
            path, state, conflict, current, incoming,
          })),
          pull: summary, token: current.token, canMerge: Boolean(target),
        };
      }

      const { local, pull } = snapshot;
      const file = Number.isSafeInteger(index) && index >= 0 && local.changes[index];
      if (action === "compare") {
        if (!file?.guard) return { error: stale };
        const grant = await verify();
        const result = await inspectCheckout(grant, { expected: local, index, preview: true });
        await verify();
        if (result.error) return { error: result.error };
        return { diff: lineChanges(result.current, result.incoming) };
      }
      // Consume the review once. A declined or ambiguous operation requires fresh evidence.
      busy = true;
      const grant = await verify();
      release = reserveProject(grant.path);
      if (!release) return { error: "Wait for the current project edit to finish." };
      if (action === "resolve") {
        if (!file?.guard || !["2", "3"].includes(side)) return { error: stale };
        const choice = side === "2" ? "current" : "incoming";
        const allowed = await confirmBranch({
          message: "Use the " + choice + " version and stage this file?",
          detail: [
            grant.path, file.path, "Git " + choice + " blob " + file[choice],
            "Syl saves the working file and both sides in a private Git recovery folder. This replaces the entire file and stages your choice. It does not commit the merge.",
          ].join("\n\n"),
          button: "Use " + choice + " and stage",
        });
        if (allowed !== true) return { cancelled: true };
        await verify();
        return await inspectCheckout(grant, { expected: local, index, side });
      }

      if (!pull.target) return { error: stale };
      const allowed = await confirmBranch({
        message: "Merge " + local.repository + " #" + pull.number + " as @" + pull.target.login + "?",
        detail: [
          grant.path, local.branch + " → " + pull.base,
          "Reviewed commit " + local.head, "Target commit " + pull.baseOid,
          pull.review.summary + " · " + pull.checks.summary,
          "This creates a merge commit on GitHub and closes the pull request.",
        ].join("\n\n"),
        checkboxLabel: pull.review.source === "local"
          ? "I verified the local review came from an independent reviewer. I authorize this merge."
          : "As repository owner, I authorize this merge.",
        button: "Merge pull request",
      });
      if (allowed !== true) return { cancelled: true };
      await verify();
      if (!isDeepStrictEqual(local, await inspectCheckout(grant)) || !active()) return { error: stale };
      const checked = await readPullRequest(local);
      if (!isDeepStrictEqual(pull, checked) || !active()) return { error: stale };
      // GitHub can be slow. Recheck local state after the network round trip.
      if (!isDeepStrictEqual(local, await inspectCheckout(grant))) return { error: stale };
      await verify();
      return await mergeReviewed(local, checked, active);
    } catch {
      return { error: action === "inspect" ? "Use Open folder to choose this project again." : stale };
    } finally {
      release?.();
      if (action === "merge" || action === "resolve") busy = false;
    }
  });
}
