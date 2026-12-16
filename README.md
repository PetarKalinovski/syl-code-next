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
- If the app encounters a conflict, it stops without overwriting existing files. A failure partway through can leave already-created folders on disk. The picker skips symbolic links. Avoid directories other processes are actively replacing.

The desktop prototype works only with local folders. Chats, drafts, closed chats, recent projects and the last selection return on the next launch. The terminal is still a simulation. Created directories remain on disk.

### Ask a coding agent

Choose **Codex** or **Claude Code** below the message field. Install and sign in to the corresponding CLI on this computer first. This build uses its default model in read-only mode. It was tested with Codex CLI 0.177.1 and Claude Code 2.1.308. The launcher searches Homebrew, the local user bin directory and your PATH.

Send starts a fresh CLI process in the selected project. Without a project it starts in a private temporary folder on this computer. The selected service receives your new text, up to 20 recent messages from this chat (up to 32,768 characters), and context its CLI gathers. Switching providers or projects keeps the same chat history. Start a new chat to keep contexts separate. The temporary folder sets the working directory. It does not isolate the CLI from all files it can read.

Switch chats while an answer is pending or use **Stop** to cancel. Completed replies stay with the original chat. If a request fails, is stopped or the app closes, your message remains a draft for retry. No request is sent automatically on restart.

The desktop stores this data as plain text in `workspace.json` in its own user profile, with owner-only file permissions. On macOS this is `~/Library/Application Support/Syl Code Next/`. If a project folder was replaced or moved, use **Open folder** to choose it again. A damaged or newer workspace pauses saving and keeps the original file. Back it up and restore a valid copy before restarting. The [offline demo](prototype/README.md) still includes sample machines and the Git picker.

## Connect to Fedora

Click the computer name in the chat header to open **Computers**. Search by chat or project. Selecting a chat loads a read-only copy from the Syl Connect gateway. You can read that copy when Fedora is offline as long as your Mac can reach the gateway. Saved copies can be incomplete or older than the live chat.

Click **Open live on Fedora** to continue in the existing Fedora Syl Code client. This opens a separate window with its own session. The first connection pairs this Mac with Fedora. Syl Connect and Syl Code must be running on Fedora. The Mac keeps its local draft. The live Fedora client manages its own providers and project choices. Close its window to return to your Mac workspace.

Use the dedicated desktop profile’s `syl-connect-host` file for the bare Tailscale hostname of your existing gateway. No scheme, port, URL path or secret belongs in this file. The app requests the machine list only when you open Computers, refresh it or request live access. The gateway lists saved chats on port 8894. Only Fedora’s entry and its existing bridge on port 8897 are used. The new client keeps the live Fedora session in a separate Chromium partition. No local project contents or Mac drafts are sent to this gateway.

## Find saved chats on a phone

Run `pnpm run build:phone` and open [the offline phone preview](dist/phone-demo.html). It uses sample chats and makes no network requests. Choose a machine or **All**, filter by project, or search for words from the chat title, project and machine name together. Back returns to the same spot in the results.

The separate `dist/phone.html` build is for the Syl Connect HTTPS gateway under `/syl-phone/`. It reads the machine list from the same origin and requests saved messages only when you choose a chat. These copies can be older than the original. An offline computer’s saved chats remain readable while the gateway is reachable. This page cannot pair devices, send messages, or transfer conversations.

The build does not install the page or modify the current phone link. Before hosting it, check the existing service worker. The gateway version used for development caches every successful navigation under `/`, so it must exclude this page from that cache entry to keep the original app available offline.

Run `pnpm run smoke:phone` after building. It tests the preview and the gateway build with simulated HTTPS responses in Chromium at phone sizes.

## Check the prototype

Use `node --test` for unit tests and `pnpm run smoke:desktop` for the Electron check. Run `pnpm run smoke:restart` for reload, quit, recovery and profile isolation. Run `pnpm run smoke:agents` for provider selection, project routing, chat switching, failure and cancellation. Run `pnpm run smoke:fedora` for the machine picker, isolated live window and offline behavior using a simulated gateway. These checks use temporary profiles and local stand-ins for the CLIs and folder dialog. They do not need a subscription. The [browser check](prototype/README.md#check-the-demo) exercises the sample file separately.
