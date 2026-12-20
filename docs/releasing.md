# Installing, updating and releasing

## Install

Requires macOS on Apple Silicon. Quit pancb before reinstalling.

```sh
curl -fsSL https://raw.githubusercontent.com/panukettu/pancb/main/install.sh | bash
```

This installs the latest release to `/Applications/pancb.app` and clears its quarantine flag. Builds are not notarized, so macOS blocks a DMG downloaded in a browser. Set `PANCB_VERSION=v0.2.0` for a specific release or `PANCB_INSTALL_DIR` for another folder.

## Updates

Stable builds check GitHub Releases 5 seconds after startup and every 6 hours, then download a newer version in the background. Choose **Restart** in the status hint to install it. Unsaved edits prompt first, and cancelling keeps the board open and the update ready.

**pancb → Check for Updates…** checks immediately and reports the result. It also brings back a dismissed update. Turn off background checks with **Settings → General → Automatic updates**. Development builds never update.

## Release

```sh
bun run release <patch|minor|major> [--dry-run]
```

1. Checks that `main` is checked out, clean and up to date with origin, and that every release tag is merged. `--dry-run` stops here.
2. Runs typecheck, lint, format check and tests.
3. Sets the version in `package.json`, commits, tags and pushes `main` with the tag. `electrobun.config.ts` reads the same version.

The tag starts [release.yml](../.github/workflows/release.yml), which builds for Apple Silicon and uploads the DMG, update archive, delta patch, checksum and update manifest to a draft release. It publishes the draft after every upload succeeds. If a run fails before publishing, rerun it or dispatch it with the tag.

`bun run build:stable` builds the same files into `artifacts/` without publishing.
