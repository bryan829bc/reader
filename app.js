/* 朗讀 Reader — app.js
   Plays natural voices as real MP3 audio through one <audio> element so it keeps going
   when the phone is locked. Text -> audio comes from the family TTS server (Cloudflare Worker
   with Azure, or the Mac mini edge-tts server). Phone's own voice is the offline fallback. */
'use strict';
const VERSION = '2.6.0';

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
        ['zh-CN-YunyangNeural', '雲揚（新聞）', 'm', '內地']],   // 雲哲 (zh-TW-YunJhe) left out: Microsoft gave no audio twice on 27/12/2026
};
const VARIANTS = { low: '-12Hz' };
function voiceSeg(id) { const [voice, v] = String(id).split('~'); return v && VARIANTS[v] ? { voice, pitch: VARIANTS[v] } : { voice }; }
const voiceLabel = x => `${x[2] === 'f' ? '♀ 女聲' : '♂ 男聲'}　${x[1]}（${x[3]}）`;
const DEVICE_LANG = { yue: 'zh-HK', eng: 'en-GB', cmn: 'zh-CN' };
const RATE_MIN = 0.5, RATE_MAX = 3;
const fmtRate = r => (Math.round(r * 100) / 100).toString().replace(/^(\d)$/, '$1') + 'x';

/* ====================== settings ====================== */
const DEFAULTS = { server: '', key: '', forceDevice: false, mixEnglish: true, font: 22, face: 'serif', lh: 'std', theme: 'dark', rate: 1.0,
  voice: { yue: 'zh-HK-HiuMaanNeural', eng: 'en-GB-SoniaNeural', cmn: 'zh-CN-XiaoxiaoNeural' } };
function loadSettings() {
  try { const s = JSON.parse(localStorage.getItem('reader.settings') || '{}'); return { ...DEFAULTS, ...s, voice: { ...DEFAULTS.voice, ...(s.voice || {}) } }; }
  catch (e) { return { ...DEFAULTS }; }
}
const S = loadSettings();
for (const g of Object.keys(VOICES)) if (!VOICES[g].some(x => x[0] === S.voice[g])) S.voice[g] = DEFAULTS.voice[g];
function saveSettings() { localStorage.setItem('reader.settings', JSON.stringify(S)); if (window.Sync) Sync.prefsChanged(); }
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
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
function encodeSetup() { return btoa(unescape(encodeURIComponent(JSON.stringify({ u: S.server, k: S.key })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function readSetupLink() {
  const q = new URLSearchParams(location.search).get('setup');
  // A Home Screen icon carries the setup in its own address (?setup=). Use it only when this app isn't connected yet,
  // so a later setup pasted inside the app is never replaced by the icon's older one.
  if (q && !/^#setup=/.test(location.hash)) {
    if (S.server && S.key) return false;
    const ok = applySetupCode('#setup=' + q); if (ok) sessionStorage.setItem('reader.setupOk', '1');
    return ok;
  }
  if (!/^#setup=/.test(location.hash)) return false;
  const ok = applySetupCode(location.hash);
  if (ok) sessionStorage.setItem('reader.setupOk', '1');
  history.replaceState(null, '', location.pathname + location.search);
  keepSetupInAddress();
  return ok;
}
// iPhone Safari: keep the setup in the page address, so "Add to Home Screen" makes an icon that opens connected.
function keepSetupInAddress() {
  if (!IOS || STANDALONE || !(S.server && S.key)) return;
  const p = new URLSearchParams(location.search), code = encodeSetup();
  if (p.get('setup') === code) return;
  p.set('setup', code);
  history.replaceState(null, '', location.pathname + '?' + p.toString());
}
readSetupLink();
keepSetupInAddress();
window.addEventListener('hashchange', () => { if (readSetupLink()) { A.serverDown = false; keepSetupInAddress(); renderHome(); } });
async function serverAlive() {
  if (!S.server) return false;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(S.server + '/health', { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
    if (r.ok) { try { const j = await r.clone().json(); A.serverVer = j.version || ''; A.serverTimes = !!j.times; A.serverWords = !!j.words; A.serverPrepare = !!j.prepare; A.serverAccounts = !!j.accounts; if (j.accounts) localStorage.setItem('reader.hasAccounts', '1'); } catch (e) { } }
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
function fmtWait(sec) { sec = Math.max(0, Math.round(sec)); if (sec < 90) return '1 分鐘內'; const m = Math.round(sec / 60); return m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時 ${m % 60} 分鐘`; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function hashKey(str) {
  if (crypto.subtle) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'f' + (h >>> 0).toString(16) + str.length;
}
function status(msg, err) { const el = $('status'); el.textContent = msg || ''; el.classList.toggle('err', !!err); el.classList.toggle('empty', !msg); }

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
async function pruneAudio(maxBytes = 2e9) {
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
  const cj = (t.match(CJK_G) || []).length, la = (t.match(LAT_G) || []).length;
  if (group === 'eng' && cj >= 2 && cj * 3 > la) return S.voice[(A.book && A.book.textGroup === 'cmn') ? 'cmn' : 'yue'];   // Chinese sentence in an English book
  if (S.mixEnglish) {
    const cjk = (t.match(CJK_G) || []).length, lat = (t.match(LAT_G) || []).length;
    if (group !== 'eng' && cjk === 0 && lat >= 6) return S.voice.eng;
    if (group === 'eng' && cjk >= 4 && cjk * 3 > lat) return S.voice.yue;
  }
  return S.voice[group];
}

/* ====================== app state ====================== */
const A = { book: null, sentences: [], cur: 0, state: 'idle', narrator: null, sleepAt: 0, lastSave: 0, userScrollAt: 0 };

/* ====================== cloud narrator (natural voices) ======================
   How it keeps going on a locked iPhone:
   - The book is cut into fixed small parts (about a minute of speech each). Two parts are made
     at a time by the voice server and saved on the phone (IndexedDB), far ahead of where you are.
   - Saved parts are joined into ONE long MP3 file and played by one <audio> element, so the phone
     plays straight through with nothing to do while the screen is locked.
   - Whenever the app is on screen and more parts are ready, the long file is rebuilt (same position).
   - "Download the whole book" saves every part, so it plays offline with no Mac needed. */
const audio = $('audio');
const BYTES_PER_SEC = 6000;            // server MP3 is 48 kbit/s constant bit rate
const AHEAD_SECS = 60 * 60;            // keep up to an hour ready while listening
const SEG_MAX_SECS = 4 * 3600;         // longest single file handed to the player
const WORKERS = 2;

function buildPlan(sentences, group, chapters) {
  const plan = [];
  const chapterStarts = new Set((chapters || (A.book && A.book.chapters) || []).map(c => c.i));
  let cur = null;
  const flush = () => { if (cur) { cur.total = cur.est.reduce((a, b) => a + b, 0) || 1; plan.push(cur); } cur = null; };
  for (let i = 0; i < sentences.length; i++) {
    const t = sentences[i].t, e = estSecs(t), sp = spoken(t);
    const cjk = (sp.match(CJK_G) || []).length;
    const maxChars = cjk > sp.length * 0.3 ? 300 : 700;
    if (cur && (chapterStarts.has(i) || cur.secs + e > 70 || cur.chars + sp.length > maxChars || cur.voices.size > 30)) flush();
    if (!cur) cur = { from: i, to: i, segs: [], sidx: [], est: [], secs: 0, chars: 0, voices: new Set() };
    const v = voiceFor(t, group);
    if (sp) { segs_push(cur, { ...voiceSeg(v), text: sp, pause: (sentences[i].p || sentences[i].h) && i > cur.from ? 350 : 0 }); cur.sidx.push(i - cur.from); }
    cur.voices.add(v); cur.est.push(e); cur.secs += e; cur.chars += sp.length; cur.to = i + 1;
  }
  flush();
  return plan;
}
function segs_push(c, s) { c.segs.push(s); }
function sentenceAfterSecs(i, secs) {
  let t = 0, j = i;
  if (secs < 0) { while (j > 0 && t < -secs) { j--; t += estSecs(A.sentences[j].t); } }
  else { while (j < A.sentences.length - 1 && t < secs) { t += estSecs(A.sentences[j].t); j++; } }
  return j;
}
// Start time (seconds inside its part) of each sentence. Real times come from the voice server;
// sentences it gave no time for are placed between known ones by their estimated length.
function setTimes(c, header) {
  c.times = null;
  if (!header || !c.dur) return;
  const raw = String(header).split(','), known = new Array(c.est.length).fill(null);
  c.sidx.forEach((k, n) => { const v = parseFloat(raw[n]); if (isFinite(v) && v >= 0 && v <= c.dur + 1) known[k] = v; });
  if (!known.some(v => v !== null)) return;
  known[0] = known[0] === null ? 0 : known[0];
  const out = known.slice(), n = out.length;
  let a = 0;
  while (a < n) {
    let b = a + 1; while (b < n && out[b] === null) b++;
    const tb = b < n ? out[b] : c.dur, ta = out[a];
    let tot = 0; for (let k = a; k < b; k++) tot += c.est[k];
    let acc = 0; for (let k = a + 1; k < b; k++) { acc += c.est[k - 1]; out[k] = ta + (tb - ta) * acc / (tot || 1); }
    a = b;
  }
  for (let k = 1; k < n; k++) if (out[k] < out[k - 1]) out[k] = out[k - 1];
  c.times = out;
}
// word times: c.words[k] = [[offset in spoken text, length, seconds in part], ...] for sentence k of the part
function setWords(c, list) {
  c.words = null;
  if (!Array.isArray(list) || !list.length) return;
  const out = c.est.map(() => []);
  for (const w of list) { const k = c.sidx[w[0]]; if (k != null && out[k]) out[k].push([w[1], w[2], w[3]]); }
  c.words = out;
}
function sentStart(c, k) {
  if (c.times) return c.times[Math.min(k, c.times.length - 1)];
  let acc = 0; for (let j = 0; j < k; j++) acc += c.est[j];
  return (c.t1 - c.t0) * acc / c.total;
}

class CloudNarrator {
  constructor() { this.session = 0; this.bound = false; this.plan = null; this.planSig = ''; }
  bind() {
    if (this.bound) return; this.bound = true;
    audio.addEventListener('timeupdate', () => this.onTime());
    audio.addEventListener('ended', () => this.onEnded());
    audio.addEventListener('playing', () => { audio.playbackRate = S.rate; if (A.narrator === this && !this.waiting) setState('playing'); this.wordLoop(); });
    audio.addEventListener('pause', () => { if (A.narrator === this && A.state === 'playing' && !this.switching && !audio.ended) setState('paused'); });
    audio.addEventListener('loadedmetadata', () => this.onMeta());
    document.addEventListener('visibilitychange', () => { if (A.narrator === this && A.state === 'playing') this.extend(true); });
  }
  ensurePlan() {
    const sig = A.book.id + '|' + A.book.group + '|' + JSON.stringify(S.voice) + '|' + S.mixEnglish;
    if (this.plan && this.planSig === sig) return this.plan;
    this.plan = buildPlan(A.sentences, A.book.group); this.planSig = sig;
    return this.plan;
  }
  chunkOf(idx) { const p = this.plan; let lo = 0, hi = p.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p[m].from <= idx) lo = m; else hi = m - 1; } return lo; }
  async keyOf(c) { if (c.key === undefined) c.key = c.segs.length ? await hashKey(JSON.stringify(c.segs)) : null; return c.key; }
  async loadCached(c) {
    if (c.blob !== undefined) return true;
    const k = await this.keyOf(c);
    if (k === null) { c.blob = null; c.dur = 0; return true; }
    try { const hit = await DB.get('audio', k); if (hit && hit.blob) { c.blob = hit.blob; c.dur = hit.blob.size / BYTES_PER_SEC; setTimes(c, hit.times); setWords(c, hit.words); return true; } } catch (e) { }
    return false;
  }
  ready(c) { return c.blob !== undefined; }

  /* ---- making parts (two at a time, retried) ---- */
  async fetchChunk(c, sid) {
    if (await this.loadCached(c)) return;
    let tries = 0;
    while (true) {
      if (sid !== this.session && sid !== 'dl') throw new Error('cancelled');
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 45000);
      let r = null;
      try {
        r = await fetch(S.server + '/tts', { method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: c.segs }) });
      } catch (e) { r = null; }
      clearTimeout(tm);
      if (r && r.ok) {
        const blob = new Blob([await r.arrayBuffer()], { type: 'audio/mpeg' });
        if (blob.size > 200) {
          c.blob = blob; c.dur = blob.size / BYTES_PER_SEC;
          const times = r.headers.get('X-Times') || '';
          setTimes(c, times);
          let words = null;
          const sk = r.headers.get('X-Key');
          if (sk && A.serverWords) { try { const wr = await fetch(S.server + '/words/' + sk, { headers: { 'X-Reader-Key': S.key } }); if (wr.ok) words = await wr.json(); } catch (e) { } }
          setWords(c, words);
          DB.put('audio', { k: c.key, blob, t: Date.now(), size: blob.size, times, words }).catch(() => { });
          this.made = (this.made || 0) + c.secs;
          return;
        }
      }
      if (r && r.status === 401) throw Object.assign(new Error('密碼唔啱，請重新接駁 Mac mini'), { code: 'key' });
      tries++;
      if (tries >= 8) throw Object.assign(new Error(r ? 'Mac mini 整唔到呢段聲' : '連唔到 Mac mini（部 Mac 開咗未？有冇網？）'), { code: 'net' });
      await sleep(Math.min(20000, 1500 * tries));
    }
  }
  // keep up to AHEAD_SECS of parts ready after `fromChunk`
  pump(sid) {
    if (this.pumping === sid) return; this.pumping = sid;
    const plan = this.plan;
    let next = this.chunkOf(A.cur);
    const worker = async () => {
      while (sid === this.session) {
        let ahead = 0, i = this.chunkOf(A.cur);
        for (; i < plan.length; i++) { if (!this.ready(plan[i]) && !plan[i].busy) break; ahead += plan[i].secs; }
        if (i >= plan.length || ahead > AHEAD_SECS) { await sleep(3000); if (i >= plan.length) return; continue; }
        const c = plan[i]; c.busy = true;
        try { await this.fetchChunk(c, sid); }
        catch (e) { c.busy = false; if (e.message === 'cancelled' || sid !== this.session) return; this.onFatal(e); return; }
        c.busy = false;
        this.onChunkReady(i);
      }
    };
    for (let w = 0; w < WORKERS; w++) worker();
  }

  /* ---- playing ---- */
  // Must be called from a tap so the phone lets audio start.
  start(idx) {
    this.bind();
    this.stopAudio();
    const sid = ++this.session;
    this.ensurePlan();
    this.waiting = true; this.seg = null; this.fatal = null;
    audio.loop = true; audio.src = SILENCE_URL();          // unlock audio now, inside the tap
    const p = audio.play(); if (p && p.catch) p.catch(() => { });
    setState('loading'); status('準備緊聲音…');
    A.cur = idx;
    this.prepareOnMac();
    const ci = this.chunkOf(idx);
    (async () => {
      // use saved parts straight away if they are there
      for (let i = ci; i < Math.min(this.plan.length, ci + 400); i++) { if (!(await this.loadCached(this.plan[i]))) break; }
      if (sid !== this.session) return;
      this.pump(sid);
      this.waitFor(ci, idx, sid);
    })();
  }
  async waitFor(ci, idx, sid) {
    while (sid === this.session && !this.ready(this.plan[ci])) await sleep(250);
    if (sid !== this.session) return;
    this.playFrom(ci, idx);
  }
  onChunkReady(i) { this.updateDownloadInfo(); }
  // build one long file from consecutive ready parts starting at chunk ci, start at sentence idx
  playFrom(ci, idx, keepTime) {
    const plan = this.plan, parts = [], chunks = [];
    let t = 0;
    for (let i = ci; i < plan.length && this.ready(plan[i]) && t < SEG_MAX_SECS; i++) {
      const c = plan[i]; c.t0 = t; t += c.dur || 0; c.t1 = t; chunks.push(c); if (c.blob) parts.push(c.blob);
    }
    if (!chunks.length) return;
    if (!parts.length) {                       // only silent parts (symbols): skip over them
      const last = chunks[chunks.length - 1];
      if (last.to >= A.sentences.length) { finishBook(); return; }
      return this.playFrom(this.chunkOf(last.to), last.to);
    }
    const old = this.seg;
    this.seg = { ci, chunks, url: URL.createObjectURL(new Blob(parts, { type: 'audio/mpeg' })), dur: t, scale: 1, startAt: keepTime != null ? keepTime : this.timeOfSentence(chunks[0], idx) };
    this.waiting = false; this.switching = true;
    audio.loop = false; audio.src = this.seg.url; audio.playbackRate = S.rate;
    try { audio.currentTime = this.seg.startAt; } catch (e) { }
    const p = audio.play(); if (p && p.catch) p.catch(() => { if (A.state !== 'paused') setState('paused'); });
    this.switching = false;
    this.lastExtend = Date.now();
    if (old) setTimeout(() => URL.revokeObjectURL(old.url), 3000);
  }
  onMeta() {
    const s = this.seg; if (!s || A.narrator !== this) return;
    if (isFinite(audio.duration) && audio.duration > 1 && Math.abs(audio.duration - s.dur) / s.dur > 0.02) s.scale = audio.duration / s.dur;
    if (s.startAt && Math.abs(audio.currentTime - s.startAt * s.scale) > 0.5) { try { audio.currentTime = s.startAt * s.scale; } catch (e) { } }
  }
  timeOfSentence(c, idx) { return c.t0 + sentStart(c, Math.max(0, idx - c.from)); }
  locate() {
    const s = this.seg; if (!s || this.waiting) return null;
    const ct = audio.currentTime / s.scale;
    let c = s.chunks[0]; for (const x of s.chunks) { if (x.t0 <= ct + 0.01) c = x; else break; }
    const rel = ct - c.t0 + 0.12;
    let k = 0; for (let j = 1; j < c.est.length; j++) { if (sentStart(c, j) <= rel) k = j; else break; }
    return { c, idx: c.from + k, ct };
  }
  onTime() {
    if (A.narrator !== this || A.state === 'idle') return;
    const loc = this.locate(); if (!loc) return;
    if (A.state === 'loading' && !audio.paused) setState('playing');
    if (loc.idx !== A.cur) onSentence(loc.idx); else checkSleep();
    // while on screen, make the file longer when more parts have arrived
    if (Date.now() - (this.lastExtend || 0) > 20000 && this.seg && this.seg.dur - loc.ct < 600) this.extend(false);
  }
  // word by word highlight while the app is on screen
  wordLoop() {
    if (this.looping) return; this.looping = true;
    let last = 0;
    const tick = now => {
      if (A.narrator !== this || audio.paused || A.state === 'idle') { this.looping = false; return; }
      if (now - last > 90 && document.visibilityState === 'visible') {
        last = now;
        const loc = this.locate();
        if (loc && loc.c.words) {
          if (loc.idx !== A.cur) onSentence(loc.idx);
          const k = loc.idx - loc.c.from, rel = loc.ct - loc.c.t0 + 0.05, ws = loc.c.words[k] || [];
          let n = -1; for (let j = 0; j < ws.length; j++) { if (ws[j][2] <= rel) n = j; else break; }
          markWord(loc.idx, ws, n);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  // rebuild the long file so it includes newly ready parts, keeping the position
  extend(force) {
    const s = this.seg; if (!s || this.waiting || audio.paused) return;
    const lastIdx = s.chunks[s.chunks.length - 1];
    const nextI = this.plan.indexOf(lastIdx) + 1;
    if (nextI >= this.plan.length || !this.ready(this.plan[nextI])) { this.lastExtend = Date.now(); return; }
    const loc = this.locate(); if (!loc) return;
    const ci = this.plan.indexOf(loc.c);
    const within = loc.ct - loc.c.t0;
    if (s.dur - loc.ct > (force ? 30 * 60 : 600)) { this.lastExtend = Date.now(); return; }   // enough already in the file
    this.playFrom(ci, loc.c.from, within);
  }
  onEnded() {
    if (A.narrator !== this || this.waiting || !this.seg) return;
    const last = this.seg.chunks[this.seg.chunks.length - 1];
    if (last.to >= A.sentences.length) { onSentence(A.sentences.length - 1); finishBook(); return; }
    const ni = this.plan.indexOf(last) + 1;
    if (this.ready(this.plan[ni])) { this.playFrom(ni, this.plan[ni].from); return; }
    this.waiting = true; status('準備緊下一段聲…');
    audio.loop = true; this.switching = true; audio.src = SILENCE_URL(); this.switching = false;
    const p = audio.play(); if (p && p.catch) p.catch(() => { });
    this.waitFor(ni, this.plan[ni].from, this.session);
  }
  pause() { audio.pause(); setState('paused'); }
  resume() {
    if (!this.seg && !this.waiting) { this.start(A.cur); return; }
    const p = audio.play(); if (p && p.catch) p.catch(() => status('撳 ▶ 再試', true)); setState('playing');
  }
  stop() { this.session++; this.stopAudio(); setState('idle'); }
  stopAudio() {
    this.switching = true;
    try { audio.pause(); } catch (e) { }
    audio.removeAttribute('src'); try { audio.load(); } catch (e) { }
    if (this.seg) URL.revokeObjectURL(this.seg.url);
    this.seg = null; this.switching = false;
  }
  setRate(r) { audio.playbackRate = r; audio.defaultPlaybackRate = r; }
  jump(idx) {
    const s = this.seg;
    if (s && !this.waiting) {
      const c = s.chunks.find(x => idx >= x.from && idx < x.to);
      if (c) { try { audio.currentTime = this.timeOfSentence(c, idx) * s.scale + 0.01; } catch (e) { } onSentence(idx); if (audio.paused) this.resume(); return; }
    }
    this.start(idx);
  }
  onFatal(e) {
    console.warn(e);
    if (this.fatal) return; this.fatal = e;
    this.session++;
    try { audio.pause(); } catch (err) { }
    setState('paused');
    if (e.code === 'key') { S.key = ''; saveSettings(); showEngineNote(); }
    status(e.message + '。撳 ▶ 再試，或者撳「聲音」轉另一把聲。', true);
    this.seg = null; this.waiting = false;
  }

  // Ask the Mac to make every part of this book in the background (keeps going while the phone is locked).
  async prepareOnMac(book, sentences) {
    if (!A.serverPrepare || !useCloud()) return null;
    try {
      const b = book || A.book, plan = book ? buildPlan(sentences, b.group, b.chapters) : this.ensurePlan();
      const job = 'b' + (await hashKey(b.id + '|' + JSON.stringify(plan.map(c => c.segs)))).slice(0, 24);
      const r = await fetch(S.server + '/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key },
        body: JSON.stringify({ job, book: String((Acct.get() || {}).id || '') + ':' + b.id, parts: plan.filter(c => c.segs.length).map(c => c.segs) }) });
      if (!book) this.job = job;
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  }
  /* ---- skip back / forward by seconds ---- */
  skip(secs) {
    const s = this.seg;
    if (s && !this.waiting) {
      const t = audio.currentTime + secs * s.scale;
      if (t >= 0 && t < audio.duration - 0.5) { try { audio.currentTime = t; } catch (e) { } this.onTime(); return; }
    }
    jumpTo(sentenceAfterSecs(A.cur, secs));
  }

  /* ---- download the whole book (plays offline, no Mac needed afterwards) ---- */
  async download() {
    this.ensurePlan();
    const plan = this.plan;
    for (const c of plan) await this.loadCached(c);
    let done = plan.filter(c => this.ready(c)).length;
    if (done === plan.length) { this.updateDownloadInfo(); return; }
    this.downloading = true;
    this.prepareOnMac();
    this.dl = { t0: Date.now(), secs0: plan.filter(c => this.ready(c)).reduce((a, c) => a + c.secs, 0), total: plan.reduce((a, c) => a + c.secs, 0) };
    this.updateDownloadInfo();
    let lock = null; try { if (navigator.wakeLock) lock = await navigator.wakeLock.request('screen'); } catch (e) { }
    const relock = async () => { if (this.downloading && document.visibilityState === 'visible') { try { lock = await navigator.wakeLock.request('screen'); } catch (e) { } } };
    document.addEventListener('visibilitychange', relock);
    let i = 0, failed = null;
    const worker = async () => {
      while (this.downloading && i < plan.length && !failed) {
        const c = plan[i++]; if (this.ready(c) || c.busy) continue;
        c.busy = true;
        try { await this.fetchChunk(c, 'dl'); } catch (e) { failed = e; }
        c.busy = false; this.updateDownloadInfo();
      }
    };
    await Promise.all([worker(), worker()]);
    document.removeEventListener('visibilitychange', relock); try { lock && lock.release(); } catch (e) { }
    this.downloading = false; this.updateDownloadInfo();
    if (failed) status('下載停咗：' + failed.message, true);
    else if (A.book) { A.book.downloaded = 1; saveProgress(true); }
  }
  progressOf() {
    if (!this.plan) return null;
    const n = this.plan.length, done = this.plan.filter(c => this.ready(c));
    const total = this.plan.reduce((a, c) => a + c.secs, 0), have = done.reduce((a, c) => a + c.secs, 0);
    let eta = null;
    if (this.downloading && this.dl) {
      const spent = (Date.now() - this.dl.t0) / 1000, made = have - this.dl.secs0;
      if (made > 60 && spent > 8) eta = (total - have) * spent / made;
    }
    return { n, r: done.length, pct: total ? Math.floor(100 * have / total) : 0, total, have, eta };
  }
  updateDownloadInfo() {
    const el = $('dlInfo'); if (!el) return;
    const p = this.progressOf(); if (!p) return;
    const mb = Math.max(1, Math.round(p.total * BYTES_PER_SEC / 1e6));
    const bar = `<progress max="100" value="${p.pct}"></progress>`;
    let msg;
    if (p.r === p.n) msg = `✅ 成本書已經下載好（${fmtDur(p.total)} 聲，${mb} MB）。冇網、冇 Mac 都聽得。`;
    else if (this.downloading) msg = `下載緊… ${p.pct}%　${p.eta == null ? '計緊要等幾耐…' : '大約仲要 ' + fmtWait(p.eta)}<br>${bar}<br><small>下載期間保持呢個畫面開住、唔好鎖機，會快啲。</small>`;
    else msg = `成本書大約 ${fmtDur(p.total)} 聲，${mb} MB，已經準備好 ${p.pct}%。<br>用 Wi-Fi 一般要幾分鐘至半個鐘（書越長越耐），撳「開始下載」之後會顯示仲要等幾耐。`;
    el.innerHTML = msg;
    const pb = $('dlStart'); if (pb) pb.textContent = this.downloading ? '⬇️ 下載緊…' : p.r === p.n ? '✅ 已下載' : p.pct > 0 ? '⬇️ 繼續下載' : '⬇️ 開始下載';
    if (this.downloading && A.state !== 'playing' && document.querySelector('#dlSheet.hidden')) status(`下載緊 ${p.pct}%${p.eta == null ? '' : '，大約仲要 ' + fmtWait(p.eta)}`);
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
  set('seekbackward', () => skip(-15));
  set('seekforward', () => skip(15));
  set('previoustrack', () => skip(-15));
  set('nexttrack', () => skip(15));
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
// split the sentence being read into words (once) and light up word n
let wordEl = null;
function markWord(i, ws, n) {
  const el = $('textView').querySelector(`.s[data-i="${i}"]`); if (!el) return;
  if (el.dataset.words !== String(ws.length)) {
    const t = A.sentences[i].t, sp = spoken(t);
    let html = '', cur = 0;
    ws.forEach((w, j) => {
      const word = sp.substr(w[0], w[1]); const at = word ? t.indexOf(word, cur) : -1;
      if (at < 0 || at - cur > 60) return;
      html += esc(t.slice(cur, at)) + `<span class="w" data-w="${j}">${esc(word)}</span>`; cur = at + word.length;
    });
    el.innerHTML = html + esc(t.slice(cur)); el.dataset.words = String(ws.length);
  }
  const w = n >= 0 ? el.querySelector(`.w[data-w="${n}"]`) : null;
  if (wordEl && wordEl !== w) wordEl.classList.remove('on');
  if (w) w.classList.add('on');
  wordEl = w;
}
let lastHl = null;
function highlight(i) {
  if (i < winStart + 10 && winStart > 0 || i > winEnd - 40 && winEnd < A.sentences.length || !$('textView').querySelector(`.s[data-i="${i}"]`)) renderText(i);
  const el = $('textView').querySelector(`.s[data-i="${i}"]`);
  if (lastHl && lastHl !== el) { lastHl.classList.remove('cur'); lastHl.classList.add('done'); }
  $('textView').querySelectorAll('.s.cur').forEach(x => x !== el && x.classList.remove('cur'));
  if (el) {
    el.classList.add('cur'); el.classList.remove('done');
    if (A.follow && document.visibilityState === 'visible') scrollToCur(el, true);
    else if (!A.follow) $('followBtn').classList.remove('hidden');
  }
  lastHl = el;
}
// keep the sentence being read in the middle of the screen
function scrollToCur(el, smooth) {
  el = el || $('textView').querySelector('.s.cur'); if (!el) return;
  const tv = $('textView'), r = el.getBoundingClientRect(), tr = tv.getBoundingClientRect();
  const y = tv.scrollTop + (r.top - tr.top) - tv.clientHeight / 2 + r.height / 2;
  A.autoScrollAt = Date.now();
  tv.scrollTo({ top: Math.max(0, y), behavior: smooth ? 'smooth' : 'auto' });
}
function follow() { A.follow = true; $('followBtn').classList.add('hidden'); if (!$('textView').querySelector(`.s[data-i="${A.cur}"]`)) renderText(A.cur); highlight(A.cur); scrollToCur(null, false); }
A.follow = true;
$('followBtn').onclick = follow;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && A.book && A.follow) setTimeout(() => { highlight(A.cur); scrollToCur(null, false); }, 50); });
$('textView').addEventListener('click', e => {
  const s = e.target.closest('.s'); if (!s) return;
  const i = +s.dataset.i; A.follow = true; $('followBtn').classList.add('hidden');
  if (A.state === 'idle' || A.state === 'paused') { onSentence(i); if (A.state === 'paused') { A.narrator.stop(); } play(); }
  else jumpTo(i);
});
['touchmove', 'wheel'].forEach(ev => $('textView').addEventListener(ev, () => { A.userScrollAt = Date.now(); if (A.state === 'playing' || A.state === 'loading') { A.follow = false; $('followBtn').classList.remove('hidden'); } }, { passive: true }));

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
  if (A.book.pos === A.cur && A.book.group === A.book._savedGroup) return;   // nothing moved: keep the time, so another phone's newer place wins
  A.book.pos = A.cur; A.book.last = now; A.book._savedGroup = A.book.group;
  try { await DB.put('books', A.book); } catch (e) { }
  if (window.Sync) Sync.pushPos(A.book, force && A.state !== 'playing');
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(true); });
window.addEventListener('pagehide', () => saveProgress(true));

/* ====================== views ====================== */
function show(id) { document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id)); window.scrollTo(0, 0); }
function sheet(id, on) { $(id).classList.toggle('hidden', !on); }
// every sheet gets a ✕ at the top that stays in view while a long list scrolls
document.querySelectorAll('.sheet').forEach(sh => {
  if (sh.id === 'busy') return;
  const body = sh.querySelector('.sheetBody'), bar = document.createElement('div'), x = document.createElement('button');
  bar.className = 'sheetTop';
  x.className = 'sheetX'; x.type = 'button'; x.setAttribute('aria-label', '關閉'); x.textContent = '✕';
  x.onclick = () => { if (sh.id === 'pinSheet') sh.querySelector('[data-k="x"]').click(); else sh.classList.add('hidden'); };
  const h = body.firstElementChild && body.firstElementChild.tagName === 'H2' ? body.firstElementChild : document.createElement('h2');
  bar.append(h, x); body.insertBefore(bar, body.firstChild);
});
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('.sheet').classList.add('hidden'));
document.querySelectorAll('.sheet').forEach(sh => sh.addEventListener('click', e => { if (e.target === sh && sh.id !== 'busy') sh.classList.add('hidden'); }));
function busy(msg) { if (msg) { $('busyText').textContent = msg; sheet('busy', true); } else sheet('busy', false); }

async function renderHome() {
  const me = Acct.get();
  const books = (await DB.all('books')).filter(b => me ? b.owner === me.id : !b.owner).sort((a, b) => (b.last || b.added) - (a.last || a.added));
  $('whoBtn').classList.toggle('hidden', !me); if (me) $('whoBtn').textContent = `👤 ${me.name} · 密碼／轉人`;
  $('changePin').classList.toggle('hidden', !me);
  $('emptyHint').classList.toggle('hidden', books.length > 0);
  $('bookList').innerHTML = books.map(b => {
    const pct = b.count > 1 ? Math.floor(100 * (b.pos || 0) / (b.count - 1)) : 0;
    return `<div class="bookCard" data-id="${esc(b.id)}"><div class="info"><div class="t">${esc(b.title)}</div>
      <div class="m">${{ yue: '廣東話', eng: 'English', cmn: '普通話' }[b.group] || ''} · 讀到 ${pct}% · ${fmtDate(b.last || b.added)}${b.remoteOnly ? ' · ☁️' : ''}${b.downloaded ? ' · ⬇️' : ''}</div>
      <div class="bar"><i style="width:${pct}%"></i></div></div><button class="del" data-del="${esc(b.id)}" aria-label="刪除">🗑</button></div>`;
  }).join('');
  const banner = [];
  if (sessionStorage.getItem('reader.setupOk')) { banner.push('✅ 已接駁 Mac mini 聲音伺服器，可以用自然人聲。'); sessionStorage.removeItem('reader.setupOk'); }
  if (useCloud() && A.serverDown) banner.push('⚠️ 連唔到 Mac mini 聲音伺服器（部 Mac 熄咗或者斷咗網？）。而家會用手機內置聲。');
  if (!useCloud()) banner.push('⚠️ 未接駁聲音伺服器：而家讀書係手機內置聲（電腦聲），鎖機可能會停。Bryan 喺 Mac mini 裝好伺服器之後，用佢傳嘅設定連結打開一次，就會變自然人聲。');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && !STANDALONE && useCloud()) banner.push('📲 加到主畫面：撳 Safari 下面嘅「分享」⬆️ →「加至主畫面」→「新增」。之後由主畫面個「朗讀」圖示開，已經接駁好。如果之前加過，先刪咗舊圖示再加過。');
  else if (ios && !STANDALONE && !localStorage.getItem('reader.iosTip')) banner.push('小貼士：喺 Safari 撳「分享」→「加至主畫面」，以後好似 App 咁用。');
  if (useCloud() && !A.serverDown && A.serverVer && !A.serverTimes && !localStorage.getItem('reader.macTipSeen')) banner.push('💡 部 Mac mini 嘅聲音伺服器係舊版：讀緊邊句嘅 highlight 只會大約跟住。喺 Mac「終端機」再貼一次安裝指令，就會準確跟住讀（設定連結唔使換）。');
  if (banner.length) banner.push(`（版本 ${VERSION}）`);
  $('banner').innerHTML = banner.map(esc).join('<br>') + (!useCloud() || A.serverDown ? '<button class="big primary" id="pasteSetupBtn">📋 貼上設定連結</button>' : '');
  $('banner').classList.toggle('hidden', !banner.length && !A.serverDown);
  const pb = $('pasteSetupBtn'); if (pb) pb.onclick = pasteSetup;
}
$('bookList').addEventListener('click', async e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const id = del.dataset.del; const b = await DB.get('books', id);
    if (confirm(`刪除「${b ? b.title : ''}」？`)) { await DB.del('books', id); await DB.del('texts', id); Sync.remove(id); renderHome(); }
    return;
  }
  const card = e.target.closest('.bookCard'); if (card) openBook(card.dataset.id);
});

async function openBook(id) {
  const meta = await DB.get('books', id); let text = await DB.get('texts', id);
  if (meta && !text && meta.remoteOnly) {
    busy('由 Mac mini 攞緊本書…');
    const r = await api('/lib/' + id, { timeout: 60000 }); busy();
    if (!r.ok) { alert('攞唔到本書：連唔到 Mac mini。'); return; }
    text = { id, sentences: r.j.sentences }; await DB.put('texts', text);
    delete meta.remoteOnly; await DB.put('books', meta);
  }
  if (!meta || !text) { alert('搵唔到呢本書'); return; }
  if (A.narrator) A.narrator.stop();
  A.book = meta; A.sentences = text.sentences; A.cur = Math.min(meta.pos || 0, A.sentences.length - 1); A.state = 'idle'; A.narrator = null; A._estRest = 0;
  A.forceDeviceThisSession = false; A.follow = true; $('followBtn').classList.add('hidden');
  meta.textGroup = Extract.guessGroup(A.sentences);
  meta._savedGroup = meta.group;
  let langNote = '';
  if (meta.group === 'eng' && meta.textGroup !== 'eng') { meta.group = meta.textGroup; langNote = `呢本書主要係中文，已經自動轉咗做${meta.group === 'cmn' ? '國語' : '廣東話'}。`; DB.put('books', meta).catch(() => { }); }
  $('bookTitle').textContent = meta.title;
  document.querySelectorAll('#langRow button').forEach(b => b.classList.toggle('on', b.dataset.group === meta.group));
  updateVoiceBtn();
  renderText(A.cur); highlight(A.cur); updateProgress(); setState('idle'); showEngineNote();
  status(langNote || (A.cur > 0 ? '撳 ▶ 由上次讀到嘅地方繼續' : '撳 ▶ 開始朗讀'));
  $('chapBtn').classList.toggle('hidden', (meta.chapters || []).length < 2);
  show('player');
  mediaMeta(true);
}
function showEngineNote() {
  if (typeof updateVoiceBtn === "function" && A.book) updateVoiceBtn();
  const n = $('engineNote');
  if (!useCloud() || A.forceDeviceThisSession || A.serverDown) {
    n.innerHTML = '⚠️ 而家用緊手機內置聲（電腦聲），鎖機可能會停。自然人聲要先接駁 Mac mini。 <button id="noteConnect">📋 接駁</button>';
    n.classList.remove('hidden'); $('noteConnect').onclick = pasteSetup;
  }
  else n.classList.add('hidden');
}
$('backHome').onclick = () => { if (A.book) saveProgress(true); show('home'); renderHome(); };
$('playBtn').onclick = play;
function skip(secs) {
  if (!A.book) return;
  if (A.narrator === cloudNarrator && A.state !== 'idle') cloudNarrator.skip(secs);
  else jumpTo(sentenceAfterSecs(A.cur, secs));
}
$('prevBtn').onclick = () => skip(-15);
$('nextBtn').onclick = () => skip(15);
document.querySelectorAll('#langRow button').forEach(b => b.onclick = async () => {
  if (!A.book || A.book.group === b.dataset.group) return;
  A.book.group = b.dataset.group;
  document.querySelectorAll('#langRow button').forEach(x => x.classList.toggle('on', x === b));
  updateVoiceBtn(); renderVoiceSheet();
  await saveProgress(true); restartIfPlaying();
});
const GROUP_SHORT = { yue: '粵', eng: 'EN', cmn: '普' }, GROUP_NAME = { yue: '廣東話', eng: 'English', cmn: '普通話' };
function updateVoiceBtn() {
  const g = A.book ? A.book.group : 'yue', v = VOICES[g].find(x => x[0] === S.voice[g]);
  $('voiceBtnLang').textContent = GROUP_SHORT[g];
  $('voiceBtnName').textContent = useCloud() && !A.serverDown && v ? v[1] : '聲音';
}
function updateSpeedBtn() { $('speedBtnVal').textContent = fmtRate(S.rate); $('speedNow').textContent = fmtRate(S.rate); $('speedRange').value = S.rate; }
let rateTimer = null;
function setRate(r, now) {
  S.rate = Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(r * 20) / 20));
  updateSpeedBtn(); updateProgress();
  if (sampleAudio) sampleAudio.playbackRate = S.rate;
  clearTimeout(rateTimer);
  // phone voice restarts the sentence on every change, so wait until the finger stops
  const apply = () => { saveSettings(); if (A.narrator) A.narrator.setRate(S.rate); };
  if (now || A.narrator === cloudNarrator) apply(); else rateTimer = setTimeout(apply, 450);
}
$('speedBtn').onclick = () => { updateSpeedBtn(); sheet('speedSheet', true); };
$('speedRange').oninput = e => setRate(+e.target.value);
$('speedRange').onchange = e => setRate(+e.target.value, true);
$('speedDown').onclick = () => setRate(S.rate - 0.05, true);
$('speedUp').onclick = () => setRate(S.rate + 0.05, true);
$('speedReset').onclick = () => setRate(1, true);
function updateSleepBtn() {
  $('sleepBtnText').textContent = A.sleepAt ? `${Math.max(1, Math.round((A.sleepAt - Date.now()) / 60000))} 分鐘` : '定時 關';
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
function applyFont() {
  const de = document.documentElement;
  de.style.setProperty('--fs', S.font + 'px');
  de.dataset.face = S.face || 'serif'; de.dataset.lh = S.lh || 'std'; de.dataset.theme = S.theme || 'dark';
  document.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', +b.dataset.font === S.font));
  document.querySelectorAll('[data-fs]').forEach(b => b.classList.toggle('on', +b.dataset.fs === S.font));
  document.querySelectorAll('[data-face]').forEach(b => b.classList.toggle('on', b.dataset.face === de.dataset.face));
  document.querySelectorAll('[data-lh]').forEach(b => b.classList.toggle('on', b.dataset.lh === de.dataset.lh));
  document.querySelectorAll('[data-theme]').forEach(b => b.classList.toggle('on', b.dataset.theme === de.dataset.theme));
}
$('fontBtn').onclick = () => { applyFont(); sheet('fontSheet', true); };
const readingSet = (k, v) => { S[k] = v; saveSettings(); applyFont(); if (A.follow) setTimeout(() => scrollToCur(null, false), 50); };
document.querySelectorAll('[data-fs]').forEach(b => b.onclick = () => readingSet('font', +b.dataset.fs));
document.querySelectorAll('[data-face]').forEach(b => b.onclick = () => readingSet('face', b.dataset.face));
document.querySelectorAll('[data-lh]').forEach(b => b.onclick = () => readingSet('lh', b.dataset.lh));
document.querySelectorAll('[data-theme]').forEach(b => b.onclick = () => readingSet('theme', b.dataset.theme));

/* ====================== adding things ====================== */
async function saveNewBook(book, source) {
  if (!book.sentences.length) { alert('搵唔到可以讀嘅文字。如果係掃描本或者相片，試下「影相讀」。'); return; }
  const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const me = Acct.get();
  const meta = { id, title: book.title, kind: book.kind, group: book.group, chapters: book.chapters, count: book.sentences.length, chars: book.chars, pos: 0, added: Date.now(), last: Date.now(), source: source || '' };
  if (me) meta.owner = me.id;
  await DB.put('texts', { id, sentences: book.sentences });
  await DB.put('books', meta);
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { }
  Sync.upload(meta);
  cloudNarrator.prepareOnMac(meta, book.sentences);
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
async function sampleBlob(voiceId, group, ms) {
  const segs = [{ ...voiceSeg(voiceId), text: SAMPLES[group] }];
  const key = await hashKey(JSON.stringify(segs));
  try { const hit = await DB.get('audio', key); if (hit) return hit.blob; } catch (e) { }
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 30000);
  let r;
  try { r = await fetch(S.server + '/tts', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-Reader-Key': S.key }, body: JSON.stringify({ segments: segs }) }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'Mac mini 太耐冇回應' : '連唔到 Mac mini'); }
  finally { clearTimeout(t); }
  if (!r.ok) throw new Error(r.status === 401 ? '密碼唔啱' : 'Mac mini 暫時整唔到呢把聲（微軟語音服務繁忙）');
  const blob = await r.blob();
  DB.put('audio', { k: key, blob, t: Date.now(), size: blob.size }).catch(() => { });
  return blob;
}
async function playSample(voiceId, group) {
  if (sampleAudio) { sampleAudio.pause(); sampleAudio = null; }
  if (!useCloud()) throw new Error('未接駁 Mac mini 聲音伺服器，暫時聽唔到自然人聲');
  const blob = await sampleBlob(voiceId, group);
  sampleAudio = new Audio(URL.createObjectURL(blob)); sampleAudio.playbackRate = S.rate; sampleAudio.play();
}
// Make the samples of one language ahead, one at a time, so 試聽 plays at once later.
let warming = null;
async function warmSamples(group) {
  if (warming === group || !useCloud() || A.serverDown) return;
  warming = group;
  try { for (const x of VOICES[group]) { if (warming !== group) break; try { await sampleBlob(x[0], group, 45000); } catch (e) { } } }
  finally { if (warming === group) warming = null; }
}
$('testVoice').onclick = async () => {
  const group = A.book ? A.book.group : 'yue';
  try { await playSample(S.voice[group], group); } catch (e) { alert('試聽失敗：' + e.message); }
};

/* ---- download the whole book ---- */
$('dlBtn').onclick = async () => {
  if (!useCloud()) { pasteSetup(); return; }
  cloudNarrator.ensurePlan();
  for (const c of cloudNarrator.plan.slice(0, 2000)) await cloudNarrator.loadCached(c);
  cloudNarrator.updateDownloadInfo(); sheet('dlSheet', true);
};
$('dlStart').onclick = () => { if (!cloudNarrator.downloading) cloudNarrator.download(); };
$('dlStop').onclick = () => { cloudNarrator.downloading = false; };

/* ---- voice picker in the player: each person picks their own voice on their own phone ---- */
function renderVoiceSheet() {
  const group = A.book ? A.book.group : 'yue';
  document.querySelectorAll('#langRow button').forEach(b => b.classList.toggle('on', b.dataset.group === group));
  $('voiceSheetTitle').textContent = `揀${GROUP_NAME[group]}聲音`;
  if (!useCloud() || A.serverDown) {
    $('voiceNote').className = 'banner';
    $('voiceNote').textContent = '而家未接駁 Mac mini，所以只有手機內置一把聲（電腦聲），揀邊個名都係同一把聲。接駁之後先有曉曼、曉佳、雲龍等自然人聲揀。';
    $('voiceList').innerHTML = '<button class="big primary" id="voiceConnect">📋 接駁 Mac mini 自然人聲</button>';
    $('voiceConnect').onclick = () => { sheet('voiceSheet', false); pasteSetup(); };
    return;
  }
  $('voiceNote').className = 'hint'; $('voiceNote').textContent = '撳「▶ 試聽」先聽吓，撳個名就用嗰把聲。';
  $('voiceList').innerHTML = VOICES[group].map(x => `<div class="voiceRow${x[0] === S.voice[group] ? ' on' : ''}" data-v="${x[0]}">
      <button class="pick">${esc(voiceLabel(x))}${x[0] === S.voice[group] ? '　✓' : ''}</button><button class="try" aria-label="試聽">▶ 試聽</button></div>`).join('');
  $('voiceList').querySelectorAll('.voiceRow').forEach(row => {
    const v = row.dataset.v, tryBtn = row.querySelector('.try');
    tryBtn.onclick = async () => {
      if (tryBtn.classList.contains('wait')) return;
      tryBtn.classList.add('wait'); tryBtn.classList.remove('bad'); tryBtn.textContent = '⏳ 整緊';
      try { await playSample(v, group); tryBtn.textContent = '▶ 試聽'; }
      catch (e) { tryBtn.textContent = '↻ 再試'; tryBtn.classList.add('bad'); $('voiceNote').className = 'banner'; $('voiceNote').textContent = e.message + '，等幾秒再撳「↻ 再試」。'; }
      finally { tryBtn.classList.remove('wait'); }
    };
    row.querySelector('.pick').onclick = () => {
      S.voice[group] = v; saveSettings(); sheet('voiceSheet', false);
      if (sampleAudio) sampleAudio.pause();
      updateVoiceBtn();
      const name = VOICES[group].find(x => x[0] === v)[1];
      if (A.narrator && A.state !== 'idle') { restartIfPlaying(); status('轉緊聲音：' + name + '…'); } else status('已轉聲音：' + name);
    };
  });
  warmSamples(group);
}
$('voiceBtn').onclick = () => { renderVoiceSheet(); sheet('voiceSheet', true); };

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
  keepSetupInAddress(); renderHome();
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
  if (A.serverAccounts && !Acct.get()) showWho(); else { renderHome(); Sync.full(); }
  showEngineNote();
})();

/* ====================== family accounts + sync ======================
   Each person picks their name and types their own 4-digit PIN. Their books and where they are
   reading are kept on the Mac mini, so any phone shows the same shelf once they log in.
   The phone keeps its own copy, so books still open (and downloaded ones still play) when the Mac is off. */
const Acct = {
  get() { try { return JSON.parse(localStorage.getItem('reader.account') || 'null'); } catch (e) { return null; } },
  set(a) { localStorage.setItem('reader.account', JSON.stringify(a)); },
  clear() { localStorage.removeItem('reader.account'); },
};
const hasAccounts = () => localStorage.getItem('reader.hasAccounts') === '1';
async function api(path, opts = {}) {
  const a = Acct.get();
  const headers = { 'X-Reader-Key': S.key };
  if (a && a.token) headers['X-User-Token'] = a.token;
  if (opts.body) headers['Content-Type'] = 'application/json';
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), opts.timeout || 20000);
  try {
    const r = await fetch(S.server + path, { method: opts.method || 'GET', body: opts.body, headers, signal: ctl.signal, cache: 'no-store' });
    let j = null; try { j = await r.json(); } catch (e) { }
    if (r.status === 401 && j && j.error === 'login' && a) { Acct.clear(); showWho('請再入一次你嘅密碼。'); }
    return { ok: r.ok, status: r.status, j };
  } catch (e) { return { ok: false, status: 0, j: null }; }
  finally { clearTimeout(tm); }
}
const PREF_KEYS = ['voice', 'rate', 'font', 'face', 'lh', 'theme', 'mixEnglish'];
const cleanMeta = m => { const o = { ...m }; delete o.owner; delete o.remoteOnly; delete o.textGroup; delete o._savedGroup; return o; };
const Sync = {
  busy: false, posTimer: 0, lastPush: 0, prefsTimer: 0, applying: false,
  on() { return !!(Acct.get() && useCloud()); },
  async full() {
    const a = Acct.get(); if (!this.on() || this.busy) return; this.busy = true;
    try {
      for (const id of JSON.parse(localStorage.getItem('reader.pendingDel') || '[]')) await api('/lib/' + id, { method: 'DELETE' });
      localStorage.removeItem('reader.pendingDel');
      const [l, d] = await Promise.all([api('/lib'), api('/lib-deleted')]);
      if (!l.ok) return;
      const mine = (await DB.all('books')).filter(b => b.owner === a.id), byId = new Map(mine.map(b => [b.id, b]));
      let changed = false;
      for (const m of l.j || []) {
        const loc = byId.get(m.id); byId.delete(m.id);
        const playingThis = A.book && A.book.id === m.id && (A.state === 'playing' || A.state === 'loading');
        if (!loc) { await DB.put('books', { ...m, owner: a.id, remoteOnly: 1 }); changed = true; }
        else if ((m.last || 0) > (loc.last || 0) && !playingThis) {
          Object.assign(loc, { pos: m.pos || 0, last: m.last, group: m.group || loc.group, title: m.title || loc.title });
          if (A.book && A.book.id === loc.id) {        // this book is open here: move to the newer place (stop a paused voice first)
            A.cur = Math.min(loc.pos, A.sentences.length - 1);
            Object.assign(A.book, { pos: loc.pos, last: loc.last, group: loc.group, _savedGroup: loc.group });
            if (A.state === 'paused' && A.narrator) A.narrator.stop();
            renderText(A.cur); highlight(A.cur); updateProgress();
          }
          await DB.put('books', loc); changed = true;
        }
        else if ((loc.last || 0) > (m.last || 0)) await this.pushPos(loc, true);
      }
      const gone = new Set(d.ok ? d.j : []);
      for (const loc of byId.values()) {
        if (gone.has(loc.id)) { await DB.del('books', loc.id); await DB.del('texts', loc.id); changed = true; }
        else if (!loc.remoteOnly) await this.upload(loc);
      }
      if (changed && $('home').classList.contains('active')) renderHome();
    } finally { this.busy = false; }
  },
  async upload(meta) {
    if (!this.on()) return;
    const t = await DB.get('texts', meta.id); if (!t) return;
    await api('/lib/' + meta.id, { method: 'PUT', body: JSON.stringify({ meta: cleanMeta(meta), sentences: t.sentences }), timeout: 60000 });
  },
  async pushPos(meta, force) {
    if (!this.on() || !meta) return;
    const now = Date.now(); if (!force && now - this.lastPush < 15000) return; this.lastPush = now;
    await api(`/lib/${meta.id}/pos`, { method: 'POST', body: JSON.stringify({ pos: meta.pos || 0, last: meta.last || now, group: meta.group, downloaded: meta.downloaded || 0 }) });
  },
  async remove(id) {
    if (!this.on()) return;
    const r = await api('/lib/' + id, { method: 'DELETE' });
    if (!r.ok) { const p = JSON.parse(localStorage.getItem('reader.pendingDel') || '[]'); p.push(id); localStorage.setItem('reader.pendingDel', JSON.stringify(p)); }
  },
  prefsChanged() {
    if (this.applying || !this.on()) return;
    clearTimeout(this.prefsTimer);
    this.prefsTimer = setTimeout(() => { const p = {}; PREF_KEYS.forEach(k => p[k] = S[k]); api('/prefs', { method: 'PUT', body: JSON.stringify(p) }); }, 2000);
  },
  async pullPrefs() {
    const r = await api('/prefs'); if (!r.ok || !r.j) return;
    this.applying = true;
    PREF_KEYS.forEach(k => { if (r.j[k] !== undefined) S[k] = k === 'voice' ? { ...S.voice, ...r.j.voice } : r.j[k]; });
    saveSettings(); this.applying = false;
    applyFont(); updateSpeedBtn();
  },
};
window.Sync = Sync;

async function loggedIn(res) {
  Acct.set({ id: res.user, name: res.name, token: res.token });
  // books already on this phone from before accounts: they become this person's
  for (const b of await DB.all('books')) if (!b.owner) { b.owner = res.user; await DB.put('books', b); }
  sheet('pinSheet', false);
  await Sync.pullPrefs();
  show('home'); await renderHome();
  Sync.full();
}
function logout() {
  if (A.narrator && A.state !== 'idle') { saveProgress(true); A.narrator.stop(); }
  A.book = null; Acct.clear(); showWho();
}
async function showWho(note) {
  show('who');
  $('whoNote').textContent = note || '';
  $('whoList').innerHTML = '<p class="hint">攞緊名單…</p>';
  const r = await api('/users');
  if (!r.ok) { $('whoList').innerHTML = ''; $('whoNote').textContent = '連唔到 Mac mini，入唔到戶口。睇吓部 Mac 有冇開住，再撳一次重試。'; $('whoList').innerHTML = '<button class="big" id="whoRetry">🔄 重試</button>'; $('whoRetry').onclick = () => showWho(); return; }
  $('whoList').innerHTML = r.j.map(u => `<button class="whoBtn" data-u="${esc(u.id)}" data-pin="${u.hasPin ? 1 : 0}" data-name="${esc(u.name)}"><span class="av">${esc(u.name.slice(0, 1))}</span>${esc(u.name)}</button>`).join('');
}
$('whoList').addEventListener('click', e => {
  const b = e.target.closest('.whoBtn'); if (!b) return;
  pinAsk({ user: b.dataset.u, name: b.dataset.name, mode: b.dataset.pin === '1' ? 'login' : 'new1' });
});

/* ---- PIN pad ---- */
const P = { user: '', name: '', mode: '', typed: '', first: '', old: '' };
const PIN_TEXT = {
  login: n => [`${n}，請入密碼`, '4 位數字。唔記得可以搵 Bryan。'],
  new1: n => [`${n}，設定你嘅密碼`, '揀 4 個數字。Bryan 會喺佢嘅 Google 表記低大家嘅密碼，唔記得可以搵佢重設。'],
  new2: n => ['再入多一次', '確認你嘅 4 位密碼'],
  old: n => ['入你而家嘅密碼', ''],
  chg1: n => ['入新密碼', '4 位數字。新密碼會寫入 Bryan 嘅 Google 表，其他手機要重新登入。'],
  chg2: n => ['再入多一次新密碼', ''],
};
function pinAsk(o) {
  Object.assign(P, o, { typed: '' });
  const [t, h] = PIN_TEXT[P.mode](P.name);
  $('pinTitle').textContent = t; $('pinHint').textContent = h; $('pinErr').textContent = '';
  drawDots(); sheet('pinSheet', true);
}
function drawDots() { $('pinDots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < P.typed.length)); }
$('pinPad').addEventListener('click', async e => {
  const k = e.target.closest('button'); if (!k) return;
  const v = k.dataset.k;
  if (v === 'x') { sheet('pinSheet', false); return; }
  if (v === 'b') { P.typed = P.typed.slice(0, -1); drawDots(); return; }
  if (P.typed.length >= 4) return;
  P.typed += v; drawDots(); $('pinErr').textContent = '';
  if (P.typed.length < 4) return;
  await new Promise(r => setTimeout(r, 120));
  const pin = P.typed;
  if (P.mode === 'new1' || P.mode === 'chg1') { pinAsk({ mode: P.mode === 'new1' ? 'new2' : 'chg2', first: pin }); return; }
  if (P.mode === 'new2' || P.mode === 'chg2') {
    if (pin !== P.first) { pinAsk({ mode: P.mode === 'new2' ? 'new1' : 'chg1' }); $('pinErr').textContent = '兩次唔一樣，再嚟過'; return; }
    const r = await api('/users/pin', { method: 'POST', body: JSON.stringify({ user: P.user, pin: P.old || '', newPin: pin }) });
    if (r.ok) { if (P.mode === 'chg2') { Acct.set({ id: r.j.user, name: r.j.name, token: r.j.token }); sheet('pinSheet', false); alert('密碼改好咗 ✅'); } else loggedIn(r.j); }
    else if (r.status === 409 && r.j && r.j.hasPin) { pinAsk({ mode: 'login' }); $('pinHint').textContent = 'Bryan 已經幫你設咗密碼，請入嗰 4 個數字（唔知就問佢）。'; }
    else pinFail(r);
    return;
  }
  if (P.mode === 'old') { pinAsk({ mode: 'chg1', old: pin }); return; }
  const r = await api('/login', { method: 'POST', body: JSON.stringify({ user: P.user, pin }) });
  if (r.ok) loggedIn(r.j);
  else if (r.status === 409) pinAsk({ mode: 'new1' });
  else pinFail(r);
});
function pinFail(r) {
  P.typed = ''; drawDots();
  $('pinErr').textContent = r.status === 403 ? '密碼唔啱，再試吓。唔記得就搵 Bryan 喺 Google 表睇。' : r.status === 429 ? '試錯太多次，等 5 分鐘再試' : r.status === 0 ? '連唔到 Mac mini' : '出錯：' + ((r.j && r.j.error) || r.status);
  if (P.mode === 'chg2' || P.mode === 'chg1') P.mode = 'old';
}
$('whoBtn').onclick = () => { const a = Acct.get(); if (!a) return; $('acctName').textContent = a.name; sheet('acctSheet', true); };
$('acctPin').onclick = () => { sheet('acctSheet', false); const a = Acct.get(); if (a) pinAsk({ user: a.id, name: a.name, mode: 'old', old: '' }); };
$('acctSwitch').onclick = () => { sheet('acctSheet', false); logout(); };
$('changePin').onclick = () => { const a = Acct.get(); if (a) pinAsk({ user: a.id, name: a.name, mode: 'old', old: '' }); };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.full(); else if (A.book) Sync.pushPos(A.book, true); });

/* ====================== install / start ====================== */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installEvt = e;
  const b = document.createElement('button'); b.className = 'big'; b.textContent = '📲 安裝到主畫面'; b.id = 'installBtn';
  b.onclick = async () => { installEvt.prompt(); await installEvt.userChoice; b.remove(); };
  if (!$('installBtn')) $('home').insertBefore(b, $('banner'));
});
/* ====================== updates ======================
   Each time the app opens or comes back on screen it asks for version.json (never cached).
   When a newer version is on the site it fetches it, and switches over when nothing is playing. */
let swReg = null, updateReady = null;
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(r => { swReg = r; }).catch(() => { });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updateReady && !reloading) { reloading = true; applyUpdate(); } });
}
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdate() {
  if (!/^https?:/.test(location.protocol)) return;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (!newer(j.version, VERSION)) return;
    updateReady = j.version;
    try { if (swReg) await swReg.update(); } catch (e) { }
    applyUpdate();
  } catch (e) { }
}
function applyUpdate() {
  if (!updateReady) return;
  const busyNow = A.state === 'playing' || A.state === 'loading' || cloudNarrator.downloading || !$('home').classList.contains('active') || document.querySelector('.sheet:not(.hidden)');
  const tried = sessionStorage.getItem('reader.reloadFor');
  if (!busyNow && tried !== updateReady) { sessionStorage.setItem('reader.reloadFor', updateReady); saveProgress(true); location.reload(); return; }
  const n = $('updateNote');
  n.innerHTML = `有新版本 ${esc(updateReady)}。 <button id="updateNow">更新</button>`; n.classList.remove('hidden');
  $('updateNow').onclick = () => { saveProgress(true); location.reload(); };
}
checkUpdate();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
updateSpeedBtn(); applyFont(); if (useCloud() && hasAccounts() && !Acct.get()) showWho(); else renderHome(); pruneAudio().catch(() => { });
window.__reader = { A, S, DB, cloudNarrator, deviceNarrator, VERSION, Acct, Sync };
