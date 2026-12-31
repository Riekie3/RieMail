# Releasing RieMail (Windows)

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the installer and creates a **draft** release.

## How the app learns about new versions

At start-up, and every four hours, RieMail asks GitHub for the latest published release. If its tag is a higher version than the running app, it offers to open the download page. Drafts and pre-releases are not offered.

So for every release: raise the version in `src-tauri/tauri.conf.json`, `package.json` and `src-tauri/Cargo.toml`, push the matching `v*` tag, and publish the draft.

## Still open

1. **Updater key pair**, only needed to install updates from inside the app. `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` is empty.
   - Generate a key: `npm run tauri signer generate -- -w <path outside this repo>`
   - Put the public key in `tauri.conf.json` and set `bundle.createUpdaterArtifacts` to `true`.
   - Add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as GitHub secrets.
   - Back up the private key. Without it, installed copies cannot be updated.
2. **Code signing.** Unsigned installers trigger a Windows SmartScreen warning.
3. **Privacy policy and download page** on rie-sources.com.
