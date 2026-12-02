// Runs in the page's own JavaScript world (not the isolated extension world).
// It only observes subtitle files that the site's player already downloads
// for the viewer, and asks the YouTube player to show a Chinese caption track
// when one exists. Data is passed to content.js with window.postMessage.
(() => {
  if (window.__shuaHook) return;
  window.__shuaHook = true;

  // Subtitle data can arrive before content.js is listening, so keep recent
  // messages and replay them when it says hello.
  const queue = [];
  const post = (type, data) => {
    const msg = { __shua: 1, dir: 'out', type, ...data };
    if (type === 'resp') { queue.push(msg); if (queue.length > 20) queue.shift(); }
    window.postMessage(msg, '*');
  };
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return String(u); } };
  const WATCH = /\/api\/timedtext|aisubtitle\.hdslb\.com|hdslb\.com\/bfs\/(ai_)?subtitle\/|\/x\/player\/(wbi\/)?v2\?/;

  const ofetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await ofetch.apply(this, arguments);
    try {
      const u = typeof input === 'string' ? input : input && input.url;
      if (u && WATCH.test(u)) res.clone().text().then((t) => post('resp', { url: abs(u), body: t })).catch(() => {});
    } catch {}
    return res;
  };

  const oopen = XMLHttpRequest.prototype.open;
  const osend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__shuaUrl = u; return oopen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    const u = this.__shuaUrl && String(this.__shuaUrl);
    if (u && WATCH.test(u)) {
      this.addEventListener('load', () => {
        try {
          let t = null;
          if (this.responseType === '' || this.responseType === 'text') t = this.responseText;
          else if (this.responseType === 'json') t = JSON.stringify(this.response);
          if (t) post('resp', { url: abs(u), body: t });
        } catch {}
      });
    }
    return osend.apply(this, arguments);
  };

  // ---- YouTube: switch on the best Chinese caption track, if the video has one.
  function ytPlayer() {
    if (location.pathname.startsWith('/shorts')) return document.querySelector('#shorts-player');
    return document.querySelector('#movie_player');
  }
  function rank(t) {
    const c = String(t.languageCode || '').toLowerCase();
    if (!c.startsWith('zh')) return 99;
    let r = c === 'zh-hans' || c === 'zh-cn' || c === 'zh-sg' ? 0 : c === 'zh' ? 1 : 2;
    if (t.kind === 'asr') r += 3;
    return r;
  }
  function ytEnableChinese(reqId) {
    const p = ytPlayer();
    if (!p || typeof p.getOption !== 'function') { post('yt-tracks', { reqId, ready: false }); return; }
    try { p.loadModule && p.loadModule('captions'); } catch {}
    let list = [];
    try { list = p.getOption('captions', 'tracklist') || []; } catch {}
    if (!list.length) {
      try {
        const tr = p.getPlayerResponse && p.getPlayerResponse();
        list = ((tr && tr.captions && tr.captions.playerCaptionsTracklistRenderer && tr.captions.playerCaptionsTracklistRenderer.captionTracks) || [])
          .map((t) => ({ languageCode: t.languageCode, kind: t.kind, vss_id: t.vssId }));
      } catch {}
    }
    let vid = null;
    try { vid = p.getVideoData && p.getVideoData().video_id; } catch {}
    const best = list.slice().sort((a, b) => rank(a) - rank(b))[0];
    if (!best || rank(best) >= 99) { post('yt-tracks', { reqId, ready: true, ok: false, vid, langs: list.map((t) => t.languageCode) }); return; }
    let cur = null;
    try { cur = p.getOption('captions', 'track'); } catch {}
    if (!cur || cur.languageCode !== best.languageCode || cur.kind !== best.kind) {
      try { p.setOption('captions', 'track', best); }
      catch { try { p.setOption('captions', 'track', { languageCode: best.languageCode }); } catch {} }
    }
    post('yt-tracks', { reqId, ready: true, ok: true, vid, lang: best.languageCode });
  }

  // ---- Bilibili: download the subtitle file the player lists for this video.
  async function fetchText(url) {
    try { const r = await ofetch(url, { credentials: 'omit' }); post('resp', { url, body: await r.text() }); }
    catch (e) { post('fetch-failed', { url, error: String(e) }); }
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || !d.__shua || d.dir !== 'in') return;
    if (d.type === 'hello') queue.forEach((m) => window.postMessage(m, '*'));
    if (d.type === 'yt-enable-zh') ytEnableChinese(d.reqId);
    if (d.type === 'fetch-subtitle') fetchText(d.url);
  });
})();
