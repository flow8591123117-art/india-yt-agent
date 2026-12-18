#!/usr/bin/env bash
set -e

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
CMD="${*:-npm start}"
FFMPEG_BIN="${FFMPEG_PATH:-$(command -v ffmpeg || echo /data/data/ai.antigem/files/usr/bin/ffmpeg)}"

exec proot-distro login ubuntu -- bash -c "
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export FFMPEG_PATH=\"$FFMPEG_BIN\"
export CHROME_PATH=\"\${CHROME_PATH:-/usr/bin/google-chrome-stable}\"
export NODE_OPTIONS=\"--require $REPO_DIR/proot-playwright-hook.js\"
cd \"$REPO_DIR\"
$CMD
"
