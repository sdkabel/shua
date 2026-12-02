// Shuā engine: dictionary, word segmentation, spaced review and quiz building.
// Shared by the content script (on video sites) and the popup.
(function (root) {
  const CJK = /[㐀-鿿]/;
  const MIN = 60e3, DAY = 864e5;
  const now = () => Date.now();
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  let DICT = null, T2S = {}, POOLS = null, dictPromise = null;
  const MAXLEN = 6;
  const STOP = new Set('的 了 吗 呢 吧 啊 着 得 地 嗯 哦 呀 啦 嘛 哈 哈哈 哎 诶 唉 喔 么 之 其 而 与 及 被 把 给 对 和 跟 呃 噢 哇 嘿 啥'.split(' '));

  function loadDict() {
    if (dictPromise) return dictPromise;
    dictPromise = fetch(chrome.runtime.getURL('dict.json')).then((r) => r.json()).then((d) => {
      DICT = d.w; T2S = d.t2s; buildPools(); return true;
    });
    return dictPromise;
  }
  const entry = (w) => (DICT ? DICT[w] : undefined);
  const pyJoin = (py) => py.replace(/ /g, '');
  const gloss = (w) => (entry(w)?.[1] || '').split('; ')[0];
  function toSimplified(s) { let o = ''; for (const ch of s) o += T2S[ch] || ch; return o; }

  function mm(s, forward) {
    const out = [];
    if (forward) {
      let i = 0;
      while (i < s.length) { let L = Math.min(MAXLEN, s.length - i); while (L > 1 && !DICT[s.substr(i, L)]) L--; out.push(s.substr(i, L)); i += L; }
    } else {
      let j = s.length;
      while (j > 0) { let L = Math.min(MAXLEN, j); while (L > 1 && !DICT[s.substr(j - L, L)]) L--; out.unshift(s.substr(j - L, L)); j -= L; }
    }
    return out;
  }
  function segmentCJK(s) {
    const f = mm(s, true), b = mm(s, false);
    if (f.length !== b.length) return f.length < b.length ? f : b;
    const singles = (a) => a.filter((x) => x.length === 1).length;
    return singles(f) < singles(b) ? f : b;
  }
  function tokenize(text) {
    const out = [];
    for (const m of text.matchAll(/([㐀-鿿]+)|([A-Za-z0-9.%']+)|(\s+)|(.)/gu)) {
      if (m[1]) out.push(...segmentCJK(m[1]));
      else if (m[2]) out.push(m[2]);
      else if (m[3]) out.push(' ');
      else if (m[4]) out.push(m[4]);
    }
    return out;
  }
  const cjkCount = (s) => (s.match(/[㐀-鿿]/g) || []).length;

  // Subtitle cues [{s, e, text}] -> lines with tokens, simplified characters.
  function linesFromCues(cues) {
    const lines = [];
    for (const c of cues) {
      const text = toSimplified(String(c.text).replace(/\s*\n\s*/g, ' ').trim());
      if (!text || !CJK.test(text)) continue;
      const prev = lines[lines.length - 1];
      if (prev && prev.text === text && c.s - prev.e < 0.5) { prev.e = c.e; continue; }
      lines.push({ s: +c.s.toFixed(2), e: +Math.max(c.e, c.s + 0.4).toFixed(2), text, w: tokenize(text) });
    }
    return lines;
  }

  function buildPools() {
    const byLen = { 1: [], 2: [], 3: [], 4: [] }, emoji = [];
    for (const [w, e] of Object.entries(DICT)) {
      if (!CJK.test(w) || STOP.has(w) || !e[1]) continue;
      if (e[3]) emoji.push(w);
      if (e[2] > 4) continue;
      byLen[Math.min(4, w.length)].push(w);
    }
    POOLS = { byLen, emoji };
  }

  // ---------------------------------------------------------------- progress
  // state = { words: {w: rec}, stats: {...} } persisted by the caller.
  const INTERVALS = [0, 10 * MIN, DAY, 3 * DAY, 8 * DAY, 21 * DAY];
  const isKnown = (state, w) => (state.words[w]?.box || 0) >= 3;
  function isQuizzable(w) {
    const e = entry(w);
    if (!e || !e[1] || STOP.has(w) || !CJK.test(w)) return false;
    return e[2] <= 6 || !!e[3] || (w.length >= 2 && w.length <= 4);
  }
  function record(state, w, correct, ctx) {
    const r = (state.words[w] ||= { box: 0, due: 0, seen: 0, right: 0, wrong: 0 });
    r.seen++; r.last = now();
    if (ctx) r.ctx = ctx;
    if (correct) { r.right++; r.box = Math.min(5, r.box + 1); r.due = now() + INTERVALS[r.box]; r.star = false; }
    else { r.wrong++; r.box = 0; r.due = now() + 2 * MIN; }
    const st = state.stats;
    st.answered = (st.answered || 0) + 1;
    if (correct) { st.correct = (st.correct || 0) + 1; st.streak = (st.streak || 0) + 1; st.best = Math.max(st.best || 0, st.streak); }
    else st.streak = 0;
    return r;
  }
  function star(state, w, ctx) {
    const r = (state.words[w] ||= { box: 0, due: 0, seen: 0, right: 0, wrong: 0 });
    r.star = true; r.due = now(); if (ctx) r.ctx = ctx;
  }

  // ---------------------------------------------------------------- quizzes
  const FACE = /[\u{1F600}-\u{1F64F}\u{1F910}-\u{1F92F}\u{1F970}-\u{1F97F}]/u;
  function distractors(w, n, { exclude = [], needEmoji = false } = {}) {
    const e = entry(w);
    const bad = new Set([w, ...exclude]);
    const usedGloss = new Set([gloss(w)]), usedPy = new Set([pyJoin(e[0])]), usedEmoji = new Set([e[3]]);
    let faces = needEmoji && FACE.test(e[3] || '') ? 1 : 0;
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
  function toneVariants(py, n) {
    const syl = py.split(' ');
    const out = new Set([pyJoin(py)]);
    for (let tries = 0; out.size < n + 1 && tries < 60; tries++) {
      out.add(syl.map((s) => (Math.random() < 0.55 ? s : setTone(s, pick([1, 2, 3, 4].filter((t) => t !== sylTone(s)))))).join(''));
    }
    out.delete(pyJoin(py));
    return [...out].slice(0, n);
  }

  const KINDS = {
    pic: '🖼 Picture', picrev: '🖼 Picture', en: '🇬🇧 Meaning', py: '🔤 Pinyin & tones',
    listen: '👂 Listen', cloze: '🧩 Fill the gap', en2zh: '🔁 Reverse',
  };
  let lastKind = null;
  // audio: can the line be replayed from the video right now?
  function chooseKind(state, w, line, audio) {
    const e = entry(w), box = state.words[w]?.box || 0;
    const content = line ? line.w.filter((t) => CJK.test(t)).length : 0;
    const weights = {
      en: box === 0 ? 3 : 1,
      listen: audio ? (box === 0 ? 2 : 3) : 0,
      cloze: line && content >= 3 ? (audio ? (box === 0 ? 1 : 3) : 1) : 0,
      en2zh: box === 0 ? 1 : 2,
      py: e[0].split(' ').some((s) => sylTone(s) !== 5) ? 2 : 0,
      pic: e[3] ? 4 : 0,
      picrev: e[3] ? 2 : 0,
    };
    if (lastKind) weights[lastKind] = Math.min(weights[lastKind], 0.3);
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    let x = Math.random() * total;
    for (const [k, v] of Object.entries(weights)) if ((x -= v) < 0) return (lastKind = k);
    return (lastKind = 'en');
  }
  function makeQuiz(state, w, line, audio) {
    const e = entry(w);
    const kind = chooseKind(state, w, line, audio);
    const q = { kind, w, line, audio };
    const inLine = line ? line.w.filter((t) => t !== w) : [];
    if (kind === 'pic' || kind === 'picrev') q.options = shuffle([w, ...distractors(w, 3, { needEmoji: true })]);
    else if (kind === 'py') {
      const tv = toneVariants(e[0], 2);
      const other = distractors(w, 3 - tv.length).map((d) => pyJoin(entry(d)[0]));
      q.options = shuffle([pyJoin(e[0]), ...tv, ...other]).slice(0, 4);
      q.answer = pyJoin(e[0]);
    } else q.options = shuffle([w, ...distractors(w, 3, { exclude: inLine })]);
    if (q.options.length < 3) { q.kind = 'en'; q.options = shuffle([w, ...distractors(w, 3, { exclude: inLine })]); }
    q.answer ||= w;
    return q;
  }
  // Words in these lines most worth quizzing now.
  function pickWords(state, lines, n, avoid = new Set()) {
    const seen = new Map();
    lines.forEach((l) => l.w.forEach((w) => {
      if (!isQuizzable(w) || avoid.has(w)) return;
      if (!seen.has(w)) seen.set(w, []);
      seen.get(w).push(l);
    }));
    const t = now(), scored = [];
    for (const [w, ls] of seen) {
      const e = entry(w), r = state.words[w];
      let s = { 1: 60, 2: 56, 3: 46, 4: 32, 5: 20, 6: 14, 7: 10 }[e[2]] ?? (e[3] ? 20 : 4);
      if (r) {
        if (r.due <= t) s += 80; else if (r.box >= 3) s -= 120; else s -= 30;
        if (r.star) s += 70;
        if (r.wrong > r.right) s += 15;
      }
      if (ls.length > 1) s += 6;
      s += Math.random() * 18;
      scored.push({ w, s, line: pick(ls) });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.filter((x) => x.s > 0).slice(0, n);
  }
  // A word due for review from an earlier video (no audio available).
  function dueReview(state, exclude) {
    const t = now();
    const due = Object.entries(state.words)
      .filter(([w, r]) => r.due <= t && !exclude.has(w) && entry(w) && isQuizzable(w))
      .sort((a, b) => a[1].box - b[1].box || a[1].due - b[1].due);
    if (!due.length) return null;
    const [w, r] = due[0];
    return { w, line: r.ctx ? { text: r.ctx, w: tokenize(r.ctx) } : null };
  }

  root.ShuaEngine = {
    CJK, loadDict, entry, pyJoin, gloss, tokenize, linesFromCues, cjkCount, toSimplified,
    isKnown, isQuizzable, record, star, makeQuiz, pickWords, dueReview, KINDS, INTERVALS,
    ready: () => !!DICT,
  };
})(globalThis);
