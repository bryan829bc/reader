# 朗讀 Reader

Family read-aloud web app: https://bryan829bc.github.io/reader/

- Reads PDF, Word, EPUB, TXT, web links, photos and pasted text in Cantonese, English and Mandarin.
- Natural Microsoft neural voices come from a small voice server; the phone plays them as one MP3 stream, so it keeps going with the screen locked.

## Voice server on the Mac mini (free)
Open Terminal on the Mac mini and paste:

```
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bryan829bc/reader/main/server/mac/install.sh)"
```

It installs edge-tts, starts the server at every login, opens a Tailscale Funnel address so phones can reach it from anywhere, and copies a family setup link. The Mac mini has to stay on and online.

`server/cloudflare/` is the alternative: an Azure Speech key behind a Cloudflare Worker (no Mac needed).
