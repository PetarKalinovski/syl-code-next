# Syl Code Next

This is a new codebase. Use the existing Syl Code app as a reference for the left sidebar and the experience of closing and reopening chats. Keep the old app, its logo, and its data out of this checkout. The product has no final mark yet.

The orchestrator defines the branch base, behavior, owned files and acceptance checks. Each implementing agent returns its commit, evidence, and gaps. The orchestrator checks how the changes fit together and assigns one independent Codex reviewer following [the review rules](REVIEW.md). Use [repo-conventions](.agents/skills/repo-conventions/SKILL.md) for this workflow and [verify](.agents/skills/verify/SKILL.md) for evidence.

## Conventions

### Rules

- **Machine choice.** When creating a chat without a project, keep the selected computer. Use the Pi only when the user explicitly chooses it as the destination. If the target is unavailable, surface the problem and let the user choose. Losing a project or changing a model must never silently send work elsewhere.
- **Reversible closing.** When taking a chat out of the active list, keep it discoverable and let the user reopen the same conversation on its original machine. Clearing the sidebar must preserve history.
- **Checks.** When behavior changes, test the successful path and the relevant failure or reversal. Exercise the actual change with isolated data so evidence cannot come from a different path or touch a live chat.

### Commits and review

- **Ownership.** When assigning work, use one branch per agent and task. Run parallel writers only in isolated checkouts. In a shared checkout, hand it over cleanly between writers so one agent cannot commit another's work.
- **Scope.** When committing, keep one reviewable purpose per commit. Use a short conventional title such as `feat(chat): reopen a settled chat`. Keep convention edits separate so they can be reviewed against the prior rules.
- **Review.** Before publishing a change, get an independent Codex review of the tested commit against its base. Recheck after edits so the review covers what ships. Only the owner authorizes a push to `main` or a merge. Open a pull request only when requested.

### Verify before pushing

Run from the repository root with Node.js 22 or newer and any locked dependencies installed. These checks work offline.

```bash
node --test
```

The coordinator checks a clean commit with `node scripts/verify.mjs origin/main` with the agreed base in place of origin/main. This checks the committed range and writes local evidence. Use [verify](.agents/skills/verify/SKILL.md) for coverage and remaining gaps. A run with zero tests establishes no product behavior.

### Open questions

There is no established release process or application framework yet. Confirm those choices before documenting them as conventions.
