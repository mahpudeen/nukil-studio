#!/usr/bin/env bash
set -euo pipefail

# Export cookies YouTube dari browser lokal Mac lalu upload langsung ke Nukil Studio VPS.
# Pakai: ./deploy/sync-cookies.sh [brave|chrome|firefox|edge|safari] [https://content.nukil.my.id]
BROWSER="${1:-brave}"
TARGET="${2:-https://content.nukil.my.id}"
TMP_COOKIES="$(mktemp -t nukil_cookies.XXXXXX.txt)"
trap 'rm -f "$TMP_COOKIES"' EXIT

echo "==> Export cookies YouTube dari browser: $BROWSER"
yt-dlp --no-update --cookies-from-browser "$BROWSER" --cookies "$TMP_COOKIES" \
  --skip-download --no-warnings "https://www.youtube.com/watch?v=jNQXAC9IVRw" >/dev/null

echo "==> Upload ke ${TARGET%/}/api/settings/cookies"
AUTH_HEADER=()
if [ -n "${STUDIO_PASSWORD:-}" ]; then
  AUTH_HEADER=(-H "X-Studio-Password: ${STUDIO_PASSWORD}")
fi
curl -sfS "${AUTH_HEADER[@]}" -X POST -F "file=@${TMP_COOKIES};filename=cookies.txt" "${TARGET%/}/api/settings/cookies"
echo ""
echo "Selesai!"
