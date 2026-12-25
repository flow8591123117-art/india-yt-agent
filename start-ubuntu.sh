#!/usr/bin/env bash
set -e

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
# Inside Ubuntu proot on Android, Termux paths live under /data/data/ rather than /data/user/0/
PROOT_REPO_DIR="${REPO_DIR/\/data\/user\/0\//\/data\/data\/}"
CMD="${*:-npm start}"
FFMPEG_BIN="${FFMPEG_PATH:-$(command -v ffmpeg || echo /data/data/ai.antigem/files/usr/bin/ffmpeg)}"
FFMPEG_BIN="${FFMPEG_BIN/\/data\/user\/0\//\/data\/data\/}"

exec proot-distro login ubuntu -- bash -c "
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export FFMPEG_PATH=\"$FFMPEG_BIN\"
export CHROME_PATH=\"\${CHROME_PATH:-/usr/bin/google-chrome-stable}\"
export NODE_OPTIONS=\"--require $PROOT_REPO_DIR/proot-playwright-hook.js\"
cd \"$PROOT_REPO_DIR\"
$CMD
"
