# Try the Syl chat prototype

From the repository root, use Node.js 22 or newer and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Open [dist/syl.html](../dist/syl.html) in a browser. The single file works offline. Reload to restore the sample conversations. Messages and drafts exist only in this tab. Machines, answers, model choices, permissions and terminal output are simulated. Sending adds a message locally. It never invokes a provider or shell.

- Start a chat from Fedora or MacBook Pro. Choose a project on that machine or leave **No project** selected. A project’s plus button starts directly in that project.
- In an existing conversation, use the machine menu to start a separate chat. The original stays where it was. The Pi starts offline. Choose it explicitly, type a message and try reconnecting in the menu.
- Use **×** next to a saved chat to close it. On desktop, hover over a chat or focus it with the keyboard to reveal the button. On a phone, open the chat list from the top left.
- Find a chat in **Closed** or search across all machines. Use **Reopen** next to it or send a reply to return it to the active list. Closing keeps the conversation and its draft on the same machine.
- In the welcome screen example, change the light or expand the result. Open the demo terminal and enter `help` to try the sample commands.

## Check the demo

Run `node --test` for the session and routing tests. After building, run `pnpm run smoke` with Playwright Chromium installed. If necessary, install the browser once with `pnpm exec playwright install chromium --only-shell`.

The smoke test loads the built file in offline Chromium using mouse and touch inputs at four primary viewport sizes and in a short landscape view. Set `SYL_SCREENSHOTS` to a directory to capture the sample screens. This does not test a real phone, network connection or provider.
