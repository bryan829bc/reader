/* 朗讀 Reader — app.js
   Plays natural voices as real MP3 audio through one <audio> element so it keeps going
   when the phone is locked. Text -> audio comes from the family TTS server (Cloudflare Worker
   with Azure, or the Mac mini edge-tts server). Phone's own voice is the offline fallback. */
'use strict';
const VERSION = '2.1.3';

/* ====================== voices ====================== */
// Microsoft neural voices available through edge-tts on the Mac mini (checked 22/12/2026).
// Cantonese only has 3 real voices (2 female, 1 male); the 4th is 雲龍 read a little lower.
const VOICES = {
  yue: [['zh-HK-HiuMaanNeural', '曉曼', 'f', '香港'], ['zh-HK-HiuGaaiNeural', '曉佳', 'f', '香港'],
        ['zh-HK-WanLungNeural', '雲龍', 'm', '香港'], ['zh-HK-WanLungNeural~low', '雲龍 低沉版', 'm', '香港']],
  eng: [['en-GB-SoniaNeural', 'Sonia', 'f', '英式'], ['en-GB-LibbyNeural', 'Libby', 'f', '英式'], ['en-HK-YanNeural', 'Yan', 'f', '香港口音'],
        ['en-US-JennyNeural', 'Jenny', 'f', '美式'], ['en-US-AriaNeural', 'Aria', 'f', '美式'],
        ['en-GB-RyanNeural', 'Ryan', 'm', '英式'], ['en-GB-ThomasNeural', 'Thomas', 'm', '英式'], ['en-HK-SamNeural', 'Sam', 'm', '香港口音'],
        ['en-US-GuyNeural', 'Guy', 'm', '美式'], ['en-US-ChristopherNeural', 'Christopher', 'm', '美式']],
  cmn: [['zh-CN-XiaoxiaoNeural', '曉曉', 'f', '內地'], ['zh-CN-XiaoyiNeural', '曉伊', 'f', '內地'], ['zh-TW-HsiaoChenNeural', '曉臻', 'f', '台灣'],
        ['zh-TW-HsiaoYuNeural', '曉雨', 'f', '台灣'], ['zh-CN-YunxiNeural', '雲希', 'm', '內地'], ['zh-CN-YunjianNeural', '雲健', 'm', '內地'],
        ['zh-CN-YunyangNeural', '雲揚（新聞）', 'm', '內地'], ['zh-TW-YunJheNeural', '雲哲', 'm', '台灣']],
};
const VARIANTS = { low: '-12Hz' };
function voiceSeg(id) { const [voice, v] = String(id).split('~'); return v && VARIANTS[v] ? { voice, pitch: VARIANTS[v] } : { voice }; }
const voiceLabel = x => `${x[2] === 'f' ? '♀ 女聲' : '♂ 男聲'}　${x[1]}（${x[3]}）`;
const DEVICE_LANG = { yue: 'zh-HK', eng: 'en-GB', cmn: 'zh-CN' };
const SPEEDS = [0.75, 0.9, 1.0, 1.15, 1.3, 1.5, 1.75, 2.0];

/* ====================== settings ====================== */
const DEFAULTS = { server: '', key: '', forceDevice: false, mixEnglish: true, font: 22, rate: 1.0,
  voice: { yue: 'zh-HK-HiuMaanNeural', eng: 'en-GB-SoniaNeural', cmn: 'zh-CN-XiaoxiaoNeural' } };
function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem('reader.settings') || '{}'); return { ...DEFAULTS, ...s, voice: { ...DEFAULTS.voice, ...(s.voice || {}) } }; }
  catch (e) { return { ...DEFAULTS }; }
}
const S = loadSettings();
for (const g of Object.keys(VOICES)) if (!VOICES[g].some(x => x[0] === S.voice[g])) S.voice[g] = DEFAULTS.voice[g];
function saveSettings() { localStorage.setItem('reader.settings', JSON.stringify(S)); }
const useCloud = () => !!(S.server && S.key && !S.forceDevice);

// One-time setup link from Bryan: .../#setup=<base64url {"u":server,"k":key}>
// Setup link from Bryan: .../#setup=<base64url {"u":server,"k":key}>.
// iPhone home-screen apps keep their own storage apart from Safari, so the link can also be pasted inside the app.
function decodeSetup(code) {
  try {
    const b = code.replace(/-/g, '+').replace(/_/g, '/');
    const j = JSON.parse(decodeURIComponent(escape(atob(b + '==='.slice((b.length + 3) % 4)))));
    return j && j.u && j.k && /^https?:\/\//.test(j.u) ? j : null;
  } catch (e) { return null; }
}
function applySetupCode(text) {
  text = String(text || '');
  const cands = [];
  const m = text.match(/#setup=([A-Za-z0-9_\-+\/]+=*)/); if (m) cands.push(m[1]);
  (text.match(/[A-Za-z0-9_\-+\/]{40,}=*/g) || []).forEach(x => cands.push(x));
  for (const c of cands) {
    const j = decodeSetup(c);
    if (j) { S.server = String(j.u).trim().replace(/\/+$/, ''); S.key = String(j.k).trim(); S.forceDevice = false; saveSettings(); return true; }
  }
  return false;
}
function readSetupLink() {
  if (!/^#setup=/.test(location.hash)) return false;
  const ok = applySetupCode(location.hash);
  if (ok) sessionStorage.setItem('reader.setupOk', '1');
  history.replaceState(null, '', location.pathname + location.search);
  return ok;
}
readSetupLink();
window.addEventListener('hashchange', () => { if (readSetupLink()) { A.serverDown = false; renderHome(); } });
async function serverAlive() {
  if (!S.server) return false;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(S.server + '/health', { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
    return r.ok;
  } catch (e) { return false; }
}

/* ====================== tiny helpers ====================== */
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtDate = t => { const d = new Date(t); return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`; };
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} 小時 ${m} 分` : `${Math.max(1, m)} 分鐘`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function hashKey(str) {
  if (crypto.subtle) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'f' + (h >>> 0).toString(16) + str.length;
}
function status(msg, err) { const el = $('status'); el.textContent = msg || ''; el.classList.toggle('err', !!err); }

/* ====================== storage (IndexedDB) ====================== */
const DB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((ok, bad) => {
      const r = indexedDB.open('reader', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('books', { keyPath: 'id' });
        db.createObjectStore('texts', { keyPath: 'id' });
        db.createObjectStore('audio', { keyPath: 'k' });
      };
      r.onsuccess = () => { this.db = r.result; ok(this.db); };
      r.onerror = () => bad(r.error);
    });
  },
  async op(store, mode, fn) {
    const db = await this.open();
    return new Promise((ok, bad) => {
      const tx = db.transaction(store, mode); const st = tx.objectStore(store);
      let res; const req = fn(st); if (req) req.onsuccess = () => { res = req.result; };
      tx.oncomplete = () => ok(res); tx.onerror = () => bad(tx.error); tx.onabort = () => bad(tx.error);
    });
  },
  get: (s, k) => DB.op(s, 'readonly', st => st.get(k)),
  put: (s, v) => DB.op(s, 'readwrite', st => st.put(v)),
  del: (s, k) => DB.op(s, 'readwrite', st => st.delete(k)),
  all: s => DB.op(s, 'readonly', st => st.getAll()),
  clear: s => DB.op(s, 'readwrite', st => st.clear()),
};
async function pruneAudio(maxBytes = 300e6) {
  const items = (await DB.all('audio')).map(a => ({ k: a.k, t: a.t, size: a.size || 0 }));
  let total = items.reduce((n, a) => n + a.size, 0);
  if (total <= maxBytes) return;
  items.sort((a, b) => a.t - b.t);
  for (const a of items) { if (total <= maxBytes * 0.8) break; await DB.del('audio', a.k); total -= a.size; }
}

/* ====================== text -> speech helpers ====================== */
const CJK_G = /[\u3400-\u9FFF\uF900-\uFAFF]/g, LAT_G = /[A-Za-z]/g;
function estSecs(t) {
  const cjk = (t.match(CJK_G) || []).length, lat = (t.match(LAT_G) || []).length;
  const dig = (t.match(/\d/g) || []).length, pun = (t.match(/[，,、。！？!?；;：:]/g) || []).length;
  return 0.25 + cjk * 0.235 + lat * 0.068 + dig * 0.22 + pun * 0.22;
}
function spoken(t) {
  return t.replace(/https?:\/\/\S+|www\.\S+/g, ' ')
    .replace(/[*#_|~^`•●■□◆◇►▶▪︎]+/g, ' ')
    .replace(/\.{3,}/g, '…').replace(/…{2,}/g, '…').replace(/([!?！？。])\1+/g, '$1')
    .replace(/\s+/g, ' ').trim();
}
function voiceFor(t, group) {
  if (S.mixEnglish) {
    const cjk = (t.match(CJK_G) || []).length, lat = (t.match(LAT_G) || []).length;
    if (group !== 'eng' && cjk === 0 && lat >= 6) return S.voice.eng;
    if (group === 'eng' && cjk >= 4 && cjk * 3 > lat) return S.voice.yue;
  }
  return S.voice[group];
}

/* ====================== app state ====================== */
const A = { book: null, sentences: [], cur: 0, state: 'idle', narrator: null, sleepAt: 0, lastSave: 0, userScrollAt: 0 };

/* ====================== cloud narrator (MP3 stream) ====================== */
const audio = $('audio');
const MS_CLASS = window.ManagedMediaSource || window.MediaSource;
const canMSE = () => !!(MS_CLASS && MS_CLASS.isTypeSupported && MS_CLASS.isTypeSupported('audio/mpeg')) && !localStorage.getItem('reader.noMSE');

class CloudNarrator {
  constructor() { this.session = 0; this.kick = () => { }; this.bound = false; }
  bind() {
    if (this.bound) return; this.bound = true;
    audio.addEventListener('timeupdate', () => this.onTime());
    audio.addEventListener('ended', () => this.onEnded());
    audio.addEventListener('playing', () => { audio.playbackRate = S.rate; if (A.narrator === this) setState('playing'); });
    audio.addEventListener('waiting', () => { if (A.narrator === this && A.state === 'playing') status('準備緊下一段聲音…'); });
    audio.addEventListener('pause', () => { if (A.narrator === this && A.state === 'playing' && !this.switching) setState('paused'); });
    audio.addEventListener('error', () => this.onMediaError());
  }
  // Must be called from a tap (user gesture) so the phone lets audio start.
  start(idx) {
    this.bind();
    this.teardown();
    const sid = ++this.session;
    this.mse = canMSE();
    this.chunks = []; this.appended = []; this.queue = []; this.planFrom = idx; this.planN = 0; this.finished = false;
    this.cur = null; this.fatal = null;
    if (this.mse) this.setupMSE(); else this.setupSrc();
    audio.playbackRate = S.rate; audio.defaultPlaybackRate = S.rate;
    const p = audio.play(); if (p && p.catch) p.catch(() => { });
    setState('loading'); status('準備緊聲音…');
    this.pump(sid);
  }
  pause() { audio.pause(); setState('paused'); }
  resume() { const p = audio.play(); if (p && p.catch) p.catch(e => status('撳 ▶ 再試', true)); setState('playing'); }
  stop() { this.teardown(); setState('idle'); }
  setRate(r) { audio.playbackRate = r; audio.defaultPlaybackRate = r; }
  teardown() {
    this.session++;
    this.switching = true;
    try { audio.pause(); } catch (e) { }
    audio.removeAttribute('src'); try { audio.load(); } catch (e) { }
    (this.chunks || []).forEach(c => c.url && URL.revokeObjectURL(c.url));
    if (this.msUrl) URL.revokeObjectURL(this.msUrl);
    this.ms = null; this.sb = null; this.msUrl = null; this.chunks = []; this.appended = []; this.queue = [];
    this.switching = false;
  }

  /* ---- planning: chunk = several sentences, 12 s first (fast start), then 1 min, then 3 min ---- */
  async planChunk() {
    const ss = A.sentences, group = A.book.group;
    const from = this.planFrom; if (from >= ss.length) return null;
    const budget = this.planN === 0 ? 12 : this.planN === 1 ? 60 : 180;
    const segs = [], est = []; let secs = 0, chars = 0, to = from, changes = 0, last = null;
    for (let i = from; i < ss.length; i++) {
      const e = estSecs(ss[i].t), sp = spoken(ss[i].t);
      if (to > from && (secs + e > budget || chars + sp.length > 4200)) break;
      const v = voiceFor(ss[i].t, group);
      if (v !== last) { if (++changes > 45 && to > from) break; last = v; }
      if (sp) segs.push({ ...voiceSeg(v), text: sp, pause: (ss[i].p || ss[i].h) && i > from ? 350 : 0 });
      est.push(e); secs += e; chars += sp.length; to = i + 1;
    }
    this.planFrom = to; this.planN++;
    const c = { from, to, segs, est, total: est.reduce((a, b) => a + b, 0) || 1, secs };
    c.key = segs.length ? await hashKey(JSON.stringify(segs)) : null;
    return c;
  }
  aheadSecs() {
    const now = this.cur ? this.cur.chunk : null;
    let s = 0, counting = !now;
    for (const c of this.chunks) { if (c === now) { counting = true; s += c.secs * (1 - (this.cur.frac || 0)); continue; } if (counting) s += c.secs; }
    return s;
  }
  async pump(sid) {
    try {
      while (sid === this.session) {
        if (this.planFrom >= A.sentences.length) { this.finishStream(); return; }
        if (this.chunks.length && this.aheadSecs() > 15 * 60) { await new Promise(r => { this.kick = r; setTimeout(r, 4000); }); continue; }
        const c = await this.planChunk();
        if (!c || sid !== this.session) return;
        this.chunks.push(c);
        const buf = c.segs.length ? await this.getAudio(c, sid) : null;
        if (sid !== this.session) return;
        await this.deliver(c, buf);
      }
    } catch (e) {
      if (sid !== this.session) return;
      this.onFatal(e);
    }
  }
  async getAudio(c, sid) {
    try { const hit = await DB.get('audio', c.key); if (hit && hit.blob) return await hit.blob.arrayBuffer(); } catch (e) { }
    let tries = 0;
    while (true) {
      if (sid !== this.session) throw new Error('cancelled');
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 60000);
      let r;
      try {
        r = await fetch(S.server + '/tts', { method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: c.segs }) });
      } catch (e) { r = null; }
      clearTimeout(tm);
      if (r && r.ok) {
        const buf = await r.arrayBuffer();
        DB.put('audio', { k: c.key, blob: new Blob([buf], { type: 'audio/mpeg' }), t: Date.now(), size: buf.byteLength }).catch(() => { });
        return buf;
      }
      if (r && r.status === 401) throw Object.assign(new Error('伺服器密碼唔啱，請 Bryan 再傳設定連結'), { code: 'key' });
      if (r && r.status === 400) throw Object.assign(new Error('呢段文字伺服器讀唔到'), { code: 'bad' });
      tries++;
      const quota = r && r.status === 429;
      if (tries > (quota ? 4 : 6)) throw Object.assign(new Error(quota ? '今個月免費聲音額度可能用完，或者太多人同時用' : '連唔到聲音伺服器（網絡問題？）'), { code: quota ? 'quota' : 'net' });
      status(quota ? '伺服器繁忙，等一陣再試…' : '網絡唔穩定，再試緊…');
      await sleep(Math.min(30000, (quota ? 8000 : 2000) * tries));
    }
  }

  /* ---- MediaSource mode: one continuous stream, no track changes (best for locked screen) ---- */
  setupMSE() {
    this.ms = new MS_CLASS();
    if (window.ManagedMediaSource) audio.disableRemotePlayback = true;
    this.msUrl = URL.createObjectURL(this.ms);
    audio.src = this.msUrl;
    const ms = this.ms;
    this.sbReady = new Promise((ok, bad) => {
      ms.addEventListener('sourceopen', () => {
        try {
          this.sb = ms.addSourceBuffer('audio/mpeg');
          this.sb.mode = 'sequence';
          this.sb.addEventListener('updateend', () => this.onUpdateEnd());
          ok();
        } catch (e) { bad(e); }
      }, { once: true });
    });
  }
  endTime() { const b = this.sb && this.sb.buffered; return b && b.length ? b.end(b.length - 1) : 0; }
  async deliver(c, buf) {
    if (this.mse) {
      await this.sbReady;
      if (!buf) { c.t0 = c.t1 = this.lastEnd || 0; this.appended.push(c); return; }
      await new Promise((ok, bad) => { this.queue.push({ c, buf, ok, bad }); this.process(); });
      this.kickPlay();
    } else {
      if (!buf) { c.empty = true; } else c.url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      this.srcQueue.push(c);
      if (this.waitingForData) this.playNextSrc();
    }
  }
  process() {
    if (!this.sb || this.sb.updating || this.appending || !this.queue.length) return;
    const it = this.queue[0];
    try {
      it.c.t0 = this.lastEnd || 0;
      this.appending = it;
      this.sb.appendBuffer(it.buf);
      this.queue.shift();
    } catch (e) {
      this.appending = null;
      if (e.name === 'QuotaExceededError') { this.trim(true); setTimeout(() => this.process(), 800); }
      else { this.queue.shift(); it.bad(e); }
    }
  }
  onUpdateEnd() {
    if (this.appending) {
      const it = this.appending; this.appending = null;
      it.c.t1 = this.endTime(); this.lastEnd = it.c.t1;
      this.appended.push(it.c); it.ok();
    }
    if (this.wantEnd && !this.queue.length && !this.appending && this.ms && this.ms.readyState === 'open') {
      try { this.ms.endOfStream(); } catch (e) { }
    }
    this.trim(false);
    this.process();
  }
  trim(force) {
    const sb = this.sb; if (!sb || sb.updating || !sb.buffered.length) return;
    const ct = audio.currentTime, start = sb.buffered.start(0);
    if (ct - start > (force ? 20 : 240)) { try { sb.remove(start, ct - (force ? 10 : 120)); } catch (e) { } }
  }
  kickPlay() { if (A.state === 'loading') { const p = audio.play(); if (p && p.catch) p.catch(() => { }); } }
  finishStream() {
    this.finished = true;
    if (this.mse) { this.wantEnd = true; this.onUpdateEnd(); }
    else if (this.waitingForData) this.playNextSrc();
  }

  /* ---- fallback mode (older phones): one MP3 file after another, silence while waiting ---- */
  setupSrc() {
    this.srcQueue = []; this.waitingForData = true;
    audio.loop = true; audio.src = SILENCE_URL();     // keeps the audio session alive until speech arrives
  }
  playNextSrc() {
    const c = this.srcQueue.shift();
    if (!c) {
      if (this.finished) { this.onEnded(true); return; }
      this.waitingForData = true; this.cur = null;
      audio.loop = true; this.switching = true; audio.src = SILENCE_URL(); this.switching = false;
      const p = audio.play(); if (p && p.catch) p.catch(() => { });
      return;
    }
    this.waitingForData = false;
    if (c.empty) { this.cur = { chunk: c, frac: 1 }; this.reportSentence(c.to - 1); return this.playNextSrc(); }
    this.cur = { chunk: c, frac: 0 };
    audio.loop = false; this.switching = true; audio.src = c.url; this.switching = false;
    audio.playbackRate = S.rate;
    const p = audio.play(); if (p && p.catch) p.catch(() => { });
    this.prevSrcChunk && this.prevSrcChunk.url && URL.revokeObjectURL(this.prevSrcChunk.url);
    this.prevSrcChunk = c;
  }

  /* ---- where are we? ---- */
  locate() {
    const ct = audio.currentTime;
    if (this.mse) {
      let c = null; for (const x of this.appended) { if (x.t0 <= ct + 0.01) c = x; else break; }
      if (!c) return null;
      const d = c.t1 - c.t0; return { chunk: c, frac: d > 0 ? Math.min(1, (ct - c.t0) / d) : 1 };
    }
    if (!this.cur || this.waitingForData) return this.cur;
    const d = audio.duration; return { chunk: this.cur.chunk, frac: d > 0 && isFinite(d) ? Math.min(1, ct / d) : 0 };
  }
  sentenceAt(c, frac) {
    let acc = 0; const target = frac * c.total;
    for (let k = 0; k < c.est.length; k++) { acc += c.est[k]; if (target < acc - 0.05) return c.from + k; }
    return c.to - 1;
  }
  timeOf(c, idx) { let acc = 0; for (let k = 0; k < idx - c.from; k++) acc += c.est[k]; return acc / c.total; }
  onTime() {
    if (A.narrator !== this || A.state === 'idle') return;
    const loc = this.locate(); if (!loc) return;
    this.cur = loc;
    if (A.state === 'loading' && !audio.paused && (this.mse || !this.waitingForData)) setState('playing');
    this.reportSentence(this.sentenceAt(loc.chunk, loc.frac));
    this.kick();
  }
  reportSentence(i) { if (i !== A.cur) onSentence(i); else checkSleep(); }
  onEnded(fromQueue) {
    if (A.narrator !== this) return;
    if (!this.mse && !fromQueue) { if (!this.waitingForData) this.playNextSrc(); return; }
    if (this.finished && (this.mse || !this.srcQueue.length)) { onSentence(A.sentences.length - 1); finishBook(); }
  }
  // jump inside what's already loaded; otherwise restart from there
  jump(idx) {
    if (this.mse && this.sb && this.sb.buffered.length) {
      const c = this.appended.find(x => idx >= x.from && idx < x.to && x.t1 > x.t0);
      if (c && c.t0 >= this.sb.buffered.start(0) - 0.05) {
        audio.currentTime = c.t0 + (c.t1 - c.t0) * this.timeOf(c, idx) + 0.01;
        onSentence(idx);
        if (audio.paused) this.resume();
        return;
      }
    }
    this.start(idx);
  }
  onMediaError() {
    if (A.narrator !== this || !audio.getAttribute('src')) return;
    if (this.mse) {   // this phone's stream player failed: switch to one-file-at-a-time mode and carry on
      localStorage.setItem('reader.noMSE', '1');
      this.start(A.cur);
    } else { this.onFatal(new Error('播放出錯')); }
  }
  onFatal(e) {
    console.warn(e);
    if (e.message === 'cancelled') return;
    this.teardown();
    status(e.message + '。改用手機內置聲音（鎖機時可能會停）。', true);
    A.forceDeviceThisSession = true;
    A.narrator = deviceNarrator;
    showEngineNote();
    deviceNarrator.start(A.cur);
  }
}

// 1 second of silent WAV (used to hold the audio session while the next part downloads)
let _silence = null;
function SILENCE_URL() {
  if (_silence) return _silence;
  const sr = 8000, n = sr, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  _silence = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  return _silence;
}

/* ====================== device narrator (offline fallback) ====================== */
class DeviceNarrator {
  constructor() { this.voices = []; this.gen = 0; if ('speechSynthesis' in window) { const f = () => this.voices = speechSynthesis.getVoices(); f(); speechSynthesis.onvoiceschanged = f; } }
  pick(lang) {
    const L = lang.toLowerCase(), base = L.split('-')[0];
    const score = v => { const n = v.name; let s = 0; if (/natural|neural|enhanced|premium|siri|online|google/i.test(n)) s += 3; if (/compact|espeak/i.test(n)) s -= 4; return s; };
    let c = this.voices.filter(v => (v.lang || '').toLowerCase().replace('_', '-') === L);
    if (!c.length && L === 'zh-hk') c = this.voices.filter(v => /cantonese|粵|yue/i.test(v.name + v.lang));
    if (!c.length) c = this.voices.filter(v => (v.lang || '').toLowerCase().startsWith(base));
    return c.sort((a, b) => score(b) - score(a))[0] || null;
  }
  start(idx) {
    if (!('speechSynthesis' in window)) { status('呢部手機冇內置朗讀聲音', true); setState('idle'); return; }
    speechSynthesis.cancel(); this.gen++; this.idx = idx; setState('playing'); this.speak(this.gen);
  }
  speak(gen) {
    if (gen !== this.gen) return;
    if (this.idx >= A.sentences.length) { finishBook(); return; }
    onSentence(this.idx);
    if (A.state !== 'playing') return;
    const s = A.sentences[this.idx], text = spoken(s.t);
    if (!text) { this.idx++; return this.speak(gen); }
    const v = voiceFor(s.t, A.book.group);
    const group = v.startsWith('en-') ? 'eng' : v.startsWith('zh-HK') ? 'yue' : A.book.group === 'eng' ? 'yue' : A.book.group;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = DEVICE_LANG[group]; const voice = this.pick(u.lang); if (voice) u.voice = voice;
    u.rate = S.rate;
    u.onend = () => { if (gen === this.gen && A.state === 'playing') { this.idx++; this.speak(gen); } };
    u.onerror = e => { if (gen === this.gen && A.state === 'playing' && e.error !== 'interrupted' && e.error !== 'canceled') { this.idx++; setTimeout(() => this.speak(gen), 50); } };
    speechSynthesis.speak(u);
  }
  pause() { this.gen++; speechSynthesis.cancel(); setState('paused'); }
  resume() { this.start(A.cur); }
  stop() { this.gen++; speechSynthesis.cancel(); setState('idle'); }
  jump(idx) { this.start(idx); }
  setRate() { if (A.state === 'playing') this.start(A.cur); }
}

const cloudNarrator = new CloudNarrator();
const deviceNarrator = new DeviceNarrator();
const pickNarrator = () => (useCloud() && !A.forceDeviceThisSession) ? cloudNarrator : deviceNarrator;

/* ====================== player logic ====================== */
function setState(st) {
  A.state = st;
  const b = $('playBtn');
  b.textContent = (st === 'playing' || st === 'loading') ? '⏸' : '▶';
  b.setAttribute('aria-label', st === 'playing' ? '暫停' : '播放');
  if (st === 'playing') status('');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = st === 'playing' || st === 'loading' ? 'playing' : st === 'paused' ? 'paused' : 'none';
  if (st !== 'playing') saveProgress(true);
}
function onSentence(i) {
  i = Math.max(0, Math.min(A.sentences.length - 1, i));
  A.cur = i;
  highlight(i);
  updateProgress();
  saveProgress(false);
  mediaMeta();
  checkSleep();
}
function finishBook() {
  A.narrator && A.narrator.stop();
  status('讀完 🎉');
  A.book.pos = 0; A.cur = A.sentences.length - 1; saveProgress(true);
}
function play() {
  if (!A.book) return;
  if (A.state === 'playing' || A.state === 'loading') { A.narrator.pause(); return; }
  if (A.state === 'paused' && A.narrator) { A.narrator.resume(); return; }
  if (A.cur >= A.sentences.length - 1 && A.book.pos === 0) A.cur = 0;
  A.narrator = pickNarrator(); showEngineNote();
  A.narrator.start(A.cur);
  mediaMeta(true);
}
function jumpTo(i) {
  i = Math.max(0, Math.min(A.sentences.length - 1, i));
  if (A.state === 'idle' || !A.narrator) { onSentence(i); return; }
  if (A.narrator === cloudNarrator && A.state !== 'idle') cloudNarrator.jump(i);
  else A.narrator.jump(i);
}
function restartIfPlaying() {
  if (A.narrator && (A.state === 'playing' || A.state === 'loading' || A.state === 'paused')) {
    const was = A.state; A.narrator.stop(); A.narrator = pickNarrator(); A.narrator.start(A.cur);
    if (was === 'paused') A.narrator.pause();
  }
}
function checkSleep() {
  if (A.sleepAt && Date.now() >= A.sleepAt) {
    A.sleepAt = 0; updateSleepBtn();
    if (A.narrator && (A.state === 'playing' || A.state === 'loading')) A.narrator.pause();
    status('定時到，停咗 🌙');
  }
}
setInterval(() => { checkSleep(); if (A.sleepAt) updateSleepBtn(); }, 10000);

/* ====================== lock screen controls ====================== */
let lastMeta = 0;
function mediaMeta(force) {
  if (!('mediaSession' in navigator) || !A.book) return;
  const now = Date.now(); if (!force && now - lastMeta < 3000) return; lastMeta = now;
  const ch = currentChapter();
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: A.book.title, artist: (A.sentences[A.cur] || { t: '' }).t.slice(0, 60), album: ch ? ch.title : '朗讀',
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    });
  } catch (e) { }
}
if ('mediaSession' in navigator) {
  const set = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch (e) { } };
  set('play', () => { if (A.state !== 'playing') play(); });
  set('pause', () => { if (A.state === 'playing' || A.state === 'loading') A.narrator.pause(); });
  set('stop', () => { if (A.narrator) A.narrator.pause(); });
  set('previoustrack', () => jumpTo(A.cur - 1));
  set('nexttrack', () => jumpTo(A.cur + 1));
}
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { }   // iPhone: play even with silent switch on

/* ====================== text view ====================== */
const WIN_BEFORE = 80, WIN_AFTER = 260;
let winStart = 0, winEnd = 0;
function renderText(center) {
  const tv = $('textView'), ss = A.sentences;
  winStart = Math.max(0, center - WIN_BEFORE); winEnd = Math.min(ss.length, center + WIN_AFTER);
  let html = '', open = false;
  if (winStart > 0) html += `<p class="hint center"><button id="moreBefore">⋯ 顯示前面</button></p>`;
  for (let i = winStart; i < winEnd; i++) {
    const s = ss[i];
    if (s.h) { if (open) { html += '</p>'; open = false; } html += `<h4><span class="s" data-i="${i}">${esc(s.t)}</span></h4>`; continue; }
    if (s.p || !open) { if (open) html += '</p>'; html += '<p>'; open = true; }
    html += `<span class="s${i < center ? ' done' : ''}" data-i="${i}">${esc(s.t)}</span> `;
  }
  if (open) html += '</p>';
  if (winEnd < ss.length) html += `<p class="hint center"><button id="moreAfter">顯示後面 ⋯</button></p>`;
  tv.innerHTML = html;
  const mb = $('moreBefore'), ma = $('moreAfter');
  if (mb) mb.onclick = e => { e.stopPropagation(); renderText(Math.max(0, winStart - 100 + WIN_BEFORE)); };
  if (ma) ma.onclick = e => { e.stopPropagation(); renderText(Math.min(ss.length - 1, winEnd + 60)); };
}
let lastHl = null;
function highlight(i) {
  if (i < winStart + 10 && winStart > 0 || i > winEnd - 40 && winEnd < A.sentences.length || !$('textView').querySelector(`.s[data-i="${i}"]`)) renderText(i);
  const el = $('textView').querySelector(`.s[data-i="${i}"]`);
  if (lastHl && lastHl !== el) { lastHl.classList.remove('cur'); lastHl.classList.add('done'); }
  $('textView').querySelectorAll('.s.cur').forEach(x => x !== el && x.classList.remove('cur'));
  if (el) {
    el.classList.add('cur'); el.classList.remove('done');
    if (Date.now() - A.userScrollAt > 6000 && document.visibilityState === 'visible') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  lastHl = el;
}
$('textView').addEventListener('click', e => {
  const s = e.target.closest('.s'); if (!s) return;
  const i = +s.dataset.i;
  if (A.state === 'idle' || A.state === 'paused') { onSentence(i); if (A.state === 'paused') { A.narrator.stop(); } play(); }
  else jumpTo(i);
});
['touchmove', 'wheel'].forEach(ev => $('textView').addEventListener(ev, () => A.userScrollAt = Date.now(), { passive: true }));

function currentChapter() { const ch = (A.book && A.book.chapters) || []; let c = null; for (const x of ch) { if (x.i <= A.cur) c = x; else break; } return c; }
function updateProgress() {
  const n = A.sentences.length;
  $('progress').max = Math.max(0, n - 1); $('progress').value = A.cur;
  $('progLabel').textContent = n ? Math.floor(100 * A.cur / Math.max(1, n - 1)) + '%' : '';
  if (!A._estRest || A.cur % 20 === 0) {
    let rest = 0; for (let i = A.cur; i < n; i++) rest += estSecs(A.sentences[i].t);
    A._estRest = rest;
  }
  $('timeLeft').textContent = '剩 ' + fmtDur(A._estRest / S.rate);
}
$('progress').addEventListener('input', e => { const i = +e.target.value; $('progLabel').textContent = Math.floor(100 * i / Math.max(1, A.sentences.length - 1)) + '%'; });
$('progress').addEventListener('change', e => jumpTo(+e.target.value));

async function saveProgress(force) {
  if (!A.book) return;
  const now = Date.now(); if (!force && now - A.lastSave < 4000) return; A.lastSave = now;
  A.book.pos = A.cur; A.book.last = now;
  try { await DB.put('books', A.book); } catch (e) { }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(true); });
window.addEventListener('pagehide', () => saveProgress(true));

/* ====================== views ====================== */
function show(id) { document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id)); window.scrollTo(0, 0); }
function sheet(id, on) { $(id).classList.toggle('hidden', !on); }
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('.sheet').classList.add('hidden'));
document.querySelectorAll('.sheet').forEach(sh => sh.addEventListener('click', e => { if (e.target === sh && sh.id !== 'busy') sh.classList.add('hidden'); }));
function busy(msg) { if (msg) { $('busyText').textContent = msg; sheet('busy', true); } else sheet('busy', false); }

async function renderHome() {
  const books = (await DB.all('books')).sort((a, b) => (b.last || b.added) - (a.last || a.added));
  $('emptyHint').classList.toggle('hidden', books.length > 0);
  $('bookList').innerHTML = books.map(b => {
    const pct = b.count > 1 ? Math.floor(100 * (b.pos || 0) / (b.count - 1)) : 0;
    return `<div class="bookCard" data-id="${esc(b.id)}"><div class="info"><div class="t">${esc(b.title)}</div>
      <div class="m">${{ yue: '廣東話', eng: 'English', cmn: '普通話' }[b.group] || ''} · 讀到 ${pct}% · ${fmtDate(b.last || b.added)}</div>
      <div class="bar"><i style="width:${pct}%"></i></div></div><button class="del" data-del="${esc(b.id)}" aria-label="刪除">🗑</button></div>`;
  }).join('');
  const banner = [];
  if (sessionStorage.getItem('reader.setupOk')) { banner.push('✅ 已接駁 Mac mini 聲音伺服器，可以用自然人聲。'); sessionStorage.removeItem('reader.setupOk'); }
  if (useCloud() && A.serverDown) banner.push('⚠️ 連唔到 Mac mini 聲音伺服器（部 Mac 熄咗或者斷咗網？）。而家會用手機內置聲。');
  if (!useCloud()) banner.push('⚠️ 未接駁聲音伺服器：而家讀書係手機內置聲（電腦聲），鎖機可能會停。Bryan 喺 Mac mini 裝好伺服器之後，用佢傳嘅設定連結打開一次，就會變自然人聲。');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !navigator.standalone && !localStorage.getItem('reader.iosTip')) banner.push('小貼士：喺 Safari 撳「分享」→「加至主畫面」，以後好似 App 咁用。');
  if (banner.length) banner.push(`（版本 ${VERSION}）`);
  $('banner').innerHTML = banner.map(esc).join('<br>') + (!useCloud() || A.serverDown ? '<button class="big primary" id="pasteSetupBtn">📋 貼上設定連結</button>' : '');
  $('banner').classList.toggle('hidden', !banner.length && !A.serverDown);
  const pb = $('pasteSetupBtn'); if (pb) pb.onclick = pasteSetup;
}
$('bookList').addEventListener('click', async e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const id = del.dataset.del; const b = await DB.get('books', id);
    if (confirm(`刪除「${b ? b.title : ''}」？`)) { await DB.del('books', id); await DB.del('texts', id); renderHome(); }
    return;
  }
  const card = e.target.closest('.bookCard'); if (card) openBook(card.dataset.id);
});

async function openBook(id) {
  const meta = await DB.get('books', id), text = await DB.get('texts', id);
  if (!meta || !text) { alert('搵唔到呢本書'); return; }
  if (A.narrator) A.narrator.stop();
  A.book = meta; A.sentences = text.sentences; A.cur = Math.min(meta.pos || 0, A.sentences.length - 1); A.state = 'idle'; A.narrator = null; A._estRest = 0;
  A.forceDeviceThisSession = false;
  $('bookTitle').textContent = meta.title;
  document.querySelectorAll('#langRow button').forEach(b => b.classList.toggle('on', b.dataset.group === meta.group));
  renderText(A.cur); highlight(A.cur); updateProgress(); setState('idle'); showEngineNote();
  status(A.cur > 0 ? '撳 ▶ 由上次讀到嘅地方繼續' : '撳 ▶ 開始朗讀');
  $('chapBtn').classList.toggle('hidden', (meta.chapters || []).length < 2);
  show('player');
  mediaMeta(true);
}
function showEngineNote() {
  const n = $('engineNote');
  if (!useCloud() || A.forceDeviceThisSession || A.serverDown) {
    n.innerHTML = '⚠️ 而家用緊手機內置聲（電腦聲），鎖機可能會停。自然人聲要先接駁 Mac mini。 <button id="noteConnect">📋 接駁</button>';
    n.classList.remove('hidden'); $('noteConnect').onclick = pasteSetup;
  }
  else n.classList.add('hidden');
}
$('backHome').onclick = () => { if (A.narrator && A.state !== 'idle') { saveProgress(true); } show('home'); renderHome(); };
$('playBtn').onclick = play;
$('prevBtn').onclick = () => jumpTo(A.cur - 1);
$('nextBtn').onclick = () => jumpTo(A.cur + 1);
document.querySelectorAll('#langRow button').forEach(b => b.onclick = async () => {
  if (!A.book || A.book.group === b.dataset.group) return;
  A.book.group = b.dataset.group;
  document.querySelectorAll('#langRow button').forEach(x => x.classList.toggle('on', x === b));
  await saveProgress(true); restartIfPlaying();
});
function updateSpeedBtn() { $('speedBtn').textContent = `速度 ${S.rate.toFixed(2).replace(/0$/, '')}x`; }
$('speedBtn').onclick = () => {
  const i = SPEEDS.findIndex(x => Math.abs(x - S.rate) < 0.01);
  S.rate = SPEEDS[(i + 1) % SPEEDS.length]; saveSettings(); updateSpeedBtn(); updateProgress();
  if (A.narrator) A.narrator.setRate(S.rate);
};
function updateSleepBtn() {
  $('sleepBtn').textContent = A.sleepAt ? `定時 ${Math.max(1, Math.round((A.sleepAt - Date.now()) / 60000))} 分` : '定時 關';
}
$('sleepBtn').onclick = () => sheet('sleepSheet', true);
document.querySelectorAll('[data-sleep]').forEach(b => b.onclick = () => {
  const m = +b.dataset.sleep; A.sleepAt = m ? Date.now() + m * 60000 : 0; updateSleepBtn(); sheet('sleepSheet', false);
});
$('chapBtn').onclick = () => {
  const ch = A.book.chapters || [], cur = currentChapter();
  $('chapList').innerHTML = ch.map((c, k) => `<button data-k="${k}" class="${c === cur ? 'primary' : ''}">${esc(c.title)}</button>`).join('');
  $('chapList').querySelectorAll('button').forEach(b => b.onclick = () => { sheet('chapSheet', false); const i = ch[+b.dataset.k].i; if (A.state === 'idle') { onSentence(i); renderText(i); highlight(i); } else jumpTo(i); });
  sheet('chapSheet', true);
  const on = $('chapList').querySelector('.primary'); on && on.scrollIntoView({ block: 'center' });
};
function applyFont() { document.documentElement.style.setProperty('--fs', S.font + 'px'); document.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', +b.dataset.font === S.font)); }
$('fontBtn').onclick = () => { const f = [18, 22, 26, 32]; S.font = f[(f.indexOf(S.font) + 1) % f.length] || 22; saveSettings(); applyFont(); };

/* ====================== adding things ====================== */
async function saveNewBook(book, source) {
  if (!book.sentences.length) { alert('搵唔到可以讀嘅文字。如果係掃描本或者相片，試下「影相讀」。'); return; }
  const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const meta = { id, title: book.title, kind: book.kind, group: book.group, chapters: book.chapters, count: book.sentences.length, chars: book.chars, pos: 0, added: Date.now(), last: Date.now(), source: source || '' };
  await DB.put('texts', { id, sentences: book.sentences });
  await DB.put('books', meta);
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { }
  await openBook(id);
}
$('addBtn').onclick = () => sheet('addSheet', true);
$('addFile').onclick = () => { sheet('addSheet', false); $('fileInput').value = ''; $('fileInput').click(); };
$('addPhoto').onclick = () => { sheet('addSheet', false); $('photoInput').value = ''; $('photoInput').click(); };
$('addPaste').onclick = () => { sheet('addSheet', false); $('pasteText').value = ''; $('pasteTitle').value = ''; sheet('pasteSheet', true); setTimeout(() => $('pasteText').focus(), 100); };
$('addLink').onclick = () => {
  sheet('addSheet', false);
  if (!S.server || !S.key) { alert('讀網頁要先設定聲音伺服器（用 Bryan 傳畀你嘅設定連結）。可以喺網頁複製文字，用「貼上文字」。'); return; }
  $('linkUrl').value = ''; sheet('linkSheet', true); setTimeout(() => $('linkUrl').focus(), 100);
};
const defaultGroup = () => (A.book && A.book.group) || localStorage.getItem('reader.lastGroup') || 'yue';
$('fileInput').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  busy('讀緊檔案…');
  try { const book = await Extract.fromFile(f, defaultGroup(), m => busy(m)); busy(); await saveNewBook(book, f.name); }
  catch (err) { busy(); console.error(err); alert('開唔到呢個檔案：' + (err.message || err)); }
};
$('photoInput').onchange = async e => {
  const files = [...e.target.files]; if (!files.length) return;
  const g = confirm('相入面主要係中文？\n（撳「取消」= 英文）') ? (defaultGroup() === 'cmn' ? 'cmn' : 'yue') : 'eng';
  busy('準備文字辨識…');
  try { const book = await Extract.fromImages(files, g, m => busy(m)); busy(); book.group = g === 'eng' ? 'eng' : book.group; await saveNewBook(book, 'photo'); }
  catch (err) { busy(); console.error(err); alert('文字辨識失敗：' + (err.message || err)); }
};
$('pasteOk').onclick = async () => {
  const t = $('pasteText').value; if (!t.trim()) return;
  sheet('pasteSheet', false);
  await saveNewBook(Extract.fromText(t, $('pasteTitle').value.trim()), 'paste');
};
$('linkOk').onclick = async () => {
  let url = $('linkUrl').value.trim(); if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  sheet('linkSheet', false); busy('攞緊網頁…');
  try {
    const r = await fetch(S.server + '/fetch?url=' + encodeURIComponent(url), { headers: { 'X-Reader-Key': S.key } });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error === 'not a web page' ? '呢個連結唔係網頁（如果係 PDF，請下載後用「揀檔案」）' : `網頁開唔到（${j.status || r.status}）`);
    const book = await Extract.fromWebPage(j.html, j.url || url);
    busy(); await saveNewBook(book, url);
  } catch (err) { busy(); alert('讀唔到呢個網頁：' + (err.message || err)); }
};
// Share target / ?text= (e.g. shared from another app on Android)
(function sharedText() {
  const q = new URLSearchParams(location.search);
  const t = q.get('text') || q.get('url') || '';
  if (!t) return;
  history.replaceState(null, '', location.pathname);
  if (/^https?:\/\/\S+$/.test(t.trim()) && S.server) { $('linkUrl').value = t.trim(); setTimeout(() => sheet('linkSheet', true), 300); }
  else setTimeout(() => { $('pasteText').value = t; $('pasteTitle').value = q.get('title') || ''; sheet('pasteSheet', true); }, 300);
})();

/* ====================== settings ====================== */
function fillVoices() {
  for (const g of ['yue', 'eng', 'cmn']) {
    const sel = $('voice_' + g);
    sel.innerHTML = VOICES[g].map(x => `<option value="${x[0]}">${esc(voiceLabel(x))}</option>`).join('');
    sel.value = S.voice[g];
    sel.onchange = () => { S.voice[g] = sel.value; saveSettings(); restartIfPlaying(); };
  }
  $('mixEnglish').checked = S.mixEnglish;
  $('mixEnglish').onchange = () => { S.mixEnglish = $('mixEnglish').checked; saveSettings(); };
  $('oldMode').checked = !!localStorage.getItem('reader.noMSE');
  $('oldMode').onchange = () => { if ($('oldMode').checked) localStorage.setItem('reader.noMSE', '1'); else localStorage.removeItem('reader.noMSE'); };
  $('serverUrl').value = S.server; $('serverKey').value = S.key; $('forceDevice').checked = S.forceDevice;
  $('ver').textContent = VERSION;
  applyFont();
}
async function storageInfo() {
  let txt = '';
  try { const e = await navigator.storage.estimate(); txt = `已用 ${(e.usage / 1e6).toFixed(0)} MB`; } catch (e) { }
  const books = await DB.all('books');
  $('storageInfo').textContent = `${books.length} 本書。${txt}（聲音會自動保存，再聽唔使再下載）`;
}
$('openSettings').onclick = () => { fillVoices(); storageInfo(); show('settings'); };
$('backFromSettings').onclick = () => { show('home'); renderHome(); };
document.querySelectorAll('[data-font]').forEach(b => b.onclick = () => { S.font = +b.dataset.font; saveSettings(); applyFont(); });
$('clearAudio').onclick = async () => { if (confirm('清除已下載嘅聲音？（書同進度唔會刪除）')) { await DB.clear('audio'); storageInfo(); } };
$('forceDevice').onchange = () => { S.forceDevice = $('forceDevice').checked; saveSettings(); };
$('saveServer').onclick = async () => {
  S.server = $('serverUrl').value.trim().replace(/\/+$/, ''); S.key = $('serverKey').value.trim(); saveSettings();
  $('serverState').textContent = '測試緊…';
  try {
    const r = await fetch(S.server + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: [{ ...voiceSeg(S.voice.yue), text: '測試' }] }) });
    $('serverState').textContent = r.ok ? '✅ 伺服器正常' : r.status === 401 ? '❌ 密碼唔啱' : `❌ 出錯（${r.status}）`;
  } catch (e) { $('serverState').textContent = '❌ 連唔到伺服器'; }
};
$('pasteSetup2').onclick = () => pasteSetup();
$('shareSetup').onclick = async () => {
  if (!S.server || !S.key) { $('serverState').textContent = '先填好伺服器網址同密碼'; return; }
  const code = btoa(unescape(encodeURIComponent(JSON.stringify({ u: S.server, k: S.key })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const link = location.origin + location.pathname + '#setup=' + code;
  try { if (navigator.share) { await navigator.share({ title: '朗讀 Reader 設定', text: '打開呢個連結設定朗讀 App：', url: link }); return; } } catch (e) { }
  try { await navigator.clipboard.writeText(link); $('serverState').textContent = '已複製連結，可以傳畀家人（WhatsApp）'; }
  catch (e) { $('serverState').textContent = link; }
};
const SAMPLES = { yue: '你好，我係你嘅朗讀助手。今日天氣幾好，我哋一齊睇書啦。', eng: 'Hello, I will read your books and documents aloud.', cmn: '你好，我会为你朗读书本和文件。' };
let sampleAudio = null;
async function playSample(voiceId, group) {
  if (sampleAudio) { sampleAudio.pause(); sampleAudio = null; }
  if (!useCloud()) throw new Error('未接駁 Mac mini 聲音伺服器，暫時聽唔到自然人聲');
  const segs = [{ ...voiceSeg(voiceId), text: SAMPLES[group] }];
  const key = await hashKey(JSON.stringify(segs));
  let blob = null;
  try { const hit = await DB.get('audio', key); if (hit) blob = hit.blob; } catch (e) { }
  if (!blob) {
    const r = await fetch(S.server + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: segs }) });
    if (!r.ok) throw new Error(r.status === 401 ? '密碼唔啱' : '伺服器出錯 ' + r.status);
    blob = await r.blob();
    DB.put('audio', { k: key, blob, t: Date.now(), size: blob.size }).catch(() => { });
  }
  sampleAudio = new Audio(URL.createObjectURL(blob)); sampleAudio.playbackRate = S.rate; sampleAudio.play();
}
$('testVoice').onclick = async () => {
  const group = A.book ? A.book.group : 'yue';
  try { await playSample(S.voice[group], group); } catch (e) { alert('試聽失敗：' + e.message); }
};

/* ---- voice picker in the player: each person picks their own voice on their own phone ---- */
$('voiceBtn').onclick = () => {
  const group = A.book ? A.book.group : 'yue';
  const name = { yue: '廣東話', eng: 'English', cmn: '普通話' }[group];
  $('voiceSheetTitle').textContent = `揀${name}聲音`;
  if (!useCloud() || A.serverDown) {
    $('voiceNote').className = 'banner';
    $('voiceNote').textContent = '而家未接駁 Mac mini，所以只有 iPhone 內置一把聲（電腦聲），揀邊個名都係同一把聲。接駁之後先有曉曼、曉佳、雲龍等自然人聲揀。';
    $('voiceList').innerHTML = '<button class="big primary" id="voiceConnect">📋 接駁 Mac mini 自然人聲</button>';
    $('voiceConnect').onclick = () => { sheet('voiceSheet', false); pasteSetup(); };
    sheet('voiceSheet', true);
    return;
  }
  $('voiceList').innerHTML = VOICES[group].map(x => `<div class="voiceRow${x[0] === S.voice[group] ? ' on' : ''}" data-v="${x[0]}">
      <button class="pick">${esc(voiceLabel(x))}${x[0] === S.voice[group] ? '　✓' : ''}</button><button class="try" aria-label="試聽"${useCloud() ? '' : ' disabled'}>${useCloud() ? '▶ 試聽' : '未接駁'}</button></div>`).join('');
  $('voiceNote').textContent = useCloud() ? '' : '⚠️ 未接駁 Mac mini 聲音伺服器。而家讀書用緊 iPhone 內置聲（電腦聲），呢度嘅自然人聲要接駁咗先用到。';
  $('voiceNote').className = useCloud() ? 'hint' : 'banner';
  $('voiceList').querySelectorAll('.voiceRow').forEach(row => {
    const v = row.dataset.v;
    row.querySelector('.try').onclick = async () => { try { await playSample(v, group); } catch (e) { alert('試聽失敗：' + e.message); } };
    row.querySelector('.pick').onclick = () => {
      S.voice[group] = v; saveSettings(); sheet('voiceSheet', false);
      if (sampleAudio) sampleAudio.pause();
      restartIfPlaying(); status('已轉聲音：' + VOICES[group].find(x => x[0] === v)[1]);
    };
  });
  sheet('voiceSheet', true);
};

function pasteSetup() {
  $('setupText').value = ''; $('setupResult').innerHTML = ''; $('setupTry').classList.add('hidden');
  sheet('setupSheet', true);
}
$('setupFromClip').onclick = async () => {
  try { $('setupText').value = await navigator.clipboard.readText(); } catch (e) { $('setupResult').innerHTML = '<p>讀唔到剪貼簿：請長按上面個格 → 貼上。</p>'; }
};
$('setupGo').onclick = async () => {
  const out = $('setupResult'), line = (ok, t) => `<p class="${ok ? 'ok' : 'bad'}">${ok ? '✅' : '❌'} ${esc(t)}</p>`;
  let html = '';
  $('setupTry').classList.add('hidden');
  if (!applySetupCode($('setupText').value)) { out.innerHTML = line(false, '1. 呢段唔係設定連結。請由 Mac 桌面「朗讀 Reader 設定連結」檔案或者 WhatsApp 複製成條連結。'); return; }
  html += line(true, '1. 讀到設定：' + S.server.replace(/^https:\/\//, ''));
  out.innerHTML = html + '<p>⏳ 連緊 Mac mini…</p>';
  if (!(await serverAlive())) { A.serverDown = true; out.innerHTML = html + line(false, '2. 連唔到 Mac mini：睇吓部 Mac 有冇開住、有冇網、Tailscale 有冇開住。'); renderHome(); return; }
  html += line(true, '2. 連到 Mac mini');
  out.innerHTML = html + '<p>⏳ 試緊整聲…</p>';
  let r = null;
  try { r = await fetch(S.server + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: [{ voice: 'zh-HK-HiuMaanNeural', text: '你好，已經接駁好，可以用自然人聲讀書喇。' }] }) }); } catch (e) { }
  if (r && r.status === 401) { S.key = ''; saveSettings(); renderHome(); showEngineNote(); }
  if (!r || r.status === 401) { out.innerHTML = html + line(false, r ? '3. 密碼唔啱：請用 Mac 桌面檔案入面嘅原版連結。' : '3. 連線中斷，再撳一次「接駁」。'); return; }
  if (!r.ok) { out.innerHTML = html + line(true, '3. 密碼啱') + line(false, `4. Mac mini 整唔到聲（${r.status}）：可能微軟語音服務暫時有問題。`); return; }
  const blob = await r.blob();
  A.serverDown = false; A.forceDeviceThisSession = false; sessionStorage.setItem('reader.setupOk', '1'); showEngineNote();
  out.innerHTML = html + line(true, '3. 密碼啱') + line(true, '4. 整到自然人聲，接駁完成！');
  $('setupTry').classList.remove('hidden');
  $('setupTry').onclick = () => { const a = new Audio(URL.createObjectURL(blob)); a.play(); };
  renderHome();
};
// On start: check the Mac is reachable and the password still works, so the warnings tell the truth.
if (useCloud()) (async () => {
  let ok = await serverAlive();
  if (ok) {
    try {
      const r = await fetch(S.server + '/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: [{ voice: 'zh-HK-HiuMaanNeural', text: '測試' }] }) });
      if (r.status === 401) { S.key = ''; saveSettings(); }
    } catch (e) { }
  }
  A.serverDown = useCloud() && !ok;
  renderHome(); showEngineNote();
})();

/* ====================== install / start ====================== */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installEvt = e;
  const b = document.createElement('button'); b.className = 'big'; b.textContent = '📲 安裝到主畫面'; b.id = 'installBtn';
  b.onclick = async () => { installEvt.prompt(); await installEvt.userChoice; b.remove(); };
  if (!$('installBtn')) $('home').insertBefore(b, $('banner'));
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { });
updateSpeedBtn(); applyFont(); renderHome(); pruneAudio().catch(() => { });
window.__reader = { A, S, DB, cloudNarrator, deviceNarrator, VERSION };
