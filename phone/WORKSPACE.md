# Stage the phone workspace

Run these checks from the repository root with the locked dependencies and the matching headless Chromium installed.

```sh
node --test test/phone-workspace.test.mjs test/remote-catalog.test.mjs test/remote-ipc.test.mjs
node phone/build.mjs
node phone/smoke.mjs
node phone/live-smoke.mjs
node phone/workspace-smoke.mjs
node phone/updates-smoke.mjs
node phone/rollout-smoke.mjs
```

The build writes a standalone gateway page at `dist/phone-workspace.html`, a local compatibility copy at `dist/phone.html` and the existing offline sample at `dist/phone-demo.html`. The workspace smoke opens the staged page against simulated hosts. It does not install anything on the gateway. Set `SYL_SCREENSHOTS` to a local directory for Chromium screenshots.

The rollout smoke uses two isolated loopback origins. It first reproduces the old offline homepage replacement, then verifies that the protected worker keeps both the home and the offline manifest.

## Update an open phone workspace

Publishing a [GitHub release](../packaging/RELEASES.md) leaves the private gateway unchanged. After a separately authorized rollout, an open workspace checks its own page when you return to the tab, hourly while visible and when you tap **Refresh chats**. The check requests the version at the start of the page and omits credentials, query strings and fragments. The offline preview and direct single-chat links have no update check.

The notice appears only in **Saved chats**. Choose **Later** to keep using this tab, or **Reload** to check the offered version once more and open it. A different version needs another tap. While the new page loads, the old one pauses input. **Cancel reload** stops the navigation and returns you to the original workspace.

With unsaved text, enable recovery under **Drafts** on a private phone or finish sending first. Resolve pending deliveries and send or remove attached files before reloading. If saving failed or another tab changed the stored copy, keep the tab open and copy your text somewhere safe.

## Before a separately authorized rollout

1. Preserve the original gateway home, offline cache and current service worker. Inspect the worker that controls the phone. A worker that caches every successful navigation under `/` can replace the offline home after just one visit.
2. Run `node phone/stage.mjs /path/to/copied-sw.js /path/to/new-directory` with a local copy of the gateway worker. The output includes the recovery copy, proposed worker, new page and SHA-256 checksums. An existing output directory or unrecognized handler stops staging. Review the diff. Only navigations under `/syl-phone/` should bypass the worker, so the existing offline manifest stays available. Keep the recovery copy outside the web root.
3. After authorization, install only the reviewed worker first. Check that it has activated on the phone and confirm the old home and manifest still open offline. Until this is true, keep the staged page off the gateway.
4. Serve only the staged file at `/syl-phone/phone-workspace.html` on the existing private HTTPS gateway on port 8894. Keep the original homepage, manifest, links and worker scope unchanged. Serve the HTML bytes unchanged. Set a no-store response for this page if possible. The existing static handler requests revalidation. Do not add a second service worker.
5. Check the original home offline again after visiting the new URL. If the home changes, remove the staged route, restore the original worker and home from the retained versions, and verify the original offline navigation before another attempt.

## Check on a phone

- Use **Live chats** to choose the computer, then open **Recent chats**, **Needs you** or **Closed**. Close and reopen a test chat. Check that its history and computer stay the same.
- Use **New chat** to select a computer, a project or **No project**, and an available Codex or Claude Code model. The chat starts when you send. New chats use **Ask first**. Check the computer above the keyboard in portrait and landscape.
- Use **Review command** for a pending Codex command with a live provider and a complete review card. Read the host, folder and question before deciding. Try **Decline**, then use a separate safe test request for **Allow once**. Other requests need attention on the host. Handle approval for a directly linked Next chat on its original host.
- On a private device, **Drafts → Enable recovery** saves unsent text, its destination and retry IDs unencrypted in this browser. Use one tab. Anyone with access to this site’s browser storage can read that data. Pairing credentials and received messages stay out of recovery.
- Type a draft, disconnect, reload the page and reopen the chat. Check the text and verify that reconnecting sent nothing. If delivery is uncertain, check the original chat before retrying. If your browser can’t save retry details, copy your draft before changing recovery settings. Retry reuses the same IDs. Editing as a new attempt can create a second message or chat.
- Expand an entry under **Drafts** to inspect or delete that draft. **Delete drafts and turn off** asks for confirmation and removes this feature’s saved drafts and setting. It leaves the offline home and other site data alone.
