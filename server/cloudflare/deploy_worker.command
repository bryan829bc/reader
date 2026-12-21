#!/bin/bash
# 朗讀 Reader — put the voice server on Cloudflare (free). Double-click on the Mac, once.
# Needs: a free Cloudflare account, and an Azure Speech resource (Free F0) key + region.
set -e
cd "$(dirname "$0")"
APP_URL="${APP_URL:-https://bryan829bc.github.io/reader/}"
WR="npx --yes wrangler@4"
command -v node >/dev/null || { echo "Node.js is needed. Install the LTS version from nodejs.org, then double-click this again."; read -r -p "Press Enter to close"; exit 1; }

echo "== 1/5 Sign in to Cloudflare (a browser window opens; click Allow) =="
$WR login

read -r -p "== 2/5 Azure region of your Speech resource [eastasia]: " REGION
REGION="${REGION:-eastasia}"

echo "== 3/5 Uploading the voice server =="
OUT=$($WR deploy --var "AZURE_REGION:$REGION" 2>&1 | tee /dev/stderr)
URL=$(echo "$OUT" | grep -Eo 'https://[a-zA-Z0-9.-]+\.workers\.dev' | head -1)
[ -n "$URL" ] || { echo "Could not find the workers.dev address above. Copy it from Cloudflare dashboard."; read -r -p "Paste it: " URL; }

echo "== 4/5 Paste Azure KEY 1 (Azure portal > Speech resource > Keys and Endpoint), then Enter =="
$WR secret put AZURE_KEY
KEY_FILE="$HOME/.reader_tts_key"
[ -f "$KEY_FILE" ] || openssl rand -hex 16 > "$KEY_FILE"
READER_KEY=$(cat "$KEY_FILE")
printf '%s' "$READER_KEY" | $WR secret put READER_KEY >/dev/null
sleep 3

echo "== 5/5 Testing: you should hear HiuMaan =="
curl -s -X POST "$URL/tts" -H "X-Reader-Key: $READER_KEY" -H 'Content-Type: application/json' \
  -d '{"segments":[{"voice":"zh-HK-HiuMaanNeural","text":"你好，朗讀伺服器已經設定好。"}]}' -o /tmp/reader_test.mp3
if file /tmp/reader_test.mp3 | grep -qi audio; then afplay /tmp/reader_test.mp3; echo "OK"; else echo "Test failed:"; cat /tmp/reader_test.mp3; echo; fi

CODE=$(printf '{"u":"%s","k":"%s"}' "$URL" "$READER_KEY" | base64 | tr '+/' '-_' | tr -d '=\n')
LINK="${APP_URL}#setup=${CODE}"
echo "$LINK" > "$HOME/Desktop/Reader setup link.txt"
echo
echo "Family setup link (also saved on your Desktop). Send it to each phone and open it once:"
echo "$LINK"
read -r -p "Press Enter to close"
