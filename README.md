# Shuā 刷

Scroll Chinese videos and learn the words in them. You save short clips from Douyin, Bilibili, Xiaohongshu or anywhere else. Shuā transcribes them on your device and shows them as a swipeable feed with synced pinyin subtitles. Quick quizzes built from the words you just heard are mixed in between the videos.

**App:** https://sdkabel.github.io/shua/

## Chrome extension (YouTube + Bilibili)

`extension/` is a Chrome extension that brings the same subtitles and quizzes to YouTube (including Shorts) and Bilibili while you browse them normally. Install steps: https://sdkabel.github.io/shua/extension.html

- **Subtitles:** it reads the Chinese subtitle file the site already sends to the browser (YouTube captions; Bilibili AI subtitles, which require being logged in). On YouTube it switches on a Chinese caption track when one exists. If no file is caught, it falls back to reading the on-screen subtitles.
- **Quiz breaks:** after each Short plays through once, and every few minutes on longer videos (configurable). Listening questions replay the line from the video.
- **Progress:** stored in `chrome.storage`. It merges with the web app's progress when you open the web app in the same browser.
- **Packaging:** after changing `extension/` (or `data/dict.json`, which must be copied to `extension/dict.json`), rebuild `shua-extension.zip` with `cd extension && zip -r ../shua-extension.zip .`

## How it works

- **Transcription runs in your browser.** OpenAI's Whisper model runs on-device through [transformers.js](https://github.com/huggingface/transformers.js). The model downloads once (about 80 MB for Fast, 250 MB for Accurate) and is cached after that. Clips never leave the device.
- **Words come from a built-in dictionary.** `data/dict.json` holds about 113,000 words with pinyin, English and HSK level, built from CC-CEDICT and the complete HSK vocabulary list. Each line is split into words with bidirectional maximum matching.
- **The quizzes:** picture → word, word → picture, meaning, pinyin and tones, listen-and-pick, fill-the-gap, and English → Chinese. Listening quizzes replay the exact line from the clip, with a 🐢 slow option.
- **Spaced review:** each word moves through five boxes (10 min → 1 day → 3 days → 8 days → 21 days). A word in box 3 or higher counts as known. A missed word drops to box 0 and returns within a few cards.
- **Storage:** clips live in IndexedDB and word progress in localStorage, all on the device. Nothing is sent to a server.

## Files

| File | What it does |
|---|---|
| `index.html`, `app.css`, `app.js` | The app: feed, subtitles, quizzes, spaced review, settings |
| `asr-worker.js` | Web Worker that runs Whisper (WebGPU when available, otherwise WASM) |
| `sw.js`, `manifest.webmanifest` | Offline support, home-screen install, Android share target |
| `data/dict.json` | Generated dictionary (don't edit by hand) |
| `pipeline/` | Python scripts that build `data/dict.json` |

## Rebuilding the dictionary

```
pip install requests jieba pypinyin
python pipeline/build_dict.py
```

Edit `pipeline/emoji_map.py` to add picture-quiz words, and `OVERRIDES` in `pipeline/annotate.py` to fix a reading or gloss.

## Credits

- CC-CEDICT, licensed CC BY-SA 4.0 (MDBG)
- complete-hsk-vocabulary by drkameleon (MIT)
- Whisper (OpenAI) via transformers.js (Hugging Face)
