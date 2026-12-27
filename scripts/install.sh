#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VSIX="${1:-}"

if [[ -z "$VSIX" ]]; then
  VSIX="$(ls -t "$SCRIPT_DIR"/../*.vsix 2>/dev/null | head -n 1 || true)"
fi

if [[ -z "$VSIX" || ! -f "$VSIX" ]]; then
  echo "Khong tim thay file .vsix. Hay chay 'npm run package' truoc." >&2
  exit 1
fi

echo "Installing: $VSIX"
installed=0

for bin in antigravity-ide code cursor windsurf; do
  if command -v "$bin" >/dev/null 2>&1; then
    echo "-> Installing into $bin..."
    "$bin" --install-extension "$VSIX" --force && installed=$((installed + 1))
  fi
done

if [[ "$installed" -eq 0 ]]; then
  echo "Khong tim thay CLI cua IDE nao (antigravity-ide/code/cursor/windsurf) trong PATH." >&2
  exit 1
fi

echo "Done! Da cai vao $installed IDE. Reload Window de ap dung."
