# Try the Syl chat prototype

This browser demo uses sample folders. To work with real folders on this computer, see [the desktop instructions](../README.md#try-local-folders).

From the repository root, use Node.js 22.12 or newer and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Open [dist/syl.html](../dist/syl.html) in a browser. The single file works offline. Reload to restore the sample conversations. Messages and drafts exist only in this tab. Machines, answers, model choices, permissions and terminal output are simulated. Sending adds a message locally. It never invokes a provider or shell.

- **New chat** starts on the selected computer with **No project**. Pick a machine and a project before sending, or just write your message. A project’s plus button starts a chat there.
- Use **Add** beside **Projects**, or choose **No project** in a new chat. Choose a machine and use **Open folder** or **New folder**. Open a folder row to go deeper, tap a path segment to jump back, or use the up and home buttons. Confirm the current folder to open it.
- In **New folder**, type a name and choose **Create project** to finish in one step. For a deeper path, choose **Create & enter** for each parent. Choose **Use this folder** to start the project there, or type another name to create a project inside it. Only the final project appears in the sidebar. Closing the picker before confirming discards the new folders and keeps your draft.
- **Clone from Git** searches sample repositories by owner or name. Select a result or choose **Use a Git URL** and enter `owner/repo`, an HTTPS URL or a `git@host:owner/repo.git` address. You can change the destination and folder name before confirming. Every machine has its own simulated folder tree. The demo leaves your files and repositories untouched.
- Switching machines inside the picker previews the available projects. Cancel to keep the current draft and its original destination. To attach or detach a folder later, select the project name or **No project** in the chat header. Existing chats stay on their own machine.
- In an existing conversation, use the machine menu to start a separate chat. The original stays where it was. The Pi starts offline. Choose it explicitly, type a message and try reconnecting in the menu.
- Use **×** next to a saved chat to close it. On desktop, hover over a chat or focus it with the keyboard to reveal the button. On a phone, open the chat list from the top left.
- Find a chat in **Closed** or search across all machines. Use **Reopen** next to it or send a reply to return it to the active list. Closing keeps the conversation and its draft on the same machine.
- In the welcome screen example, change the light or expand the result. Open the demo terminal and enter `help` to try the sample commands.

## Search your GitHub repositories locally

With the GitHub CLI signed in to github.com, run `pnpm run build:github`. Open [dist/syl-github.html](../dist/syl-github.html) locally. This separate build includes a snapshot of the repository names accessible to the CLI account, including organization and collaborator repositories. Run the same command again to refresh it. A failed refresh leaves the previous file in place.

**Keep this file private.** It includes private repository names in plain text. The build sets owner-only permissions and Git ignores the output. It includes no credentials or repository contents. The folder browser and clone step still use demo data. For sharing, use the sample build from `pnpm run build`.

## Check the demo

Run `node --test` for the session and routing tests. After building, run `pnpm run smoke` with Playwright Chromium installed. If necessary, install the browser once with `pnpm exec playwright install chromium --only-shell`.

The smoke test loads the built file in offline Chromium using mouse and touch inputs at four primary viewport sizes and in a short landscape view. Set `SYL_SCREENSHOTS` to a directory to capture the sample screens. This does not test a real phone, network connection or provider.
