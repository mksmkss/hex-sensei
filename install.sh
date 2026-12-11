#!/bin/bash
# Colonist Sensei を Mac に入れる（更新も同じコマンド）
set -euo pipefail

main() {
  local app="Colonist Sensei.app" arch=x64 dest="${SENSEI_DEST:-/Applications}" tmp
  [ "$(uname -s)" = Darwin ] || { echo "このスクリプトは Mac 用です。"; exit 1; }
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] && arch=arm64
  [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
  if pgrep -f "$dest/$app/Contents/MacOS/" >/dev/null; then
    echo "Colonist Sensei を終了してから、もう一度実行してください。"
    exit 1
  fi
  tmp="$(mktemp -d)"
  trap "rm -rf '$tmp'" EXIT
  echo "ダウンロードしています（約130MB）…"
  curl -fL --progress-bar -o "$tmp/app.zip" \
    "https://github.com/mksmkss/colonist-sensei/releases/latest/download/ColonistSensei-mac-$arch.zip"
  ditto -xk "$tmp/app.zip" "$tmp/out"
  rm -rf "$dest/$app"
  mv "$tmp/out/$app" "$dest/"
  xattr -dr com.apple.quarantine "$dest/$app" 2>/dev/null || true
  echo "入れました: $dest/$app"
  [ -n "${SENSEI_NO_LAUNCH:-}" ] || open "$dest/$app"
}

main
