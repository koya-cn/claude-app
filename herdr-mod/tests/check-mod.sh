#!/bin/sh
# テスト 55: `herdr-app check herdr-mod/claude-resume` が通ること（spec N-6）。
# herdr-app check は mod を 1 回読み込んで描画し、失敗なら非 0 で終わる。画面（Space やタブ）は変えない。
# herdr-app.exe が見つからない環境では skip して exit 0。
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
MOD_DIR="$(cd "$HERE/.." && pwd)/claude-resume"

# ユーザー名は決め打ちせず、インストール先の glob から決める
EXE=""
for f in /mnt/c/Users/*/AppData/Local/Programs/herdr-app/herdr-app.exe; do
  if [ -f "$f" ]; then
    EXE=$f
    break
  fi
done
if [ -z "$EXE" ]; then
  echo "skip: herdr-app.exe not found"
  exit 0
fi
if ! command -v wslpath >/dev/null 2>&1; then
  echo "skip: wslpath not found (not WSL)"
  exit 0
fi
USER_DIR=${EXE%%/AppData/*}

if [ ! -d "$MOD_DIR" ]; then
  echo "check-mod: FAIL: mod folder not found: $MOD_DIR" >&2
  exit 1
fi

run_check() {
  if command -v timeout >/dev/null 2>&1; then
    timeout 120 "$EXE" check "$1"
  else
    "$EXE" check "$1"
  fi
}

WIN_PATH=$(wslpath -w "$MOD_DIR")
printf 'check-mod: herdr-app check %s\n' "$WIN_PATH"
if run_check "$WIN_PATH"; then
  exit 0
fi

# WSL 側のパス（\\wsl.localhost\...）を herdr-app.exe が読めない場合に備え、
# Windows 側の一時フォルダへコピーして確かめ直す。結果はこちらを正とする。終わったら消す
TMP_PARENT="$USER_DIR/AppData/Local/Temp"
if [ ! -d "$TMP_PARENT" ]; then
  echo "check-mod: FAIL (Windows temp folder not found: $TMP_PARENT)" >&2
  exit 1
fi
TMP=$(mktemp -d "$TMP_PARENT/claude-resume-check.XXXXXX") || exit 1
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM
mkdir "$TMP/claude-resume" && cp -R "$MOD_DIR/." "$TMP/claude-resume/" || exit 1
TMP_WIN=$(wslpath -w "$TMP/claude-resume")
printf 'check-mod: retry from a Windows-side copy: %s\n' "$TMP_WIN"
run_check "$TMP_WIN"
exit $?
