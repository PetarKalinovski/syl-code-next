---
name: verify
description: Verify a Syl Code Next branch offline and collect commit-specific evidence for review. Use when testing a feature, handing off a branch, or preparing to publish.
---

# Verify Syl Code Next

From the checkout root identify the agreed base commit. Set `base` to that commit for the commands below. Use the [project checks](../../../AGENTS.md#verify-before-pushing) from the base when present. For the first setup use the approved draft.

## Check the exact change

```bash
git status -sb
git rev-parse HEAD
git diff --check "$base"...HEAD
git diff --cached --check
git diff --check
node --test
```

Check that the expected test files ran. Count passed, failed and skipped tests separately. Inspect untracked files and any staged or working changes before claiming a commit was tested. A clean setup can have zero tests. A behavior change needs actual coverage.

## Exercise the affected paths

- **Skills and instructions.** Check the frontmatter names against the directory names, resolve relative links from the skill file, and run each documented command in a clean checkout. Check that a fresh reviewer can distinguish feature publication from owner-only decisions.
- **Routing.** Exercise the real resolver with two computers and a Pi. Start without a project from each computer, explicitly choose the Pi, then make the target unavailable. Check the actual destination or actionable error. Check that changing the project or model cannot silently pick a different machine.
- **Chat lists.** Settle and reopen a conversation alongside a second one. Inspect both lists and compare the original identity, machine and history. Try matching chat IDs on different machines.
- **UI, when present.** Exercise the changed path and its reverse in an isolated client at phone and desktop widths. Capture relevant screens and console failures. Distinguish a resized browser from a real phone and simulated providers from real runs.

## Handoff

Record the base, head, commands, results, observed behavior and untested cases in a Markdown file named for the full head ID under the following local directory.

```bash
git rev-parse --path-format=absolute --git-common-dir
```

Use its `verify/` subdirectory. Exclude tokens, private chats and screenshots containing personal data. Return the evidence path with the handoff. Unit tests alone cannot establish network delivery, persistence, or successful rendering.
