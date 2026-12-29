#!/bin/bash
# 朗讀 Reader：喺 Mac mini 安裝「自然人聲」伺服器（微軟 edge-tts 神經語音）
# 用法：打開「終端機」(Terminal)，貼上以下一行，撳 Enter：
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bryan829bc/reader/main/server/mac/install.sh)"
# 做嘅嘢：下載伺服器 → 安裝 edge-tts → 開機自動行 → 用 Tailscale Funnel 俾手機喺屋企以外都連到 → 整家人設定連結
# Tailscale 預設用冇 App 版（tailscaled userspace），唔佔 Mac 嘅 VPN 位，Surfshark 可以一齊開。
# 轉返 Tailscale App：READER_TS=app /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bryan829bc/reader/main/server/mac/install.sh)"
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
TS_VER="v1.106.8"                      # Tailscale's own open-source version, built on this Mac
TSDIR="$DIR/tailscale"; TSBIN="$DIR/bin"; SOCK="$TSDIR/tailscaled.sock"
TS_PLIST="$HOME/Library/LaunchAgents/com.family.readertailscale.plist"
MODE_FILE="$DIR/ts_mode"
# Which Tailscale: "userspace" (no app, leaves the Mac's VPN slot to Surfshark) or "app" (the Tailscale app, as before).
MODE="${READER_TS:-$(cat "$MODE_FILE" 2>/dev/null || echo userspace)}"
[ "$MODE" = app ] || MODE=userspace
echo "$MODE" > "$MODE_FILE"

# the address the family's phones use now (from the setup link on the Desktop), so we can keep it
OLD_URL=""
LINKF="$HOME/Desktop/朗讀 Reader 設定連結.txt"
if [ -s "$LINKF" ]; then
  OLD_URL=$("$DIR/venv/bin/python3" -c '
import base64, json, sys
c = open(sys.argv[1]).read().strip().split("setup=")[-1]; c += "=" * (-len(c) % 4)
print(json.loads(base64.urlsafe_b64decode(c)).get("u", ""))' "$LINKF" 2>/dev/null)
fi
OLD_HOST=$(printf '%s' "$OLD_URL" | sed -E 's#^https://##; s#/.*$##')
OLD_NAME=${OLD_HOST%%.*}

ts_dns() { "$@" status --json 2>/dev/null | "$DIR/venv/bin/python3" -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null; }
ts_state() { "$@" status --json 2>/dev/null | "$DIR/venv/bin/python3" -c 'import json,sys; print(json.load(sys.stdin).get("BackendState",""))' 2>/dev/null; }

if [ "$MODE" = app ]; then
  # ---- way back: the Tailscale app (uses the Mac's VPN slot, so Surfshark can't be on at the same time) ----
  if [ -f "$TS_PLIST" ]; then
    echo "停咗冇 App 嗰個 Tailscale（資料留低，之後可以再轉返）。"
    [ -S "$SOCK" ] && "$TSBIN/tailscale" --socket "$SOCK" funnel reset >/dev/null 2>&1
    launchctl unload "$TS_PLIST" 2>/dev/null; rm -f "$TS_PLIST"
  fi
  find_ts() {
    for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
      if [ -x "$c" ]; then echo "$c"; return; fi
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
    echo "Tailscale 未連接：喺螢幕頂嘅 Tailscale 圖示撳「Connect」或者「Log in」，好咗撳 Enter。"
    echo "（Surfshark 會斷開，因為部 Mac 同一時間只可以開一個 VPN。）"
    pause "連接好之後撳 Enter…"
    "$TS" status >/dev/null 2>&1 || fail "Tailscale 未連接。"
  fi
  TSC=("$TS")
else
  # ---- no app: Tailscale's open-source tailscaled in userspace mode ----
  # It makes no VPN on the Mac (Surfshark keeps the VPN slot), runs as you (no password),
  # starts when you log in to the Mac, and hands Funnel visitors to the Reader server on this Mac.
  mkdir -p "$TSDIR" "$TSBIN"
  if ! "$TSBIN/tailscale" version 2>/dev/null | head -1 | grep -q "^${TS_VER#v}"; then
    echo "下載 Tailscale 官方開源版，喺部 Mac 自己整（第一次大約 3 至 5 分鐘）…"
    case "$(uname -m)" in arm64) GOARCH=arm64 ;; x86_64) GOARCH=amd64 ;; *) fail "唔識呢款 Mac：$(uname -m)" ;; esac
    GOTMP="$DIR/gotmp"; rm -rf "$GOTMP"; mkdir -p "$GOTMP"
    GOINFO=$(curl -fsSL "https://go.dev/dl/?mode=json" | "$DIR/venv/bin/python3" -c '
import json, sys
a = sys.argv[1]
for rel in json.load(sys.stdin):
    if rel.get("stable"):
        for f in rel["files"]:
            if f["os"] == "darwin" and f["arch"] == a and f["kind"] == "archive":
                print(f["filename"], f["sha256"]); sys.exit()' "$GOARCH") || fail "攞唔到 Go 下載資料，檢查下網絡。"
    GOFILE=${GOINFO% *}; GOSUM=${GOINFO#* }
    curl -fsSL "https://go.dev/dl/$GOFILE" -o "$GOTMP/go.tgz" || fail "下載 Go 失敗。"
    [ "$(shasum -a 256 "$GOTMP/go.tgz" | cut -d' ' -f1)" = "$GOSUM" ] || fail "Go 檔案核對唔到，冇用到。"
    tar -xzf "$GOTMP/go.tgz" -C "$GOTMP" || fail "解壓 Go 失敗。"
    GOPATH="$GOTMP/gopath" GOCACHE="$GOTMP/cache" GOBIN="$TSBIN" CGO_ENABLED=0 GOTOOLCHAIN=auto \
      "$GOTMP/go/bin/go" install "tailscale.com/cmd/tailscale@$TS_VER" "tailscale.com/cmd/tailscaled@$TS_VER" || fail "整 Tailscale 失敗。"
    chmod -R u+w "$GOTMP" 2>/dev/null; rm -rf "$GOTMP"
    "$TSBIN/tailscale" version >/dev/null 2>&1 || fail "整好嘅 Tailscale 開唔到。"
  fi
  echo "✅ Tailscale $("$TSBIN/tailscale" version | head -1)（冇 App 版）"

  # the Tailscale app must not take the VPN slot: quit it (it stays installed for the way back)
  if pgrep -xq Tailscale 2>/dev/null; then
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale" funnel reset >/dev/null 2>&1
    osascript -e 'quit app "Tailscale"' >/dev/null 2>&1
    echo "已經關咗 Tailscale App（冇刪走）。"
  fi

  cat > "$TS_PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>com.family.readertailscale</string>
 <key>ProgramArguments</key><array>
   <string>$TSBIN/tailscaled</string>
   <string>--tun=userspace-networking</string>
   <string>--statedir=$TSDIR</string>
   <string>--socket=$SOCK</string>
 </array>
 <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
 <key>StandardOutPath</key><string>$TSDIR/tailscaled.log</string>
 <key>StandardErrorPath</key><string>$TSDIR/tailscaled.log</string>
</dict></plist>
PL
  launchctl unload "$TS_PLIST" 2>/dev/null
  launchctl load "$TS_PLIST" || fail "開唔到 Tailscale（冇 App 版）。"
  TSC=("$TSBIN/tailscale" --socket "$SOCK")
  for i in $(seq 1 20); do "${TSC[@]}" status --json >/dev/null 2>&1 && break; sleep 1; done
  if [ "$(ts_state "${TSC[@]}")" != Running ]; then
    echo
    echo "要登入 Tailscale 一次（用返你平時嗰個帳戶）。等陣會自動開網頁："
    echo "  網頁登入 → 撳「Connect」→ 返嚟呢度等佢自己繼續。"
    UPLOG="$TSDIR/up.log"; : > "$UPLOG"
    "${TSC[@]}" up --hostname="${OLD_NAME:-reader-mac}" --accept-dns=false --timeout=600s >"$UPLOG" 2>&1 &
    UPPID=$!; OPENED=""
    for i in $(seq 1 600); do
      if [ -z "$OPENED" ]; then
        LOGIN=$(grep -Eo 'https://login\.tailscale\.com/[A-Za-z0-9/_?=.-]+' "$UPLOG" | head -1)
        if [ -n "$LOGIN" ]; then echo "登入網頁：$LOGIN"; open "$LOGIN"; OPENED=1; fi
      fi
      [ "$(ts_state "${TSC[@]}")" = Running ] && break
      kill -0 "$UPPID" 2>/dev/null || break
      sleep 1
    done
    [ "$(ts_state "${TSC[@]}")" = Running ] || { tail -5 "$UPLOG"; fail "Tailscale 未登入到。"; }
  fi
  echo "✅ Tailscale 登入咗"

  # keep the address the phones already use: the old app device has to give up its name first
  if [ -n "$OLD_HOST" ]; then
    for k in 1 2; do
      NEW_HOST=$(ts_dns "${TSC[@]}")
      [ "$NEW_HOST" = "$OLD_HOST" ] && break
      [ "$k" = 2 ] && { echo "仍然係新名 ${NEW_HOST%%.*}，用新名繼續。"; break; }
      echo
      echo "部 Mac 喺 Tailscale 嘅新名係 ${NEW_HOST%%.*}，舊名係 $OLD_NAME。"
      echo "想屋企人部電話唔使重新接駁，就喺 Tailscale 網頁做兩步（等陣會自動開）："
      echo "  1. 搵舊嗰部「$OLD_NAME」（寫住 Offline 或者好耐冇上線），撳右邊「…」→「Remove」刪走。"
      echo "  2. 搵新嗰部「${NEW_HOST%%.*}」，撳「…」→「Edit machine name」，"
      echo "     取消剔「Auto-generate from OS hostname」，改做 $OLD_NAME，撳「Update name」。"
      echo "唔想改就直接撳 Enter，之後屋企人要用新設定連結接駁一次。"
      open "https://login.tailscale.com/admin/machines" 2>/dev/null
      pause "做好（或者唔改）之後撳 Enter…"
      for w in $(seq 1 20); do [ "$(ts_dns "${TSC[@]}")" = "$OLD_HOST" ] && break; sleep 1; done
    done
  fi
fi

echo
echo "開啟 Funnel（公開 https 網址）。如果下面出現一條 login.tailscale.com 連結："
echo "  按住 ⌘ Command 撳條連結 → 喺網頁撳「Enable」→ 返嚟等佢自己繼續。"
"${TSC[@]}" funnel --bg "$PORT" || fail "開唔到 Funnel。"
DNS=$(ts_dns "${TSC[@]}")
[ -n "$DNS" ] || fail "搵唔到 Tailscale 網址。"
URL="https://$DNS"
echo "網址：$URL ，測試緊（新網址最多要等十分鐘）…"
OK=""
for i in $(seq 1 120); do
  if curl -s --max-time 10 "$URL/health" | grep -q reader-tts; then OK=1; break; fi
  sleep 5
done
[ -n "$OK" ] || fail "外面連唔到 $URL 。喺 Tailscale 網頁確認 Funnel 已經 Enable。想轉返用 Tailscale App，就喺終端機貼：READER_TS=app /bin/bash -c \"\$(curl -fsSL $REPO_RAW/install.sh)\""
echo "✅ 外面都連到"
if [ -n "$OLD_URL" ] && [ "$URL" != "$OLD_URL" ]; then
  echo "⚠️ 網址變咗（$OLD_URL → $URL）：屋企人要用最尾嗰條新設定連結接駁一次。"
fi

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
if [ "$MODE" = userspace ]; then
  echo "Tailscale 用緊冇 App 版，Surfshark 可以一齊開住。"
  echo "想轉返用 Tailscale App，就喺終端機貼：READER_TS=app /bin/bash -c \"\$(curl -fsSL $REPO_RAW/install.sh)\""
fi
pause "撳 Enter 關閉"
