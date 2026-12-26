#!/usr/bin/env python3
"""Reader TTS server for the Mac mini (BACKUP option, uses edge-tts).

Same API as the Cloudflare Worker, so the Reader app can point at either:
  POST /tts    {"segments":[{"voice","text","pause"}]}  -> audio/mpeg
  GET  /fetch?url=...                                   -> {"url","html"}
  GET  /health
  Family accounts (books + reading position kept on this Mac, synced to every phone):
  GET /users, POST /users/pin, POST /login, GET /lib, GET|PUT|DELETE /lib/{id}, POST /lib/{id}/pos, GET|PUT /prefs
  Background making of a whole book: POST /prepare, GET /prepare?job=
  Passcodes can also live in Bryan's Google Sheet (server/sheet/Code.gs): this Mac reads it every few
  minutes and writes passcodes changed in the app back to it. Connection is in ~/ReaderTTS/sheet.json.
  Word times for highlighting: GET /words/{key}
Every request except /health needs header X-Reader-Key == READER_KEY.

Run:  READER_KEY=yourlongsecret python3 reader_tts_server.py   (port 8787)
Then expose it with Tailscale Funnel:  tailscale funnel --bg 8787
Note: edge-tts uses Microsoft Edge's read-aloud service. It is free but unofficial
and can stop working if Microsoft changes it.
"""
import asyncio, hashlib, hmac, json, os, re, pathlib, secrets, time
from aiohttp import web, ClientSession, ClientTimeout
import edge_tts

KEY = os.environ.get("READER_KEY", "")
PORT = int(os.environ.get("PORT", "8787"))
ALLOWED = [o.strip() for o in os.environ.get("ALLOWED_ORIGIN", "*").split(",")]
CACHE = pathlib.Path(os.environ.get("CACHE_DIR", str(pathlib.Path.home() / "ReaderTTSCache")))
CACHE.mkdir(parents=True, exist_ok=True)
VOICE_RE = re.compile(r"^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+Neural$")
PITCH_RE = re.compile(r"^[+-]\d{1,2}Hz$")
SEM = asyncio.Semaphore(3)   # be gentle with Microsoft's service
BG_SEM = asyncio.Semaphore(1)  # making whole books in the background: one part at a time
LIVE = {"n": 0, "last": 0.0}  # phones waiting for voice right now go first
INFLIGHT = {}                  # same part asked twice at once: make it once


def log(*a):
    print(time.strftime("%d/%m %H:%M:%S"), *a, flush=True)
MAX_CHARS = 5000


def cors_headers(req):
    origin = req.headers.get("Origin", "")
    ok = "*" in ALLOWED or origin in ALLOWED or origin.startswith("http://localhost")
    return {
        "Access-Control-Allow-Origin": origin if ok and origin else (ALLOWED[0] if ALLOWED else "*"),
        "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-Reader-Key,X-User-Token",
        "Access-Control-Expose-Headers": "X-Chars,X-Cache,X-Times,X-Key",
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


BYTES_PER_SEC = 6000          # edge-tts MP3: 48 kbit/s mono, constant bit rate


async def synth_one(voice, text, pitch="+0Hz", bg=False):
    """Returns (mp3 bytes, [(seconds, word), ...]) - the word times drive the on-screen highlight."""
    last = None
    for attempt in range(4):              # edge-tts fails now and then: retry before giving up
        try:
            if bg:                         # background work waits while a phone is waiting for voice
                while LIVE["n"] or time.time() - LIVE["last"] < 3:
                    await asyncio.sleep(0.3)
            async with (BG_SEM if bg else _NOOP), SEM:
                out, words = bytearray(), []
                try:
                    com = edge_tts.Communicate(text, voice, pitch=pitch, boundary="WordBoundary")
                except TypeError:          # older edge-tts: word boundaries are the default
                    com = edge_tts.Communicate(text, voice, pitch=pitch)
                async def collect():
                    async for chunk in com.stream():
                        if chunk["type"] == "audio":
                            out.extend(chunk["data"])
                        elif chunk["type"] == "WordBoundary":
                            words.append((chunk["offset"] / 1e7, chunk.get("text", "")))
                # Microsoft sometimes hangs about 15 s and then sends nothing: give up sooner and try again
                await asyncio.wait_for(collect(), timeout=(8 if not bg else 15) + len(text) / 20)
            if len(out) > 500:
                return bytes(out), words
            last = "empty audio"
        except asyncio.TimeoutError:
            last = "no answer from Microsoft in time"
        except Exception as e:  # noqa
            last = f"{type(e).__name__}: {e}"
        log("voice retry", attempt + 1, voice, pitch, len(text), "chars", "bg" if bg else "live", "-", str(last)[:160])
        await asyncio.sleep((0.5 if not bg else 2.0) * (attempt + 1))
    log("voice FAILED", voice, pitch, "bg" if bg else "live", "-", str(last)[:200])
    raise web.HTTPBadGateway(reason=f"edge-tts failed: {last}"[:200])


class _Noop:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False


_NOOP = _Noop()


def seg_times(texts, words, start):
    """Start time of each text (joined with spaces into one run) from the word times,
    plus each word as (text index, char offset in that text, length, seconds)."""
    joined, starts = "", []
    for i, t in enumerate(texts):
        if i:
            joined += " "
        starts.append(len(joined)); joined += t
    times, wl, cur, k = [None] * len(texts), [], 0, 0
    for off, w in words:
        w = (w or "").strip()
        if not w:
            continue
        j = joined.find(w, cur)
        if j < 0 or j - cur > 200:
            continue
        cur = j + len(w)
        while k + 1 < len(starts) and starts[k + 1] <= j:
            k += 1
        tm = round(start + off, 2)
        if times[k] is None:
            times[k] = tm
        wl.append((k, j - starts[k], len(w), tm))
    if times and times[0] is None:
        times[0] = round(start, 2)
    return times, wl


def runs_of(segs):
    clean, chars, idx = [], 0, []
    for n, s in enumerate(segs):
        v, t, p = str(s.get("voice", "")), str(s.get("text", "")).strip(), str(s.get("pitch") or "+0Hz")
        if not VOICE_RE.match(v) or not PITCH_RE.match(p):
            raise web.HTTPBadRequest(reason="bad voice")
        if t:
            clean.append(((v, p), t)); chars += len(t); idx.append(n)
    if not clean or chars > MAX_CHARS:
        raise web.HTTPBadRequest(reason="bad text")
    # Merge runs of the same voice (edge-tts takes one voice per call); MP3 frames concatenate cleanly.
    runs = []
    for (v, t), n in zip(clean, idx):
        if runs and runs[-1][0] == v:
            runs[-1][1].append(t); runs[-1][2].append(n)
        else:
            runs.append((v, [t], [n]))
    key = hashlib.sha256(json.dumps([(r[0], r[1]) for r in runs], ensure_ascii=False).encode()).hexdigest()
    return runs, key, chars


async def make_audio(segs, bg=False):
    """Returns (key, mp3 bytes, times header, hit). Saved in the cache so it's made only once."""
    runs, key, chars = runs_of(segs)
    f, ft, fw = CACHE / f"{key}.mp3", CACHE / f"{key}.times", CACHE / f"{key}.words"
    if f.exists():
        return key, f.read_bytes(), (ft.read_text() if ft.exists() else ""), True
    if key in INFLIGHT:                  # already being made (e.g. by the background job): wait for it
        try:
            await asyncio.shield(INFLIGHT[key])
        except Exception:  # noqa
            pass
        if f.exists():
            return key, f.read_bytes(), (ft.read_text() if ft.exists() else ""), True
    fut = asyncio.get_running_loop().create_future(); INFLIGHT[key] = fut
    try:
        res = await _make(runs, key, segs, f, ft, fw, bg)
        fut.set_result(True)
        return res
    except BaseException as e:
        fut.set_exception(e if isinstance(e, Exception) else RuntimeError("stopped")); fut.exception()
        raise
    finally:
        INFLIGHT.pop(key, None)


async def _make(runs, key, segs, f, ft, fw, bg):
    results = await asyncio.gather(*[synth_one(vp[0], " ".join(ts), vp[1], bg) for vp, ts, _ in runs])
    audio, times, words, t0 = bytearray(), [None] * len(segs), [], 0.0
    for (vp, ts, ns), (mp3, wds) in zip(runs, results):
        st, wl = seg_times(ts, wds, t0)
        for n, tm in zip(ns, st):
            times[n] = tm
        words += [(ns[k], o, ln, tm) for k, o, ln, tm in wl]
        audio += mp3; t0 += len(mp3) / BYTES_PER_SEC
    if not audio:
        raise web.HTTPBadGateway(reason="no audio")
    xt = ",".join("" if x is None else str(x) for x in times)
    f.write_bytes(bytes(audio)); ft.write_text(xt); fw.write_text(json.dumps(words, separators=(",", ":")))
    return key, bytes(audio), xt, False


async def tts(req):
    body = await req.json()
    LIVE["n"] += 1
    try:
        key, audio, xt, hit = await make_audio(body.get("segments") or [])
    finally:
        LIVE["n"] -= 1; LIVE["last"] = time.time()
    h = {"X-Cache": "HIT" if hit else "MISS", "X-Key": key}
    if xt:
        h["X-Times"] = xt
    return web.Response(body=audio, content_type="audio/mpeg", headers=h)


async def words(req):
    key = req.match_info["key"]
    if not re.match(r"^[0-9a-f]{64}$", key):
        raise web.HTTPBadRequest(reason="bad key")
    fw = CACHE / f"{key}.words"
    return web.json_response(json.loads(fw.read_text()) if fw.exists() else [])


# ---------------- background: make a whole book on the Mac ----------------
JOBS = {}   # job id -> {"total", "done", "failed", "parts", "t", "book"}
RUNNER = {"task": None}


async def run_jobs():
    """Makes one part at a time, taking turns between the books being made, and slows down when
    Microsoft starts refusing (making more would only fail more and slow the phones down)."""
    fails, turn = 0, 0
    while True:
        busy = [j for j in JOBS.values() if j["parts"]]
        if not busy:
            RUNNER["task"] = None
            return
        j = busy[turn % len(busy)]; turn += 1
        segs = j["parts"].pop(0)
        try:
            await make_audio(segs, bg=True)
            fails = 0
        except Exception:  # noqa  (bad part or Microsoft hiccup: skip, the phone retries it later)
            j["failed"] += 1; fails += 1
            wait = min(300, 15 * 2 ** min(fails - 1, 5))
            log("background making paused", wait, "s after", fails, "failures in a row")
            await asyncio.sleep(wait)
        j["done"] += 1; j["t"] = time.time()


async def prepare(req):
    if req.method == "GET":
        j = JOBS.get(req.query.get("job", ""))
        return web.json_response({"done": j["done"], "total": j["total"], "failed": j["failed"]} if j else {"done": 0, "total": 0, "failed": 0, "none": True})
    body = await req.json()
    jid, parts, book = str(body.get("job", ""))[:80], body.get("parts") or [], str(body.get("book", ""))[:120]
    if not jid or not isinstance(parts, list) or len(parts) > 5000:
        raise web.HTTPBadRequest(reason="bad job")
    old = JOBS.get(jid)
    if old and old["done"] < old["total"]:
        return web.json_response({"done": old["done"], "total": old["total"], "failed": old["failed"]})
    for k in [k for k, v in JOBS.items() if time.time() - v["t"] > 86400]:
        JOBS.pop(k, None)
    if book:                              # same person, same book, new voice or language: drop the old job
        for k, v in list(JOBS.items()):
            if v.get("book") == book and k != jid and v["parts"]:
                log("background job replaced:", len(v["parts"]), "parts dropped")
                v["total"] = v["done"]; v["parts"] = []
    JOBS[jid] = {"total": len(parts), "done": 0, "failed": 0, "parts": list(parts), "t": time.time(), "book": book}
    log("background job:", len(parts), "parts")
    if not RUNNER["task"]:
        RUNNER["task"] = asyncio.get_running_loop().create_task(run_jobs())
    return web.json_response({"done": 0, "total": len(parts), "failed": 0})


# ---------------- family accounts ----------------
DATA = pathlib.Path(os.environ.get("DATA_DIR", str(CACHE.parent / "library")))
DATA.mkdir(parents=True, exist_ok=True)
USERS_F, TOKENS_F = DATA / "users.json", DATA / "tokens.json"
FAMILY = ["Alvin", "Heidi", "Bryan", "Samantha", "Zac", "Anna"]
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
TRIES = {}  # user -> [fails, locked_until]


def jload(f, default):
    try:
        return json.loads(f.read_text())
    except Exception:  # noqa
        return default


def jsave(f, obj):
    tmp = f.with_suffix(".tmp"); tmp.write_text(json.dumps(obj, ensure_ascii=False)); tmp.replace(f)


def users():
    u = jload(USERS_F, None)
    if u is None:
        u = {n.lower(): {"name": n} for n in FAMILY}
        jsave(USERS_F, u)
    return u


def pin_hash(pin, salt):
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), 120_000).hex()


def need_user(req):
    tok = req.headers.get("X-User-Token", "")
    uid = jload(TOKENS_F, {}).get(tok) if tok else None
    if not uid or uid not in users():
        raise web.HTTPUnauthorized(reason="login")
    d = DATA / uid; d.mkdir(exist_ok=True)
    return uid, d


async def list_users(req):
    await SHEET.refresh(max_age=60)
    return web.json_response([{"id": k, "name": v["name"], "hasPin": bool(v.get("pin"))} for k, v in users().items()])


def check_pin(uid, pin, count=True):
    u = users().get(uid)
    if not u:
        raise web.HTTPNotFound(reason="no user")
    fails, until = TRIES.get(uid, [0, 0])
    if until > time.time():
        raise web.HTTPTooManyRequests(reason=f"wait {int(until - time.time())}")
    if not u.get("pin"):
        return u, False
    ok = hmac.compare_digest(pin_hash(pin, u["salt"]), u["pin"])
    if not ok:                                  # 5 wrong tries: locked for 5 minutes
        fails += 1 if count else 0
        TRIES[uid] = [0, time.time() + 300] if fails >= 5 else [fails, 0]
        raise web.HTTPForbidden(reason="pin")
    TRIES.pop(uid, None)
    return u, True


def revoke(uid, keep=None):
    """End every login of this person (except `keep`), e.g. after their passcode changed."""
    toks = jload(TOKENS_F, {})
    left = {t: u for t, u in toks.items() if u != uid or t == keep}
    if len(left) != len(toks):
        jsave(TOKENS_F, left)


def set_local_pin(uid, pin, at_ms, keep=None):
    us = users(); salt = secrets.token_hex(16)
    us[uid].update(salt=salt, pin=pin_hash(pin, salt), pinAt=int(at_ms)); jsave(USERS_F, us)
    TRIES.pop(uid, None)
    revoke(uid, keep)


# ---------------- Bryan's Google Sheet of passcodes ----------------
SHEET_F = pathlib.Path(os.environ.get("SHEET_FILE", str(CACHE.parent / "sheet.json")))
PENDING_F = DATA / "pending_pins.json"     # passcodes set in the app, not yet written to the sheet


class SheetSync:
    def __init__(self):
        self.last = 0.0; self.ok = None; self.lock = asyncio.Lock()

    def conf(self):
        c = jload(SHEET_F, None)
        ok_host = c and (c.get("u", "").startswith("https://script.google.com/") or (os.environ.get("READER_TEST") and c.get("u", "").startswith("http://127.0.0.1:")))
        return c if ok_host and c.get("s") else None

    async def call(self, body):
        c = self.conf()
        if not c:
            return None
        async with ClientSession(timeout=ClientTimeout(total=25)) as sess:
            async with sess.post(c["u"], data=json.dumps({**body, "s": c["s"]}), headers={"Content-Type": "text/plain"}) as r:
                txt = await r.text()
        j = json.loads(txt)
        if j.get("error"):
            raise RuntimeError(j["error"])
        return j

    async def refresh(self, max_age=0):
        """Read the sheet; a passcode Bryan typed there wins when it is newer than this Mac's."""
        if not self.conf():
            return
        if self.lock.locked():                  # one is running: wait for it instead of starting another
            async with self.lock:
                return
        if time.time() - self.last < max_age:
            return
        async with self.lock:
            if time.time() - self.last < max_age:
                return
            self.last = time.time()
            try:
                await self.push_pending()
                j = await self.call({"a": "list"})
                self.ok = True
            except Exception:  # noqa  (Google unreachable: keep the passcodes this Mac already has)
                self.ok = False
                return
            us = users(); pend = jload(PENDING_F, {}); changed = False
            for row in j.get("users", []):
                uid, name, pin, ms = str(row.get("id", "")).lower(), str(row.get("name", "")).strip(), str(row.get("pin", "")), int(row.get("ms") or 0)
                if not ID_RE.match(uid):
                    continue
                if uid not in us:                       # a new person added as a row in the sheet
                    us[uid] = {"name": name or uid}; jsave(USERS_F, us); changed = True
                elif name and us[uid].get("name") != name:
                    us[uid]["name"] = name; jsave(USERS_F, us)
                if not re.match(r"^\d{4}$", pin):
                    continue                            # empty or wrong cell: never clears a passcode
                u = us[uid]
                same = u.get("pin") and hmac.compare_digest(pin_hash(pin, u["salt"]), u["pin"])
                if same:
                    if uid in pend and pend[uid]["pin"] == pin:
                        pend.pop(uid); jsave(PENDING_F, pend)
                    continue
                if not u.get("pin") or ms > int(u.get("pinAt") or 0):
                    set_local_pin(uid, pin, ms or time.time() * 1000)
                    us = users()
                    if uid in pend:
                        pend.pop(uid); jsave(PENDING_F, pend)
            return changed

    async def push_pending(self):
        pend = jload(PENDING_F, {})
        for uid, p in list(pend.items()):
            await self.call({"a": "set", "id": uid, "name": users().get(uid, {}).get("name", uid), "pin": p["pin"], "ms": p["ms"]})
            pend.pop(uid); jsave(PENDING_F, pend)

    def queue(self, uid, pin, ms):
        if not self.conf():
            return
        pend = jload(PENDING_F, {}); pend[uid] = {"pin": pin, "ms": int(ms)}; jsave(PENDING_F, pend)
        try:
            os.chmod(PENDING_F, 0o600)
        except OSError:
            pass
        self.last = 0
        asyncio.get_running_loop().create_task(self.refresh())


SHEET = SheetSync()


async def sheet_loop(app):
    async def loop():
        while True:
            await SHEET.refresh()
            await asyncio.sleep(300)
    app["sheet_task"] = asyncio.get_running_loop().create_task(loop())


def new_token(uid):
    toks = jload(TOKENS_F, {})
    t = secrets.token_urlsafe(24); toks[t] = uid; jsave(TOKENS_F, toks)
    return t


async def set_pin(req):
    b = await req.json()
    uid, pin, new = str(b.get("user", "")), str(b.get("pin", "")), str(b.get("newPin", ""))
    if not re.match(r"^\d{4}$", new):
        raise web.HTTPBadRequest(reason="pin must be 4 digits")
    if uid in users() and not users()[uid].get("pin"):
        await SHEET.refresh(max_age=15)
        if users()[uid].get("pin") and not pin:          # Bryan already set one in the sheet
            return web.json_response({"error": "has pin", "hasPin": True}, status=409)
    us = users()
    u, had = check_pin(uid, pin)
    if u.get("pin") and not had:
        raise web.HTTPForbidden(reason="pin")
    tok = new_token(uid); ms = time.time() * 1000
    set_local_pin(uid, new, ms, keep=tok)     # ends this person's logins on other phones
    SHEET.queue(uid, new, ms)
    return web.json_response({"token": tok, "user": uid, "name": us[uid]["name"]})


async def login(req):
    b = await req.json()
    uid, pin = str(b.get("user", "")), str(b.get("pin", ""))
    if uid in users() and not users()[uid].get("pin"):
        await SHEET.refresh(max_age=15)
    try:
        u, ok = check_pin(uid, pin)
    except web.HTTPForbidden:                  # maybe Bryan just changed it in the sheet: look, then try once more
        await SHEET.refresh(max_age=15)
        u, ok = check_pin(uid, pin, count=False)
    if not u.get("pin"):
        return web.json_response({"needPin": True}, status=409)
    return web.json_response({"token": new_token(uid), "user": uid, "name": u["name"]})


async def lib_list(req):
    uid, d = need_user(req)
    out = [jload(f, None) for f in sorted(d.glob("*.meta.json"))]
    return web.json_response([m for m in out if m])


def book_id(req):
    bid = req.match_info["id"]
    if not ID_RE.match(bid):
        raise web.HTTPBadRequest(reason="bad id")
    return bid


async def lib_get(req):
    uid, d = need_user(req); bid = book_id(req)
    t = jload(d / f"{bid}.text.json", None)
    if t is None:
        raise web.HTTPNotFound(reason="no book")
    return web.json_response({"meta": jload(d / f"{bid}.meta.json", {}), "sentences": t})


async def lib_put(req):
    uid, d = need_user(req); bid = book_id(req)
    b = await req.json()
    meta = b.get("meta") or {}
    meta["id"] = bid
    old = jload(d / f"{bid}.meta.json", {})
    if old and (old.get("last") or 0) > (meta.get("last") or 0):     # keep the newer reading position
        meta["pos"], meta["last"] = old.get("pos", 0), old.get("last")
    if "sentences" in b:
        jsave(d / f"{bid}.text.json", b["sentences"])
    elif not (d / f"{bid}.text.json").exists():
        raise web.HTTPBadRequest(reason="text needed")
    jsave(d / f"{bid}.meta.json", meta)
    return web.json_response(meta)


async def lib_pos(req):
    uid, d = need_user(req); bid = book_id(req)
    b = await req.json()
    f = d / f"{bid}.meta.json"
    meta = jload(f, None)
    if meta is None:
        raise web.HTTPNotFound(reason="no book")
    if (b.get("last") or 0) >= (meta.get("last") or 0):
        meta["pos"], meta["last"] = int(b.get("pos") or 0), b.get("last")
        for k in ("group", "downloaded"):
            if k in b:
                meta[k] = b[k]
        jsave(f, meta)
    return web.json_response(meta)


async def lib_del(req):
    uid, d = need_user(req); bid = book_id(req)
    for f in (d / f"{bid}.meta.json", d / f"{bid}.text.json"):
        f.unlink(missing_ok=True)
    gone = jload(d / "deleted.json", []); gone = (gone + [bid])[-500:]; jsave(d / "deleted.json", gone)
    return web.json_response({"ok": True})


async def lib_deleted(req):
    uid, d = need_user(req)
    return web.json_response(jload(d / "deleted.json", []))


async def prefs(req):
    uid, d = need_user(req)
    f = d / "prefs.json"
    if req.method == "PUT":
        b = await req.json()
        if isinstance(b, dict):
            jsave(f, b)
    return web.json_response(jload(f, {}))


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
    return web.json_response({"ok": True, "app": "reader-tts", "engine": "edge-tts", "version": "2.6", "times": True, "words": True,
                              "accounts": True, "prepare": True, "sheet": bool(SHEET.conf()), "sheetOk": SHEET.ok})


app = web.Application(middlewares=[mw], client_max_size=30_000_000)
app.on_startup.append(sheet_loop)
app.add_routes([web.get("/", health), web.get("/health", health), web.post("/tts", tts), web.get("/fetch", fetch_page),
                web.get("/words/{key}", words), web.post("/prepare", prepare), web.get("/prepare", prepare),
                web.get("/users", list_users), web.post("/users/pin", set_pin), web.post("/login", login),
                web.get("/lib", lib_list), web.get("/lib-deleted", lib_deleted), web.get("/lib/{id}", lib_get), web.put("/lib/{id}", lib_put),
                web.delete("/lib/{id}", lib_del), web.post("/lib/{id}/pos", lib_pos), web.get("/prefs", prefs), web.put("/prefs", prefs)])

if __name__ == "__main__":
    if not KEY:
        raise SystemExit("Set READER_KEY first")
    web.run_app(app, host="127.0.0.1", port=PORT)
