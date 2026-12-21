#!/usr/bin/env python3
"""Reader TTS server for the Mac mini (BACKUP option, uses edge-tts).

Same API as the Cloudflare Worker, so the Reader app can point at either:
  POST /tts    {"segments":[{"voice","text","pause"}]}  -> audio/mpeg
  GET  /fetch?url=...                                   -> {"url","html"}
  GET  /health
Every request except /health needs header X-Reader-Key == READER_KEY.

Run:  READER_KEY=yourlongsecret python3 reader_tts_server.py   (port 8787)
Then expose it with Tailscale Funnel:  tailscale funnel --bg 8787
Note: edge-tts uses Microsoft Edge's read-aloud service. It is free but unofficial
and can stop working if Microsoft changes it.
"""
import asyncio, hashlib, json, os, re, pathlib
from aiohttp import web, ClientSession, ClientTimeout
import edge_tts

KEY = os.environ.get("READER_KEY", "")
PORT = int(os.environ.get("PORT", "8787"))
ALLOWED = [o.strip() for o in os.environ.get("ALLOWED_ORIGIN", "*").split(",")]
CACHE = pathlib.Path(os.environ.get("CACHE_DIR", str(pathlib.Path.home() / "ReaderTTSCache")))
CACHE.mkdir(parents=True, exist_ok=True)
VOICE_RE = re.compile(r"^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$")
PITCH_RE = re.compile(r"^[+-]\d{1,2}Hz$")
SEM = asyncio.Semaphore(2)   # be gentle with Microsoft's service
MAX_CHARS = 5000


def cors_headers(req):
    origin = req.headers.get("Origin", "")
    ok = "*" in ALLOWED or origin in ALLOWED or origin.startswith("http://localhost")
    return {
        "Access-Control-Allow-Origin": origin if ok and origin else (ALLOWED[0] if ALLOWED else "*"),
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-Reader-Key",
        "Access-Control-Expose-Headers": "X-Chars,X-Cache",
        "Vary": "Origin",
    }


@web.middleware
async def mw(req, handler):
    h = cors_headers(req)
    if req.method == "OPTIONS":
        return web.Response(status=204, headers=h)
    if req.path.rstrip("/") not in ("", "/health") and (not KEY or req.headers.get("X-Reader-Key") != KEY):
        return web.json_response({"error": "key"}, status=401, headers=h)
    try:
        resp = await handler(req)
    except web.HTTPException as e:
        resp = web.json_response({"error": e.reason}, status=e.status)
    except Exception as e:  # noqa
        resp = web.json_response({"error": str(e)}, status=500)
    resp.headers.update(h)
    return resp


async def synth_one(voice, text, pitch="+0Hz"):
    last = None
    for attempt in range(4):              # edge-tts fails now and then: retry before giving up
        try:
            async with SEM:
                out = bytearray()
                async for chunk in edge_tts.Communicate(text, voice, pitch=pitch).stream():
                    if chunk["type"] == "audio":
                        out += chunk["data"]
            if len(out) > 500:
                return bytes(out)
            last = "empty audio"
        except Exception as e:  # noqa
            last = str(e)
        await asyncio.sleep(1.5 * (attempt + 1))
    raise web.HTTPBadGateway(reason=f"edge-tts failed: {last}"[:200])


async def tts(req):
    body = await req.json()
    segs = body.get("segments") or []
    clean, chars = [], 0
    for s in segs:
        v, t, p = str(s.get("voice", "")), str(s.get("text", "")).strip(), str(s.get("pitch") or "+0Hz")
        if not VOICE_RE.match(v) or not PITCH_RE.match(p):
            raise web.HTTPBadRequest(reason="bad voice")
        if t:
            clean.append(((v, p), t)); chars += len(t)
    if not clean or chars > MAX_CHARS:
        raise web.HTTPBadRequest(reason="bad text")
    # Merge runs of the same voice (edge-tts takes one voice per call); MP3 frames concatenate cleanly.
    runs = []
    for v, t in clean:
        if runs and runs[-1][0] == v:
            runs[-1][1].append(t)
        else:
            runs.append((v, [t]))
    key = hashlib.sha256(json.dumps(runs, ensure_ascii=False).encode()).hexdigest()
    f = CACHE / f"{key}.mp3"
    if f.exists():
        return web.Response(body=f.read_bytes(), content_type="audio/mpeg", headers={"X-Cache": "HIT", "X-Chars": "0"})
    audio = b"".join([await synth_one(vp[0], " ".join(ts), vp[1]) for vp, ts in runs])
    if not audio:
        raise web.HTTPBadGateway(reason="no audio")
    f.write_bytes(audio)
    return web.Response(body=audio, content_type="audio/mpeg", headers={"X-Cache": "MISS", "X-Chars": str(chars)})


async def fetch_page(req):
    url = req.query.get("url", "")
    if not re.match(r"^https?://", url):
        raise web.HTTPBadRequest(reason="bad url")
    async with ClientSession(timeout=ClientTimeout(total=20), headers={"User-Agent": "Mozilla/5.0 (family-reader)"}) as s:
        async with s.get(url) as r:
            raw = await r.content.read(4_000_000)
            charset = r.charset or "utf-8"
            m = re.search(rb'<meta[^>]+charset=["\']?([\w-]+)', raw[:4096], re.I)
            if not r.charset and m:
                charset = m.group(1).decode()
            try:
                html = raw.decode(charset, errors="replace")
            except LookupError:
                html = raw.decode("utf-8", errors="replace")
            return web.json_response({"url": str(r.url), "html": html})


async def health(req):
    return web.json_response({"ok": True, "app": "reader-tts", "engine": "edge-tts", "version": "2.1"})


app = web.Application(middlewares=[mw], client_max_size=1_000_000)
app.add_routes([web.get("/", health), web.get("/health", health), web.post("/tts", tts), web.get("/fetch", fetch_page)])

if __name__ == "__main__":
    if not KEY:
        raise SystemExit("Set READER_KEY first")
    web.run_app(app, host="127.0.0.1", port=PORT)
