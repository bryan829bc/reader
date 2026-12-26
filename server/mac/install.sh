#!/bin/bash
# 朗讀 Reader：喺 Mac mini 安裝「自然人聲」伺服器（微軟 edge-tts 神經語音）
# 用法：打開「終端機」(Terminal)，貼上以下一行，撳 Enter：
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bryan829bc/reader/main/server/mac/install.sh)"
# 做嘅嘢：下載伺服器 → 安裝 edge-tts → 開機自動行 → 用 Tailscale Funnel 俾手機喺屋企以外都連到 → 整家人設定連結
set -u
REPO_RAW="https://raw.githubusercontent.com/bryan829bc/reader/main/server/mac"
APP_URL="https://bryan829bc.github.io/reader/"
DIR="$HOME/ReaderTTS"
PORT=8787
mkdir -p "$DIR/cache"
step() { echo; echo "==== $1 ===="; }
pause() { read -r -p "$1" _ </dev/tty; }
fail() { echo; echo "❌ $1"; echo "（可以將呢個視窗截圖傳畀 Claude）"; pause "撳 Enter 關閉"; exit 1; }

step "1/6 下載朗讀伺服器"
curl -fsSL "$REPO_RAW/reader_tts_server.py" -o "$DIR/reader_tts_server.py" || fail "下載唔到，檢查下網絡。"

step "2/6 安裝 edge-tts（第一次要等一兩分鐘）"
command -v python3 >/dev/null || fail "部 Mac 未有 python3。請先喺終端機打 xcode-select --install 安裝，再試過。"
[ -x "$DIR/venv/bin/python3" ] || python3 -m venv "$DIR/venv" || fail "建立 Python 環境失敗。"
"$DIR/venv/bin/python3" -m pip -q install --upgrade pip >/dev/null 2>&1
"$DIR/venv/bin/python3" -m pip -q install --upgrade edge-tts aiohttp || fail "安裝 edge-tts 失敗。"

KEY_FILE="$HOME/.reader_tts_key"
[ -s "$KEY_FILE" ] || openssl rand -hex 16 > "$KEY_FILE"
KEY=$(cat "$KEY_FILE")

step "3/6 設定開機自動行（Mac 開住就有聲）"
PLIST="$HOME/Library/LaunchAgents/com.family.readertts.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>com.family.readertts</string>
 <key>ProgramArguments</key><array><string>$DIR/venv/bin/python3</string><string>$DIR/reader_tts_server.py</string></array>
 <key>EnvironmentVariables</key><dict>
   <key>READER_KEY</key><string>$KEY</string>
   <key>CACHE_DIR</key><string>$DIR/cache</string>
   <key>PORT</key><string>$PORT</string>
 </dict>
 <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
 <key>StandardOutPath</key><string>$DIR/server.log</string>
 <key>StandardErrorPath</key><string>$DIR/server.log</string>
</dict></plist>
PL
launchctl unload "$PLIST" 2>/dev/null
launchctl load "$PLIST" || fail "啟動伺服器失敗。"
for i in $(seq 1 20); do curl -s "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 1; done
curl -s "http://127.0.0.1:$PORT/health" >/dev/null || { tail -20 "$DIR/server.log"; fail "伺服器開唔到。"; }
echo "試聽緊：應該聽到曉曼把聲…"
curl -s -X POST "http://127.0.0.1:$PORT/tts" -H "X-Reader-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"segments":[{"voice":"zh-HK-HiuMaanNeural","text":"你好，朗讀伺服器喺 Mac mini 上面運作正常。"}]}' -o /tmp/reader_test.mp3
if file /tmp/reader_test.mp3 | grep -qi -e audio -e mpeg; then afplay /tmp/reader_test.mp3; echo "✅ 本機聲音正常"; else cat /tmp/reader_test.mp3; echo; fail "整唔到聲音（微軟語音服務連唔到？）"; fi

step "4/6 Tailscale：俾手機喺屋企以外都連到部 Mac"
find_ts() {
  for c in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
    if command -v "$c" >/dev/null 2>&1; then echo "$c"; return; fi
  done
}
TS=$(find_ts)
if [ -z "$TS" ]; then
  echo "部 Mac 未裝 Tailscale（免費）。而家幫你開 App Store："
  echo "  1. 撳「取得」安裝 Tailscale"
  echo "  2. 打開 Tailscale，用你嘅 Google 或 Apple 帳戶登入"
  echo "  3. Mac 問你可唔可以加 VPN 設定，撳「允許」"
  open "macappstore://apps.apple.com/app/tailscale/id1475387142" 2>/dev/null || open "https://apps.apple.com/app/tailscale/id1475387142"
  pause "全部做完之後，返嚟呢度撳 Enter…"
  TS=$(find_ts)
  [ -n "$TS" ] || fail "仲搵唔到 Tailscale。裝好之後再貼一次安裝指令就得。"
fi
if ! "$TS" status >/dev/null 2>&1; then
  open -a Tailscale 2>/dev/null
  echo "Tailscale 未登入：喺螢幕頂嘅 Tailscale 圖示撳「Log in」，登入完撳 Enter。"
  pause "登入好之後撳 Enter…"
  "$TS" status >/dev/null 2>&1 || fail "Tailscale 未登入。"
fi
echo
echo "開啟 Funnel（公開 https 網址）。如果下面出現一條 login.tailscale.com 連結："
echo "  按住 ⌘ Command 撳條連結 → 喺網頁撳「Enable」→ 返嚟等佢自己繼續。"
"$TS" funnel --bg "$PORT" || fail "開唔到 Funnel。"
DNS=$("$TS" status --json | "$DIR/venv/bin/python3" -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
[ -n "$DNS" ] || fail "搵唔到 Tailscale 網址。"
URL="https://$DNS"
echo "網址：$URL ，測試緊（第一次可能要等一分鐘）…"
OK=""
for i in $(seq 1 24); do
  if curl -s --max-time 10 "$URL/health" | grep -q reader-tts; then OK=1; break; fi
  sleep 5
done
[ -n "$OK" ] || fail "外面連唔到 $URL 。喺 Tailscale 網頁確認 Funnel 已經 Enable。"
echo "✅ 外面都連到"

step "5/6 Google 密碼表（可以跳過）"
SHEET_FILE="$DIR/sheet.json"
if [ -s "$SHEET_FILE" ]; then
  echo "已經接駁咗 Google 密碼表。要換就貼新嘅接駁碼，唔換直接撳 Enter。"
else
  echo "如果你喺 Google 表整好咗「Mac 接駁碼」，喺度貼上，撳 Enter。未有就直接撳 Enter 跳過。"
fi
read -r SHEET_CODE </dev/tty || SHEET_CODE=""
SHEET_CODE=$(printf '%s' "$SHEET_CODE" | tr -d ' \n\r')
if [ -n "$SHEET_CODE" ]; then
  if printf '%s' "$SHEET_CODE" | "$DIR/venv/bin/python3" -c '
import base64, json, sys, os
c = sys.stdin.read().strip(); c += "=" * (-len(c) % 4)
j = json.loads(base64.urlsafe_b64decode(c))
assert j["u"].startswith("https://script.google.com/macros/s/") and j["u"].endswith("/exec") and len(j["s"]) >= 20
f = sys.argv[1]; open(f, "w").write(json.dumps({"u": j["u"], "s": j["s"]})); os.chmod(f, 0o600)
' "$SHEET_FILE" 2>/dev/null; then
    if "$DIR/venv/bin/python3" -c '
import json, sys, urllib.request
c = json.load(open(sys.argv[1]))
r = urllib.request.urlopen(urllib.request.Request(c["u"], data=json.dumps({"a": "ping", "s": c["s"]}).encode(), headers={"Content-Type": "text/plain"}), timeout=30)
sys.exit(0 if json.loads(r.read()).get("ok") else 1)
' "$SHEET_FILE" 2>/dev/null; then
      echo "✅ 接駁到 Google 密碼表"
      launchctl unload "$PLIST" 2>/dev/null; launchctl load "$PLIST"
    else
      rm -f "$SHEET_FILE"; echo "⚠️ 連唔到 Google 表（部署時「存取權」要揀「所有人」）。可以遲啲再行一次安裝指令再試。"
    fi
  else
    echo "⚠️ 接駁碼唔啱：請喺 Google 表選單「朗讀 Reader」>「整 Mac 接駁碼」重新複製。"
  fi
fi

step "6/6 家人設定連結"
CODE=$(printf '{"u":"%s","k":"%s"}' "$URL" "$KEY" | base64 | tr '+/' '-_' | tr -d '=\n')
LINK="${APP_URL}#setup=${CODE}"
echo "$LINK" > "$HOME/Desktop/朗讀 Reader 設定連結.txt"
printf '%s' "$LINK" | pbcopy
echo
echo "搞掂！設定連結已經複製咗（亦存咗喺桌面）。"
echo "貼落 WhatsApp 傳畀每個家人，佢哋喺手機撳一次就會用自然人聲："
echo
echo "$LINK"
echo
echo "注意：Mac mini 要一直開住同連住網，手機先有自然人聲。"
pause "撳 Enter 關閉"
