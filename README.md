# Syl Code Next

A fresh start for Syl Code. Chat across your machines with explicit control of where work runs.

## Try local folders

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

The desktop prototype works only with local folders. Chats, drafts, closed chats, recent projects and the last selection return on the next launch. Messages and terminal commands are simulated. Created directories remain on disk.

The desktop stores this data as plain text in `workspace.json` in its own user profile, with owner-only file permissions. On macOS this is `~/Library/Application Support/Syl Code Next/`. If a project folder was replaced or moved, use **Open folder** to choose it again. A damaged or newer workspace pauses saving and keeps the original file. Back it up and restore a valid copy before restarting. The [offline demo](prototype/README.md) still includes sample machines and the Git picker.

## Check the prototype

Use `node --test` for unit tests and `pnpm run smoke:desktop` for the Electron check. Run `pnpm run smoke:restart` for reload, quit, recovery and profile isolation. Each runs with a temporary profile and directories, replacing the native dialog selection for the test. The [browser check](prototype/README.md#check-the-demo) exercises the sample file separately.
