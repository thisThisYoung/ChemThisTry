#!/usr/bin/env bash
# Upload the auto-update artifacts (latest*.yml + installers + blockmaps) from
# release/ to the official mirror the desktop updater falls back to when GitHub
# is unreachable (mainland China): https://www.chemthistry.com/updates/
#
# Run AFTER every release build, with the version's artifacts in release/:
#   - macOS (built here):      latest-mac.yml + dmg/zip + blockmaps
#   - Windows (built there):   latest.yml     + exe  + blockmap
#   - Linux (built there):     latest-linux.yml + AppImage + blockmap
#
# The .deb is NOT needed by the updater (deb users open the release page),
# but uploading it is harmless and lets the official site serve it.
#
# Usage: SERVER=root@49.232.42.235 ./scripts/upload-updates.sh

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/release"
SERVER="${SERVER:?请设置 SERVER=user@服务器IP，如 root@49.232.42.235}"
REMOTE_UPDATES_DIR="${REMOTE_UPDATES_DIR:-/var/www/chemthistry/website/dist/updates}"

if [ ! -f "$SRC/latest-mac.yml" ] && [ ! -f "$SRC/latest.yml" ] && [ ! -f "$SRC/latest-linux.yml" ]; then
  echo "release/ 下没有 latest*.yml。先在对应平台跑 dist:* 生成更新元数据。" >&2
  exit 1
fi

# Everything the updater may fetch: yml manifests, installers, blockmaps.
# rsync -a keeps sizes/hashes stable; --size-only would also do since the
# filenames are version-pinned.
ssh "$SERVER" "mkdir -p $REMOTE_UPDATES_DIR"
rsync -av "$SRC"/latest*.yml "$SERVER:$REMOTE_UPDATES_DIR/"
rsync -av \
  "$SRC"/*-mac.zip.blockmap "$SRC"/*.dmg.blockmap "$SRC"/*.exe.blockmap "$SRC"/*.AppImage.blockmap \
  "$SERVER:$REMOTE_UPDATES_DIR/" 2>/dev/null || true
rsync -av --max-size=1g \
  "$SRC"/ChemThisTry-*.dmg "$SRC"/ChemThisTry*.zip "$SRC"/ChemThisTry\ Setup\ *.exe \
  "$SRC"/ChemThisTry-*.AppImage "$SRC"/chemthistry_*.deb \
  "$SERVER:$REMOTE_UPDATES_DIR/"

echo "==> 已上传。线上校验："
for f in "$SRC"/latest*.yml; do
  name="$(basename "$f")"
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://www.chemthistry.com/updates/$name")
  echo "  https://www.chemthistry.com/updates/$name → HTTP $code"
done
