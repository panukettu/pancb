#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "pancb requires macOS." >&2
  exit 1
fi

if [[ "$(uname -m)" != "arm64" ]]; then
  echo "pancb currently provides Apple Silicon (arm64) builds only." >&2
  exit 1
fi

REPO="${PANCB_REPO:-panukettu/pancb}"
VERSION="${PANCB_VERSION:-latest}"
DEST="${PANCB_INSTALL_DIR:-/Applications}"

if [[ -n "${PANCB_DMG_URL:-}" ]]; then
  URL="$PANCB_DMG_URL"
elif [[ "$VERSION" == "latest" ]]; then
  URL="https://github.com/${REPO}/releases/latest/download/macos-arm64-pancb.dmg"
else
  URL="https://github.com/${REPO}/releases/download/${VERSION}/macos-arm64-pancb.dmg"
fi

DEST_APP="${DEST%/}/pancb.app"
APP_PATTERN="^$(printf '%s' "$DEST_APP/Contents/MacOS/" | sed 's/[][\.()*^$+?{|]/\\&/g')"
if pgrep -f "$APP_PATTERN" >/dev/null; then
  echo "Quit pancb before installing." >&2
  exit 1
fi

TMP="$(mktemp -d)"
MOUNT="$TMP/mnt"
cleanup() {
  hdiutil detach "$MOUNT" -quiet 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "Downloading pancb (${VERSION})..."
curl -fsSL "$URL" -o "$TMP/pancb.dmg"

mkdir -p "$MOUNT"
hdiutil attach "$TMP/pancb.dmg" -nobrowse -quiet -mountpoint "$MOUNT"

APP="$(find "$MOUNT" -maxdepth 1 -name '*.app' -print -quit)"
if [[ -z "$APP" ]]; then
  echo "No .app bundle found inside DMG." >&2
  exit 1
fi

mkdir -p "$DEST"
STAGED="$DEST_APP.new"
rm -rf "$STAGED"
ditto "$APP" "$STAGED"
rm -rf "$DEST_APP"
mv "$STAGED" "$DEST_APP"
xattr -dr com.apple.quarantine "$DEST_APP" 2>/dev/null || true

echo "Installed pancb to $DEST_APP"
