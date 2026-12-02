#!/bin/sh
# テスト 55: `herdr-app check` で herdr-mod の 2 つの mod（claude-resume・claude-resume-button）が通ること
# （claude-resume の spec N-6、herdr-app-resume-launcher の spec L-8）。
# herdr-app check は mod を 1 回読み込んで描画し、失敗なら非 0 で終わる。画面（Space やタブ）は変えない。
# herdr-app.exe が見つからない環境では skip して exit 0。
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT="$(cd "$HERE/.." && pwd)"
MODS="claude-resume claude-resume-button"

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

run_check() {
  if command -v timeout >/dev/null 2>&1; then
    timeout 120 "$EXE" check "$1"
  else
    "$EXE" check "$1"
  fi
}

# 1 つの mod を確かめる。$1 は mod のフォルダ名
check_one() {
  MOD_DIR="$ROOT/$1"
  if [ ! -d "$MOD_DIR" ]; then
    echo "check-mod: FAIL: mod folder not found: $MOD_DIR" >&2
    return 1
  fi
  WIN_PATH=$(wslpath -w "$MOD_DIR")
  printf 'check-mod: herdr-app check %s\n' "$WIN_PATH"
  if run_check "$WIN_PATH"; then
    return 0
  fi

  # WSL 側のパス（\\wsl.localhost\...）を herdr-app.exe が読めない場合に備え、
  # Windows 側の一時フォルダへコピーして確かめ直す。結果はこちらを正とする。終わったら消す
  TMP_PARENT="$USER_DIR/AppData/Local/Temp"
  if [ ! -d "$TMP_PARENT" ]; then
    echo "check-mod: FAIL (Windows temp folder not found: $TMP_PARENT)" >&2
    return 1
  fi
  TMP=$(mktemp -d "$TMP_PARENT/$1-check.XXXXXX") || return 1
  mkdir "$TMP/$1" && cp -R "$MOD_DIR/." "$TMP/$1/" || { rm -rf "$TMP"; return 1; }
  TMP_WIN=$(wslpath -w "$TMP/$1")
  printf 'check-mod: retry from a Windows-side copy: %s\n' "$TMP_WIN"
  run_check "$TMP_WIN"
  rc=$?
  rm -rf "$TMP"
  TMP=""
  return $rc
}

# 途中で止めたときも、Windows 側の一時フォルダを残さない
TMP=""
trap '[ -n "$TMP" ] && rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM
status=0
for m in $MODS; do
  check_one "$m" || status=1
done
exit $status
