/* extract.js — turn files, photos, pasted text and web pages into sentences.
   Output of every reader: {title, kind, blocks:[{text, h(heading), ch(chapter start title)}]}
   buildBook() turns blocks into {title, kind, sentences:[{t,p,h}], chapters:[{title,i}]} */
'use strict';
(function () {
  const CJK = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FFFF}]/u;
  const CJK_G = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
  const LAT_G = /[A-Za-z]/g;
  const TERM = /[。！？!?；;…．.」』"”’)）]$/;

  function clean(s) {
    return String(s || '')
      .replace(/\u00AD/g, '')                 // soft hyphen
      .replace(/[\u200B-\u200D\uFEFF]/g, '')   // zero-width
      .replace(/\u3000/g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .trim();
  }
  // Remove spaces that OCR / PDF put between Chinese characters
  function fixCjkSpaces(s) {
    return s.replace(/([\u3400-\u9FFF\uFF00-\uFFEF\u3000-\u303F])\s+(?=[\u3400-\u9FFF\uFF00-\uFFEF\u3000-\u303F])/g, '$1');
  }
  // Join two lines of the same paragraph
  function joinLines(a, b) {
    if (!a) return b; if (!b) return a;
    if (/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;   // hyphenated word
    const endC = CJK.test(a.slice(-1)) || /[，。、；：！？「」『』（）]$/.test(a);
    const startC = CJK.test(b[0]) || /^[，。、；：！？「」『』（）]/.test(b);
    return a + (endC && startC ? '' : ' ') + b;
  }

  /* ---------------- sentence splitting ---------------- */
  const ABBR = /\b(Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|No|Fig|Vol|p|pp|Inc|Ltd|Co|U\.S|a\.m|p\.m)\.$/i;
  function splitSentences(text) {
    text = clean(text);
    if (!text) return [];
    const out = [];
    // 1) split after CJK/strong terminators (with closing quotes/brackets attached)
    const re = /[^。！？!?；;…]*(?:[。！？!?；;]+|…+|$)[」』"”’）)\]]*/g;
    let m;
    const parts = [];
    while ((m = re.exec(text)) !== null) {
      if (m[0] === '') { re.lastIndex++; if (re.lastIndex > text.length) break; continue; }
      parts.push(m[0]);
    }
    // 2) split English full stops: ". " followed by capital/quote/digit, not after abbreviations
    for (const part of parts) {
      let start = 0;
      const dot = /\.["”’)]*\s+(?=["“‘(]?[A-Z0-9\u3400-\u9FFF])/g;
      let d;
      while ((d = dot.exec(part)) !== null) {
        const piece = part.slice(start, d.index + 1);
        if (ABBR.test(piece.trim()) || /\b[A-Z]\.$/.test(piece.trim())) continue;   // Mr. / J. Smith
        out.push(part.slice(start, d.index + d[0].length));
        start = d.index + d[0].length;
      }
      out.push(part.slice(start));
    }
    // 3) tidy: trim, merge tiny bits, split very long ones at commas
    const res = [];
    for (let s of out) {
      s = s.trim();
      if (!s) continue;
      const visible = s.replace(/[\s\p{P}\p{S}]/gu, '');
      if (res.length && visible.length < 2) { res[res.length - 1] += s; continue; }
      res.push(...splitLong(s));
    }
    return res;
  }
  function splitLong(s) {
    const lim = CJK.test(s) ? 90 : 260;
    if (s.length <= lim) return [s];
    const mid = Math.floor(s.length / 2);
    let best = -1, bestD = 1e9;
    const cut = /[，,、：:；;—]\s*/g; let c;
    while ((c = cut.exec(s)) !== null) {
      const pos = c.index + c[0].length;
      const dd = Math.abs(pos - mid);
      if (pos > 8 && pos < s.length - 8 && dd < bestD) { best = pos; bestD = dd; }
    }
    if (best < 0) {                       // no comma: cut at a space or hard cut
      best = s.lastIndexOf(' ', mid + 40);
      if (best < 20) best = mid;
    }
    return [...splitLong(s.slice(0, best).trim()), ...splitLong(s.slice(best).trim())];
  }

  /* ---------------- blocks -> book ---------------- */
  function buildBook(doc) {
    const sentences = [], chapters = [];
    for (const b of doc.blocks) {
      const text = fixCjkSpaces(clean(b.text));
      if (!text) continue;
      if (b.ch) chapters.push({ title: clean(b.ch).slice(0, 60), i: sentences.length });
      const ss = b.h ? [text] : splitSentences(text);
      ss.forEach((t, k) => sentences.push({ t, p: k === 0 ? 1 : 0, h: b.h ? 1 : 0 }));
    }
    if (!chapters.length || chapters[0].i > 0) chapters.unshift({ title: '開頭', i: 0 });
    const chars = sentences.reduce((n, s) => n + s.t.length, 0);
    return { title: doc.title || '未命名', kind: doc.kind, sentences, chapters, chars, group: guessGroup(sentences) };
  }
  const SIMP = /[们这说为对时会过还现发经样么见长电问门车东边让亲学习个来国从后没里开离备关头书话间认识听写读买卖钱飞马鸟鱼龙给实运动气热点两种变觉应该总结约网页图样]/g;
  const TRAD = /[們這說為對時會過還現發經樣麼見長電問門車東邊讓親學習個來國從後沒裡開離備關頭書話間認識聽寫讀買賣錢飛馬鳥魚龍給實運動氣熱點兩種變覺應該總結約網頁圖樣]/g;
  function guessGroup(sentences) {
    const sample = sentences.slice(0, 400).map(s => s.t).join('');
    const c = (sample.match(CJK_G) || []).length, l = (sample.match(LAT_G) || []).length;
    if (l > c * 3) return 'eng';
    // Cantonese-only characters or Traditional characters -> Cantonese; Simplified-heavy -> Mandarin
    if (/[嘅咗喺唔哋嚟冇佢啲咁乜嘢]/.test(sample)) return 'yue';
    const simp = (sample.match(SIMP) || []).length, trad = (sample.match(TRAD) || []).length;
    return simp > trad * 2 && simp >= 2 ? 'cmn' : 'yue';
  }

  /* ---------------- plain text ---------------- */
  function isBad(s) { const bad = (s.match(/\uFFFD/g) || []).length; return s.length > 0 && bad / s.length > 0.01; }
  async function decodeText(buf) {
    let t = new TextDecoder('utf-8').decode(buf);
    if (isBad(t)) {
      for (const enc of ['big5', 'gb18030', 'utf-16le']) {
        try { const t2 = new TextDecoder(enc).decode(buf); if (!isBad(t2)) { t = t2; break; } } catch (e) { }
      }
    }
    return t;
  }
  function textToBlocks(text) {
    text = String(text).replace(/\r\n?/g, '\n');
    // paragraphs: blank lines, or single newlines when lines look like hard-wrapped prose
    const rawParas = text.split(/\n\s*\n/);
    const blocks = [];
    for (const para of rawParas) {
      const lines = para.split('\n').map(clean).filter(Boolean);
      if (!lines.length) continue;
      const wrapped = lines.length > 2 && lines.filter(l => !TERM.test(l)).length > lines.length * 0.5;
      if (wrapped) {
        blocks.push({ text: lines.reduce(joinLines, '') });
      } else {
        for (const l of lines) {
          const md = l.match(/^#{1,6}\s+(.*)/);
          if (md) blocks.push({ text: md[1], h: 1, ch: md[1] });
          else if (/^(第[一二三四五六七八九十百千零〇\d]+[章回節卷部篇]|Chapter\s+\w+)/i.test(l) && l.length < 40) blocks.push({ text: l, h: 1, ch: l });
          else blocks.push({ text: l.replace(/^[*•·\-]\s+/, '') });
        }
      }
    }
    return blocks;
  }

  /* ---------------- HTML (EPUB pages, web pages, .html files) ---------------- */
  const BLOCK_SEL = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dt,dd,figcaption,td,th';
  function htmlToBlocks(root, chapterTitleIfNone) {
    root.querySelectorAll('script,style,noscript,nav,header,footer,aside,form,button,svg,math,rt,rp').forEach(e => e.remove());
    let els = [...root.querySelectorAll(BLOCK_SEL)].filter(e => !e.querySelector(BLOCK_SEL));
    const blocks = [];
    let gotHeading = false;
    if (!els.length) {
      const t = root.textContent || '';
      return textToBlocks(t).map((b, i) => (i === 0 && chapterTitleIfNone ? { ...b, ch: chapterTitleIfNone } : b));
    }
    for (const e of els) {
      const text = clean((e.textContent || '').replace(/\s*\n\s*/g, ' '));
      if (!text) continue;
      const isH = /^H[1-6]$/.test(e.tagName);
      if (isH && text.length < 120) {
        blocks.push({ text, h: 1, ch: /^H[1-3]$/.test(e.tagName) ? text : undefined });
        gotHeading = gotHeading || /^H[1-3]$/.test(e.tagName);
      } else blocks.push({ text });
    }
    if (!gotHeading && chapterTitleIfNone && blocks.length) blocks[0].ch = chapterTitleIfNone;
    return blocks;
  }
  function parseHtml(html, baseUrl) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (baseUrl) { const b = doc.createElement('base'); b.href = baseUrl; doc.head && doc.head.prepend(b); }
    return doc;
  }
  async function loadScript(src) {
    if (document.querySelector(`script[data-src="${src}"]`)) return;
    await new Promise((ok, bad) => {
      const s = document.createElement('script'); s.src = src; s.dataset.src = src;
      s.onload = ok; s.onerror = () => bad(new Error('load ' + src)); document.head.appendChild(s);
    });
  }
  async function webPageToDoc(html, url) {
    await loadScript('vendor/Readability.js');
    const doc = parseHtml(html, url);
    const fallbackTitle = (doc.title || url || '網頁').trim();
    let article = null;
    try { article = new Readability(doc.cloneNode(true)).parse(); } catch (e) { }
    let blocks;
    if (article && article.content) {
      blocks = htmlToBlocks(parseHtml(article.content).body);
    } else {
      blocks = htmlToBlocks(doc.body || doc.documentElement);
    }
    return { title: (article && article.title) || fallbackTitle, kind: 'web', blocks };
  }

  /* ---------------- EPUB ---------------- */
  function resolvePath(base, rel) {
    const parts = (base ? base.split('/') : []).concat(decodeURIComponent(rel.split('#')[0]).split('/'));
    const out = [];
    for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
    return out.join('/');
  }
  async function epubToDoc(buf, name) {
    const zip = await JSZip.loadAsync(buf);
    const container = await zip.file('META-INF/container.xml').async('string');
    const opfPath = new DOMParser().parseFromString(container, 'application/xml').querySelector('rootfile').getAttribute('full-path');
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
    const opf = new DOMParser().parseFromString(await zip.file(opfPath).async('string'), 'application/xml');
    const title = (opf.getElementsByTagName('dc:title')[0] || opf.getElementsByTagNameNS('*', 'title')[0] || {}).textContent;
    const manifest = {};
    for (const it of opf.getElementsByTagNameNS('*', 'item')) manifest[it.getAttribute('id')] = { href: it.getAttribute('href'), type: it.getAttribute('media-type'), props: it.getAttribute('properties') || '' };
    // chapter titles from the table of contents (EPUB3 nav or EPUB2 ncx)
    const tocTitles = {};
    try {
      const navItem = Object.values(manifest).find(m => m.props.includes('nav'));
      const ncxItem = Object.values(manifest).find(m => m.type === 'application/x-dtbncx+xml');
      if (navItem) {
        const navPath = resolvePath(opfDir, navItem.href), navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '';
        const nav = parseHtml(await zip.file(navPath).async('string'));
        nav.querySelectorAll('nav a[href]').forEach(a => { const p = resolvePath(navDir, a.getAttribute('href')); if (!tocTitles[p]) tocTitles[p] = clean(a.textContent); });
      } else if (ncxItem) {
        const ncxPath = resolvePath(opfDir, ncxItem.href), ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
        const ncx = new DOMParser().parseFromString(await zip.file(ncxPath).async('string'), 'application/xml');
        for (const np of ncx.getElementsByTagNameNS('*', 'navPoint')) {
          const label = np.getElementsByTagNameNS('*', 'text')[0], src = np.getElementsByTagNameNS('*', 'content')[0];
          if (label && src) { const p = resolvePath(ncxDir, src.getAttribute('src')); if (!tocTitles[p]) tocTitles[p] = clean(label.textContent); }
        }
      }
    } catch (e) { }
    const blocks = [];
    for (const ref of opf.getElementsByTagNameNS('*', 'itemref')) {
      if (ref.getAttribute('linear') === 'no') continue;
      const item = manifest[ref.getAttribute('idref')];
      if (!item || !/html|xml/.test(item.type || '')) continue;
      const path = resolvePath(opfDir, item.href);
      const f = zip.file(path); if (!f) continue;
      const doc = parseHtml(await f.async('string'));
      const bs = htmlToBlocks(doc.body || doc.documentElement, tocTitles[path]);
      if (tocTitles[path] && bs.length && !bs.some(b => b.ch)) bs[0].ch = tocTitles[path];
      blocks.push(...bs);
    }
    return { title: clean(title) || name, kind: 'epub', blocks };
  }

  /* ---------------- DOCX ---------------- */
  async function docxToDoc(buf, name) {
    const zip = await JSZip.loadAsync(buf);
    const xml = new DOMParser().parseFromString(await zip.file('word/document.xml').async('string'), 'application/xml');
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const blocks = [];
    for (const p of xml.getElementsByTagNameNS(W, 'p')) {
      let text = '';
      const walk = n => {
        for (const c of n.childNodes) {
          if (c.nodeType !== 1) continue;
          if (c.localName === 't') text += c.textContent;
          else if (c.localName === 'tab') text += ' ';
          else if (c.localName === 'br' || c.localName === 'cr') text += ' ';
          else if (c.localName === 'delText' || c.localName === 'instrText') continue;
          else if (c.localName === 'p') continue;        // nested paragraphs (text boxes) handled on their own
          else walk(c);
        }
      };
      walk(p);
      text = clean(text);
      if (!text) continue;
      const style = (p.getElementsByTagNameNS(W, 'pStyle')[0] || { getAttributeNS: () => '' }).getAttributeNS(W, 'val') || '';
      const isH = /^(Heading|Title|標題)\s*\d?/i.test(style) || /^heading/i.test(style);
      const lvl = +((style.match(/(\d)/) || [])[1] || 1);
      blocks.push(isH && text.length < 120 ? { text, h: 1, ch: (/title/i.test(style) || lvl <= 2) ? text : undefined } : { text });
    }
    let title = name;
    try {
      const core = zip.file('docProps/core.xml');
      if (core) { const t = new DOMParser().parseFromString(await core.async('string'), 'application/xml').getElementsByTagNameNS('*', 'title')[0]; if (t && clean(t.textContent)) title = clean(t.textContent); }
    } catch (e) { }
    return { title, kind: 'docx', blocks };
  }

  /* ---------------- PDF ---------------- */
  function pageNumberLike(s) {
    const t = s.replace(/\s+/g, ' ').trim();
    return /^[-–—\s]*\d{1,4}[-–—\s]*$/.test(t) || /^(page|p\.)\s*\d+(\s*(of|\/)\s*\d+)?$/i.test(t) ||
      /^第\s*[\d一二三四五六七八九十百]+\s*頁(\s*[，,\/／]?\s*共\s*\d+\s*頁)?$/.test(t) || /^\d+\s*[\/／]\s*\d+$/.test(t) ||
      /^[ivxlcdm]{1,6}$/i.test(t);
  }
  async function pdfPageLines(page) {
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim()).map(it => {
      const h = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
      return { s: it.str, x: it.transform[4], y: it.transform[5], h, w: it.width || 0 };
    });
    items.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const lines = [];
    for (const it of items) {
      const L = lines[lines.length - 1];
      if (L && Math.abs(L.y - it.y) < Math.max(2, 0.45 * Math.min(L.h, it.h))) { L.items.push(it); L.h = Math.max(L.h, it.h); }
      else lines.push({ y: it.y, h: it.h, items: [it] });
    }
    return lines.map(L => {
      L.items.sort((a, b) => a.x - b.x);
      let text = '', prevEnd = null;
      for (const it of L.items) {
        if (prevEnd !== null) {
          const gap = it.x - prevEnd;
          const latinJoin = /[A-Za-z0-9,.;:!?)]$/.test(text) && /^[A-Za-z0-9(]/.test(it.s);
          if (gap > L.h * 0.15 && latinJoin && !/\s$/.test(text) && !/^\s/.test(it.s)) text += ' ';
        }
        text += it.s; prevEnd = it.x + it.w;
      }
      const x0 = L.items[0].x, x1 = prevEnd;
      return { text: fixCjkSpaces(clean(text)), y: L.y, h: L.h, x0, x1 };
    }).filter(l => l.text);
  }
  async function pdfToDoc(buf, name, onProgress, ocrFn) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
    const N = pdf.numPages;
    const pages = [];
    let totalChars = 0;
    for (let p = 1; p <= N; p++) {
      const page = await pdf.getPage(p);
      const lines = await pdfPageLines(page);
      totalChars += lines.reduce((n, l) => n + l.text.length, 0);
      pages.push(lines);
      onProgress && onProgress(`讀緊 PDF 第 ${p} / ${N} 頁`);
    }
    let title = name;
    try { const meta = await pdf.getMetadata(); if (meta && meta.info && clean(meta.info.Title) && clean(meta.info.Title).length > 2) title = clean(meta.info.Title); } catch (e) { }

    // Scanned PDF (no text layer): OCR each page
    if (totalChars < 25 * N && ocrFn) {
      const blocks = [];
      for (let p = 1; p <= N; p++) {
        onProgress && onProgress(`文字辨識緊 第 ${p} / ${N} 頁（每頁大約 10 秒）`);
        const page = await pdf.getPage(p);
        const vp = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas'); canvas.width = vp.width; canvas.height = vp.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const text = await ocrFn(canvas);
        const bs = textToBlocks(ocrPostProcess(text));
        if (bs.length) bs[0].ch = `第 ${p} 頁`;
        blocks.push(...bs);
      }
      return { title, kind: 'pdf-ocr', blocks };
    }

    // Remove running headers/footers: lines near the top/bottom repeated on many pages
    const norm = s => s.replace(/\d+/g, '#').replace(/\s+/g, '').toLowerCase();
    const counts = {};
    pages.forEach(lines => {
      const edge = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(l => norm(l.text)));
      edge.forEach(k => counts[k] = (counts[k] || 0) + 1);
    });
    const minRepeat = N >= 4 ? Math.max(3, Math.ceil(N * 0.3)) : N;
    const allH = pages.flat().map(l => l.h).sort((a, b) => a - b);
    const medH = allH.length ? allH[Math.floor(allH.length / 2)] : 12;
    const blocks = [];
    let carry = null;          // paragraph continuing from previous page
    pages.forEach((lines, pi) => {
      const kept = lines.filter((l, i) => {
        const atEdge = i < 2 || i >= lines.length - 2;
        if (!atEdge) return true;
        if (pageNumberLike(l.text)) return false;
        if (N >= 2 && counts[norm(l.text)] >= minRepeat) return false;
        return true;
      });
      if (!kept.length) return;
      // typical line gap and width on this page
      const gaps = []; for (let i = 1; i < kept.length; i++) gaps.push(kept[i - 1].y - kept[i].y);
      gaps.sort((a, b) => a - b);
      const medGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 14;
      const maxW = Math.max(...kept.map(l => l.x1 - l.x0));
      const leftMin = Math.min(...kept.map(l => l.x0));
      let cur = carry; let first = true;
      const flush = () => { if (cur && clean(cur.text)) blocks.push(cur); cur = null; };
      kept.forEach((l, i) => {
        const prev = i ? kept[i - 1] : null;
        let newPara = false;
        if (prev) {
          const gap = prev.y - l.y;
          const prevShort = (prev.x1 - prev.x0) < maxW * 0.7 && TERM.test(prev.text);
          const indented = l.x0 - leftMin > l.h * 1.2;
          newPara = gap > medGap * 1.45 || prevShort || (indented && TERM.test(prev.text)) || l.h > prev.h * 1.25 || prev.h > l.h * 1.25;
        } else if (cur && TERM.test(cur.text)) newPara = true;
        if (!cur || newPara) {
          flush();
          cur = { text: l.text };
          if (first) cur.page = pi + 1;
        } else cur.text = joinLines(cur.text, l.text);
        // big text that stands alone = heading
        if (l.h >= medH * 1.3 && l.text.length < 60) cur.big = true;
        first = false;
      });
      carry = cur;
      if (cur && TERM.test(cur.text)) { flush(); carry = null; }
    });
    if (carry) blocks.push(carry);
    // headings & page markers -> chapters
    const out = blocks.map(b => {
      const o = { text: b.text };
      if (b.big && b.text.length < 60 && !TERM.test(b.text)) { o.h = 1; o.ch = b.text; }
      return o;
    });
    // If no headings found, use page numbers for navigation (every page start)
    if (!out.some(b => b.ch)) {
      blocks.forEach((b, i) => { if (b.page) out[i].ch = `第 ${b.page} 頁`; });
    }
    return { title, kind: 'pdf', blocks: out };
  }

  /* ---------------- OCR (photos, scanned PDFs) ---------------- */
  let ocrWorker = null, ocrLangs = '';
  function abs(p) { return new URL(p, location.href).href; }
  async function getOcr(langs, onProgress) {
    if (ocrWorker && ocrLangs === langs) return ocrWorker;
    if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; }
    await loadScript('vendor/tesseract.min.js');
    onProgress && onProgress('準備文字辨識（第一次要下載大約 5MB）');
    ocrWorker = await Tesseract.createWorker(langs, 1, {
      workerPath: abs('vendor/worker.min.js'),
      corePath: abs('vendor/tesseract-core/'),
      langPath: abs('vendor/tessdata'),
      workerBlobURL: false,
    });
    ocrLangs = langs;
    return ocrWorker;
  }
  function ocrLangsFor(group) { return group === 'eng' ? 'eng' : group === 'cmn' ? 'chi_sim' : 'chi_tra'; }   // '+eng' made Chinese lines worse in tests
  function ocrPostProcess(text) {
    // join wrapped lines; keep blank-line paragraph breaks
    text = String(text || '')
      .replace(/([\u3400-\u9FFF])\s*,\s*/g, '$1，').replace(/([\u3400-\u9FFF])\s*:\s*/g, '$1：')
      .replace(/([\u3400-\u9FFF])\s*;\s*/g, '$1；').replace(/([\u3400-\u9FFF])\s*\?\s*/g, '$1？').replace(/([\u3400-\u9FFF])\s*!\s*/g, '$1！')
      .replace(/\s*:\s*「/g, '：「');
    return fixCjkSpaces(text).split(/\n\s*\n/).map(p => p.split('\n').map(clean).filter(Boolean).reduce(joinLines, '')).join('\n\n');
  }
  async function imagesToDoc(files, group, onProgress) {
    const w = await getOcr(ocrLangsFor(group), onProgress);
    const blocks = [];
    let i = 0;
    for (const f of files) {
      i++;
      onProgress && onProgress(`文字辨識緊 第 ${i} / ${files.length} 張相`);
      const img = await downscale(f);
      const { data } = await w.recognize(img);
      const bs = textToBlocks(ocrPostProcess(data.text));
      if (files.length > 1 && bs.length) bs[0].ch = `第 ${i} 張`;
      blocks.push(...bs);
    }
    const d = new Date();
    return { title: `相片 ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, kind: 'photo', blocks };
  }
  // phone photos are huge; 2200px on the long side is plenty for OCR
  async function downscale(file) {
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return c;
    } catch (e) { return file; }
  }
  async function ocrCanvasFn(group, onProgress) {
    const w = await getOcr(ocrLangsFor(group), onProgress);
    return async canvas => (await w.recognize(canvas)).data.text;
  }

  /* ---------------- entry points ---------------- */
  async function fromFile(file, group, onProgress) {
    const name = file.name.replace(/\.[^.]+$/, '');
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const buf = await file.arrayBuffer();
    let doc;
    if (ext === 'pdf' || file.type === 'application/pdf') {
      doc = await pdfToDoc(buf, name, onProgress, async canvas => (await ocrCanvasFn(group, onProgress))(canvas));
    } else if (ext === 'epub') doc = await epubToDoc(buf, name);
    else if (ext === 'docx') doc = await docxToDoc(buf, name);
    else if (ext === 'doc') throw new Error('舊式 .doc 檔未支援，請喺 Word 另存為 .docx 或 PDF');
    else if (ext === 'html' || ext === 'htm') doc = await webPageToDoc(await decodeText(buf), '');
    else doc = { title: name, kind: 'txt', blocks: textToBlocks(await decodeText(buf)) };
    if (!doc.title || doc.title === '') doc.title = name;
    return buildBook(doc);
  }
  function fromText(text, title) {
    const blocks = textToBlocks(text);
    const t = title || clean(text).slice(0, 18) || '貼上文字';
    return buildBook({ title: t, kind: 'paste', blocks });
  }
  async function fromWebPage(html, url) { return buildBook(await webPageToDoc(html, url)); }
  async function fromImages(files, group, onProgress) { return buildBook(await imagesToDoc(files, group, onProgress)); }

  window.Extract = { fromFile, fromText, fromWebPage, fromImages, splitSentences, buildBook, textToBlocks, pageNumberLike, guessGroup };
})();
