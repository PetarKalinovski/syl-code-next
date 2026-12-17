# Syl Code Next

A fresh start for Syl Code. Chat across your machines with explicit control of where work runs.

## Start the desktop app

Use Node.js 22.12 or newer and pnpm 12. Folder creation and its tests also use the standard library in `/usr/bin/python3` (available with the command line developer tools on macOS). From the repository root run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm run desktop
```

On a Mac, you can also double-click [Syl Code Next.command](desktop/Syl%20Code%20Next.command) after setup. This launches a development window with a separate profile. It does not replace the installed Syl Code app.

**Choose project** in a new chat, or **Add** in the sidebar, opens the picker. **Open folder** and **New folder** both start with the system folder chooser. Pick a directory you trust. Browse inside it using the rows and breadcrumbs. Use **Change location** to pick a different starting directory.

- **Open folder** uses the current folder without writing to it.
- **Create & enter** plans a subfolder. Repeat to go deeper. **Create project** or Enter in the name field creates the selected path on this computer. Only the last folder becomes a project. Cancel before confirming to leave the disk and draft unchanged.
- **Clone from Git** searches the repositories available to the signed-in GitHub CLI account on this computer, including shared and organization repositories. Use **Refresh** after changing accounts. **Use a Git URL** also works when listing is unavailable. A GitHub selection or `owner/repo` uses the GitHub CLI sign-in when available. An explicit HTTPS or `git@host:path` address keeps the normal Git credentials. Leave credentials out of the URL.
- Choose a parent folder, adjust the new folder name and check the full path before you press **Clone repository**. You can cancel a running clone. Git needs noninteractive access to the remote. If prompted to check access, set up `gh auth login` for GitHub or your usual Git or SSH credentials for that host outside Syl, then try again.
- If the app encounters a conflict, it stops without overwriting existing files. A failure partway through can leave already-created folders on disk. The picker skips symbolic links. Avoid directories other processes are actively replacing.

Desktop projects are local to this computer. Chats, drafts, closed chats, recent projects and the last selection return on the next launch. The terminal is still a simulation. Created directories remain on disk.

### Ask a coding agent

Choose **Codex** or **Claude Code** below the message field. Install and sign in to the corresponding CLI on this computer first. This build uses its default model in read-only mode. It was tested with Codex CLI 0.177.1 and Claude Code 2.1.308. The launcher searches Homebrew, the local user bin directory and your PATH.

Send starts a fresh CLI process in the selected project. Without a project it starts in a private temporary folder on this computer. The selected service receives your new text, up to 20 recent messages from this chat (up to 32,768 characters), and context its CLI gathers. Switching providers or projects keeps the same chat history. Start a new chat to keep contexts separate. The temporary folder sets the working directory. It does not isolate the CLI from all files it can read.

Switch chats while an answer is pending or use **Stop** to cancel. Completed replies stay with the original chat. If a request fails, is stopped or the app closes, your message remains a draft for retry. No request is sent automatically on restart.

The desktop stores this data as plain text in `workspace.json` in its own user profile, with owner-only file permissions. On macOS this is `~/Library/Application Support/Syl Code Next/`. If a project folder was replaced or moved, use **Open folder** to choose it again. A damaged or newer workspace pauses saving and keeps the original file. Back it up and restore a valid copy before restarting. The [offline demo](prototype/README.md) still includes sample machines and the Git picker.

## Connect to Fedora

Click the computer name in the chat header to open **Computers**. Search by chat or project. Selecting a chat loads a read-only copy from the Syl Connect gateway. You can read that copy when Fedora is offline as long as your Mac can reach the gateway. Saved copies can be incomplete or older than the live chat.

Click **Open live on Fedora** to continue in the existing Fedora Syl Code client. This opens a separate window with its own session. The first connection pairs this Mac with Fedora. Syl Connect and Syl Code must be running on Fedora. The Mac keeps its local draft. The live Fedora client manages its own providers and project choices. Close its window to return to your Mac workspace.

Use the dedicated desktop profile’s `syl-connect-host` file for the bare Tailscale hostname of your existing gateway. No scheme, port, URL path or secret belongs in this file. The app requests the machine list only when you open Computers, refresh it or request live access. The gateway lists saved chats on port 8894. Only Fedora’s entry and its existing bridge on port 8897 are used. The new client keeps the live Fedora session in a separate Chromium partition. No local project contents or Mac drafts are sent to this gateway.

## Continue on another computer

Click the computer name in the desktop header to open **Computers**.

- To copy a Fedora conversation, select its saved chat and click **Continue here**. This works while Fedora is offline if the gateway has a saved copy.
- To go between two Syl Code Next desktops, choose **Save this chat**. Transfer the file privately, then choose **Open chat file** on the other computer. These file actions work without a configured gateway.
- To bring a phone conversation to the desktop, tap the download icon at the top of the conversation. Choose **Download** or use **Share** if your browser supports sharing this file type. Open the resulting file on the desktop with **Open chat file**.

Check the source, destination, title and text in the preview. For longer chats the last 10 messages are selected by default. You can choose the last two or all the loaded messages. **All** covers only the text available when you opened the preview. A saved chat can be incomplete, and older gateways may omit who wrote an automated message. Review the text before you use it.

**Create local chat** makes a separate conversation under **No project** on this computer. The original and its drafts stay in place. Future messages stay separate. You can attach a local project later. The selected agent gets recent history only when you send a message.

A `.sylchat` file stores the title, text and speaker roles as unencrypted JSON. Treat it as private and only open files you trust. Drafts, project settings, credentials, attachments and permissions aren’t added to a copy. Anything written in a message or the title, including sensitive text, travels with it. The limits are 2 MiB, 4,096 messages and 512 UTF-16 code units for the title. Choose fewer messages if your selection is too large. Use a new filename when saving.

## Continue a chat on your phone

Run `pnpm run build:phone` and open [the offline phone preview](dist/phone-demo.html). You can filter by machine, search for words from a project and title together, and try **Connect** and **Send**. It only uses sample chats. The preview makes no network requests.

The separate `dist/phone.html` build is for the Syl Connect HTTPS gateway under `/syl-phone/` on port 8894. Opening a conversation reads its saved copy. The gateway used for development returns up to 400 recent records. The copy may be older than the live chat. When the gateway is reachable you can still read this copy while the computer is offline.

1. Choose a chat. Search works with the full computer name or ID, too. Tap the computer at the top to check its full name, the chat and the project. **Show Fedora chats**, for example, clears the search and project filters and lists only Fedora chats. Back keeps your filters. You can draft a message before connecting.
2. Tap **Connect** to pair this tab with the computer and see its recent live messages. Fedora and Mac need Syl Connect and Syl Code running. The Pi is only used for live work when you choose a Pi chat. Connecting never sends your draft.
3. Tap the arrow to send. A busy chat queues the reply. Replies use the conversation’s existing provider, project and permissions on that computer. Handle approvals and tool requests there. The phone shows text and run status.
4. Tap **Live ×** to disconnect, or go Back to the same spot in the results. If delivery is uncertain, reconnect and check the chat. An unchanged retry reuses the message ID until the computer confirms delivery or explicitly declines it. After a confirmed rejection, Send starts a fresh attempt. The app never resends automatically.

Drafts, reading positions and pairing keys stay in memory for this page. Reloading or closing it discards them. The host checks its own permissions and issues a scoped session. The gateway supplies pairing links and the saved chat list. Live messages use the selected host’s protocol 2 connection over the existing Syl Connect bridge on port 8897 for Fedora, 8898 for Mac, or the same gateway origin for Pi. The page does not transfer the workspace.

Building leaves the existing phone link unchanged. Before hosting the new page, check the gateway’s service worker. The development version caches every successful navigation under `/`. At the start of its navigation handler, `if (p.startsWith("/syl-phone/")) return;` keeps the new page out of the offline home slot. Activate the updated worker before visiting the new page and check that the original home still loads offline.

After building, run `pnpm run smoke:phone` and `pnpm run smoke:live`. They exercise the offline preview, saved reads and live replies with simulated gateway and host traffic in Chromium at phone sizes. For a second engine, install the matching browser with `pnpm exec playwright install webkit` and append `--webkit` to `pnpm run smoke:phone`, `pnpm run smoke:live` or `pnpm run smoke:handoff`. Phone screenshots use Chromium.

## Check the prototype

After `pnpm run build:phone`, use `pnpm run smoke:handoff` to download a phone copy, continue from a simulated Fedora gateway, and transfer files between two isolated desktop profiles. The checks use a simulated share sheet and native dialog stand-ins.

Run `node desktop/clone-smoke.mjs` to test GitHub search, cancellation, conflicts, a local Git clone and restoration in headless Chromium. It uses a temporary Git configuration, a GitHub CLI stand-in and a simulated Electron bridge.

Use `node --test` for unit tests and `pnpm run smoke:desktop` for the Electron check. Run `pnpm run smoke:restart` for reload, quit, recovery and profile isolation. Run `pnpm run smoke:agents` for provider selection, project routing, chat switching, failure and cancellation. Run `pnpm run smoke:fedora` for the machine picker, isolated live window and offline behavior using a simulated gateway. These checks use temporary profiles and local stand-ins for the CLIs and folder dialog. They do not need a subscription. The [browser check](prototype/README.md#check-the-demo) exercises the sample file separately.
