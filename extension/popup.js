const DEFAULTS = { enabled: true, yt: true, bili: true, subs: true, pinyin: true, hideNative: true, autoCaptions: true, quizShorts: true, breakMinutes: 3, quizCount: 2 };
const $ = (s) => document.querySelector(s);
let settings = { ...DEFAULTS };

chrome.storage.local.get(['settings', 'words', 'stats'], async (r) => {
  settings = { ...DEFAULTS, ...(r.settings || {}) };
  for (const [k, v] of Object.entries(settings)) {
    const input = document.getElementById(k);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = !!v; else input.value = String(v);
    input.onchange = () => {
      settings[k] = input.type === 'checkbox' ? input.checked : +input.value;
      chrome.storage.local.set({ settings });
    };
  }
  const words = r.words || {}, st = r.stats || {};
  const list = Object.entries(words).sort((a, b) => (b[1].last || 0) - (a[1].last || 0));
  const known = list.filter(([, w]) => (w.box || 0) >= 3).length;
  const acc = st.answered ? Math.round((st.correct / st.answered) * 100) : 0;
  $('#stats').innerHTML = `<span>📗 ${known} known</span><span>📝 ${list.length} practiced</span><span>🔥 ${st.streak || 0} (best ${st.best || 0})</span><span>${acc}% correct</span>`;
  await ShuaEngine.loadDict();
  const ul = $('#words');
  if (!list.length) ul.innerHTML = '<li class="muted">Answer some quizzes and your words show up here.</li>';
  for (const [w, rec] of list.slice(0, 300)) {
    const e = ShuaEngine.entry(w);
    if (!e) continue;
    const li = document.createElement('li');
    const dots = [1, 2, 3, 4, 5].map((i) => `<span class="${i <= rec.box ? '' : 'off'}">●</span>`).join('');
    li.innerHTML = `<span class="w-zh zh"></span><div class="w-mid"><div class="w-py"></div><div class="w-en"></div></div><span class="dots">${dots}</span>`;
    li.querySelector('.w-zh').textContent = w;
    li.querySelector('.w-py').textContent = ShuaEngine.pyJoin(e[0]);
    li.querySelector('.w-en').textContent = e[1];
    ul.append(li);
  }
});

document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
}));
