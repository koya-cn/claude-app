#!/bin/sh
# claude-resume mod を Windows 側の Herdr.app の mods フォルダへ入れる（spec 8）。WSL から実行する。
# Windows のユーザー名は決め打ちせず、tests/check-mod.sh と同じく herdr-app.exe の場所から決める。
# herdr-app check が mod のフォルダに書き出す gpui-kit.d.ts と jsconfig.json はコピーしない。
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/claude-resume"

EXE=""
for f in /mnt/c/Users/*/AppData/Local/Programs/herdr-app/herdr-app.exe; do
  if [ -f "$f" ]; then
    EXE=$f
    break
  fi
done
if [ -z "$EXE" ]; then
  echo "install: herdr-app.exe が見つかりません（Herdr.app が入っていない、または WSL ではありません）" >&2
  exit 1
fi
USER_DIR=${EXE%%/AppData/*}
MODS="$USER_DIR/.config/herdr-app/mods"
DEST="$MODS/claude-resume"

if [ ! -d "$MODS" ]; then
  echo "install: mods フォルダがありません: $MODS（Herdr.app を一度起動してから実行してください）" >&2
  exit 1
fi

mkdir -p "$DEST"
if command -v rsync >/dev/null 2>&1; then
  # --delete で、前の版にあって今は無いファイルを消す（除外したファイルは消さない）
  rsync -a --delete --exclude gpui-kit.d.ts --exclude jsconfig.json "$SRC/" "$DEST/"
else
  rm -rf "$DEST/lib" "$DEST/ui" "$DEST/main.js" "$DEST/mod.json"
  cp -R "$SRC/." "$DEST/"
  rm -f "$DEST/gpui-kit.d.ts" "$DEST/jsconfig.json"
fi

printf 'install: %s に入れました\n' "$DEST"
echo "install: 開いている claude-resume のタブは、閉じて開き直すと新しい版になります"
