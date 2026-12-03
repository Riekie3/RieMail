# Releasing RieMail (Windows)

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds the installer and creates a **draft** release.

## Before the first public release

1. **Updater key pair.** `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` is empty, so auto-update cannot install anything yet.
   - Generate a key: `npm run tauri signer generate -- -w <path outside this repo>`
   - Put the public key in `tauri.conf.json` and set `bundle.createUpdaterArtifacts` to `true`.
   - Add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as GitHub secrets.
   - Back up the private key. Without it, installed copies cannot be updated.
2. **Code signing.** Unsigned installers trigger a Windows SmartScreen warning.
3. **Privacy policy and download page** on rie-sources.com.
