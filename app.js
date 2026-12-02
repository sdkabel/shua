// Shuā 刷 — scroll your saved Chinese clips; quizzes are mixed into the feed.
// Everything runs on-device: clips in IndexedDB, progress in localStorage,
// speech recognition in a Web Worker (asr-worker.js).

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const CJK = /[㐀-鿿]/;
const now = () => Date.now();
const MIN = 60e3, DAY = 864e5;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}

// ------------------------------------------------------------------ storage
const LS = {
  get(k, d) { try { const v = localStorage.getItem('shua.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('shua.' + k, JSON.stringify(v)); } catch (e) { console.warn(e); } },
};
const settings = Object.assign({ pinyin: true, subs: true, quizCount: 3, speed: 1, model: 'auto' }, LS.get('settings', {}));
const saveSettings = () => LS.set('settings', settings);
const stats = Object.assign({ streak: 0, best: 0, answered: 0, correct: 0 }, LS.get('stats', {}));
const saveStats = () => LS.set('stats', stats);
const words = LS.get('words', {});           // w -> {box, due, seen, right, wrong, last, star, clip, li}
let wordsTimer;
const saveWords = () => { clearTimeout(wordsTimer); wordsTimer = setTimeout(() => LS.set('words', words), 300); };
const shownCount = LS.get('shown', {});      // clipId -> times shown in feed

const db = {
  _p: null,
  open() {
    return (this._p ||= new Promise((res, rej) => {
      const r = indexedDB.open('shua', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  },
  async tx(mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction('clips', mode);
      const out = fn(t.objectStore('clips'));
      t.oncomplete = () => res(out?.result ?? out);
      t.onerror = () => rej(t.error);
    });
  },
  all() { return this.tx('readonly', (s) => s.getAll()); },
  put(c) { return this.tx('readwrite', (s) => s.put(c)); },
  del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
};

// ------------------------------------------------------------------ dictionary
let DICT = {}, T2S = {};
const MAXLEN = 6;
const STOP = new Set('的 了 吗 呢 吧 啊 着 得 地 嗯 哦 呀 啦 嘛 哈 哈哈 哎 诶 唉 喔 么 之 其 而 与 及 被 把 给 对 和 跟 呃 噢 哇 嘿 么 啥'.split(' '));
const entry = (w) => DICT[w];                 // [pinyin, english, level, emoji?]
const pyJoin = (py) => py.replace(/ /g, '');
const gloss = (w) => (entry(w)?.[1] || '').split('; ')[0];

function toSimplified(s) { let o = ''; for (const ch of s) o += T2S[ch] || ch; return o; }

function mm(s, forward) {
  const out = [];
  if (forward) {
    let i = 0;
    while (i < s.length) {
      let L = Math.min(MAXLEN, s.length - i);
      while (L > 1 && !DICT[s.substr(i, L)]) L--;
      out.push(s.substr(i, L)); i += L;
    }
  } else {
    let j = s.length;
    while (j > 0) {
      let L = Math.min(MAXLEN, j);
      while (L > 1 && !DICT[s.substr(j - L, L)]) L--;
      out.unshift(s.substr(j - L, L)); j -= L;
    }
  }
  return out;
}
// Bidirectional maximum matching: fewer words wins, then fewer single chars.
function segmentCJK(s) {
  const f = mm(s, true), b = mm(s, false);
  if (f.length !== b.length) return f.length < b.length ? f : b;
  const singles = (a) => a.filter((x) => x.length === 1).length;
  return singles(f) < singles(b) ? f : b;
}
function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(/([㐀-鿿]+)|([A-Za-z0-9.%]+)|(\s+)|(.)/gu)) {
    if (m[1]) out.push(...segmentCJK(m[1]));
    else if (m[2]) out.push(m[2]);
    else if (m[4]) out.push(m[4]);
  }
  return out;
}

// Turn Whisper segments into subtitle lines of readable length, with
// timing spread across sub-sentences by character count.
function buildLines(segments) {
  const lines = [];
  for (const seg of segments) {
    let text = toSimplified(seg.text).replace(/\s+/g, ' ').trim();
    // Split after sentence enders; then long pieces at commas/spaces.
    let parts = text.split(/(?<=[。！？!?…])/).map((x) => x.trim()).filter(Boolean);
    parts = parts.flatMap((p) => {
      const cjk = (p.match(/[㐀-鿿]/g) || []).length;
      if (cjk <= 16) return [p];
      const sub = p.split(/(?<=[，,、；;：:])|\s+/).map((x) => x.trim()).filter(Boolean);
      const merged = [];
      for (const x of sub) {
        const last = merged[merged.length - 1];
        const len = (t) => (t.match(/[㐀-鿿]/g) || []).length;
        if (last && len(last) + len(x) <= 14) merged[merged.length - 1] = last + x;
        else merged.push(x);
      }
      return merged;
    });
    const weights = parts.map((p) => Math.max(1, (p.match(/[㐀-鿿]/g) || []).length));
    const total = weights.reduce((a, b) => a + b, 0);
    let t = seg.s;
    parts.forEach((p, i) => {
      const dur = ((seg.e - seg.s) * weights[i]) / total;
      if (CJK.test(p)) lines.push({ s: +t.toFixed(2), e: +(t + dur).toFixed(2), text: p, w: tokenize(p) });
      t += dur;
    });
  }
  return lines;
}

// ------------------------------------------------------------------ clips + processing
let clips = [];                 // all clip records (with blob refs)
const clipById = (id) => clips.find((c) => c.id === id);
const urlCache = new Map();
function clipURL(c) {
  if (!urlCache.has(c.id)) urlCache.set(c.id, URL.createObjectURL(c.blob));
  return urlCache.get(c.id);
}

async function addFiles(files) {
  files = [...files].filter((f) => /^(video|audio)\//.test(f.type) || /\.(mp4|mov|m4v|webm|mp3|m4a|wav|aac|ogg)$/i.test(f.name));
  if (!files.length) { toast('Those files are not videos or audio.'); return; }
  try { await navigator.storage?.persist?.(); } catch {}
  for (const f of files) {
    const c = {
      id: 'c' + now().toString(36) + Math.random().toString(36).slice(2, 6),
      file: f.name, added: now(), size: f.size, blob: f,
      status: 'queued', lines: [], duration: 0, title: '',
    };
    await db.put(c);
    clips.push(c);
  }
  toast(`Added ${files.length} clip${files.length > 1 ? 's' : ''}. Transcribing on your device…`);
  renderClipList();
  processQueue();
}

let worker = null, busy = false, wakeLock = null;
const jobs = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker('asr-worker.js', { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data, job = jobs.get(m.id);
    if (!job) return;
    if (m.type === 'download') setPill(`Downloading speech model (one time) ${m.progress}% of ${m.mb} MB`);
    else if (m.type === 'status') setPill(m.text);
    else if (m.type === 'progress') { job.clip.progress = m.total ? m.done / m.total : 0; setPillForQueue(); renderClipList(); }
    else if (m.type === 'result') { jobs.delete(m.id); job.resolve(m.segments); }
    else if (m.type === 'error') { jobs.delete(m.id); job.reject(new Error(m.message)); }
  };
  worker.onerror = (e) => { for (const [id, j] of jobs) { j.reject(new Error(e.message || 'Speech worker crashed')); jobs.delete(id); } worker = null; };
  return worker;
}

function chooseModel() {
  const mobile = /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
  const model = settings.model === 'auto' ? (mobile ? 'base' : 'small') : settings.model;
  return { model, gpu: 'gpu' in navigator && !LS.get('gpuBroken', false) };
}

async function decodeTo16k(blob) {
  const buf = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const decoded = await new Promise((res, rej) => {
    const p = ctx.decodeAudioData(buf, res, rej);
    if (p?.then) p.then(res, rej);
  });
  ctx.close?.();
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = decoded; src.connect(off.destination); src.start();
  const rendered = await off.startRendering();
  return { audio: rendered.getChannelData(0), duration: decoded.duration };
}

function setPill(text) { const p = $('#processing-pill'); p.textContent = text; p.hidden = !text; }
function setPillForQueue() {
  const pending = clips.filter((c) => c.status === 'queued' || c.status === 'processing');
  if (!pending.length) { setPill(''); return; }
  const cur = pending.find((c) => c.status === 'processing');
  const pct = cur ? Math.round((cur.progress || 0) * 100) : 0;
  setPill(`🎧 Transcribing ${pending.length} clip${pending.length > 1 ? 's' : ''}… ${cur ? pct + '%' : ''}`);
}

async function processQueue() {
  if (busy) return;
  busy = true;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    for (;;) {
      const c = clips.find((x) => x.status === 'queued' || x.status === 'processing');
      if (!c) break;
      c.status = 'processing'; c.progress = 0;
      setPillForQueue(); renderClipList();
      try {
        const { audio, duration } = await decodeTo16k(c.blob);
        c.duration = duration;
        const { model, gpu } = chooseModel();
        const run = (useGPU) => new Promise((resolve, reject) => {
          jobs.set(c.id, { clip: c, resolve, reject });
          const pcm = new Float32Array(audio); // copy: AudioBuffer memory can't always be transferred
          getWorker().postMessage({ type: 'transcribe', id: c.id, audio: pcm, model, gpu: useGPU }, [pcm.buffer]);
        });
        let segments;
        try { segments = await run(gpu); }
        catch (e) {
          if (!gpu || !/GPU_FAILED|webgpu|backend/i.test(String(e))) throw e;
          console.warn('GPU transcription failed; retrying on CPU', e);
          LS.set('gpuBroken', true);
          worker?.terminate(); worker = null;
          segments = await run(false);
        }
        c.lines = buildLines(segments);
        const chars = c.lines.reduce((n, l) => n + (l.text.match(/[㐀-鿿]/g) || []).length, 0);
        if (chars < 8) { c.status = 'failed'; c.error = 'No Chinese speech found'; }
        else {
          c.status = 'ready';
          c.title = c.lines[0].text.replace(/[，,。.！!？?、；;：:\s]+$/u, '').slice(0, 18);
          const fresh = new Set(c.lines.flatMap((l) => l.w).filter((w) => isQuizzable(w) && !words[w]));
          toast(`✓ Clip ready: ${c.lines.length} lines, ${fresh.size} new words`);
        }
      } catch (e) {
        console.error(e);
        c.status = 'failed';
        c.error = /decode|EncodingError|Unable to decode/i.test(String(e)) ? 'Could not read the audio in this file' : String(e.message || e).slice(0, 120);
      }
      delete c.progress;
      await db.put(c);
      renderClipList();
      if (c.status === 'ready' && feedState.empty) startFeed();
    }
  } finally {
    busy = false; setPill('');
    try { await wakeLock?.release(); } catch {}
  }
}

// ------------------------------------------------------------------ spaced review
const INTERVALS = [0, 10 * MIN, DAY, 3 * DAY, 8 * DAY, 21 * DAY];
const isKnown = (w) => (words[w]?.box || 0) >= 3;
function isQuizzable(w) {
  const e = entry(w);
  if (!e || !e[1] || STOP.has(w) || !CJK.test(w)) return false;
  return e[2] <= 6 || !!e[3] || (w.length >= 2 && w.length <= 4);
}
function record(w, correct, clipId, li) {
  const r = (words[w] ||= { box: 0, due: 0, seen: 0, right: 0, wrong: 0 });
  r.seen++; r.last = now(); r.clip = clipId; r.li = li;
  if (correct) { r.right++; r.box = Math.min(5, r.box + 1); r.due = now() + INTERVALS[r.box]; r.star = false; }
  else { r.wrong++; r.box = 0; r.due = now() + 2 * MIN; }
  stats.answered++;
  if (correct) { stats.correct++; stats.streak++; stats.best = Math.max(stats.best, stats.streak); }
  else stats.streak = 0;
  saveWords(); saveStats(); renderStats();
}
function renderStats() {
  $('#stat-streak').textContent = `🔥 ${stats.streak}`;
  $('#stat-known').textContent = `📗 ${Object.keys(words).filter(isKnown).length}`;
}

// ------------------------------------------------------------------ quiz engine
let POOLS = null;   // distractor pools by word length
function buildPools() {
  const byLen = { 1: [], 2: [], 3: [], 4: [] }, emoji = [];
  for (const [w, e] of Object.entries(DICT)) {
    if (!CJK.test(w) || STOP.has(w) || !e[1] || e[2] > 4) continue;
    byLen[Math.min(4, w.length)].push(w);
    if (e[3]) emoji.push(w);
  }
  for (const [w, e] of Object.entries(DICT)) if (e[3] && e[2] > 4 && !emoji.includes(w)) emoji.push(w);
  POOLS = { byLen, emoji };
}

const FACE = /[\u{1F600}-\u{1F64F}\u{1F910}-\u{1F92F}\u{1F970}-\u{1F97F}]/u;
function distractors(w, n, { exclude = [], needEmoji = false } = {}) {
  const e = entry(w);
  // Picture options: never two face emoji (😋 vs 😊 is a guessing game).
  let faces = needEmoji && FACE.test(e[3]) ? 1 : 0;
  const bad = new Set([w, ...exclude]);
  const usedGloss = new Set([gloss(w)]), usedPy = new Set([pyJoin(e[0])]), usedEmoji = new Set([e[3]]);
  const pool = needEmoji ? POOLS.emoji : (POOLS.byLen[Math.min(4, w.length)] || POOLS.byLen[2]);
  const out = [];
  for (let tries = 0; out.length < n && tries < 400; tries++) {
    const d = pick(pool), de = entry(d);
    if (!de || bad.has(d) || usedGloss.has(gloss(d)) || usedPy.has(pyJoin(de[0]))) continue;
    if (needEmoji && (!de[3] || usedEmoji.has(de[3]))) continue;
    if (needEmoji && FACE.test(de[3])) { if (faces >= 1) continue; faces++; }
    if (w.includes(d) || d.includes(w)) continue;
    bad.add(d); usedGloss.add(gloss(d)); usedPy.add(pyJoin(de[0])); usedEmoji.add(de[3]);
    out.push(d);
  }
  return out;
}

const TONES = { a: 'āáǎàa', e: 'ēéěèe', i: 'īíǐìi', o: 'ōóǒòo', u: 'ūúǔùu', ü: 'ǖǘǚǜü' };
const MARKED = {};
for (const [base, row] of Object.entries(TONES)) [...row].forEach((ch, i) => (MARKED[ch] = [base, i + 1]));
function sylTone(s) { for (const ch of s) if (MARKED[ch] && MARKED[ch][1] < 5) return MARKED[ch][1]; return 5; }
function setTone(s, t) {
  const plain = [...s].map((ch) => (MARKED[ch] ? MARKED[ch][0] : ch)).join('');
  if (t === 5) return plain;
  const low = plain.toLowerCase();
  let idx = low.indexOf('a');
  if (idx < 0) idx = low.indexOf('e');
  if (idx < 0) idx = low.indexOf('ou');
  if (idx < 0) { for (let i = low.length - 1; i >= 0; i--) if ('iouü'.includes(low[i])) { idx = i; break; } }
  if (idx < 0) return plain;
  return plain.slice(0, idx) + TONES[low[idx]][t - 1] + plain.slice(idx + 1);
}
// Same syllables, different tones: trains the ear for tones.
function toneVariants(py, n) {
  const syl = py.split(' ');
  const out = new Set([pyJoin(py)]);
  for (let tries = 0; out.size < n + 1 && tries < 60; tries++) {
    const v = syl.map((s) => {
      if (Math.random() < 0.55) return s;
      const cur = sylTone(s);
      const options = [1, 2, 3, 4].filter((t) => t !== cur);
      return setTone(s, pick(options));
    });
    out.add(v.join(''));
  }
  out.delete(pyJoin(py));
  return [...out].slice(0, n);
}

const KINDS = {
  pic: '🖼 Picture', picrev: '🖼 Picture', en: '🇬🇧 Meaning', py: '🔤 Pinyin & tones',
  listen: '👂 Listen', cloze: '🧩 Fill the gap', en2zh: '🔁 Reverse',
};
let lastKind = null;

function chooseKind(w, line) {
  const e = entry(w), r = words[w];
  const box = r?.box || 0;
  const contentToks = line.w.filter((t) => CJK.test(t)).length;
  const weights = {
    en: box === 0 ? 3 : 1,
    listen: box === 0 ? 2 : 3,
    cloze: contentToks >= 3 ? (box === 0 ? 1 : 3) : 0,
    en2zh: box === 0 ? 1 : 2,
    py: e[0].split(' ').some((s) => sylTone(s) !== 5) ? 2 : 0,
    pic: e[3] ? 4 : 0,
    picrev: e[3] ? 2 : 0,
  };
  if (lastKind) weights[lastKind] = Math.min(weights[lastKind], 0.3);
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let x = Math.random() * total;
  for (const [k, v] of Object.entries(weights)) { if ((x -= v) < 0) return (lastKind = k); }
  return (lastKind = 'en');
}

function makeQuiz(clip, w, li) {
  const line = clip.lines[li];
  const e = entry(w);
  const kind = chooseKind(w, line);
  const q = { kind, w, clipId: clip.id, li, tokIdx: line.w.indexOf(w) };
  const inLine = line.w.filter((t) => t !== w);
  if (kind === 'pic') {
    q.options = shuffle([w, ...distractors(w, 3, { needEmoji: true })]);
  } else if (kind === 'picrev') {
    q.options = shuffle([w, ...distractors(w, 3, { needEmoji: true })]);
  } else if (kind === 'py') {
    const tv = toneVariants(e[0], 2);
    const other = distractors(w, 3 - tv.length).map((d) => pyJoin(entry(d)[0]));
    q.options = shuffle([pyJoin(e[0]), ...tv, ...other]).slice(0, 4);
    q.answer = pyJoin(e[0]);
  } else {
    q.options = shuffle([w, ...distractors(w, 3, { exclude: inLine })]);
  }
  if (q.options.length < 3) { q.kind = 'en'; q.options = shuffle([w, ...distractors(w, 3, { exclude: inLine })]); }
  q.answer ||= w;
  return q;
}

// Pick the words in a clip most worth quizzing right now.
function pickWords(clip, n) {
  const seen = new Map();
  clip.lines.forEach((l, li) => l.w.forEach((w) => {
    if (!isQuizzable(w)) return;
    if (!seen.has(w)) seen.set(w, []);
    seen.get(w).push(li);
  }));
  const t = now();
  const scored = [];
  for (const [w, lis] of seen) {
    const e = entry(w), r = words[w];
    let s = { 1: 60, 2: 56, 3: 46, 4: 32, 5: 20, 6: 14, 7: 10 }[e[2]] ?? (e[3] ? 20 : 4);
    if (r) {
      if (r.due <= t) s += 80;
      else if (r.box >= 3) s -= 120;
      else s -= 30;
      if (r.star) s += 70;
      if (r.wrong > r.right) s += 15;
    }
    if (lis.length > 1) s += 6;
    s += Math.random() * 18;
    scored.push({ w, s, li: pick(lis) });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.filter((x) => x.s > 0).slice(0, n);
}

function dueReview(excludeClip) {
  const t = now();
  const due = Object.entries(words)
    .filter(([w, r]) => r.due <= t && r.clip && r.clip !== excludeClip && clipById(r.clip)?.status === 'ready')
    .sort((a, b) => a[1].box - b[1].box || a[1].due - b[1].due);
  for (const [w, r] of due) {
    const c = clipById(r.clip);
    let li = c.lines[r.li]?.w.includes(w) ? r.li : c.lines.findIndex((l) => l.w.includes(w));
    if (li >= 0) return { clip: c, w, li };
  }
  return null;
}

// ------------------------------------------------------------------ audio for quiz lines
const linePlayer = { audio: null, clipId: null, stopAt: 0, btn: null, raf: 0 };
async function playLine(clip, li, btn, rate = 1) {
  const lp = linePlayer;
  const line = clip.lines[li];
  if (!lp.audio) { lp.audio = new Audio(); lp.audio.preload = 'auto'; lp.audio.setAttribute('playsinline', ''); }
  const a = lp.audio;
  pauseAllVideos();
  if (lp.btn) lp.btn.classList.remove('playing');
  if (lp.clipId !== clip.id) {
    a.src = clipURL(clip); lp.clipId = clip.id;
    await new Promise((res) => { a.onloadedmetadata = res; a.onerror = res; a.load(); });
  }
  cancelAnimationFrame(lp.raf);
  a.playbackRate = rate;
  a.currentTime = Math.max(0, line.s - 0.15);
  lp.stopAt = line.e + 0.25; lp.btn = btn;
  btn?.classList.add('playing');
  try { await a.play(); } catch (e) { btn?.classList.remove('playing'); toast('Tap ▶ to play'); return; }
  const tick = () => {
    if (a.currentTime >= lp.stopAt || a.paused || a.ended) { a.pause(); btn?.classList.remove('playing'); return; }
    lp.raf = requestAnimationFrame(tick);
  };
  lp.raf = requestAnimationFrame(tick);
}
function stopLine() { linePlayer.audio?.pause(); linePlayer.btn?.classList.remove('playing'); }

// ------------------------------------------------------------------ feed
const feed = $('#feed');
const feedState = { empty: true, queue: [], cards: [], active: -1, soundOn: false };
let io;

function nextClip() {
  if (!feedState.queue.length) {
    const ready = clips.filter((c) => c.status === 'ready');
    if (!ready.length) return null;
    feedState.queue = ready
      .map((c) => ({ c, k: (shownCount[c.id] || 0) * 10 - c.added / 1e12 + Math.random() * 3 }))
      .sort((a, b) => a.k - b.k).map((x) => x.c);
    // Avoid showing the same clip twice in a row across queue refills.
    const last = feedState.cards.filter((x) => x.type === 'video').at(-1);
    if (feedState.queue.length > 1 && feedState.queue[0].id === last?.clip.id) feedState.queue.push(feedState.queue.shift());
  }
  return feedState.queue.shift();
}

function appendBlock() {
  const clip = nextClip();
  if (!clip) return false;
  shownCount[clip.id] = (shownCount[clip.id] || 0) + 1; LS.set('shown', shownCount);
  const picks = pickWords(clip, settings.quizCount);
  addCard({ type: 'video', clip, targets: new Set(picks.map((p) => p.w)) });
  for (const p of picks) addCard({ type: 'quiz', q: makeQuiz(clip, p.w, p.li) });
  const rev = dueReview(clip.id);
  if (rev && !picks.some((p) => p.w === rev.w)) addCard({ type: 'quiz', q: makeQuiz(rev.clip, rev.w, rev.li), review: true });
  if (!picks.length && !rev) addCard({ type: 'info', html: `<div class="big-zh">👏</div><h2>You know every word in that clip</h2><p>Add more clips with ＋ to keep learning new words.</p>` });
  return true;
}

function addCard(card) {
  card.index = feedState.cards.length;
  card.el = card.type === 'video' ? renderVideoCard(card) : card.type === 'quiz' ? renderQuizCard(card) : renderInfoCard(card.html);
  card.el.dataset.index = card.index;
  feedState.cards.push(card);
  feed.append(card.el);
  io.observe(card.el);
}

function renderInfoCard(html, extra) {
  const c = el('section', { class: 'card info-card' }, el('div', { class: 'inner', html }));
  if (extra) $('.inner', c).append(extra);
  return c;
}

function startFeed() {
  io.disconnect();
  stopLine();
  feed.innerHTML = '';
  feedState.cards = []; feedState.queue = []; feedState.active = -1;
  const ready = clips.filter((c) => c.status === 'ready');
  if (!ready.length) {
    feedState.empty = true;
    const pending = clips.some((c) => c.status === 'queued' || c.status === 'processing');
    const addBtn = el('button', { class: 'btn btn-primary wide', onclick: () => $('#file-input').click() }, '＋ Add clips');
    const howBtn = el('button', { class: 'btn wide', onclick: () => openMenu('help') }, 'How do I save clips?');
    feed.append(renderInfoCard(pending
      ? `<div class="big-zh">🎧</div><h2>Transcribing your first clip…</h2><p>The first time, Shuā downloads its speech model (one time only). Keep this page open. Your feed starts as soon as the clip is ready.</p>`
      : `<div class="big-zh">刷</div><h2>Scroll Chinese. Learn words.</h2>
         <p>Save short videos from Douyin, Bilibili, Xiaohongshu or anywhere else, then add them here. Shuā transcribes them on your device and mixes quick quizzes into your feed, built from words you actually heard.</p>`,
      el('div', { style: 'display:flex;flex-direction:column;gap:10px;margin-top:8px' }, addBtn, howBtn)));
    return;
  }
  feedState.empty = false;
  for (let i = 0; i < 2; i++) appendBlock();
}

function setupObserver() {
  io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting && en.intersectionRatio >= 0.6) activate(+en.target.dataset.index);
    }
  }, { root: feed, threshold: [0.6] });
}

function activate(i) {
  if (i === feedState.active || isNaN(i)) return;
  feedState.active = i;
  stopLine();
  feedState.cards.forEach((c, j) => {
    if (c.type !== 'video') return;
    const v = $('video', c.el);
    if (j === i) {
      ensureSrc(c);
      v.playbackRate = settings.speed;
      v.muted = !feedState.soundOn;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); updateSoundBtn(c); });
      updateSoundBtn(c);
    } else {
      v.pause();
      if (Math.abs(j - i) <= 3) ensureSrc(c); else unloadSrc(c);
    }
  });
  const card = feedState.cards[i];
  if (card?.type === 'quiz' && !card.answered && (card.q.kind === 'listen' || card.q.kind === 'cloze')) {
    setTimeout(() => { if (feedState.active === i) $('.q-play', card.el)?.click(); }, 350);
  }
  if (feedState.cards.length - i <= 4) appendBlock();
}

function pauseAllVideos() { $$('video', feed).forEach((v) => v.pause()); }
function ensureSrc(c) { const v = $('video', c.el); if (!v.getAttribute('src')) { v.src = clipURL(c.clip); v.load(); } }
function unloadSrc(c) { const v = $('video', c.el); if (v.getAttribute('src')) { v.removeAttribute('src'); v.load(); } }

// ---- video card
function renderVideoCard(card) {
  const { clip } = card;
  const v = el('video', { playsinline: true, 'webkit-playsinline': true, loop: true, muted: true, preload: 'metadata' });
  v.muted = true;
  const subs = el('div', { class: 'subs' + (settings.pinyin ? '' : ' hide-py') });
  const paused = el('div', { class: 'vc-paused', hidden: true }, '▶');
  const bar = el('div');
  const soundBtn = el('button', { class: 'vc-sound', 'aria-label': 'Sound' }, '🔇');
  const speedBtn = el('button', { 'aria-label': 'Speed' }, `${settings.speed}×`);
  const pyBtn = el('button', { 'aria-label': 'Toggle pinyin', style: 'font-family:var(--zh)' }, '拼');
  const replayBtn = el('button', { 'aria-label': 'Replay line' }, '⟲');
  const node = el('section', { class: 'card video-card' },
    v, el('div', { class: 'vc-tap' }), paused, subs,
    el('div', { class: 'vc-side' }, soundBtn, replayBtn, speedBtn, pyBtn),
    el('div', { class: 'vc-info' }, `🎬 ${clip.title || clip.file} · ${clip.lines.length} lines · ${card.targets.size} quiz words in gold`),
    el('div', { class: 'vc-progress' }, bar));

  let curLine = -2;
  const renderSubs = () => {
    if (!settings.subs) { subs.innerHTML = ''; curLine = -2; return; }
    const t = v.currentTime;
    let li = clip.lines.findIndex((l) => t >= l.s - 0.1 && t < l.e + 0.1);
    if (li === curLine) return;
    curLine = li; subs.innerHTML = '';
    if (li < 0) return;
    const toks = [...clip.lines[li].w];
    while (toks.length && !CJK.test(toks.at(-1)) && !/[A-Za-z0-9?？!！]/.test(toks.at(-1))) toks.pop();
    for (const w of toks) {
      const e = entry(w);
      if (!CJK.test(w)) { subs.append(el('span', { class: 'tok punct' }, w)); continue; }
      const cls = 'tok' + (card.targets.has(w) ? ' target' : isKnown(w) ? ' known' : '');
      subs.append(el('button', { class: cls, onclick: (ev) => { ev.stopPropagation(); openWord(w, clip, li, v); } },
        el('span', { class: 'py' }, e ? pyJoin(e[0]) : ' '), w));
    }
  };
  card.renderSubs = () => { curLine = -2; subs.classList.toggle('hide-py', !settings.pinyin); renderSubs(); };
  v.addEventListener('timeupdate', () => {
    renderSubs();
    if (v.duration) bar.style.width = `${(v.currentTime / v.duration) * 100}%`;
  });
  v.addEventListener('play', () => (paused.hidden = true));
  v.addEventListener('pause', () => (paused.hidden = false));
  $('.vc-tap', node).addEventListener('click', () => {
    if (!feedState.soundOn) { feedState.soundOn = true; v.muted = false; updateSoundBtn(card); if (!v.paused) return; }
    v.paused ? v.play() : v.pause();
  });
  soundBtn.onclick = () => { feedState.soundOn = !feedState.soundOn; v.muted = !feedState.soundOn; if (v.paused) v.play(); updateSoundBtn(card); };
  speedBtn.onclick = () => {
    const opts = [1, 0.9, 0.75];
    settings.speed = opts[(opts.indexOf(+settings.speed) + 1) % opts.length]; saveSettings();
    v.playbackRate = settings.speed; speedBtn.textContent = `${settings.speed}×`; $('#set-speed').value = settings.speed;
  };
  pyBtn.onclick = () => { settings.pinyin = !settings.pinyin; saveSettings(); $('#set-pinyin').checked = settings.pinyin; refreshSubs(); };
  replayBtn.onclick = () => {
    const t = v.currentTime;
    let li = clip.lines.findIndex((l) => t < l.e);
    if (li < 0) li = clip.lines.length - 1;
    if (li > 0 && t - clip.lines[li].s < 0.6) li--;
    v.currentTime = Math.max(0, clip.lines[li].s - 0.1); v.play();
  };
  return node;
}
function updateSoundBtn(card) {
  const v = $('video', card.el);
  $('.vc-sound', card.el).textContent = v.muted ? '🔇' : '🔊';
}
function refreshSubs() { feedState.cards.forEach((c) => c.renderSubs?.()); }

// ---- quiz card
function optionContent(q, o) {
  const e = entry(o);
  switch (q.kind) {
    case 'pic': return [el('span', { class: 'o-emoji' }, e[3])];
    case 'en': return [el('span', {}, gloss(o))];
    case 'py': return [el('span', { class: 'o-tone' }, o)];
    default: return [el('span', { class: 'o-zh' }, o), el('span', { class: 'o-py' }, (q.kind === 'listen' || q.kind === 'cloze') && !(words[o]?.box >= 2) ? pyJoin(e[0]) : (q.kind === 'en2zh' || q.kind === 'picrev') ? pyJoin(e[0]) : '')];
  }
}

function lineHTML(line, w, blank) {
  let done = false;
  return line.w.map((t) => {
    if (t === w && !done) { done = true; return blank ? '<span class="blank">&nbsp;</span>' : `<span class="hl">${esc(t)}</span>`; }
    return esc(t);
  }).join('');
}

function renderQuizCard(card) {
  const { q } = card;
  const clip = clipById(q.clipId), line = clip.lines[q.li], e = entry(q.w);
  const inner = el('div', { class: 'quiz-inner' });
  inner.append(el('div', { class: 'q-kind' }, (card.review ? '🔁 Review · ' : '') + KINDS[q.kind]));
  const playBtn = el('button', { class: 'q-play', onclick: (ev) => playLine(clip, q.li, ev.currentTarget) }, '▶ Play the clip');
  const slowBtn = el('button', { class: 'q-play', onclick: (ev) => playLine(clip, q.li, ev.currentTarget, 0.7) }, '🐢 Slow');
  const playRow = el('div', { style: 'display:flex;gap:10px;justify-content:center' }, playBtn, slowBtn);
  const hearBtn = el('button', { class: 'q-play', onclick: (ev) => playLine(clip, q.li, ev.currentTarget) }, '🔊 Hear it in the clip');

  switch (q.kind) {
    case 'pic':
      inner.append(el('div', { class: 'q-prompt' }, 'Which picture matches this word?'), el('div', { class: 'q-big' }, q.w), hearBtn); break;
    case 'picrev':
      inner.append(el('div', { class: 'q-prompt' }, 'Which word matches this picture? It came up in your clip.'), el('div', { class: 'q-emoji' }, e[3])); break;
    case 'en':
      inner.append(el('div', { class: 'q-prompt' }, 'What does this word mean?'), el('div', { class: 'q-big' }, q.w), hearBtn); break;
    case 'py':
      inner.append(el('div', { class: 'q-prompt' }, 'How is this word pronounced? Watch the tones.'), el('div', { class: 'q-big' }, q.w), hearBtn); break;
    case 'listen':
      inner.append(el('div', { class: 'q-prompt' }, 'Listen to the line. Which word did you hear?'), playRow); break;
    case 'cloze':
      inner.append(el('div', { class: 'q-prompt' }, 'Listen and fill in the missing word.'), el('div', { class: 'q-line', html: lineHTML(line, q.w, true) }), playRow); break;
    case 'en2zh':
      inner.append(el('div', { class: 'q-prompt' }, 'Which word means…'), el('div', { class: 'q-en' }, gloss(q.w)), el('div', { class: 'q-prompt', style: 'text-align:center;font-size:14px' }, 'Hint: it came up in your clip.')); break;
  }
  const opts = el('div', { class: 'q-options' });
  const reveal = el('div', { hidden: true, style: 'display:flex;flex-direction:column;gap:12px' });
  for (const o of q.options) {
    const b = el('button', { class: 'q-opt' }, ...optionContent(q, o));
    b.onclick = () => answer(card, o, b, opts, reveal, clip, line);
    opts.append(b);
  }
  inner.append(opts, reveal);
  return el('section', { class: 'card quiz-card' }, inner);
}

function answer(card, choice, btn, opts, reveal, clip, line) {
  if (card.answered) return;
  card.answered = true;
  const { q } = card, e = entry(q.w);
  const ok = choice === q.answer;
  $$('.q-opt', opts).forEach((b, i) => {
    b.disabled = true;
    if (q.options[i] === q.answer) b.classList.add('correct');
  });
  if (!ok) btn.classList.add('wrong');
  navigator.vibrate?.(ok ? 15 : [30, 40, 30]);
  record(q.w, ok, q.clipId, q.li);
  const r = words[q.w];
  const level = e[2] <= 7 ? `HSK ${e[2]}` : 'Beyond HSK';
  const next = ok ? (r.box >= 3 ? 'Known ✓' : `Next review in ${r.box === 1 ? '10 min' : r.box === 2 ? '1 day' : '3+ days'}`) : 'Coming back soon';
  reveal.append(
    el('div', { class: 'q-reveal' },
      el('div', { class: `verdict ${ok ? 'good' : 'bad'}` }, ok ? pick(['✓ Nice', '✓ Correct', '✓ 对！', '✓ 很好！']) : `✗ It was ${q.kind === 'py' ? q.answer : q.w}`),
      el('div', { class: 'r-head' }, el('span', { class: 'r-zh' }, q.w), el('span', { class: 'r-py' }, pyJoin(e[0])), e[3] ? el('span', { style: 'font-size:26px' }, e[3]) : null),
      el('div', { class: 'r-en' }, e[1]),
      el('div', { class: 'hint', style: 'margin:0' }, `${level} · ${next}`),
      el('div', { class: 'r-line', html: lineHTML(line, q.w, false) }),
      el('button', { class: 'q-play', style: 'align-self:flex-start;margin-top:6px;padding:8px 16px;font-size:15px', onclick: (ev) => playLine(clip, q.li, ev.currentTarget) }, '▶ Replay line')),
    el('div', { class: 'swipe-hint' }, '↑ Swipe for more'));
  reveal.hidden = false;
  if (!ok || q.kind === 'pic' || q.kind === 'en' || q.kind === 'py' || q.kind === 'picrev' || q.kind === 'en2zh') {
    setTimeout(() => playLine(clip, q.li, $('.r-line + button', reveal)), 250);
  }
}

// ------------------------------------------------------------------ sheets
function openSheet(id) { $(id).hidden = false; }
function closeSheets() { $$('.sheet').forEach((s) => (s.hidden = true)); }
$$('.sheet').forEach((s) => s.addEventListener('click', (e) => { if (e.target === s || e.target.closest('.sheet-close')) closeSheets(); }));

function openWord(w, clip, li, video) {
  video?.pause();
  const e = entry(w), r = words[w];
  const sh = $('#word-sheet');
  $('.ws-hanzi', sh).textContent = w + (e?.[3] ? ' ' + e[3] : '');
  $('.ws-pinyin', sh).textContent = e ? pyJoin(e[0]) : '';
  $('.ws-english', sh).textContent = e ? e[1] : 'Not in the dictionary (often a name or slang).';
  const meta = [];
  if (e) meta.push(e[2] <= 7 ? `HSK ${e[2]}` : 'Beyond HSK');
  if (r) meta.push(`Practiced ${r.seen}× · ${r.right} right`);
  if (w.length > 1) meta.push([...w].map((ch) => `${ch} ${entry(ch) ? gloss(ch) : ''}`).join(' · '));
  $('.ws-meta', sh).textContent = meta.join(' — ');
  $('.ws-replay', sh).onclick = () => { closeSheets(); video.currentTime = Math.max(0, clip.lines[li].s - 0.1); video.play(); };
  const pr = $('.ws-practice', sh);
  pr.hidden = !e || !isQuizzable(w);
  pr.onclick = () => {
    const rec = (words[w] ||= { box: 0, due: 0, seen: 0, right: 0, wrong: 0 });
    rec.star = true; rec.due = now(); rec.clip = clip.id; rec.li = li; saveWords();
    // Insert a quiz for it right after the current card.
    const q = makeQuiz(clip, w, li);
    const cur = feedState.cards[feedState.active];
    const card = { type: 'quiz', q };
    card.index = feedState.cards.length;
    card.el = renderQuizCard(card); card.el.dataset.index = card.index;
    feedState.cards.push(card);
    cur?.el.after(card.el); io.observe(card.el);
    // Keep data-index order consistent with DOM order.
    $$('.card', feed).forEach((n, i) => { const c = feedState.cards[+n.dataset.index]; c.index = i; n.dataset.index = i; });
    feedState.cards.sort((a, b) => a.index - b.index);
    closeSheets(); toast('Added. Swipe up to practice it.');
  };
  openSheet('#word-sheet');
}

function openMenu(tab = 'clips') {
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== tab));
  openSheet('#menu-sheet');
  if (tab === 'clips') renderClipList();
  if (tab === 'words') renderWordList();
  if (tab === 'settings') renderSettings();
}
$$('.tabs button').forEach((b) => (b.onclick = () => openMenu(b.dataset.tab)));

function renderClipList() {
  const ul = $('#clip-list');
  if (!ul || $('#menu-sheet').hidden) return;
  ul.innerHTML = '';
  if (!clips.length) { ul.append(el('li', { class: 'hint' }, 'No clips yet.')); return; }
  for (const c of [...clips].sort((a, b) => b.added - a.added)) {
    let status;
    if (c.status === 'ready') status = `Ready · ${fmtTime(c.duration || 0)} · ${c.lines.length} lines · shown ${shownCount[c.id] || 0}×`;
    else if (c.status === 'processing') status = `Transcribing… ${Math.round((c.progress || 0) * 100)}%`;
    else if (c.status === 'queued') status = 'Waiting to transcribe';
    else status = `Failed: ${c.error || 'unknown error'}`;
    const del = el('button', { 'aria-label': 'Delete clip' }, '🗑');
    del.onclick = async () => {
      if (!del.dataset.armed) { del.dataset.armed = 1; del.textContent = 'Delete?'; del.style.color = 'var(--bad)'; del.style.fontSize = '14px'; setTimeout(() => { del.dataset.armed = ''; del.textContent = '🗑'; del.style = ''; }, 3000); return; }
      await db.del(c.id); clips = clips.filter((x) => x.id !== c.id);
      if (urlCache.has(c.id)) { URL.revokeObjectURL(urlCache.get(c.id)); urlCache.delete(c.id); }
      renderClipList(); startFeed();
    };
    const retry = c.status === 'failed' ? el('button', { 'aria-label': 'Retry', onclick: async () => { c.status = 'queued'; c.error = ''; await db.put(c); renderClipList(); processQueue(); } }, '↻') : null;
    ul.append(el('li', { class: 'clip-row' },
      el('div', { class: 'c-main' }, el('div', { class: 'c-name' }, c.title || c.file), el('div', { class: 'c-status' + (c.status === 'failed' ? ' err' : '') }, status)),
      retry, del));
  }
}

function renderWordList() {
  const list = Object.entries(words).filter(([w]) => entry(w)).sort((a, b) => (b[1].last || 0) - (a[1].last || 0));
  const known = list.filter(([w]) => isKnown(w)).length;
  const acc = stats.answered ? Math.round((stats.correct / stats.answered) * 100) : 0;
  $('#word-summary').textContent = `${list.length} words practiced · ${known} known · ${stats.answered} answers · ${acc}% correct · best streak ${stats.best}`;
  const ul = $('#word-list'); ul.innerHTML = '';
  for (const [w, r] of list.slice(0, 400)) {
    const e = entry(w);
    const dots = el('span', { class: 'dots', title: `Box ${r.box} of 5` });
    for (let i = 1; i <= 5; i++) dots.append(el('span', { class: i <= r.box ? '' : 'off' }, '●'));
    ul.append(el('li', { class: 'word-row' },
      el('span', { class: 'w-zh' }, w),
      el('div', { class: 'w-mid' }, el('div', { class: 'w-py' }, pyJoin(e[0])), el('div', { class: 'w-en' }, e[1])),
      dots));
  }
  if (!list.length) ul.append(el('li', { class: 'hint' }, 'Answer some quizzes and your words show up here.'));
}

async function renderSettings() {
  $('#set-pinyin').checked = settings.pinyin;
  $('#set-subs').checked = settings.subs;
  $('#set-quizcount').value = settings.quizCount;
  $('#set-speed').value = settings.speed;
  $('#set-model').value = settings.model;
  const { model, gpu } = chooseModel();
  $('#model-hint').textContent = `This device will use the ${model === 'small' ? 'Accurate' : 'Fast'} model${gpu ? ' (GPU-accelerated if your browser supports it)' : ''}. Accurate makes fewer mistakes with fast or noisy speech but downloads more and runs slower on phones.`;
  try {
    const est = await navigator.storage.estimate();
    $('#storage-hint').textContent = `Storage used on this device: ${Math.round(est.usage / 1e6)} MB (clips and the speech model).`;
  } catch {}
}
$('#set-pinyin').onchange = (e) => { settings.pinyin = e.target.checked; saveSettings(); refreshSubs(); };
$('#set-subs').onchange = (e) => { settings.subs = e.target.checked; saveSettings(); refreshSubs(); };
$('#set-quizcount').onchange = (e) => { settings.quizCount = +e.target.value; saveSettings(); };
$('#set-speed').onchange = (e) => { settings.speed = +e.target.value; saveSettings(); feedState.cards.forEach((c) => { if (c.type === 'video') { $('video', c.el).playbackRate = settings.speed; $('.vc-side button:nth-child(3)', c.el).textContent = `${settings.speed}×`; } }); };
$('#set-model').onchange = (e) => { settings.model = e.target.value; saveSettings(); renderSettings(); };
$('#btn-reset').onclick = (e) => {
  const b = e.currentTarget;
  if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap again to erase all word progress'; setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Reset word progress'; }, 4000); return; }
  for (const k of Object.keys(words)) delete words[k];
  Object.assign(stats, { streak: 0, best: 0, answered: 0, correct: 0 });
  LS.set('words', words); saveStats(); renderStats();
  b.dataset.armed = ''; b.textContent = 'Reset word progress'; toast('Word progress cleared.');
};

// ------------------------------------------------------------------ wiring
$('#btn-add').onclick = () => $('#file-input').click();
$('#btn-add-2').onclick = () => $('#file-input').click();
$('#btn-menu').onclick = () => openMenu('clips');
$('#file-input').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { pauseAllVideos(); stopLine(); } });

// Clips shared from other apps (Android share sheet) land in a small inbox DB.
async function drainShareInbox() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', location.pathname);
  const files = await new Promise((res) => {
    const r = indexedDB.open('shua-inbox', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { autoIncrement: true });
    r.onsuccess = () => {
      const t = r.result.transaction('files', 'readwrite'), s = t.objectStore('files');
      const g = s.getAll(); g.onsuccess = () => { s.clear(); res(g.result); };
    };
    r.onerror = () => res([]);
  });
  if (files.length) addFiles(files);
}

// Download the dictionary with a visible progress count. If no bytes arrive
// for 20 seconds, give up and offer a retry instead of hanging.
async function loadDict(onProgress) {
  const ctrl = new AbortController();
  let idle = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch('data/dict.json?v=2', { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Dictionary download failed (HTTP ${res.status})`);
    if (!res.body?.getReader) return await res.json();
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length;
      clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), 20000);
      onProgress(got);
    }
    const all = new Uint8Array(got);
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.length; }
    return JSON.parse(new TextDecoder().decode(all));
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'The dictionary download stalled. Check your connection and try again.' : e.message);
  } finally { clearTimeout(idle); }
}

async function init() {
  setupObserver();
  const loading = renderInfoCard('<div class="big-zh">刷</div><h2>Loading dictionary…</h2><p class="dl" style="text-align:center">Starting download</p>');
  feed.append(loading);
  const dl = $('.dl', loading);
  const [d, all] = await Promise.all([
    loadDict((n) => (dl.textContent = `${(n / 1e6).toFixed(1)} MB downloaded (about 2.6 MB total, one time only)`)),
    db.all(),
  ]);
  DICT = d.w; T2S = d.t2s;
  buildPools();
  clips = all;
  renderStats();
  startFeed();
  if (clips.some((c) => c.status === 'queued' || c.status === 'processing')) processQueue();
  drainShareInbox();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
init().catch((e) => {
  console.error(e);
  feed.innerHTML = '';
  feed.append(renderInfoCard(`<h2>Shuā couldn't finish loading</h2><p>${esc(e.message || e)}</p>`,
    el('button', { class: 'btn btn-primary wide', onclick: () => location.reload() }, 'Try again')));
});

// Exposed for debugging in the console.
window.shua = { DICT: () => DICT, tokenize, buildLines, clips: () => clips, words, makeQuiz, pickWords };
