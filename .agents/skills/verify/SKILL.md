---
name: verify
description: Verify a Syl Code Next branch offline and collect commit-specific evidence for review. Use when testing a feature, handing off a branch, or preparing to publish.
---

# Verify Syl Code Next

Use Node.js 22 or newer in a clean checkout. Install locked dependencies first when a package manifest is present. Identify the agreed target commit. Read the [project checks](../../../AGENTS.md#verify-before-pushing) and applicable [review rules](../../../REVIEW.md) from that base. Run its safe checks first, especially when this change edits the verifier.

## Check the exact change

The coordinator runs the verifier once per candidate, through the runner when enrolled. During review, use `node --test` for read-only checks. Use an independent clone to rerun evidence writers. A linked worktree shares the original evidence directory.

```bash
git status -sb
git rev-parse HEAD
node scripts/verify.mjs origin/main
```

Replace origin/main with the agreed base ID for dependent work. The verifier checks the committed range, runs tracked test/*.test.mjs suites and rejects empty or incomplete suites. When both chat modules exist, it exercises their interaction on three simulated machines. Check the reported suite names against the changed paths. A pass applies only to the recorded commands. Add direct checks for new behavior and any missing coverage. Report failures and investigate before rerunning.

## Exercise the affected paths

- **Skills and instructions.** Check the frontmatter names against the directory names, resolve relative links from the skill file, and run each documented command in a clean checkout. Check that a fresh reviewer can distinguish feature publication from owner-only decisions.
- **Routing.** Exercise the real resolver with two computers and a Pi. Start without a project from each computer, explicitly choose the Pi, then make the target unavailable. Check the actual destination or actionable error. Check that changing the project or model cannot silently pick a different machine.
- **Chat lists.** Close and reopen a conversation alongside a second one. Inspect both lists and compare the original identity, machine and history. Try matching chat IDs on different machines.
- **UI, when present.** Exercise the changed path and its reverse in an isolated client at phone and desktop widths. Capture relevant screens and console failures. Distinguish a resized browser from a real phone and simulated providers from real runs.

## Handoff

Return the runner's evidence path when using repo-flow. For a standalone check, use the actual JSON path printed by the verifier. It creates `verify/<head>.json` in the common Git directory when available. If a record exists, the new report uses `verify/<head>.<uuid>.json` and leaves the existing record intact. Include its observations and gaps. Record supplemental manual observations and review findings separately in `verify/<head>.md`. Exclude private chats, tokens and live user data. A clean checkout is required again after any fix. Reverify and review the new head.
