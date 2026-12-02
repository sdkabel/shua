// Merge word progress between the extension and the Shuā web app
// (sdkabel.github.io/shua), keeping the more practiced record of each word.
(() => {
  let page = {};
  try { page = JSON.parse(localStorage.getItem('shua.words') || '{}'); } catch {}
  chrome.storage.local.get(['words'], (r) => {
    const ext = r.words || {};
    const merged = { ...ext };
    for (const [w, rec] of Object.entries(page)) {
      const mine = merged[w];
      if (!mine || (rec.seen || 0) > (mine.seen || 0) || ((rec.seen || 0) === (mine.seen || 0) && (rec.last || 0) > (mine.last || 0))) merged[w] = rec;
    }
    chrome.storage.local.set({ words: merged });
    try { localStorage.setItem('shua.words', JSON.stringify(merged)); } catch {}
  });
})();
