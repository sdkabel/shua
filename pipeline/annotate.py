"""Word segmentation and dictionary annotation for Chinese transcripts.

Builds a vocabulary of {word: [pinyin, english, hsk_level, emoji]} using
the HSK word list first and CC-CEDICT as a fallback.
"""
import gzip
import json
import os
import re

import jieba
from pypinyin import lazy_pinyin, Style

from emoji_map import EMOJI

CJK = re.compile(r"[一-鿿]")

TONE_MARKS = {
    "a": "āáǎà", "e": "ēéěè", "i": "īíǐì",
    "o": "ōóǒò", "u": "ūúǔù", "ü": "ǖǘǚǜ",
}


def numeric_to_marks(syl):
    """Convert one CEDICT syllable like 'hao3' or 'lu:4' to 'hǎo' / 'lǜ'."""
    syl = syl.replace("u:", "ü").replace("v", "ü")
    m = re.match(r"^([a-zA-Zü]+)([1-5])$", syl)
    if not m:
        return syl
    base, tone = m.group(1), int(m.group(2))
    if tone == 5:
        return base
    low = base.lower()
    if not any(c in "aeiouü" for c in low):   # interjections like 'm2', 'ng4'
        return base
    # Placement rules: a/e take the mark; 'ou' marks o; else last vowel.
    if "a" in low:
        idx = low.index("a")
    elif "e" in low:
        idx = low.index("e")
    elif "ou" in low:
        idx = low.index("o")
    else:
        idx = max(i for i, c in enumerate(low) if c in "aeiouü")
    ch = low[idx]
    marked = TONE_MARKS[ch][tone - 1]
    if base[idx].isupper():
        marked = marked.upper()
    return base[:idx] + marked + base[idx + 1:]


def clean_defs(defs):
    """Pick short, learner-friendly English glosses from CEDICT definitions."""
    out = []
    for d in defs:
        if re.match(r"^(surname|variant of|old variant|see |CL:|used in|abbr\. for|Japanese variant|erhua variant)", d):
            continue
        d = re.sub(r"\[[^\]]*\]", "", d)          # drop embedded pinyin
        d = re.sub(r"\s*\(.*?\)\s*", " ", d).strip()  # drop parentheticals
        d = re.sub(r"\S+\|\S+", "", d).strip()       # drop trad|simp refs
        if d and d not in out:
            out.append(d)
    return out


# Plain-English glosses for grammar words whose dictionary entries confuse
# learners (CEDICT lists rare senses first for several of these).
OVERRIDES = {
    "的": ("de", "possessive/descriptive particle ('s, of)"),
    "了": ("le", "particle: completed action or change"),
    "吗": ("ma", "question particle (yes/no)"),
    "呢": ("ne", "particle: 'and…?' / ongoing action"),
    "吧": ("ba", "particle: suggestion ('let's…', '…right?')"),
    "啊": ("a", "particle: exclamation / softener"),
    "着": ("zhe", "particle: ongoing state (-ing)"),
    "过": ("guò", "to pass; particle: have done before"),
    "得": ("de", "particle linking verb to result/degree"),
    "地": ("de", "adverb particle (-ly); dì = ground"),
    "还": ("hái", "still; also; even more"),
    "都": ("dōu", "all; both; already"),
    "就": ("jiù", "right away; just; then"),
    "也": ("yě", "also; too"),
    "很": ("hěn", "very"),
    "是": ("shì", "to be; yes"),
    "在": ("zài", "at; in; (doing) right now"),
    "有": ("yǒu", "to have; there is"),
    "个": ("gè", "general measure word"),
    "行": ("xíng", "OK; capable; to walk"),
    "要": ("yào", "to want; will; need to"),
    "会": ("huì", "can (learned skill); will"),
    "能": ("néng", "can; be able to"),
    "想": ("xiǎng", "to think; to want to; to miss"),
    "说": ("shuō", "to say; to speak"),
    "这": ("zhè", "this"),
    "那": ("nà", "that; then"),
    "一下": ("yí xià", "a bit; give it a try"),
    "一个": ("yí gè", "one; a"),
    "一样": ("yí yàng", "the same; alike"),
    "不是": ("bú shì", "is not; no"),
    "不要": ("bú yào", "don't; don't want"),
    "不会": ("bú huì", "won't; can't"),
    "什么": ("shén me", "what"),
    "怎么": ("zěn me", "how; why"),
    "这样": ("zhè yàng", "like this; so"),
    "那个": ("nà ge", "that one; um… (filler)"),
    "这个": ("zhè ge", "this one"),
    "然后": ("rán hòu", "then; after that"),
    "就是": ("jiù shì", "exactly; that is; just"),
    "可以": ("kě yǐ", "can; may; not bad"),
    "嗯": ("ǹg", "mm-hm; uh"),
    "哈哈": ("hā hā", "haha"),
    "你好": ("nǐ hǎo", "hello"),
    "很多": ("hěn duō", "many; a lot of"),
    "长": ("cháng", "long; length (zhǎng: to grow)"),
    "种": ("zhǒng", "kind; type; (zhòng: to plant)"),
}


class Annotator:
    def __init__(self, cache_dir):
        self.hsk = {}
        self.cedict = {}
        self._load_hsk(os.path.join(cache_dir, "hsk.json"))
        self._load_cedict(os.path.join(cache_dir, "cedict.txt.gz"))
        jieba.setLogLevel(60)
        for w in self.hsk:
            jieba.add_word(w, freq=50000)

    def _load_hsk(self, path):
        for e in json.load(open(path, encoding="utf-8")):
            w = e["simplified"]
            levels = []
            for lv in e.get("level", []):
                kind, n = lv.split("-")
                n = int(n)
                # Map old HSK 1-6 and new HSK 1-7 onto one 1-7 scale.
                levels.append(n)
            lvl = min(levels) if levels else 9
            # Polyphones list several readings; pick the most common one
            # (pypinyin's default) so 还 is hái and 都 is dōu.
            common = " ".join(lazy_pinyin(w, style=Style.TONE))
            form = next((f for f in e["forms"]
                         if f["transcriptions"]["pinyin"].lower() == common), e["forms"][0])
            meanings = [m for m in form.get("meanings", []) if not m.startswith("surname")]
            prev = self.hsk.get(w)
            if prev and prev[2] <= lvl:
                continue
            # Pinyin is stored with spaces between syllables ("nǐ hǎo") so the
            # app can build tone-pair distractors syllable by syllable.
            self.hsk[w] = [
                form["transcriptions"]["pinyin"].lower(),
                "; ".join(clean_defs(meanings)[:3]),
                lvl,
            ]

    def _load_cedict(self, path):
        with gzip.open(path, "rt", encoding="utf-8") as f:
            for line in f:
                if line.startswith("#"):
                    continue
                m = re.match(r"^(\S+) (\S+) \[([^\]]+)\] /(.*)/$", line.strip())
                if not m:
                    continue
                trad, simp, py, defs = m.groups()
                defs = clean_defs(defs.split("/"))
                if not defs:
                    continue
                pinyin = " ".join(numeric_to_marks(s) for s in py.split())
                # Prefer lowercase-pinyin entries (proper nouns are capitalized).
                existing = self.cedict.get(simp)
                is_proper = py[:1].isupper()
                if existing is None or (existing[2] and not is_proper):
                    self.cedict[simp] = [pinyin, "; ".join(defs[:3]), is_proper]

    def lookup(self, word):
        """Return [pinyin, english, level, emoji] or None."""
        if word in OVERRIDES:
            py, en = OVERRIDES[word]
            lvl = self.hsk.get(word, [0, 0, 9])[2]
            return [py, en, lvl, EMOJI.get(word, "")]
        if word in self.hsk:
            py, en, lvl = self.hsk[word]
            if not en and word in self.cedict:
                en = self.cedict[word][1]
            return [py, en, lvl, EMOJI.get(word, "")]
        if word in self.cedict:
            py, en, _ = self.cedict[word]
            return [py.lower(), en, 9, EMOJI.get(word, "")]
        return None

    def segment(self, text):
        """Split a line into tokens. Unknown multi-char tokens fall back to
        known sub-words or single characters so everything is glossable."""
        tokens = []
        for tok in jieba.cut(text):
            tok = tok.strip()
            if not tok:
                continue
            if not CJK.search(tok) or self.lookup(tok):
                tokens.append(tok)
                continue
            # Unknown CJK token (often a name or slang): split greedily.
            i = 0
            while i < len(tok):
                for j in range(min(len(tok), i + 4), i, -1):
                    if self.lookup(tok[i:j]) or j == i + 1:
                        tokens.append(tok[i:j])
                        i = j
                        break
        return tokens

    def context_pinyin(self, word):
        return "".join(lazy_pinyin(word, style=Style.TONE))
