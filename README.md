# Syl Code Next

A fresh start for Syl Code. Chat across your machines with explicit control of where work runs.

## Get updates

Install Syl Code Next 0.2.0 or newer once on each computer. Packaged builds check [GitHub Releases](https://github.com/PetarKalinovski/syl-code-next/releases) at startup and every six hours. The small update notice leaves your chat open. Choose **View update** to read the changes and download size, then **Download update**. You can cancel while it downloads. Syl verifies the file before offering installation.

- On an Apple silicon Mac, choose **Open Installer**. Finish your work, quit Syl, follow Installer and reopen Syl. This package is unnotarized and macOS may block it.
- On Fedora x86-64, choose **Install update**. The update applies to your account. Finish your work, then quit and reopen Syl when ready.
- Choose **Later** to dismiss this version until you restart Syl. Leaving a verified download for later discards that copy.
- To check manually, choose **Syl Code Next → Check for Updates…** on Mac or **Help → Check for Updates…** on Fedora. This also works in Quiet mode. In version 0.2.0, use **Check for updates** at the bottom of the sidebar.

On your phone, **Saved chats** offers **Reload** once a newer workspace is available on your private gateway. **Later** leaves this tab open. **Refresh chats** checks again. Save your drafts or finish sending before reloading. See [phone rollout](phone/WORKSPACE.md) and [preparing a GitHub release](packaging/RELEASES.md).

## First install or manual update

Quit Syl Code Next before updating. Use a build from a trusted source. In the folder containing the installers, check the file you plan to use against `SHA256SUMS`. The app uses a separate profile from Syl Code. Keep private exports and recovery files outside the installation folder.

- **Mac with Apple silicon**. Open `Syl-Code-Next-mac-arm64.pkg` to install or replace **Syl Code Next** in Applications. This development build has an ad hoc app signature. The package is unsigned and unnotarized, so macOS may block installation. On a development Mac you can also run from source below.
- **Fedora x86-64**. Extract `syl-code-next-fedora-x64.tar.gz`, open its folder and run `python3 install.py` as your own user. Open **Syl Code Next** from Applications or run `~/.local/bin/syl-code-next`. Run the installer from a newer build to switch versions. To return to the previous build, run `python3 install.py --rollback`. Only the application changes. Your profile stays in place.

To produce both builds on a Mac, install the locked dependencies and Playwright Chromium, then run `pnpm run package` from a clean commit. The packager checks the Electron downloads. You can supply a directory of the exact archives in `SYL_ELECTRON_ZIPS`. The output goes into `dist/installers` under the commit ID. Run `pnpm run smoke:package` to inspect both packages, install Fedora files into a temporary home and open the packaged interfaces in headless Chromium.

## Start the desktop app

Use Node.js 22.12 or newer and pnpm 12. Folder creation, cloning and the local terminal use the standard library in `/usr/bin/python3` (available with the command line developer tools on macOS). From the repository root run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm run desktop
```

On a Mac, you can also double-click [Syl Code Next.command](desktop/Syl%20Code%20Next.command) after setup. This launches a development window with a separate profile. It does not replace the installed Syl Code app.

**Choose project** in a new chat, or **+** beside **Projects** in the sidebar, opens the picker. Pick directories you trust.

- **Open folder** opens the system folder chooser and uses the folder you pick there, without writing to it.
- **New folder** starts with the system folder chooser too. Browse inside the directory using the rows and breadcrumbs. Use **Change location** to pick a different starting directory.
- **Create & enter** plans a subfolder. Repeat to go deeper. **Create project** or Enter in the name field creates the selected path on this computer. Only the last folder becomes a project. Cancel before confirming to leave the disk and draft unchanged.
- **Clone from Git** searches the repositories available to the signed-in GitHub CLI account on this computer, including shared and organization repositories. Use **Refresh** after changing accounts. **Use a Git URL** also works when listing is unavailable. A GitHub selection or `owner/repo` uses the GitHub CLI sign-in when available. An explicit HTTPS or `git@host:path` address keeps the normal Git credentials. Leave credentials out of the URL.
- Choose a parent folder, adjust the new folder name and check the full path before you press **Clone repository**. You can cancel a running clone. Git needs noninteractive access to the remote. If prompted to check access, set up `gh auth login` for GitHub or your usual Git or SSH credentials for that host outside Syl, then try again.
- If the app encounters a conflict, it stops without overwriting existing files. A failure partway through can leave already-created folders on disk. The picker skips symbolic links. Avoid directories other processes are actively replacing.

The project picker manages folders on this computer. Local chats, drafts, closed chats, recent projects and the last local selection return on the next launch. Created directories remain on disk.

### Find your way around

- **⌘N** starts a new chat in the project you are in, and **⌘⇧[** and **⌘⇧]** go to the previous and next chat in the sidebar. On Fedora use Ctrl in place of ⌘.
- The **…** menu beside a chat’s title has everything you can do with that chat, including the ones it has in the sidebar.
- Drag the right edge of the sidebar to make room for long titles. Double-click it to go back to the usual width.
- On a Mac, closing the window leaves Syl running, so replies and tasks go on. Click the Dock icon to bring it back. Quitting while an agent is working asks first, and what it wrote until then stays in the chat. Syl opens where its window was last time.

### Browse project files

In a local chat with a folder, choose **Project files** in the header, or in the **…** menu beside the title in a narrow window. Open a folder or use **Filter this folder** to narrow the list. Select a file to read it beside the conversation. Use the path above the preview to move back up or **Refresh files** to read changes from disk. On a narrow window, close the overlay to return to your draft.

The preview is read-only. It neither attaches files nor sends them to the agent. It shows UTF-8 text up to 256 KiB and PNG, JPEG, GIF or WebP images up to 4 MiB. Links, hidden files, common credentials and some generated folders are excluded. Large directories can show a partial listing. Imported project names need a folder before you can browse them.

### Import a copy from Syl Code

Quit the old app and make a separate, complete copy of `statev2.sqlite`. Use a consistent offline backup if the database still has a write-ahead log. Keep that original backup. Choose **Projects → Add → Import from Syl Code** in Next and select the copy. The preview reads the file without changing it. Expand a chat to read its opening messages. Check the new projects, closed count and recovery location before you choose **Import copies**.

The copies live on this computer. Write in an imported chat to continue it. Its recent messages go along to the agent named above the message field, like the history of any other chat. When you explicitly share a chat with another device, its recent messages can include the imported text. Project names are labels only. Use **Change project** on a chat to attach a folder yourself. A parent link opens the imported parent when both chats are available. Look under **Closed** for closed and archived conversations. Importing the same records again leaves your edits and reopened chats alone. It adds new conversations without synchronizing changes to existing ones.

The import includes saved user and assistant text, including attachment captions. It skips deleted records, unfinished messages, automated prompts, files, provider sessions, account settings and permissions. Chat text can itself contain private information. The import handles up to 64 MiB of text and 200,000 records per copy.

Use **Undo import** before dismissing the confirmation. Next also saves a private, unencrypted `workspace-before-import-….json` in its profile before adding any copies. For later recovery, quit Next, set aside your current `workspace.json`, then copy the recovery file to `workspace.json` in the same folder. This restores the entire earlier workspace, including drafts and folder choices. Keep subsequent changes separately.

### Keep track of background work

**Now** at the top of the sidebar holds every chat and mission that is working, waits for you or has something you haven’t seen, with its project. Purple means it’s working and orange means it needs a look. After you open one it stays there until you go to another chat, then returns to its project. If a reply finishes in the open chat while you’re in another app or the narrow sidebar covers it, seeing the chat again is enough. A chat you mark unread yourself stays until you open it or mark it read. The list also covers connected computers, and folding a project doesn’t hide it. After a restart, chats you hadn’t seen are still there, and so are those that stopped in the meantime unless you had marked them read. A reply that failed or stopped still says why. Chats on other computers appear once you connect. Replies and requests that came while Syl was closed count as unseen in the chats that were working or unread before. For those Syl saves only IDs, so a reply you had already seen can change or grow in the meantime without a mark.

A new chat, here or on a connected computer, repeats up to four of these below the project button. The painted view behind it follows the time of day.

Projects that list no chat share one row below the others, such as **3 more projects**. Click it to see them and to start a chat in one.

Click **Missions** or **Projects** to collapse or expand a section. Use the arrow beside an individual mission, project or computer to fold just that item. Your choices survive reload. Searching also finds chats inside collapsed groups. Clear the search to return to your previous view. Folding a group leaves chats open and computers connected.

Use **…** beside a chat, or right-click it, to rename it, pin it within its group, mark it unread, close it or delete it. Open the chat to clear a manual mark. In a connected chat, the dot stays until you see each new or edited reply. Scroll up to read an edit to an earlier reply, or choose **Mark read** to clear the dot for the whole chat.

A row shows when its chat last got a message, and sending one moves the chat to the top of its group. **Closed**, search results and filters stay as they are while you open chats from them, with the open one highlighted. Leave them with **×**, **Esc** or **Active chats**. If the words you searched for are inside a chat, its row shows where.

**Delete chat** removes a chat, mission or draft and its messages from this computer for good, after asking once. **Delete** on the keyboard does the same for the row you’re on. If its agent or tasks are still working, they stop. Files stay as they are, including the folders and branches of its tasks. To put a chat away and keep it, close it instead.

Use **…** beside a project, or right-click it, to take it out of the list. Its folder stays on disk. Its chats move to **No project**, where agents can only read, and its missions become normal chats. Tick the box to delete the chats too.

Use the filter button beside **Search chats** to show only pinned, unread or running chats. **Waiting** includes chats that need input or approval. Choose **Approval** to see only permission requests. Combine a filter with search. **Esc** closes the current dialog first, then clears the search and filter before hiding the compact sidebar.

Names are private labels. Copies and linked devices keep the original title. Local labels, pins and unread marks survive a restart. Labels and pins for connected chats last for this desktop session. Closing a joined link hides its row here and keeps the connection and draft. Use **Disconnect** to leave it.

A new answer or approval request can return a closed chat to the list without switching away from your work. If a connected computer still reports **Closed on host**, choose **Reopen chat** there before replying. Syl waits for that choice before changing the host.

Turn on **Quiet mode**, the moon beside **Search chats**, before sharing your screen. It hides titles and message previews in lists and queued follow-ups, and the names of quoted chats. The open conversation, draft, computer and project remain visible. **Review linked request** shows the full message from a linked device.

### Use the project terminal

Open **Toggle terminal** in the chat header. A chat without a project gets a shell in your home folder. In a narrow window the terminal and the project files are in the **…** menu beside the title. The drawer runs an interactive shell on the computer shown beside the project name. Shell commands use your normal account permissions, independently of the agent’s access setting. The shell can change files outside your project.

- Toggle the drawer with **Ctrl + backtick** or hide it with its × button. Open it again to return to the same shell and scrollback. Chats in the same project share a shell. Selecting another project keeps the previous one running.
- Drag the top edge to resize, or focus it and use the arrow keys. Use Control+C to interrupt a foreground command.
- To finish, type `exit` or use **End shell** and confirm. **Restart** starts a fresh shell. Quitting the app ends its terminal sessions. On a Mac, closing the window keeps them. Terminal output stays out of the saved chat. Your shell may keep its own command history.

If you replace a project folder, use **Open folder** to select the replacement. End the original shell and choose **Restart** to open the new directory. A live Fedora window uses its own host. The offline demo only simulates shell commands.

### Ask a coding agent

Install and sign in to Codex, Claude Code or Antigravity on the computer where you want to work. Below the message field, the button names the provider, model and effort your next message uses, such as **Codex · GPT-6.3-Astra · High**. Click it to change them. Pick a provider, choose an account if you have several, then click a model. You can search the list. **Default** follows the CLI’s own settings and says which model that is. Read only leaves those settings out, so its default can differ. Syl asks Codex and Claude Code what your own settings lead to, so if a project’s CLI configuration picks another default, the name shown can be wrong. Antigravity doesn’t say which model its default is. The effort levels are the ones the CLI lists for the model. They wait until it has answered. If it can’t say, as with a custom model, only the default is offered, and a level you saved earlier stays. A level saved for **Default** depends on the model behind it, so a message sent while the CLI hasn’t listed its models goes out after three seconds without that level. It stays set for the next one. Press **Esc** to cancel.

**Effort** in the same menu offers the levels the model has, from Low up to Max or Ultra. A click applies at once and leaves the menu open, so you can pick a model as well. If a model lacks the level you chose, it uses the closest lower one. That also happens when another access setting brings another default model. Syl asks each installed CLI for its models, defaults and limits. Asking sends no message, and your Claude Code hooks don’t start. If a CLI doesn’t answer, Codex suggestions come from the selected profile’s local model cache and Claude Code offers Opus, Fable, Sonnet and Haiku. Availability depends on the account. For another model, open **More settings** and select **Custom ID…** under **Model**. The same settings let you adjust conversation context and session history.

You can change the model or effort in the middle of a chat. It carries on there with the context you selected, and each reply names the model that wrote it. Choosing a different provider or account starts a new chat on the same computer and project. What you typed comes along, and the chat so far is attached as a [reference](#reference-another-chat) that names who receives it. Remove it with its **×** if the other account shouldn’t get it. A new Antigravity chat starts without it. The previous conversation and its queue stay as they were. Queued messages and attached files follow a new model, access or project in the same chat. [Missions](#missions) let you change coordinators in place. A new chat starts with the model, effort and account of the last message an agent started on in the same project, or else those of the chat you have open. An unsent draft follows the project you choose for it, unless you already picked a model there or tried to send it.

When a recovered message has no verified sign-in, check the selected CLI profile and choose **Verify sign-in**. Review the draft or queue, then choose **Send** or **Resume**. Verifying alone sends nothing.

**Auto** is the default for a project. Codex uses automatic review inside its workspace sandbox. Claude Code uses its auto mode. Antigravity uses its sandbox and automatic mode. **Full access** lets the agent act without those checks. Both modes can use the CLI’s own configuration and tools. Only open projects you trust. The provider may apply its own restrictions.

**Read only** limits Codex and Claude Code to restricted tools and stops the reply after five minutes. A chat without a project is always read only. Switching models leaves Read only in place. Antigravity requires a project with Auto or Full access. Choose that access explicitly if you want to use it.

Without a project, the CLI starts in a private temporary folder on this computer. This sets its working directory. It does not isolate the CLI from all files it can read. Use **Syl context for this chat** to send just your message, include the previous pair or include up to 20 recent messages. Syl limits earlier messages to 32,768 characters. The CLI can also gather its own context. Changing the project keeps this chat’s history and resets edit permission.

A new chat or mission in a project keeps the agent’s session with Codex and Claude Code. A follow-up sends just your message, and the agent still knows the files it read and the commands it ran. The CLI stores that session in its own history on this computer, where its resume list can show it. Clear **Keep the agent’s session** in agent settings to turn this off for one chat. It then stays off there, also in another project. Chats from before this became the default keep the setting they had. Without a project, or with shorter context, every message starts without a session.

A conversation belongs to the account that wrote it. When a sign-in is kept in a file, Syl notices when that file changes without opening it. A sign-in in the macOS keychain leaves no such trace, so right before a message goes out Syl asks Codex or Claude Code who is signed in. If that’s another account than before, nothing is sent and your message comes back, whichever model or access you chose since. Sign back in to go on, or start a new chat from the model menu or agent settings. In a mission, saving the coordinator again hands it to the new account. If the CLI can’t say who is signed in, a chat that already belongs to an account waits. Any other message starts without a session, and the CLI stores none. Syl then doesn’t know whose chat that is, so changing its model or effort starts a new one until a later reply names the account. If its model turns out not to have the level you chose, nothing is sent until you choose another.

Antigravity can’t say who is signed in, so Syl never continues a session there. Each message starts fresh with the context you selected. If you switch accounts in Antigravity, its chats go on with the new one. Start a new chat if it shouldn’t get the old messages.

Stopping a reply keeps the session. The next message goes on in it, and the agent still knows what it read, ran and wrote until then. A reply that fails keeps it too, unless it failed before the agent did anything. Changing the model, effort, access, account or project starts a fresh session. The next message then carries the context you selected. **Start fresh next time** and **Save settings** forget the current session. The chat remains in Syl and the old session remains with the CLI. CLIs delete old sessions. If this chat’s session is gone, your message continues from the recent messages instead.

You can switch chats as work progresses. The sidebar shows which chat is working, waiting for approval, finished or needs attention. Your messages and the replies join the saved history once a reply ends, also when you stopped it or it failed.

While the agent works, its earlier messages stay above the text it’s writing, with the number of steps and the time so far. After the reply, open **Worked for** to read those messages again. They clear when the app reloads.

#### Usage

**Usage** at the bottom of the sidebar shows how much is left of the limit your next message would reach first. Click it to see every account: the five-hour and weekly limits, limits for a single model, when each resets and any free resets. The model menu shows the same for the account you’re choosing. When less than 20% is left, a note also appears beside the model. Labels that lead to the same account share one section and show its newest numbers.

The numbers come from the CLIs. Syl looks again after a reply, when you return to the window and when you choose **Check again**. If a CLI doesn’t answer, won’t share its limits or is no longer installed, the last known numbers stay with a note. They clear when the app quits. Syl never estimates a limit from token counts.

#### Optional accounts

The default uses your CLI sign-in. If multiple profiles are already configured, pick a label in the model menu. To add labels for Codex or Claude Code, prepare separate signed-in CLI profiles and put their labels and absolute directories in `agent-accounts.json` in the Syl Code Next user profile. The directories correspond to `CODEX_HOME` and `CLAUDE_CONFIG_DIR`. Keep tokens and passwords out of this file. Antigravity uses its current CLI sign-in.

```json
{
  "Codex": { "Work": "/absolute/path/to/work-codex" },
  "Claude Code": { "Personal": "/absolute/path/to/personal-claude" }
}
```

Open the account menu again to refresh the list. If a selected profile disappears, choose a different one before sending. Authentication and any keychain integration remain with the installed CLI.

The desktop stores local workspace data as plain text in `workspace.json` in its own user profile, with owner-only file permissions. On macOS this is `~/Library/Application Support/Syl Code Next/`. If a project folder was replaced or moved, use **Open folder** to choose it again. A damaged or newer workspace pauses saving and keeps the original file. Back it up and restore a valid copy before restarting. The [offline demo](prototype/README.md) still includes sample machines and the Git picker.

### Direct work during a reply

Keep typing while a local agent works. **Enter** or **Queue** adds a follow-up to this chat. **Shift + Enter** adds a line break. Follow-ups run in order, each as soon as the reply before it has finished or you stop it.

- Select a queued message to edit it, or use its **×** to remove it. **Pause** holds the queue while the current reply continues. If the reply finishes during an edit, the queue waits for you.
- To change direction, choose **Stop**. What the agent wrote stays in the chat, and the first queued message goes out right away. Choose **Send now** beside a queued message to send that one instead. **Stop & send** does the same with a message you’ve just typed. The rest of the queue follows. The agent goes on in the same session, so it knows what it has done.
- To stop without sending anything, choose **Pause** first, or remove what’s queued. A paused queue stays paused.
- The CLIs take one message at a time. Syl asks the CLI to end, which lets it store the session, and ends it after a second and a half if it’s still running. The next message goes out once it has ended. If the reply finishes first, the message follows it. If it fails, the queue waits for you.
- If a reply fails or you stop it, your message stays in the chat with what the agent wrote until then. **Try again** sends the last message once more, with its files and referenced chats. Syl doesn’t save files, so after a restart it asks you to attach them again. Check the project first, because edits already made stay on disk. A message that never reached the agent returns to the message field, or to the front of the paused queue, unless you stopped it for the next one. **Resume** sends the queue in order and leaves the text in the composer alone.

Closing a chat pauses queued follow-ups. Switching chats lets them continue. Restarting Syl restores unfinished messages locally with sending paused. Review the queue before resuming, especially if the agent may have finished work just before the interruption.

### Reference another chat

Choose **Reference a chat** beside the message field to quote other chats on this computer in your next message. Search open and closed chats by title, project or text, as in the sidebar, and pick up to five. Each one appears above your message with its title and how much of it goes along. Use its **×** to take it out again.

This is the one way a conversation reaches another account or provider. You pick it, or it’s attached when you switch a chat to another provider or account, and you can always take it off before sending. The picker names the agent that wrote each chat, and its account when a sign-in on this computer still leads to it. **Other account** marks a chat by another agent or account than the one who gets your message. The receiver is named in the picker and above your message, with repeated spaces shown as **␣**. Each time you open the picker, Syl checks the sign-ins again. Until that’s done it says **checking the account**. An imported chat or a copy has no writer on record. **Account not known** means that Syl can’t tell who was signed in when the chat was written. That’s always so for Antigravity and for chats from before Syl recorded accounts. **From an earlier sign-in** means that someone else has signed in since. **Now with** names the current account of a chat that others may have written in too, such as a mission, a continued copy or a chat with task results.

- The agent gets the title, cut after 100 characters, and the saved messages, marked as quoted context and kept apart from your words and this chat’s history. The newest messages go first, up to 65,536 characters shared by all quoted chats and their titles. A note such as **Newest 44 of 120 messages, the oldest shortened** says what was left out. Attachments, drafts, tool details and your own label for the chat stay behind.
- The text is taken when you press **Send** or **Queue**, or choose **Stop & send**. Later messages in the quoted chat don’t join it. Select a queued message to see its chats and who receives them, or to remove a chat. The other chats keep the amounts shown. Editing a failed message clears the reason it failed, and the queue stays paused until you choose **Resume**.
- The quoted text goes with that one message. An agent that keeps its session remembers it. Without a session, reference the chat again when a later message needs it.
- If the message fails or is stopped, it stays in the chat, and **Try again** sends it with its chats. If another coordinator took over a mission or the sign-in changed in the meantime, Syl sends nothing. Check who receives the chats, then send again, or save the queued message.

The sent message keeps the names of the quoted chats. Click one to open the original. If you undo the import of a quoted chat, its name stays and the link goes. A message you haven’t sent yet waits until you remove it.

Linked devices see the text of your message, without the names or contents of the chats it quotes. The agent’s answer can still draw on them. Copies to another computer leave them out too. The agent can’t open other chats by itself. Chats on other computers can’t be referenced. Use **Continue here** or **Transfer a copy** first. An older Syl Code Next can’t open a workspace that contains references.

### Delegate a task

In a saved local chat with a Git project, choose **Delegate a task…** in the **…** menu beside the title. If prompted, check the account, choose **Verify sign-in**, then choose **Delegate a task…** again. Verification alone starts no task and sends no messages.

Write instructions and choose **Start task**. By default the task inherits the parent’s agent settings. Expand **Task agent** to pick a different provider, account, model or effort. **Use parent settings** takes the current parent’s choice. If the coordinator changes while the form is open, check the account and model under **Review agent** before confirming. Your instructions stay in place. The chat’s access limits still apply.

Each task starts on a new branch in a separate working folder at the current commit. Commit any changes the child needs first. The child receives the task instructions without the parent’s conversation history.

Select a task beneath its parent in the sidebar. **Redirect** stops the current attempt and keeps the files for the next one. To change who runs it, expand **Task agent** and choose **Switch & restart**. You can leave the instructions blank to reuse the current ones. The task keeps its branch, folder and prior file edits. **Cancel task** stops work and keeps the folder. Expand the result in the parent chat to see the branch and folder. You decide what to bring back into your project.

If saving fails, restore access to the profile and choose **Retry tasks**. If you moved the original workspace, restore it before retrying. Syl keeps the result for the original chat in `pending-tasks.json`. Opening a saved result or restarting Syl won’t run the task again.

When Syl can’t verify that the task uses the shared chat’s sign-in, sharing ends. You can review the result locally and share the chat again.

### Tasks the agent starts

In a project with Auto or Full access, the agent can start, list, wait for, redirect and cancel tasks from the first message. Each task starts on a new branch and in a separate folder at the last commit. It inherits the chat’s sign-in and access limits. The agent can select a model or effort for a task. Only you can assign a different provider or account. Results return to the agent and appear in the chat. A chat can have eight unfinished tasks. A child cannot create other Syl tasks.

Syl offers these tools to the CLI as an MCP server named `syl` on `127.0.0.1`. The key is valid for that chat’s tasks until the reply ends. Codex and Claude Code receive it through the environment. Antigravity receives it in its session setup over standard input. If the reply that started tasks fails or is stopped, the chat keeps them and gets their results. An agent replying in a closed chat can start tasks too.

### Missions

A mission is a chat whose agent coordinates bigger work. Choose **New mission** beside **Projects**, or **+** beside **Missions** once you have one, write a brief with the goal, constraints and what done looks like (up to 16 KiB), and choose a project. The open project is already selected. Without a name, the mission takes the first words of the brief. Without a project, or to work in another folder, use **Choose a folder** or **Add a folder** under **Project** to pick, create or clone one on this computer. If you cancel the folder window or the folder can’t be used, you’re back in the mission with everything you entered. A new folder’s name and a clone’s repository stay in the chooser, so you can correct them. You can leave **Coordinator** closed to use the defaults or expand it to choose a provider, account, model and effort. **Start mission** opens the coordinator and sends “Start the mission.”

The coordinator gets the brief with every message, including queued messages, messages from a linked device and resumed sessions. It plans the work, runs independent parts as tasks, follows them and merges their branches, and it can pick a cheaper model or lower effort for simple tasks. Its tasks appear beneath it in the sidebar. The start of the brief is shown at the top of the mission. **Edit brief** changes it for the next message. A mission stays on this computer, keeps a project and keeps Auto or Full access. Close and reopen it like any chat. If its first message fails, choose **Try again** or **Delete**.

Use the model menu under the message to change coordinators. During a local text reply, choose the coordinator control and **After this reply**, or **Stop and restart this message** to repeat the prompt once the previous attempt has stopped. Choose **Keep current** to cancel a pending change. Wait for replies with attachments or messages from a linked device to finish before switching.

A coordinator switch keeps the mission, brief, project and transcript. The new session gets the brief and the context you selected. Existing tasks keep their own agent until you change them. File edits already made stay on disk. Check any paused follow-ups before choosing **Resume**.

### Review changes from a reply

After a reply that edits files, choose **3 files changed** under the answer. The count reflects the files Syl could compare. Only edits made with the agent's file tools are listed. Changes made by shell commands are not. Choose a file to see its changes. Close the review or press **Esc** to return to the answer.

- Select a line, write a comment and choose **Add to draft**, or choose **Explain this**. Syl appends the file, line number and an excerpt to the draft in that chat. Check it before you send.
- **Undo file** asks before restoring the file’s text and ordinary permissions from before the turn. This keeps your earlier unstaged edits, leaves the Git index alone and removes a newly added file. New directories remain. Avoid editing the same file during a turn because the comparison may include your work too. Syl stops if the file or its folder has changed since the review was captured.

The desktop keeps up to 16 reviews in memory until you reload or quit. Snapshots stay out of saved chats, exports and agent prompts. Excerpts you add to a draft follow the usual draft and message rules.

Syl can show successful Codex file changes, Claude Code Edit or Write operations and completed Antigravity edits that report file locations. Shell commands may change other files. Syl compares local UTF-8 text files up to 256 KiB each, skipping links, hidden files, common secrets and generated folders. Large projects or overlapping edits can leave an incomplete review. Check your project for any remaining changes.

### Review a branch or pull request

Open the top folder of a trusted local Git checkout and choose **Review branch and pull request** in the **…** menu beside the chat title. Open a task’s working folder as its own project to review that branch. **Refresh review** checks again. Esc returns to the chat and keeps the draft.

- **Working tree** shows local edits, including staged files. Without a matching pull request, the card also compares committed files with the named base when that ref is available locally. It never fetches or publishes a branch. The file list shows up to 100 local paths, excluding edits inside submodules.
- For a local merge conflict, choose **Compare sides**. **Use current** keeps the checked-out branch’s version. **Use incoming** takes the other branch’s version. Confirm to replace and stage the whole file. Syl leaves the merge unfinished. For manual recovery, copy the path shown after staging. The private Git recovery folder keeps the original working copy in `working` and the two versions in `current` and `incoming`. Copy the text you need back to the project and stage it again before committing. Keep these copies before removing a task folder. Use an editor for rebases, deleted files, links, hidden files, binary files and other changes that can’t be safely compared.
- With one matching GitHub.com origin, Syl uses the local `gh` sign-in to read the pull request for this branch. **Review merge** requires a clean checkout, matching commits, passing checks and an independent approval. A GitHub reviewer must have write access and be distinct from the author and owner. A matching local repo-flow review can also qualify. The owner must independently confirm who produced that local review. Local checks qualify when GitHub reports no checks.
- Syl checks that automatic branch deletion is off before offering a merge and again before merging. If GitHub reports that it’s on or can’t confirm it’s off, Syl blocks the merge. Syl never changes repository settings.
- Only the signed-in personal repository owner can confirm a direct merge commit. Check the repository, pull request, branch, target and commits, then tick the authorization box and confirm. Syl refreshes the pull request, account and check results just before merging. GitHub guarantees that the head commit still matches. The target branch, account or repository settings can change between requests. Syl verifies who merged the pull request, both parents of the merge commit and whether the pull request closed. If the result is uncertain, check GitHub before taking any further action. Large or incomplete reviews, forks and organization merges need a separate review on GitHub. Syl never retries a merge automatically.

## Work on another computer

### Link a Next chat directly

Keep Syl Code Next open on the Mac or Fedora computer that owns the chat. This route works independently of the previous Syl Code app, Syl Connect and the Pi. Local chats work with sharing off.

1. Connect both devices to your tailnet. On the host, set up [Tailscale Serve with HTTPS](https://tailscale.com/docs/features/tailscale-serve). Next uses the [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli/serve) to start a temporary private route on port 8899 when you copy a link. Leave this port free. If setup fails, check `tailscale serve status` and your tailnet permissions.
2. Open a saved, active local Codex, Claude Code or Antigravity chat and wait for any current reply to finish. Choose **Computers → Link a chat** in the sidebar. Check the chat and permissions, give the device a name if you like, choose 15 minutes, 1 hour, 4 hours or 8 hours and select **Copy private link**. The clock starts when the link opens. All devices share the original eight-hour host limit.
3. Open the link in a browser on your phone. On a second desktop, choose **Link a chat**, paste the link under **Open a link** and select **Open**. Each link works once for up to ten minutes. Copying another replaces any unused link. You can link up to eight devices to one chat.
4. Check the computer and project above the messages. Send your reply when the host is free. Work stays on that computer, including for **No project**. Messages run with the chat's own access, without approval on the host. A device running an older Syl Code Next can join only a Read only chat. If the sign-in can’t be verified, select **Review linked request** on the host, read the full message and choose **Allow once** or **Decline**. The sending device shows when the host needs your decision.

**Treat the link like a password.** Anyone who can reach it and use it first can read recent messages and ask the agent to work with the host’s files. Share only with your own devices. The client receives up to 60 saved text messages within a size limit. Drafts and queued prompts stay private until they become saved messages. The terminal and file review stay on the host.

**Reconnect** checks delivery without sending. If needed, **Retry** uses the same message ID. After a failure, check for edits before sending again. Linked devices keep their drafts and access in memory. Use a new link after closing or reloading the page.

Choose **Disconnect** before closing a phone tab. When the host receives the disconnect, it cancels pending requests and approvals from that device. Work already running can continue on the host. The browser tries to disconnect on exit, but a lost connection or a forced quit can leave a device slot occupied.

Choose **Manage sharing** on the host to check expiry times, rename a device, cancel an unused link or **Revoke** one device. The name is a private label you assign. Anyone who opens its link first gets that label. You can also choose **Revoke device** while reviewing a request. Revocation or expiry stops that device’s pending requests. Other devices stay linked. Work that has already started can finish on the host.

**Stop sharing** revokes every device and cancels the unused link. Sharing also ends after eight hours, when a save fails, or when you close the chat, change its project or agent settings, reload or quit the host. Reopening a closed chat keeps its history and requires a fresh link.

**Stop sharing before switching accounts.** Next checks the default or named profile folder and the metadata of the [Codex](https://developers.openai.com/codex/auth) or [Claude Code](https://code.claude.com/docs/en/authentication) login cache and configuration when devices join, reconnect or read messages, before starting work and before sharing saved results. It never reads the credential contents. Changing these files can end a link, including after a token refresh. Antigravity uses its current sign-in. Each linked message with an unverifiable sign-in needs approval on the host.

Some sign-ins, such as those kept in an operating system keychain, can change independently of the profile. When Next can’t verify the sign-in, you approve each linked request on the host. Sending a message on the host or starting a queued follow-up ends sharing automatically. Your local work continues. Copy a fresh link after the reply finishes if you want to share the updated chat.

### Preview media in a live chat

Select an image, audio clip or video in a connected desktop conversation. The first time you open a file from its project, check the computer and folder before granting read access. Media and text previews have separate permissions. Leaving or closing the chat, changing its project folder or disconnecting ends both permissions. Ordinary chat attachments use the existing connection.

Choose **Retry** after an interruption or **Reconnect** after losing the connection. Playback returns to the last position and follows your latest Play or Pause choice, even while a seek was buffering.

If an attachment has changed or the computer can’t verify its original version, close the preview and open it again. For a project file with no version information, choose **Open current file** to inspect it before pressing Play. If the folder or computer changed, check the destination first.

A small image preview and its full view use the same download. Some image formats need the whole file before a preview appears.

To check playback locally, run `node desktop/media-smoke.mjs` with Playwright Chromium and an ffmpeg build that includes libvpx. The check measures time to first frame, bytes and stalls against a simulated host on loopback.

#### Mark an image or video frame

Choose **Annotate** in the preview. Video pauses on the current frame. Tap to mark a point or drag to mark a rectangle. For keyboard control, focus the image and move with the arrow keys. Hold Shift to extend a rectangle and press Enter to mark it. Select a number to edit its note or remove the mark.

**Add to draft** attaches a marked PNG and numbered notes to the original chat. For a video, the notes include the timestamp. If the draft is full, choose which old files to remove and use **Add to draft** again. Nothing is removed until the image fits. Review the draft before sending. Canceling, leaving the chat or losing the connection discards marks you haven’t added.

### Use Syl Connect

Choose **Computers → Manage connections** at the bottom of the sidebar, or click the computer name above a local chat and choose **Manage connections**. Opening this panel checks the gateway without pairing. **Refresh** checks again. The pencil sets a nickname in this desktop’s `computer-names.json` profile file. It survives a restart. Clear the nickname to return to the original name.

- **Available** means the gateway reports that live access is available. **Connected** means this desktop has a live session. **Syl Code closed** means the computer answered but its app is closed. **Offline or asleep** means the gateway cannot distinguish those two states. **Status unknown** means it couldn’t confirm the host state.
- The saved list shows its last reported sync time or age. **Stale** means the list is at least an hour old. Individual messages may be older or missing. A missing or invalid timestamp displays **Sync time unknown**.
- Select a duration beside the computer and choose **Connect**. The timer starts when the connection succeeds. **Until disconnect** leaves the session open until you disconnect, reload or quit. A network interruption or the host’s own access limit can end any session earlier. Reconnecting starts a new session with the last duration you chose for that computer in this window.

Click **Computers** at the bottom of the desktop sidebar and choose **Connect** beside Fedora, MacBook or Pi. The dots there show which are connected. Connecting closes this list and adds that computer’s live chats above. During a search the list stays open and shows the result there. Open a chat to read recent messages and reply here. The conversation and the work stay on its host. Check the computer name above the chat and the existing agent’s permissions beside the composer before sending. If the agent needs approval, respond on the host.

- Use **+** beside the computer to start a draft there. Choose a project from that computer or leave **No project** selected. Choose a model and send the first message to create the chat. New chats use **Ask first**. While viewing a remote chat, **New chat** also names and keeps that computer.
- Use **Search chats** to combine words from a title, project, machine or recent text. The desktop searches local history and the most recent 65,536 characters in up to 12 conversations you’ve opened per live connection. Disconnecting clears that search data. Use **×** beside the chat to close it on the host. **Closed** includes chats from connected computers. Reopen a chat to reply. A host can refuse to close a chat while work is running.
- Use the power icon to disconnect. This ends the connection in this window. Running work can continue on its host. Remote drafts stay in memory on this desktop until reload or quit. Reconnecting never sends a draft. If delivery is uncertain, check the conversation first. **Retry same message** keeps the original message ID. **Edit draft** starts a new attempt on your next send.
- If the chat’s folder, agent, model or permissions change, check the new details and select **Use updated chat** before sending. An uncertain message can only be retried at its original destination. If it didn’t arrive and you want to send it to the updated chat, choose **Edit draft** first.
- Select a local chat or the local computer name beside **Other computers** to return. The project terminal, local queue and file review belong to local chats.

The live client uses the existing Syl Code host and Syl Connect. Save the bare Tailscale hostname of the gateway in the desktop profile’s `syl-connect-host` file before starting the app. Omit the scheme, port, path and credentials. The gateway on port 8894 handles pairing and Pi access. Its bridges on 8897 and 8898 reach Fedora and MacBook. Opening the app alone makes no connection. This desktop keeps credentials for the live sidebar in memory and leaves remote messages and drafts out of `workspace.json`.

This view supports text replies and new chats with available standard Codex and Claude Code models. Unsupported agents, including the older Syl provider that redirects work to the Pi, are read-only. Connecting to the Pi itself is an explicit choice.

### View the Pi screen

Choose **Open Pi screen** in the **…** menu beside the chat title. The Pi uses the Syl Connect gateway hostname in this profile, the Syl app’s HTTPS service and a password-protected TigerVNC screen. Enter the screen password each time you connect. Opening the screen leaves your chat, project and draft where they are.

- Start in **View only**. Choose **Actual size** to inspect a detail and **Fit to window** to see the whole desktop.
- **Take over** asks the Pi to pause Syl’s desktop controls. After confirmation, you can click and type on Pi. **Give back** stops input immediately and returns to view only. **Esc** closes the screen. Reconnecting starts in view only.
- Click a field on Pi, then choose **Paste on Pi** to send up to 4 KiB of plain text from this computer. On a compatible Pi screen, Syl sends Ctrl+V once. Check the field before trying again. If the text is still on Pi’s clipboard, click the field and use the app’s Paste command, usually Ctrl+Shift+V in a terminal. Older screens support Latin-1 only and require a manual paste.
- Copy text inside the Pi app, then choose **Copy from Pi** to replace this computer’s clipboard with that text, up to 64 KiB. Some Pi applications also offer selected text. Syl never syncs the two system clipboards automatically.

Giving back control, hiding the window or losing the connection stops input and cancels pending clipboard reads. A clipboard write already submitted to the operating system can still finish. Wait for it to finish before copying or pasting again, even after reconnecting. If the Pi can’t confirm release, its pause expires within 150 seconds of the last successful renewal.

### Read a saved Fedora conversation

Click the computer name above a local chat to open **Computers**. Search by title or project and select a saved chat. The gateway can show a read-only copy while Fedora is offline. Saved copies can be incomplete or older than the live conversation.

When Fedora is online, **Show live chats** brings its chat list into the sidebar. From a saved copy, **Open live here** opens the corresponding live chat. The separate-window icon opens the previous Fedora client in its own isolated session.

## Send files and read code

Paste a screenshot, drop files over the chat or use **Attach files**. On a phone, choose **Photos** or **Files** in a live chat or a new message. Check the destination and remove any files you don’t need. Add a message and send when ready. If an upload fails, check the destination before retrying. Reconnecting keeps the draft unsent. Reselect files after a reload. Phone draft recovery saves text and a reminder about missing files. If delivery was unconfirmed before a reload, check the chat for both your message and its files. Delete the recovered draft if it arrived. Otherwise, edit the draft and attach the files again before sending a new message.

Choose up to eight files totaling 20 MiB. PNG, JPEG, GIF and WebP images can be up to 10 MiB each. Wait for the local queue to finish before attaching files. Local Claude Code and Antigravity support up to 128 KiB of UTF-8 text across attachments. For images, Antigravity accepts PNG, JPEG and WebP. Guest links and chat copies carry text only.

Copy a whole reply, copy code from a fenced block or expand tool output below a response. Click a web link to open it in your browser. The site follows each labelled link, and hovering shows the full address. Links to local files, other apps or addresses containing sign-in details stay as text. Select a file reference to read the surrounding lines in the chosen project. Remote previews require separate read access and a host that can refuse symbolic links in every part of a path. On older hosts, open the file on its original computer instead. File previews support UTF-8 text up to 256 KiB. A web image shows as a link to its address and never loads by itself. Local tool details and attachment names disappear on reload.

## Continue on another computer

Click the computer name above a local chat to open **Computers**.

- To work in the original chat, select **Open live here**. Its replies run on Fedora. To create a separate conversation, choose **Continue here** on a saved chat or use the copy icon in a live or linked desktop chat. A saved copy can be used while Fedora is offline.
- For a direct transfer, on the **receiving desktop** choose **Transfer a copy**, pick an existing local project or **No project**, then **Copy receiving link**. Keep the panel open. Use Tailscale Serve as described above and stop any existing share on this receiver first. The private link shares the folder name and accepts one copy for ten minutes. Only give it to your own device.
- On the **sending desktop**, open the source chat and choose **Transfer a copy**. Paste the link, select **Review**, check the receiving host and project, select the text, and choose **Send copy**. The sender shares the computer name shown in the review along with the selected text and title. If confirmation is lost, check the receiver or retry the same text with the same link. A different copy needs a new link. On the receiver choose **Review incoming text**, verify the folder and contents, then create the chat. The sender supplies its own name. Check it against your other computer. Closing the receiving panel discards an unaccepted copy.
- To go between two Syl Code Next desktops, choose **Save this chat**. Transfer the file privately, then choose **Open chat file** on the other computer. These file actions work without a configured gateway.
- To bring a phone conversation to the desktop, tap the download icon at the top of the conversation. Choose **Download** or use **Share** if your browser supports sharing this file type. Open the resulting file on the desktop with **Open chat file**.

Check the source, destination, title and text in the preview. For longer chats the last 10 messages are selected by default. You can choose the last two or all the loaded messages. **All** covers only the text available when you opened the preview. A saved chat can be incomplete, and older gateways may omit who wrote an automated message. Review the text before you use it.

**Create local chat** makes a separate conversation on this computer. The default is **No project**, which is read only. Choose an existing local project explicitly or attach one later. In a project the copy starts in **Auto**, so the agent can edit files and run commands that its classifier allows. Check the full path, especially if several folders have the same name. The original and its drafts stay in place. Future messages stay separate. The selected agent gets recent history only when you send a message.

A `.sylchat` file stores the title, text and speaker roles as unencrypted JSON. Treat it as private and only open files you trust. Drafts, project settings, credentials, attachments and permissions aren’t added to a copy. Anything written in a message or the title, including sensitive text, travels with it. The limits are 2 MiB, 4,096 messages and 512 UTF-16 code units for the title. Choose fewer messages if your selection is too large. Use a new filename when saving.

## Search saved chats across computers

On your desktop choose **Computers → Search saved chats on Pi**, or start a sidebar search and choose **Search saved chats on Pi**. On the phone, start in **Saved chats**. You can also choose **Live chats** and a computer to search its current titles and projects. Both clients include recent text from up to 12 live chats opened on that connection. Disconnect to clear it. Search combines words from the computer, title and project. A redacted work chat can show its listed parent title or an ID suffix to distinguish similar results. These labels leave the original title unchanged.

Select **Search message text** to check up to 12 additional saved conversations at a time. The count shows which chats remain unchecked or unavailable. You can stop, narrow the search or retry unavailable conversations without checking the rest. If the gateway denies this device access, the saved list clears. Refresh to check access again. Search checks text in one saved message at a time. Changing the filters discards the text matches.

Choose a computer or open a chat to check when its list last synced. On a phone, tap the computer above the open conversation. A list timestamp does not guarantee that the text is current. Earlier messages may be missing and saved results do not include attachments. **Continue here** reviews a separate copy. Projects with identical names can be different repositories, so the destination starts at **No project**.

## Continue a chat on your phone

For a direct link from Syl Code Next, follow [Link a Next chat directly](#link-a-next-chat-directly). The following instructions cover the separate Syl Connect chat list.

Run `pnpm run build:phone` and open [the offline phone preview](dist/phone-demo.html). You can filter by machine, search for words from a project and title together, and try **Connect** and **Send**. It only uses sample chats. The preview makes no network requests.

The separate `dist/phone-workspace.html` build is staged for the Syl Connect HTTPS gateway under `/syl-phone/` on port 8894. See [staging and phone checks](phone/WORKSPACE.md) before installing it. Opening a conversation reads its saved copy. The gateway used for development returns up to 400 recent records. The copy may be older than the live chat. When the gateway is reachable you can still read this copy while the computer is offline.

Use **Live chats** to choose a computer and browse **Recent chats**, **Needs you** or **Closed**. Reopen a closed chat on its original computer. **New chat** starts on the computer you choose, with a project or **No project** and an available model. New chats use **Ask first**. To start from a saved chat instead, follow these steps.

1. Choose a chat. Search works with the full computer name or ID, too. Tap the computer at the top to check its full name, the chat and the project. **Show Fedora chats**, for example, clears the search and project filters and lists only Fedora chats. Back keeps your filters. You can draft a message before connecting.
2. Tap **Connect** to pair this tab with the computer and see its recent live messages. Fedora and Mac need Syl Connect and Syl Code running. The Pi is only used for live work when you choose a Pi chat. Connecting never sends your draft.
3. Tap the arrow to send. A busy chat queues the reply. Replies use the conversation’s existing provider, project and permissions on that computer. For a Codex command, tap **Review command** and check the computer, folder and exact command before allowing it once or declining. The chat folder can differ from the directory in the command. The phone checks the chat and turn again before responding. If either changes or the command is missing, review it on the host. Handle Claude Code tools and other approvals on the host.
4. Tap **Live ×** to disconnect, or go Back to the same spot in the results. If delivery is uncertain, reconnect and check the chat. An unchanged retry reuses the message ID until the computer confirms delivery or explicitly declines it. After a confirmed rejection, Send starts a fresh attempt. The app never resends automatically.

By default, drafts disappear on reload. On a private phone, **Drafts → Enable recovery** saves unsent text, its destination and retry IDs unencrypted in browser storage. Use one tab. Delete individual drafts or erase them all under **Drafts**. Reconnecting never sends a draft. Reading positions and pairing keys stay in memory and disappear when you leave the page. The host checks its own permissions and issues a scoped session. The gateway supplies pairing links and the saved chat list. Live messages use the selected host’s protocol 2 connection over the existing Syl Connect bridge on port 8897 for Fedora, 8898 for Mac, or the same gateway origin for Pi. The page does not transfer the workspace.

Building leaves the existing phone link unchanged. Before hosting the new page, check the gateway’s service worker. The development version caches every successful navigation under `/`. The staging helper guards only page navigations under `/syl-phone/` to preserve the existing offline manifest. Activate the updated worker before visiting the new page and check that the original home still loads offline.

After building, run `pnpm run smoke:phone` and `pnpm run smoke:live`. They exercise the offline preview, saved reads and live replies with simulated gateway and host traffic in Chromium at phone sizes. For a second engine, install the matching browser with `pnpm exec playwright install webkit` and append `--webkit` to `pnpm run smoke:phone`, `pnpm run smoke:live` or `pnpm run smoke:handoff`. Phone screenshots use Chromium.

For the cross-device check, run `node phone/build.mjs` and then `node desktop/cross-device-smoke.mjs`. A simulated Fedora chat receives a desktop reply and a phone retry. The check follows a reviewed pair of messages into a separate local chat and verifies the input received by the local CLI stand-in.

## Check the prototype

Run `node desktop/connections-smoke.mjs` for the manager at desktop and phone widths. It checks gateway and saved-list status, nicknames, timed access, lost connections, explicit disconnect and draft recovery with simulated hosts.

Run `node desktop/legacy-smoke.mjs` with Node’s built-in SQLite support to check preview, import, undo, repeat import, restart and folder selection against a temporary database in headless Chromium.

Run `node desktop/files-smoke.mjs` to browse temporary projects, open text and images, check unavailable paths and return to the same draft at three window widths.

Run `node desktop/models-smoke.mjs` to select a model in chat, change a Mission coordinator during a reply and restart one task on its original branch. Stand-in CLIs exercise default and explicit choices without using a real account.

Run `node desktop/usage-smoke.mjs` to check named defaults, effort, model changes inside a chat, the choice a new chat starts with and usage for several accounts. Stand-in CLIs answer the same questions as the real ones. It also covers a CLI that stops answering, and ends with the next check.

Run `node desktop/choices-smoke.mjs` to check effort levels while a CLI is slow or silent, changing an effort back, levels that another access setting doesn’t have, which model a new chat or draft starts with after replies, a failed send, a close and a reload, a session setting that is turned off, conversations saved before Syl checked sign-ins, and chats whose account nobody could name.

Run `node desktop/real-cli-check.mjs` with Claude Code and Codex installed. It starts both in temporary profiles against a model server on this computer, without an account or a real message. It compares the default Syl shows with the one each CLI uses, checks that reading the status starts no hook and sends nothing to the model, that Syl opens no sign-in file, stops each CLI in the middle of a command and goes on in the same session, and checks how each CLI reports a missing session. Run it again after a CLI update.

Run `node desktop/references-smoke.mjs` to quote open, closed, imported and long chats at 1170 and 375 pixels. It checks search, removing a chat, a failed send, reload, queued messages, **Stop & send**, a resumed session, another account, a mission’s new coordinator, a changed sign-in and an original that is gone. Stand-in CLIs record what each account receives.

Run `node desktop/memory-smoke.mjs` to check that a new project chat or mission keeps the agent’s session through follow-ups and a restart, that a replaced sign-in gets neither the session nor the conversation, that a deleted session is named, and that turning it off keeps nothing. It ends with the check of the installed CLIs, or says that it skipped it.

Run `node desktop/sidebar-folds-smoke.mjs` to collapse and expand sections, individual missions, imported and local projects, and connected computers across search and reload, with a working mission kept in view.

Run `node desktop/home-smoke.mjs` to check that working, finished and failed chats move to the top of the sidebar and appear on a new chat, with Quiet mode and a connected computer. It also restarts with unread, working and closed chats on that computer, and reconnects an open one during a search. `SYL_WIDTHS=390` runs one width.

Run `node desktop/delete-smoke.mjs` to open chats from the closed list and a search, and to delete chats, a draft, a mission that is still working with a task, and two projects, at desktop and phone widths.

Run `node desktop/steer-smoke.mjs` to stop a working agent with messages queued, send one of them now and stop it for a new one, with both CLIs’ stand-ins at desktop and phone widths. It checks what stays in the chat, the order, and that each message reaches the same session.

Run `node desktop/recovery-smoke.mjs` for what happens in the wrong moment: tasks that finish while a message is tried again, a restart before that, a reply that ends while a deletion is being confirmed, files whose destination changes and briefs that make odd names. `SYL_CASE` picks the cases whose name contains it. Run `node desktop/quit-smoke.mjs` to close the window and quit the real app while an agent works.

Run `node desktop/sidebar-smoke.mjs` to check sidebar filters, quiet mode, linked approval, focus, Close and Reopen with temporary profiles and simulated computers at desktop and narrow widths.

Run `node desktop/host-smoke.mjs` for a direct link between two isolated desktops and a phone-sized browser. It checks the original session and folder, linked edits running in the chat's own mode, work without a project, lost replies, draft isolation, per-device access and canceling a link. With an unverifiable sign-in it checks the full prompt in the approval dialog, Decline, withdrawal, stopping sharing and revoking a sender during approval. The test uses headless Chromium, a loopback server, simulated HTTPS forwarding and a CLI stand-in. It never starts Tailscale.

After `pnpm run build:phone`, use `pnpm run smoke:handoff` to download a phone copy, continue from a simulated Fedora gateway, and transfer files between two isolated desktop profiles. The checks use a simulated share sheet and native dialog stand-ins.

Run `node desktop/queue-smoke.mjs` to exercise concurrent chats at two widths. It checks the prompts received by isolated CLI stand-ins, ordering, Auto follow-ups without approval, replacement, retry and recovery after reload.

Run `node desktop/branch-smoke.mjs` to check branch review at desktop and narrow widths. It creates a temporary Git conflict, compares both sides, checks recovery files and tests automatic branch deletion settings, stale checks, denied decisions and verified closure with a GitHub CLI stand-in and simulated confirmation.

Run `node desktop/review-smoke.mjs` to try both providers with stand-ins and real temporary files. It checks the diff, line comments, explanations, undo, conflict protection, staged edits and reload at two window widths.

Run `node desktop/terminal-smoke.mjs` for a headless coding session. It checks out a local Git fixture, lets a CLI stand-in edit in Auto, and uses an interactive `/bin/sh` to inspect the diff and check the file. It also exercises resize, project switching, interruption, exit and restart.

Run `node desktop/missions-smoke.mjs` to check missions at 1170, 390 and 375 pixels. A stand-in coordinator reads its brief, splits the work into tasks and waits for them. The smoke also edits the brief, reloads, closes and reopens the mission, and checks that a normal chat gets no brief.

Run `node desktop/agent-tasks-smoke.mjs` to check tasks started by the agent at two widths. CLI stand-ins call the task tools over HTTP from a new chat’s first message, wait for both results and list them later. The smoke checks the branches, the saved results, the refused key after the reply and that Read only gets no tools.

Run `node desktop/edit-smoke.mjs` to check Read only, Auto and Full access launches, cancellation, session resumption and retry in temporary projects. It substitutes the CLI programs.

Run `node desktop/clone-smoke.mjs` to test GitHub search, cancellation, conflicts, a local Git clone and restoration in headless Chromium. It uses a temporary Git configuration, a GitHub CLI stand-in and a simulated Electron bridge.

Use `node --test` for unit tests and `pnpm run smoke:desktop` for the Electron check. Run `pnpm run smoke:restart` for reload, quit, recovery and profile isolation. Run `pnpm run smoke:agents` for provider selection, project routing, chat switching, failure and cancellation. Run `node desktop/remote-smoke.mjs` for the sidebar, in-window live messages, draft isolation and reconnection at two widths using simulated hosts and headless Chromium. Run `pnpm run smoke:fedora` for the saved picker, isolated live window and offline behavior using a simulated gateway. These checks use temporary profiles and local stand-ins for the CLIs and folder dialog. They do not need a subscription. The [browser check](prototype/README.md#check-the-demo) exercises the sample file separately.
