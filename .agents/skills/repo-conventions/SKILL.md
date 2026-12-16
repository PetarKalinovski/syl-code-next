---
name: repo-conventions
description: Coordinate Syl Code Next feature branches, check a change against its base, and obtain independent Codex review before publishing. Use for kickoff, convention changes, branch handoffs, or review.
---

# Syl Code Next conventions

Read [AGENTS.md](../../../AGENTS.md) and [REVIEW.md](../../../REVIEW.md). This project adapts the local Claude conventions workflow to Codex. It needs no user-wide Claude installation, review marker, or hook. The steps below are agent instructions. They do not enforce Git permissions.

## Complete the loop

For implementation work, derive acceptance examples from the task and proceed unless an ambiguity changes the outcome. Work through checks, a real behavior probe, independent review and fixes in one session. Handle ordinary findings without asking. Return to the owner for a genuine tradeoff, three unsuccessful rounds or a publication decision.

For nontrivial changes, verify the intended origin and check `repo-flow status` for ongoing work. Only when the user or host already trusts the repository, run `repo-flow policy --trusted`. If the runner is missing, trust is unknown or the repository is unenrolled, use the portable steps below and keep the work local. Respect local opt-outs. Delegated agents report to their coordinator without starting another run.

1. In an enrolled repository, read the installed flow guide at `~/.local/share/repo-conventions/v2/repo-conventions/references/flow.md`. Start on a clean dedicated branch with `repo-flow start --trusted`, the task, `--base` pointing to the agreed origin branch, observable `--accept` criteria, `--check 'node scripts/verify.mjs {base}'` and a separate `--exercise` command that asserts the behavior and prints observations. Use `--no-push` for local-only work or any publication restriction.
2. Commit small changes. Use `repo-flow advance --more` for intermediate commits and `repo-flow advance` on the candidate. In repair, fix the cause and advance a new commit. Use the same test before and after a fix. Use regression replay when feasible and explain any gaps.
3. In review, give the request file to one independent read-only Codex reviewer. Keep the unedited report outside the checkout. Submit it with `repo-flow submit --token TOKEN --report PATH`. Follow the resulting phase. Use `repo-flow status` after an interruption.
4. Approval can immediately publish the verified commit to the same feature branch through the trusted runner. Never bypass a failed push. At `awaiting_owner`, keep the result local. At `published`, report the branch, exact commit and evidence. Opening a PR, merging, updating a shared or default branch and deploying each require explicit owner authorization.

## Assign work

1. Check `git status -sb`, `git remote get-url origin` and `git branch -avv`. Identify the intended base and record its full commit ID. For dependent work specify the prerequisite branch and commit. Use the default branch for independent work once it contains the project setup.
2. Give each writer one branch, one outcome, owned paths, acceptance examples and the base. Separate independent changes. Coordinate shared interfaces before splitting the work. In a shared checkout wait for the writer's handoff and check the tree is clean before switching.
3. Ask the writer for the branch, commit, checks, actual observations and untested cases. The orchestrator coordinates publication under the owner's authorization. Keep unrelated changes out of the handoff.

## Check a branch

1. Resolve the base supplied for the task. Confirm the merge base and inspect the full proposed change, even if the branch is already tracking a remote branch. The upstream alone can omit earlier feature commits.
   ```bash
   git merge-base "$base" HEAD
   git log --oneline "$base"..HEAD
   git diff --stat "$base"...HEAD
   git diff "$base"...HEAD
   ```
2. Read the base version of AGENTS.md and any rules governing changed paths with `git show "$base":AGENTS.md`. If the base predates conventions, identify the approved bootstrap rules used. Review changes to the rules separately.
3. Follow [verify](../verify/SKILL.md). Investigate failures before rerunning. Report unknowns, including any unavailable environment. Keep evidence in the common Git directory. After two unsuccessful fixes test the premise before writing another. Escalate unresolved failures after three rounds.
4. Request a fresh, read-only Codex review. Supply the base and head IDs, repository path, acceptance criteria, applicable rules, prior findings and observed evidence. Leave out the author's reasoning. The reviewer should independently inspect the diff, run relevant safe checks and report only triggered rules. Use `node --test` for read-only checks. Run evidence writers only in an independent clone because linked worktrees share the same Git evidence directory. Reviewers do not edit, push or approve on behalf of the owner.
5. Check new duplication, single-use switches in shared code, stale instructions, unjustified dependencies, and claims beyond the evidence. A finding should name file and line, trigger, impact, remedy and severity. Separate introduced violations (`block`), judgment calls (`warn`) and pre-existing issues.
6. Report verification, findings and unresolved decisions. Fix blockers and repeat verification and independent review on the changed commit. Escalate unresolved tradeoffs to the owner. Before an authorized push confirm the reviewed commit still matches HEAD and use the explicit feature ref. Publication never implies permission to merge.

## Evolve the rules

First look for an API or type change that prevents the mistake, then static analysis or a focused test. A serious incident warrants an immediate regression test. For recurring judgment calls, check history for another example. Propose a rule describing when it applies, what to check and why. Exercise each new deterministic check on a broken example and a clean control. Prune redundant instructions. Keep ambiguous decisions with the reviewer. Ask the owner before adopting new conventions and commit them separately.
