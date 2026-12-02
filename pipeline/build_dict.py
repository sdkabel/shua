"""Build data/dict.json for the Shuā app.

Output: {"w": {word: [pinyin, english, level, emoji]}, "t2s": {trad: simp}}
level is the HSK level 1-7 (9 = not in HSK). Sources: complete-hsk-vocabulary
(MIT) and CC-CEDICT (CC BY-SA 4.0).
"""
import gzip, json, os, re, sys, time
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CACHE = os.path.join(ROOT, ".cache")
sys.path.insert(0, HERE)
from annotate import Annotator, OVERRIDES  # noqa: E402

TOP_N = 45000

FILES = {
    "hsk.json": "https://raw.githubusercontent.com/drkameleon/complete-hsk-vocabulary/main/complete.json",
    "cedict.txt.gz": "https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz",
}

def main():
    os.makedirs(CACHE, exist_ok=True)
    for name, url in FILES.items():
        p = os.path.join(CACHE, name)
        if not os.path.exists(p):
            open(p, "wb").write(requests.get(url, timeout=120).content)
    ann = Annotator(CACHE)
    # Keep the dictionary small enough to load fast on a phone: every HSK
    # word, every single character, plus the most frequent CEDICT words by
    # jieba's corpus frequency.
    import jieba
    freq = {}
    with open(os.path.join(os.path.dirname(jieba.__file__), "dict.txt"), encoding="utf-8") as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 2:
                freq[parts[0]] = int(parts[1])
    common = set(sorted((w for w in ann.cedict if w in freq), key=lambda w: -freq[w])[:TOP_N])
    keep = set(ann.hsk) | set(OVERRIDES) | {w for w in ann.cedict if len(w) == 1} | common
    words = {}
    for w in keep:
        if len(w) > 6:
            continue
        e = ann.lookup(w)
        if not e or not e[1]:
            continue
        py, en, lvl, emo = e
        en = "; ".join(en.split("; ")[:2])[:70]
        words[w] = [py, en, lvl, emo] if emo else [py, en, lvl]
    # Traditional -> simplified character map (single chars only).
    t2s = {}
    with gzip.open(os.path.join(CACHE, "cedict.txt.gz"), "rt", encoding="utf-8") as f:
        for line in f:
            m = re.match(r"^(\S) (\S) \[", line)
            if m and m.group(1) != m.group(2) and m.group(1) not in t2s:
                t2s[m.group(1)] = m.group(2)
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    out = {"w": words, "t2s": t2s, "built": time.strftime("%Y-%m-%d")}
    path = os.path.join(ROOT, "data", "dict.json")
    json.dump(out, open(path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(len(words), "words,", len(t2s), "t2s;", os.path.getsize(path) // 1024, "KB")

if __name__ == "__main__":
    main()
