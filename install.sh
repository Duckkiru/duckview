#!/usr/bin/env bash
# DuckView 1-line installer for macOS / Linux
# Usage: curl -fsSL https://raw.githubusercontent.com/Duckkiru/duckview/main/install.sh | bash
# Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru) - SPDX-License-Identifier: MIT

set -euo pipefail

declare -a CLIS=()
add_if_exists() {
  local bin="$1"
  if [[ -x "$bin" ]]; then
    for existing in "${CLIS[@]:-}"; do
      [[ "$existing" == "$bin" ]] && return 0
    done
    CLIS+=("$bin")
  fi
}

# 1. Check PATH
for name in antigravity-ide antigravity code cursor windsurf; do
  if command -v "$name" >/dev/null 2>&1; then
    add_if_exists "$(command -v "$name")"
  fi
done

# 2. Check standard macOS .app bundles & Linux locations
for candidate in \
  "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide" \
  "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity" \
  "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  "/Applications/Cursor.app/Contents/Resources/app/bin/cursor" \
  "/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf" \
  "$HOME/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  "$HOME/Applications/Cursor.app/Contents/Resources/app/bin/cursor" \
  "/usr/bin/code" \
  "/usr/share/code/bin/code" \
  "/usr/bin/antigravity-ide"
do
  add_if_exists "$candidate"
done

if [[ "${#CLIS[@]}" -eq 0 ]]; then
  echo "Khong tim thay Antigravity IDE / VS Code / Cursor / Windsurf tren may nay." >&2
  exit 1
fi

echo "Dang tai DuckView ban moi nhat tu GitHub Releases..."
URL="$(curl -fsSL "https://api.github.com/repos/Duckkiru/duckview/releases/latest" \
  | grep -oE '"browser_download_url":\s*"[^"]+\.vsix"' \
  | head -n1 \
  | cut -d'"' -f4 || true)"

if [[ -z "$URL" ]]; then
  echo "Chua tim thay file .vsix trong Release moi nhat." >&2
  exit 1
fi

TMP_VSIX="$(mktemp /tmp/duckview-XXXXXX.vsix)"
trap 'rm -f "$TMP_VSIX"' EXIT

curl -fsSL "$URL" -o "$TMP_VSIX"
for cli in "${CLIS[@]}"; do
  echo "-> Dang cai vao $cli..."
  "$cli" --install-extension "$TMP_VSIX" --force
done

echo "Hoan tat! Nhan Cmd/Ctrl+Shift+P -> Developer: Reload Window de dung DuckView."
