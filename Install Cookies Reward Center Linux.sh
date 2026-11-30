#!/usr/bin/env bash
set -euo pipefail

finish_install() {
  local status=$?
  if [[ $status -ne 0 ]]; then
    echo
    echo "Installation stopped with an error (exit code $status)."
  fi
  if [[ -t 0 ]]; then
    echo
    read -r -p "Press Enter to close this window..." _ || true
  fi
  return "$status"
}
trap finish_install EXIT

SOURCE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
VERSION="v22.23.5"
ARCHIVE="node-${VERSION}-linux-x64.tar.xz"
ARCHIVE_PATH="$SOURCE_DIR/runtime/$ARCHIVE"
INSTALL_DIR="$HOME/.local/opt/cookies-reward-center"
EXPECTED_HASH="cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8"

if [[ "$(uname -m)" != "x86_64" ]]; then
  echo "This USB installer is for 64-bit Intel/AMD Linux Mint (x86_64)." >&2
  exit 1
fi

if [[ ! -f "$ARCHIVE_PATH" ]]; then
  echo "Bundled Node.js runtime is missing: $ARCHIVE_PATH" >&2
  echo "Prepare the Linux USB installer on your Windows PC, then copy the whole bundle." >&2
  exit 1
fi

ACTUAL_HASH="$(sha256sum "$ARCHIVE_PATH" | awk '{ print $1 }')"
if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
  echo "Bundled Node.js runtime failed its SHA-256 integrity check." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR/lib" "$INSTALL_DIR/public" "$INSTALL_DIR/runtime" "$INSTALL_DIR/data"
cp "$SOURCE_DIR/server.js" "$SOURCE_DIR/package.json" "$INSTALL_DIR/"
cp "$SOURCE_DIR/Start Cookies Reward Center Linux.sh" "$INSTALL_DIR/"
cp -a "$SOURCE_DIR/lib/." "$INSTALL_DIR/lib/"
cp -a "$SOURCE_DIR/public/." "$INSTALL_DIR/public/"
tar -xJf "$ARCHIVE_PATH" -C "$INSTALL_DIR/runtime"
chmod +x "$INSTALL_DIR/Start Cookies Reward Center Linux.sh"

APPLICATIONS_DIR="$HOME/.local/share/applications"
mkdir -p "$APPLICATIONS_DIR"
DESKTOP_ENTRY="$APPLICATIONS_DIR/cookies-reward-center.desktop"
cat > "$DESKTOP_ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=Cookies Reward Center
Comment=Local Cookies Pet Shop rewards demo
Exec=bash "$INSTALL_DIR/Start Cookies Reward Center Linux.sh"
Icon=$INSTALL_DIR/public/assets/cookies-logo-dog.png
Terminal=true
Categories=Office;
EOF
chmod +x "$DESKTOP_ENTRY"

DESKTOP_DIR="$HOME/Desktop"
if command -v xdg-user-dir >/dev/null 2>&1; then
  USER_DESKTOP="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  if [[ -n "$USER_DESKTOP" ]]; then DESKTOP_DIR="$USER_DESKTOP"; fi
fi
if [[ -d "$DESKTOP_DIR" ]]; then
  cp "$DESKTOP_ENTRY" "$DESKTOP_DIR/Cookies Reward Center.desktop"
  chmod +x "$DESKTOP_DIR/Cookies Reward Center.desktop"
fi

echo
echo "Cookies Reward Center is installed at:"
echo "$INSTALL_DIR"
echo "Launch it from the desktop icon or Applications menu."
echo "Its database is kept in $INSTALL_DIR/data and is separate from the Windows shop database."
