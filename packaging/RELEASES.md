# Release Syl Code Next

A stable GitHub Release supplies the desktop update and a phone page for the private gateway. Each device makes its own decision. The first build with this feature is 0.2.0. [Install it manually](../README.md#first-install-or-manual-update) on each computer and stage the initial phone page separately. Older builds cannot display the prompt. The Pi is a remote target and has no desktop package.

## Prepare locally

1. Set a higher three-part numeric version in `package.json`, such as `0.2.1`. Use a clean, reviewed commit. The app follows the latest stable `vX.Y.Z` release of [PetarKalinovski/syl-code-next](https://github.com/PetarKalinovski/syl-code-next/releases). A commit alone never triggers installation.
2. On the release Mac, install locked dependencies and Playwright Chromium. Write public, plain-text notes outside the checkout. These notes also appear inside the app. Use at most 4,000 characters and leave out private names, paths and chat content.
3. Run the following from the repository root. Preparing builds both installers, tests the packaged interfaces in headless Chromium, exercises the Fedora installer in a temporary home, builds the phone page and signs the release. Use `SYL_ELECTRON_ZIPS` for a local directory of the matching Electron archives if needed.

```sh
node --test test/updates.test.mjs test/installers.test.mjs test/phone-workspace.test.mjs
node desktop/updates-smoke.mjs
pnpm run release:prepare /path/to/public-notes.txt
node phone/updates-smoke.mjs
pnpm run release:verify
```

The output is in `dist/releases/v<version>-<first 12 characters of commit>`. Keep the prepared directory intact. Verify again from that same commit before publishing. The five public files are the Mac package, Fedora archive, `phone-workspace.html`, `syl-update.json` and `SHA256SUMS`. The release signature covers the version, commit, notes, names, sizes and SHA-256 hashes. The desktop verifies the signature with its [built-in public key](../src/update-key.mjs) and checks the selected file after download and again on installation.

**Back up the private signing key securely.** Only the release owner needs `~/.config/syl-code-next-release/ed25519.pem` on the release Mac. Keep the directory at mode 700 and the file at 600. Never share the key, put it in Git, attach it to a release or include it in an app. A different key cannot update existing installs. If the key is lost or compromised, distribute a replacement trust key through a separately verified manual build. The release signature is independent of Apple Developer ID. The Mac app is ad hoc signed and the installer is unsigned and unnotarized.

## Publish with owner authorization

Make sure the reviewed commit is available in the GitHub repository, verify the version and notes, and use an authenticated GitHub CLI with release access. The following example publishes **publicly**. Substitute the exact version you prepared.

```sh
pnpm run release:publish v0.2.1
```

The command checks the signed bundle, rejects an existing or higher stable tag and targets the signed commit. [GitHub CLI](https://cli.github.com/manual/gh_release_create) uploads the assets through a draft and then publishes it as Latest. If publication is interrupted, inspect any draft and tag before retrying. Keep published version numbers unique. For a correction, publish a higher version.

Run a [manual update check](../README.md#get-updates) on a computer with the preceding version. Verify the version, notes and platform. Choosing **Later** or cancelling the download must leave the app running. An unavailable or invalid release can be retried manually. Source runs and unsupported architectures skip the check. The desktop sends public requests to GitHub without an account token, project information or chat data.

## Phone rollout and recovery

Publishing does not deploy to the gateway. For an authorized rollout, confirm `dist/phone-workspace.html` matches the signed phone asset and follow the [worker and gateway checks](../phone/WORKSPACE.md). Keep the previous page and worker for recovery. An open tab offers a reload only after the gateway serves a higher version.

On Fedora, keep the extracted installer for `python3 install.py --rollback`. The per-user launcher switches back to the previous checked build. On Mac, keep the last working installer and use a newer corrective release if version checks prevent a downgrade. Back up the app profile before manual recovery.
