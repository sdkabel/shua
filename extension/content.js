// Shuā content script for YouTube and Bilibili.
// Collects the Chinese subtitles the site loads for the current video, shows
// a tappable pinyin subtitle bar over the player, and runs short quiz breaks.
(() => {
  if (window.__shuaContent) return;
  window.__shuaContent = true;
  const E = globalThis.ShuaEngine;
  const SITE = /bilibili\.com$/.test(location.hostname) ? 'bili' : 'yt';
  const CJK = E.CJK;

  // ------------------------------------------------------------ settings + progress
  const DEFAULTS = {
    enabled: true, yt: true, bili: true, subs: true, pinyin: true, hideNative: true,
    autoCaptions: true, quizShorts: true, breakMinutes: 3, quizCount: 2,
  };
  let settings = { ...DEFAULTS };
  const state = { words: {}, stats: {} };
  let saveTimer;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => chrome.storage.local.set({ words: state.words, stats: state.stats }), 300); };
  chrome.storage.local.get(['settings', 'words', 'stats'], (r) => {
    settings = { ...DEFAULTS, ...(r.settings || {}) };
    state.words = r.words || {}; state.stats = r.stats || {};
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.settings) { settings = { ...DEFAULTS, ...(ch.settings.newValue || {}) }; applyNativeHide(); lastLineIdx = -2; renderPill(); }
    if (ch.words && !quizOpen) state.words = ch.words.newValue || {};
    if (ch.stats) state.stats = ch.stats.newValue || {};
  });
  const siteOn = () => settings.enabled && settings[SITE];

  // ------------------------------------------------------------ helpers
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
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pickOne = (a) => a[Math.floor(Math.random() * a.length)];
  const postIn = (type, data = {}) => window.postMessage({ __shua: 1, dir: 'in', type, ...data }, '*');

  let zhVoice = null;
  function speak(text) {
    try {
      const synth = window.speechSynthesis;
      if (!zhVoice) zhVoice = synth.getVoices().find((v) => /^zh(-|_)?(CN|Hans)?/i.test(v.lang)) || null;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN'; if (zhVoice) u.voice = zhVoice; u.rate = 0.85;
      synth.cancel(); synth.speak(u);
    } catch {}
  }

  // ------------------------------------------------------------ which video is this?
  function videoKey() {
    if (SITE === 'yt') {
      const m = location.pathname.match(/^\/shorts\/([\w-]{6,})/);
      if (m) return 'yt:' + m[1];
      if (location.pathname === '/watch') { const v = new URLSearchParams(location.search).get('v'); return v ? 'yt:' + v : null; }
      return null;
    }
    const m = location.pathname.match(/\/video\/(BV\w+)/);
    if (!m) return null;
    return `bili:${m[1]}:${biliCid[m[1]] || '?'}`;
  }
  const isShorts = () => SITE === 'yt' && location.pathname.startsWith('/shorts');
  function findVideo() {
    let v;
    if (SITE === 'yt') {
      v = isShorts()
        ? document.querySelector('ytd-reel-video-renderer[is-active] video') || document.querySelector('#shorts-player video')
        : document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');
    } else {
      v = document.querySelector('.bpx-player-video-wrap video, .bpx-player-video-wrap bwp-video') || document.querySelector('video');
    }
    if (!v) return null;
    const r = v.getBoundingClientRect();
    return r.width > 150 && r.height > 100 ? v : null;
  }

  // ------------------------------------------------------------ transcripts
  const transcripts = new Map();   // key -> { cues, lines, source }
  const biliCid = {};              // bvid -> cid of the current part
  let pendingBili = null;
  const status = {};               // key -> message when there are no subtitles

  function parseTimedText(body) {
    const cues = [];
    const t = body.trim();
    if (t.startsWith('{')) {
      const j = JSON.parse(t);
      for (const ev of j.events || []) {
        if (!ev.segs) continue;
        const text = ev.segs.map((s) => s.utf8 || '').join('').trim();
        if (!text) continue;
        const s = (ev.tStartMs || 0) / 1000;
        cues.push({ s, e: s + (ev.dDurationMs || 2000) / 1000, text });
      }
    } else if (t.startsWith('<')) {
      const doc = new DOMParser().parseFromString(t, 'text/xml');
      for (const p of doc.querySelectorAll('p[t]')) {
        const s = +p.getAttribute('t') / 1000;
        cues.push({ s, e: s + (+p.getAttribute('d') || 2000) / 1000, text: p.textContent });
      }
      for (const x of doc.querySelectorAll('text[start]')) {
        const s = +x.getAttribute('start');
        const tmp = document.createElement('textarea'); tmp.innerHTML = x.textContent;
        cues.push({ s, e: s + (+x.getAttribute('dur') || 2), text: tmp.value });
      }
    }
    return cues;
  }
  const cjkShare = (cues) => {
    const all = cues.map((c) => c.text).join('');
    return all.length ? E.cjkCount(all) / all.replace(/\s/g, '').length : 0;
  };

  async function setTranscript(key, cues, source) {
    if (!cues.length || cjkShare(cues) < 0.4) return;
    await E.loadDict();
    const lines = E.linesFromCues(cues.sort((a, b) => a.s - b.s));
    if (!lines.length) return;
    transcripts.set(key, { lines, source });
    if (key === cur.key) onTranscriptReady();
  }

  function onResp(url, body) {
    try {
      if (/\/api\/timedtext/.test(url)) {
        const u = new URL(url);
        if (u.searchParams.get('tlang')) return;            // auto-translated track: skip
        const lang = (u.searchParams.get('lang') || '').toLowerCase();
        const vid = u.searchParams.get('v');
        if (lang && !lang.startsWith('zh')) return;
        const cues = parseTimedText(body);
        if (vid) setTranscript('yt:' + vid, cues, 'captions');
      } else if (/\/x\/player\/(wbi\/)?v2\?/.test(url)) {
        const d = JSON.parse(body).data;
        if (!d || !d.bvid) return;
        biliCid[d.bvid] = d.cid;
        const key = `bili:${d.bvid}:${d.cid}`;
        const subs = (d.subtitle && d.subtitle.subtitles) || [];
        const zh = subs.find((s) => /zh/i.test(s.lan) && s.subtitle_url);
        if (zh) {
          pendingBili = key;
          postIn('fetch-subtitle', { url: new URL(zh.subtitle_url, 'https://www.bilibili.com').href.replace(/^http:/, 'https:') });
        } else {
          status[key] = d.login_mid ? 'No Chinese subtitles on this video' : 'Log in to Bilibili to get its AI subtitles';
        }
      } else if (/hdslb\.com/.test(url)) {
        const j = JSON.parse(body);
        if (!Array.isArray(j.body)) return;
        const cues = j.body.map((b) => ({ s: +b.from, e: +b.to, text: b.content }));
        const key = pendingBili || videoKey();
        if (key) setTranscript(key, cues, 'subtitles');
      }
    } catch (e) { console.debug('[Shuā] could not read subtitles', e); }
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || !d.__shua || d.dir !== 'out') return;
    if (d.type === 'resp') onResp(d.url, d.body);
    if (d.type === 'yt-tracks') onTracks(d);
  });

  // Fallback: read subtitles shown on screen when no subtitle file was caught.
  const DOM_SUBS = SITE === 'yt' ? '.ytp-caption-segment' : '.bili-subtitle-x-subtitle-panel-text, .bpx-player-subtitle-panel-text';
  let domCue = null;
  function readDomSubs(video) {
    const key = cur.key;
    if (!key || transcripts.get(key)?.source !== 'screen' && transcripts.has(key)) return;
    const text = [...document.querySelectorAll(DOM_SUBS)].map((n) => n.textContent).join('').trim();
    const t = video.currentTime;
    if (domCue && (text !== domCue.text || t < domCue.s)) { domCue.e = Math.max(t, domCue.s + 0.5); domCue = null; }
    if (!text || !CJK.test(text) || domCue) return;
    domCue = { s: t, e: t + 3, text };
    cur.screenCues.push(domCue);
    if (!E.ready()) { E.loadDict(); return; }
    const lines = E.linesFromCues([...cur.screenCues].sort((a, b) => a.s - b.s));
    transcripts.set(key, { lines, source: 'screen' });
    if (!cur.lines) onTranscriptReady(); else cur.lines = lines;
  }

  // ------------------------------------------------------------ YouTube captions
  let trackReq = 0;
  function requestChinese() {
    if (SITE !== 'yt' || !settings.autoCaptions) return;
    const key = cur.key, id = ++trackReq;
    let tries = 0;
    const attempt = () => {
      if (cur.key !== key || id !== trackReq || transcripts.has(key)) return;
      if (++tries > 10) { status[key] ||= 'No Chinese subtitles on this video'; renderPill(); return; }
      postIn('yt-enable-zh', { reqId: id });
      setTimeout(attempt, 1200);
    };
    attempt();
  }
  function onTracks(d) {
    if (d.reqId !== trackReq || !d.ready) return;
    trackReq = -1; // stop retrying
    if (!d.ok) { status[cur.key] = 'No Chinese subtitles on this video'; renderPill(); }
  }

  // ------------------------------------------------------------ overlay
  const host = el('div', { id: 'shua-host' });
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(el('style', {}, globalThis.SHUA_CSS));
  const frame = el('div', { class: 'frame' });
  const subs = el('div', { class: 'subs zh' });
  const pill = el('div', { class: 'pill' });
  const wordLayer = el('div');
  frame.append(subs, wordLayer, pill);
  const quizLayer = el('div', { class: 'quiz', hidden: true, style: 'position:fixed' });
  shadow.append(frame, quizLayer);
  function mountHost() {
    const parent = document.fullscreenElement || document.body;
    if (parent && host.parentNode !== parent) parent.append(host);
  }
  document.addEventListener('fullscreenchange', mountHost);

  const nativeStyle = el('style', { id: 'shua-hide-native' }, '.ytp-caption-window-container, .bili-subtitle-x-subtitle-panel, .bpx-player-subtitle-wrap { opacity: 0 !important; }');
  function applyNativeHide() {
    const on = siteOn() && settings.subs && settings.hideNative && !!cur.lines;
    if (on && !nativeStyle.isConnected) document.head.append(nativeStyle);
    if (!on && nativeStyle.isConnected) nativeStyle.remove();
  }

  let pillTimer;
  function renderPill() {
    pill.innerHTML = '';
    if (!siteOn() || !cur.key) { pill.hidden = true; return; }
    pill.hidden = false;
    pill.append(el('span', { class: 'logo zh' }, '刷'));
    if (cur.lines) {
      const n = new Set(cur.lines.flatMap((l) => l.w).filter((w) => E.isQuizzable(w))).size;
      pill.append(el('span', {}, `${n} words`),
        el('button', { class: 'btn', style: 'padding:2px 8px;font-size:12px', title: 'Quiz me on what I just watched', onclick: () => startQuiz('manual') }, 'Quiz me'),
        el('button', { class: 'btn zh', style: 'padding:2px 8px;font-size:12px', title: 'Pinyin on/off', onclick: () => toggleSetting('pinyin') }, '拼'),
        el('button', { class: 'btn zh', style: 'padding:2px 8px;font-size:12px', title: 'Shuā subtitles on/off', onclick: () => toggleSetting('subs') }, settings.subs ? '字' : '字̶'));
    } else {
      pill.append(el('span', {}, status[cur.key] || 'Looking for Chinese subtitles…'));
    }
    pill.classList.remove('dim');
    clearTimeout(pillTimer);
    pillTimer = setTimeout(() => pill.classList.add('dim'), 4000);
  }
  function toggleSetting(k) {
    settings[k] = !settings[k];
    chrome.storage.local.set({ settings });
    lastLineIdx = -2; applyNativeHide(); renderPill();
  }

  let lastLineIdx = -2;
  function renderSubs(video) {
    const lines = cur.lines;
    if (!lines || !settings.subs || quizOpen) { if (lastLineIdx !== -1) { subs.innerHTML = ''; lastLineIdx = -1; } return; }
    const t = video.currentTime;
    let lo = 0, hi = lines.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (lines[mid].s <= t + 0.05) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx >= 0 && t > lines[idx].e + 0.3) idx = -1;
    if (idx === lastLineIdx) return;
    lastLineIdx = idx;
    subs.innerHTML = '';
    subs.classList.toggle('hide-py', !settings.pinyin);
    if (idx < 0) return;
    const toks = [...lines[idx].w];
    while (toks.length && !CJK.test(toks.at(-1)) && !/[A-Za-z0-9?？!！]/.test(toks.at(-1))) toks.pop();
    for (const w of toks) {
      if (w === ' ') { subs.append(el('span', { style: 'width:.4em' })); continue; }
      const e = E.entry(w);
      if (!CJK.test(w)) { subs.append(el('span', { class: 'tok punct' }, w)); continue; }
      const r = state.words[w];
      const cls = 'tok' + (E.isKnown(state, w) ? ' known' : r && (r.star || r.seen) ? ' target' : '');
      subs.append(el('button', { class: cls, title: e ? `${E.pyJoin(e[0])} — ${e[1]}` : '', onclick: (ev) => { ev.stopPropagation(); openWord(w, lines[idx], video); } },
        el('span', { class: 'py' }, e ? E.pyJoin(e[0]) : ' '), w));
    }
  }

  function openWord(w, line, video) {
    const wasPlaying = !video.paused;
    video.pause();
    const e = E.entry(w), r = state.words[w];
    const close = () => { wordLayer.innerHTML = ''; if (wasPlaying) video.play(); };
    const meta = [];
    if (e) meta.push(e[2] <= 7 ? `HSK ${e[2]}` : 'Beyond HSK');
    if (r) meta.push(`practiced ${r.seen}×, ${r.right} right`);
    if (w.length > 1) meta.push([...w].map((ch) => `${ch} ${E.gloss(ch)}`).join(' · '));
    const starBtn = el('button', { class: 'btn primary', onclick: () => { E.star(state, w, line.text); save(); starBtn.textContent = '★ Added'; starBtn.disabled = true; } }, '★ Quiz me on this');
    wordLayer.innerHTML = '';
    wordLayer.append(el('div', { class: 'wordcard' },
      el('button', { class: 'x', onclick: close }, '✕'),
      el('div', { class: 'wc-head' }, el('span', { class: 'wc-zh zh' }, w), el('span', { class: 'wc-py' }, e ? E.pyJoin(e[0]) : ''), e?.[3] ? el('span', { style: 'font-size:26px' }, e[3]) : null),
      el('div', { class: 'wc-en' }, e ? e[1] : 'Not in the dictionary (often a name or slang).'),
      el('div', { class: 'wc-meta zh' }, meta.join(' — ')),
      el('div', { class: 'wc-actions' },
        el('button', { class: 'btn', onclick: () => speak(w) }, '🔊 Say it'),
        el('button', { class: 'btn', onclick: () => { wordLayer.innerHTML = ''; playLine(line, null, () => {}); } }, '▶ Replay line'),
        e && E.isQuizzable(w) ? starBtn : null,
        el('button', { class: 'btn', onclick: close }, 'Close'))));
  }

  // ------------------------------------------------------------ line replay
  const replay = { stopAt: 0, active: false, btn: null, rate: 1, done: null };
  function playLine(line, btn, done, rate = 1) {
    const v = cur.video;
    if (!v || line.s == null) return;
    if (replay.btn) replay.btn.classList.remove('playing');
    replay.active = true; replay.stopAt = line.e + 0.25; replay.btn = btn; replay.done = done;
    replay.rate = v.playbackRate;
    v.playbackRate = rate;
    v.currentTime = Math.max(0, line.s - 0.15);
    btn?.classList.add('playing');
    v.play().catch(() => {});
  }
  function stopReplay() {
    const v = cur.video;
    if (!replay.active) return;
    replay.active = false;
    if (v) { v.pause(); v.playbackRate = replay.rate; }
    replay.btn?.classList.remove('playing');
    const d = replay.done; replay.done = null; d && d();
  }

  // ------------------------------------------------------------ quiz breaks
  let quizOpen = false, quiz = null;
  const recentQuizzed = new Set();

  function startQuiz(reason) {
    const v = cur.video;
    if (!cur.lines || !v || quizOpen || !E.ready()) return;
    const t = v.currentTime;
    let pool = cur.lines.filter((l) => l.s >= cur.lastBreakAt - 1 && l.s <= Math.max(t, cur.watchedMax) + 0.5);
    if (pool.length < 2 || reason === 'manual' && pool.length < 4) pool = cur.lines.filter((l) => l.s <= Math.max(t, cur.watchedMax) + 0.5);
    if (pool.length < 2) pool = cur.lines;
    const picks = E.pickWords(state, pool, settings.quizCount, recentQuizzed);
    const cards = picks.map((p) => E.makeQuiz(state, p.w, p.line, true));
    const rev = E.dueReview(state, new Set([...picks.map((p) => p.w), ...recentQuizzed]));
    if (rev) cards.push({ ...E.makeQuiz(state, rev.w, rev.line, false), review: true });
    if (!cards.length) { if (reason === 'manual') { pill.querySelector('span:nth-child(2)').textContent = 'No new words here'; } return; }
    cards.forEach((c) => recentQuizzed.add(c.w));
    if (recentQuizzed.size > 40) recentQuizzed.delete(recentQuizzed.values().next().value);
    quiz = { cards, i: 0, resumeAt: reason === 'end' && isShorts() ? 0 : t, wasPlaying: !v.paused || reason === 'end', answered: false };
    quizOpen = true;
    v.pause();
    wordLayer.innerHTML = '';
    lastLineIdx = -2; subs.innerHTML = '';
    renderCard();
    quizLayer.hidden = false;
  }

  function closeQuiz() {
    stopReplay();
    quizOpen = false;
    quizLayer.hidden = true; quizLayer.innerHTML = '';
    const v = cur.video;
    if (v && quiz) {
      cur.lastBreakAt = Math.max(cur.lastBreakAt, quiz.resumeAt);
      v.currentTime = quiz.resumeAt;
      if (quiz.wasPlaying) v.play().catch(() => {});
    }
    quiz = null;
    lastLineIdx = -2;
  }

  function lineHTML(line, w, blank) {
    let done = false;
    return line.w.map((t) => {
      if (t === w && !done) { done = true; return blank ? '<span class="blank">&nbsp;</span>' : `<span class="hl">${esc(t)}</span>`; }
      return esc(t);
    }).join('');
  }

  function optionNodes(q, o) {
    const e = E.entry(o);
    switch (q.kind) {
      case 'pic': return [el('span', { class: 'o-emoji' }, e[3])];
      case 'en': return [el('span', {}, E.gloss(o))];
      case 'py': return [el('span', { class: 'o-tone' }, o)];
      default: {
        const showPy = q.kind === 'en2zh' || q.kind === 'picrev' || !(state.words[o]?.box >= 2);
        return [el('span', { class: 'o-zh zh' }, o), el('span', { class: 'o-py' }, showPy ? E.pyJoin(e[0]) : '')];
      }
    }
  }

  function renderCard() {
    const q = quiz.cards[quiz.i];
    const e = E.entry(q.w);
    quiz.answered = false;
    const inner = el('div', { class: 'q-inner' });
    inner.append(el('div', { class: 'q-top' },
      el('span', { class: 'q-kind' }, (q.review ? '🔁 Review · ' : '') + E.KINDS[q.kind]),
      el('span', { class: 'q-count' }, `${quiz.i + 1} of ${quiz.cards.length}`)));
    const canPlay = q.audio && q.line && q.line.s != null;
    const play = el('button', { class: 'btn', onclick: (ev) => playLine(q.line, ev.currentTarget) }, '▶ Play the line');
    const slow = el('button', { class: 'btn', onclick: (ev) => playLine(q.line, ev.currentTarget, null, 0.7) }, '🐢 Slow');
    const say = el('button', { class: 'btn', onclick: () => speak(q.w) }, '🔊 Hear the word');
    const hear = canPlay ? el('div', { class: 'row' }, el('button', { class: 'btn', onclick: (ev) => playLine(q.line, ev.currentTarget) }, '🔊 Hear it in the video')) : el('div', { class: 'row' }, say);
    switch (q.kind) {
      case 'pic': inner.append(el('div', { class: 'q-prompt' }, 'Which picture matches this word?'), el('div', { class: 'q-big zh' }, q.w), hear); break;
      case 'picrev': inner.append(el('div', { class: 'q-prompt' }, 'Which word matches this picture?'), el('div', { class: 'q-emoji' }, e[3])); break;
      case 'en': inner.append(el('div', { class: 'q-prompt' }, 'What does this word mean?'), el('div', { class: 'q-big zh' }, q.w), hear); break;
      case 'py': inner.append(el('div', { class: 'q-prompt' }, 'How is this word pronounced? Watch the tones.'), el('div', { class: 'q-big zh' }, q.w), hear); break;
      case 'listen': inner.append(el('div', { class: 'q-prompt' }, 'Listen to the line. Which word did you hear?'), el('div', { class: 'row' }, play, slow)); break;
      case 'cloze':
        inner.append(el('div', { class: 'q-prompt' }, canPlay ? 'Listen and fill in the missing word.' : 'Fill in the missing word.'),
          el('div', { class: 'q-line zh', html: lineHTML(q.line, q.w, true) }), canPlay ? el('div', { class: 'row' }, play, slow) : null); break;
      case 'en2zh': inner.append(el('div', { class: 'q-prompt' }, 'Which word means…'), el('div', { class: 'q-en' }, E.gloss(q.w))); break;
    }
    const opts = el('div', { class: 'opts' });
    q.options.forEach((o, i) => {
      const b = el('button', { class: 'opt' }, el('span', { class: 'k' }, String(i + 1)), ...optionNodes(q, o));
      b.onclick = () => answer(o, b, opts);
      opts.append(b);
    });
    const reveal = el('div', { hidden: true, style: 'display:flex;flex-direction:column;gap:10px' });
    const last = quiz.i === quiz.cards.length - 1;
    const foot = el('div', { class: 'q-foot' },
      el('button', { class: 'link', onclick: closeQuiz }, 'Skip quiz (Esc)'),
      el('span', { class: 'hint' }, 'Keys: 1–4 answer · R replay · Enter next'));
    quiz.next = () => { stopReplay(); if (last) closeQuiz(); else { quiz.i++; renderCard(); } };
    quiz.replay = () => { if (canPlay) playLine(q.line, play); else speak(q.w); };
    quiz.optsEl = opts;
    inner.append(opts, reveal, foot);
    quiz.reveal = reveal;
    quizLayer.innerHTML = '';
    quizLayer.append(inner);
    if (canPlay && (q.kind === 'listen' || q.kind === 'cloze')) setTimeout(() => quizOpen && playLine(q.line, play), 300);
  }

  function answer(choice, btn, opts) {
    if (quiz.answered) return;
    quiz.answered = true;
    const q = quiz.cards[quiz.i], e = E.entry(q.w);
    const ok = choice === q.answer;
    [...opts.children].forEach((b, i) => { b.disabled = true; if (q.options[i] === q.answer) b.classList.add('correct'); });
    if (!ok) btn.classList.add('wrong');
    const r = E.record(state, q.w, ok, q.line?.text);
    save();
    const next = ok ? (r.box >= 3 ? 'Known ✓' : `Next review in ${r.box === 1 ? '10 min' : r.box === 2 ? '1 day' : '3+ days'}`) : 'Coming back soon';
    const last = quiz.i === quiz.cards.length - 1;
    const canPlay = q.audio && q.line && q.line.s != null;
    quiz.reveal.append(
      el('div', { class: 'reveal' },
        el('div', { class: `verdict ${ok ? 'good' : 'bad'}` }, ok ? pickOne(['✓ Nice', '✓ Correct', '✓ 对！', '✓ 很好！']) : `✗ It was ${q.kind === 'py' ? q.answer : q.w}`),
        el('div', {}, el('span', { class: 'r-zh zh' }, q.w), ' ', el('span', { class: 'r-py' }, E.pyJoin(e[0])), e[3] ? el('span', { style: 'font-size:22px' }, ' ' + e[3]) : null),
        el('div', { class: 'r-en' }, e[1]),
        el('div', { class: 'r-meta' }, `${e[2] <= 7 ? 'HSK ' + e[2] : 'Beyond HSK'} · ${next} · 🔥 ${state.stats.streak || 0}`),
        q.line ? el('div', { class: 'r-line zh', html: lineHTML(q.line, q.w, false) }) : null,
        el('div', { class: 'row', style: 'justify-content:flex-start;margin-top:6px' },
          canPlay ? el('button', { class: 'btn', onclick: (ev) => playLine(q.line, ev.currentTarget) }, '▶ Replay line') : null,
          el('button', { class: 'btn', onclick: () => speak(q.w) }, '🔊 Say it'))),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => quiz.next() }, last ? 'Keep watching ▶' : 'Next question →')));
    quiz.reveal.hidden = false;
    if (!ok) { if (canPlay) playLine(q.line, null); else speak(q.w); }
  }

  // Keyboard while a quiz is open: answer with 1-4, R to replay, Enter for next.
  window.addEventListener('keydown', (ev) => {
    if (!quizOpen || !quiz) return;
    const k = ev.key;
    ev.stopImmediatePropagation(); ev.preventDefault();
    if (/^[1-4]$/.test(k) && !quiz.answered) { const b = quiz.optsEl.children[+k - 1]; b?.click(); }
    else if ((k === 'Enter' || k === ' ') && quiz.answered) quiz.next();
    else if (k === 'r' || k === 'R') quiz.replay();
    else if (k === 'Escape') closeQuiz();
  }, true);

  // ------------------------------------------------------------ main loop
  const cur = { key: null, video: null, lines: null, watchedMax: 0, lastBreakAt: 0, prevTime: 0, ended: false, screenCues: [] };

  function onNewVideo(key) {
    if (quizOpen) closeQuiz();
    Object.assign(cur, { key, lines: null, watchedMax: 0, lastBreakAt: 0, prevTime: 0, ended: false, screenCues: [] });
    domCue = null; lastLineIdx = -2; subs.innerHTML = ''; wordLayer.innerHTML = '';
    if (key && transcripts.has(key)) onTranscriptReady();
    else if (key) requestChinese();
    applyNativeHide(); renderPill();
  }
  function onTranscriptReady() {
    cur.lines = transcripts.get(cur.key)?.lines || null;
    lastLineIdx = -2; applyNativeHide(); renderPill();
  }

  let lastRect = '';
  function tick() {
    requestAnimationFrame(tick);
    if (!siteOn()) { if (host.isConnected) { host.remove(); nativeStyle.remove(); } return; }
    mountHost();
    const key = videoKey();
    if (key !== cur.key) {
      // Bilibili: key changes once the player's info arrives with the part's cid.
      if (SITE === 'bili' && cur.key && key && cur.key.split(':')[1] === key.split(':')[1] && cur.key.endsWith(':?')) {
        cur.key = key; if (transcripts.has(key)) onTranscriptReady(); renderPill();
      } else onNewVideo(key);
    }
    const v = key ? findVideo() : null;
    if (v !== cur.video) { cur.video = v; lastLineIdx = -2; }
    if (!v) { frame.style.display = 'none'; return; }
    frame.style.display = '';
    const r = v.getBoundingClientRect();
    const rect = `${r.left},${r.top},${r.width},${r.height}`;
    if (rect !== lastRect) {
      lastRect = rect;
      Object.assign(frame.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      subs.style.fontSize = Math.max(16, Math.min(38, r.height * 0.052)) + 'px';
    }
    if (replay.active) { if (v.currentTime >= replay.stopAt || v.paused) stopReplay(); return; }
    if (quizOpen) return;
    if (!cur.lines || transcripts.get(cur.key)?.source === 'screen') readDomSubs(v);
    renderSubs(v);
    if (!cur.lines) return;

    // Quiz triggers: after a short plays through once, every few minutes
    // on long videos, and at the end of a video.
    const t = v.currentTime, d = v.duration || 0;
    if (!v.paused && !v.seeking) cur.watchedMax = Math.max(cur.watchedMax, t);
    const short = isShorts() || (d > 0 && d <= 90);
    const looped = cur.prevTime > d * 0.8 && t < 1.5 && d > 0;
    const atEnd = d > 0 && t >= d - 0.35;
    cur.prevTime = t;
    if ((looped || atEnd) && !cur.ended && cur.watchedMax > d * 0.6) {
      cur.ended = true;
      if (short ? settings.quizShorts : settings.breakMinutes > 0) startQuiz('end');
      return;
    }
    if (!short && settings.breakMinutes > 0 && !v.paused && cur.watchedMax - cur.lastBreakAt >= settings.breakMinutes * 60) {
      startQuiz('break');
      cur.lastBreakAt = t;
    }
  }
  requestAnimationFrame(tick);
  postIn('hello');
})();
