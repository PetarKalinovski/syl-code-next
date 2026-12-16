# Syl Code Next

A chat workspace for coding across your own machines. The first thing you should be able to tell from any chat is where the next message will run.

This is an independent codebase. The following describes product direction. It does not describe a shipping app.

## What belongs in Syl

Start with the tasks people used Syl for. Consider the changes made after the fork first, including small fixes that made the app reliable. Look further back when an earlier interaction worked well. Describe the task and one failure the new version must avoid. Preserve what made the task easier and design the interaction afresh.

### Behaviors worth keeping

- **A left sidebar you can come back to.** Group chats under projects, show meaningful drafts, and keep active work and requests for attention easy to find. Give a running child a place under its parent. When it finishes, keep the result in the chat.
- **A reversible way to finish.** Settle a chat to clear it from the active list. It stays searchable. Reopening it or receiving a new message should restore the same conversation on the same machine. Closing a panel or pressing Escape should take one step back without settling the chat.
- **A way to direct work.** Queue a message, steer an ongoing turn, or deliberately stop it and send a replacement. Distinguish these actions. When a child works on a branch, show its status, result and conflicts in the parent. A child cannot gain broader permissions. A failed delivery should leave its report available for retry.
- **A terminal when needed.** Open it in the current workspace and preserve scrollback across reconnects. Keep it one action away without reserving a permanent right sidebar.

### Redesign around the task

| Task | What the person should be able to do |
| --- | --- |
| Start a chat | Choose a computer and start immediately. **No project** means no attached folder. Changing context level, provider or model must never select the Pi. Pick the Pi explicitly to work there. If the target goes offline, show it and ask where to continue. |
| Open a project | Choose the machine once, then open a folder, create one or clone a repository. Make the destination clear before creating anything. Allow a projectless chat to become a project later. |
| Continue on a phone | Find a chat across machines with one search. Show its host before opening and while typing. Distinguish a live conversation from a saved offline record. Keep unsent text and attachments through disconnects. |
| Use another device | Opening a Fedora chat on a Mac should leave execution on Fedora. Moving work to the Mac is a separate choice. Show what can transfer and what stays on the original host before asking for confirmation. |
| Inspect a result | Open remote images reliably, seek in videos, and send a note about a specific region or frame back to its chat. Show code changes in context. Let the editor take more space only when requested. |
| Control a machine | Make connection expiry and disconnect easy to find. For remote control, show who is driving, how to give control back, and which way clipboard text will go. |

### Consider separately

Consider account-specific model catalogs and usage, voice input and calls, per-chat context levels, paired devices, local diagnostics, themes, and macOS and Linux installation. Evaluate editor and Computer features independently of the tabs they occupied. A preference for fewer prompts is separate from permission to act.

When home sync was configured and enabled, the fork could queue chat and project lists, individual user and assistant message text, usage events and selected settings for the Pi. See `sylHome.ts` and `SylThreadReports.ts` in the original server. Work out what data a handoff needs, what to send over the tailnet and what can stay on the host. Keep offline reading, live remote control and moving a conversation distinct.

Leave out the old logo and visual shell. Use the name alone until a new identity is chosen. Avoid a permanent tool rail, a mandatory editor mode, automatic Pi routing, and assuming every device needs a copy of every conversation.

## Where to look for precedent

The IDs below belong to the original repositories. Look up behavior and failure cases there before designing the corresponding feature here.

| Reference | What to inspect |
| --- | --- |
| Syl Code, T3 base `bc0f04da94` | The user guides for the sidebar, composer, terminal, remote access and portable handoffs. Provider context handoff and moving a workspace are different operations. |
| Syl Code, first fork change `63de797595` through `4bb490166f` | Start with `SYL-PATCHES.md` and the later commits. Inspect drafts (`996021ceb1`), child work (`d5324825bd`), permission inheritance (`f16a90bcd3`), report delivery (`cb220f8695`), queue interruption (`1fe825a44a`) and frame notes (`3e88a623d0`). Treat forced Pi routing (`4f11a91ade`) as a regression to prevent. |
| Subsequent Syl Code changes through `c0785256ba` | Inspect project selection, the chat header, compact controls, media and clipboard recovery. |
| Syl Hermes, `b347bf9` and `5421429` | Check stale search responses and how the phone opens live chats while retaining offline records. |

## Working here

Read [the project rules](AGENTS.md) before starting a branch. Use [repo-conventions](.agents/skills/repo-conventions/SKILL.md) to coordinate writers and independent review, and [verify](.agents/skills/verify/SKILL.md) to record what actually ran.
