// Reader TTS server — Cloudflare Worker
// Holds the Azure Speech key so family phones need no setup.
// Endpoints (all need header X-Reader-Key = READER_KEY):
//   POST /tts    {segments:[{voice,text,pause}]}  -> audio/mpeg (24 kHz mono MP3)
//   GET  /fetch?url=https://...                  -> {url, html}  (for "read a web link")
//   GET  /health                                 -> {ok:true}
// Secrets/vars (set with wrangler): AZURE_KEY (secret), AZURE_REGION (e.g. eastasia),
//   READER_KEY (secret, any long random string), ALLOWED_ORIGIN (e.g. https://bryan829bc.github.io)

const MAX_CHARS = 5000;          // per request (one chunk is ~3 minutes of speech)
const MAX_SEGMENTS = 120;
const MAX_FETCH_BYTES = 4_000_000;
const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z]+(Multilingual)?Neural$/;

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim());
  const ok = allowed.includes('*') || allowed.includes(origin) || origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1');
  return {
    'Access-Control-Allow-Origin': ok ? (origin || '*') : allowed[0],
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Reader-Key',
    'Access-Control-Expose-Headers': 'X-Chars,X-Cache',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
}

export function escapeXml(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function localeOf(voice) { return voice.split('-').slice(0, 2).join('-'); }

// Build SSML: consecutive segments with the same voice share one <voice> tag (Azure allows 50).
export function buildSsml(segments) {
  const groups = [];
  for (const seg of segments) {
    const last = groups[groups.length - 1];
    if (last && last.voice === seg.voice && last.pitch === seg.pitch) last.parts.push(seg);
    else groups.push({ voice: seg.voice, pitch: seg.pitch, parts: [seg] });
  }
  if (groups.length > 50) throw new Error('too many voice changes');
  const lang = localeOf(groups[0].voice);
  const body = groups.map(g => {
    const inner = g.parts.map(p => {
      const brk = p.pause ? `<break time="${Math.min(2000, Math.max(0, p.pause | 0))}ms"/>` : '';
      return brk + escapeXml(p.text);
    }).join(' ');
    return g.pitch ? `<voice name="${g.voice}"><prosody pitch="${g.pitch}">${inner}</prosody></voice>` : `<voice name="${g.voice}">${inner}</voice>`;
  }).join('');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="${lang}">${body}</speak>`;
}

export function validateSegments(body) {
  const segs = body && Array.isArray(body.segments) ? body.segments : null;
  if (!segs || !segs.length) throw new Error('no segments');
  if (segs.length > MAX_SEGMENTS) throw new Error('too many segments');
  let chars = 0;
  const out = segs.map(s => {
    const voice = String(s.voice || '');
    if (!VOICE_RE.test(voice)) throw new Error('bad voice ' + voice);
    const text = String(s.text || '').trim();
    const pitch = s.pitch ? String(s.pitch) : '';
    if (pitch && !/^[+-]\d{1,2}Hz$/.test(pitch)) throw new Error('bad pitch');
    chars += text.length;
    return { voice, text, pitch, pause: s.pause ? Number(s.pause) : 0 };
  }).filter(s => s.text);
  if (!out.length) throw new Error('empty text');
  if (chars > MAX_CHARS) throw new Error('text too long');
  return { segments: out, chars };
}

async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function tts(req, env, h, ctx) {
  let parsed;
  try { parsed = validateSegments(await req.json()); }
  catch (e) { return json({ error: String(e.message || e) }, 400, h); }
  const ssml = buildSsml(parsed.segments);
  const cacheKey = new Request('https://reader-cache.local/tts/' + await sha256Hex(ssml));
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return new Response(hit.body, { headers: { ...h, 'Content-Type': 'audio/mpeg', 'X-Cache': 'HIT', 'X-Chars': '0' } });
  }
  const url = `https://${env.AZURE_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`;
  let r, tries = 0;
  while (true) {
    r = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.AZURE_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'family-reader',
      },
      body: ssml,
    });
    if ((r.status === 429 || r.status >= 500) && tries < 2) {
      tries++;
      await new Promise(res => setTimeout(res, 1500 * tries));
      continue;
    }
    break;
  }
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 300);
    // 429 = too many requests or monthly free allowance used up; 401/403 = key problem
    return json({ error: 'azure', status: r.status, detail }, r.status === 429 ? 429 : 502, h);
  }
  const audio = await r.arrayBuffer();
  if (cache && ctx) {
    ctx.waitUntil(cache.put(cacheKey, new Response(audio, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=2592000' } })));
  }
  return new Response(audio, { headers: { ...h, 'Content-Type': 'audio/mpeg', 'X-Cache': 'MISS', 'X-Chars': String(parsed.chars) } });
}

async function fetchPage(req, env, h) {
  const target = new URL(req.url).searchParams.get('url') || '';
  let u;
  try { u = new URL(target); } catch { return json({ error: 'bad url' }, 400, h); }
  if (!/^https?:$/.test(u.protocol)) return json({ error: 'bad url' }, 400, h);
  const r = await fetch(u.toString(), {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (family-reader)', 'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
  });
  if (!r.ok) return json({ error: 'fetch failed', status: r.status }, 502, h);
  const type = r.headers.get('Content-Type') || '';
  if (!/text\/|xhtml|xml/.test(type)) return json({ error: 'not a web page', type }, 415, h);
  const buf = await r.arrayBuffer();
  if (buf.byteLength > MAX_FETCH_BYTES) return json({ error: 'page too big' }, 413, h);
  // Pick charset from header or meta tag (Big5 / GBK pages are common in HK/TW/CN).
  let charset = (type.match(/charset=([\w-]+)/i) || [])[1];
  if (!charset) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
    charset = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  }
  let html;
  try { html = new TextDecoder(charset.toLowerCase()).decode(buf); } catch { html = new TextDecoder('utf-8').decode(buf); }
  return json({ url: r.url, html }, 200, h);
}

export default {
  async fetch(req, env, ctx) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const path = new URL(req.url).pathname.replace(/\/+$/, '') || '/';
    if (path === '/health' || path === '/') return json({ ok: true, app: 'reader-tts', engine: 'azure' }, 200, h);
    if (!env.READER_KEY || req.headers.get('X-Reader-Key') !== env.READER_KEY) return json({ error: 'key' }, 401, h);
    try {
      if (path === '/tts' && req.method === 'POST') return await tts(req, env, h, ctx);
      if (path === '/fetch' && req.method === 'GET') return await fetchPage(req, env, h);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, h);
    }
    return json({ error: 'not found' }, 404, h);
  },
};
