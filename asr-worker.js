// Speech-to-text worker: runs Whisper in the browser with transformers.js.
// Input audio is mono Float32 at 16 kHz. Output: [{s, e, text}] segments.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm';

env.allowLocalModels = false;

const MODELS = { base: 'onnx-community/whisper-base', small: 'onnx-community/whisper-small' };
const SR = 16000;
let loaded = { key: null, asr: null };

async function getASR(model, wantGPU, id) {
  const key = `${model}:${wantGPU}`;
  if (loaded.key === key) return loaded.asr;
  loaded = { key: null, asr: null };
  const files = {};
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      let l = 0, t = 0;
      for (const [a, b] of Object.values(files)) { l += a; t += b; }
      postMessage({ type: 'download', id, progress: Math.round((l / t) * 100), mb: Math.round(t / 1e6) });
    }
  };
  let asr = null;
  let adapter = null;
  if (wantGPU && 'gpu' in navigator) { try { adapter = await navigator.gpu.requestAdapter(); } catch {} }
  if (adapter) {
    try {
      const f16 = adapter.features.has('shader-f16');
      asr = await pipeline('automatic-speech-recognition', MODELS[model], {
        device: 'webgpu',
        dtype: { encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' },
        progress_callback,
      });
    } catch (e) {
      // A failed WebGPU init can leave the runtime unusable; let the page
      // restart this worker in CPU-only mode.
      throw new Error('GPU_FAILED: ' + (e?.message || e));
    }
  }
  if (!asr) {
    asr = await pipeline('automatic-speech-recognition', MODELS[model], {
      device: 'wasm',
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      progress_callback,
    });
  }
  loaded = { key, asr };
  return asr;
}

// Split audio into pieces of at most ~28 s, cutting at the quietest point
// between 18 and 28 s so words are not chopped in half.
function splitAtSilence(audio) {
  const frame = SR / 20; // 50 ms
  const nFrames = Math.ceil(audio.length / frame);
  const rms = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    let sum = 0;
    const end = Math.min(audio.length, (f + 1) * frame);
    for (let i = f * frame; i < end; i++) sum += audio[i] * audio[i];
    rms[f] = Math.sqrt(sum / Math.max(1, end - f * frame));
  }
  const pieces = [];
  let start = 0;
  while (start < nFrames) {
    if (nFrames - start <= 28 * 20) { pieces.push([start, nFrames]); break; }
    let best = start + 28 * 20, bestVal = Infinity;
    for (let f = start + 18 * 20; f < start + 28 * 20; f++) {
      // Average over 300 ms to find a real pause, not a single quiet frame.
      let v = 0;
      for (let k = 0; k < 6; k++) v += rms[Math.min(nFrames - 1, f + k)];
      if (v < bestVal) { bestVal = v; best = f + 3; }
    }
    pieces.push([start, best]);
    start = best;
  }
  return pieces.map(([a, b]) => {
    let peak = 0;
    for (let f = a; f < b; f++) peak = Math.max(peak, rms[f]);
    return { start: a * frame, end: Math.min(audio.length, b * frame), peak };
  });
}

// Common Whisper hallucinations on silence or music in Chinese.
const HALLUCINATION = /字幕|订阅|訂閱|点赞|點贊|打赏|明镜|明鏡|Amara|感谢观看|謝謝觀看|谢谢观看|请不吝|下期再见|優優獨播/;

self.onmessage = async (ev) => {
  const { type, id, audio, model, gpu } = ev.data;
  if (type !== 'transcribe') return;
  try {
    postMessage({ type: 'status', id, text: 'Loading speech model…' });
    const asr = await getASR(model, gpu, id);
    const pieces = splitAtSilence(audio);
    const segments = [];
    for (let i = 0; i < pieces.length; i++) {
      postMessage({ type: 'progress', id, done: i, total: pieces.length });
      const p = pieces[i];
      if (p.peak < 0.01) continue; // silence
      const slice = audio.subarray(p.start, p.end);
      const out = await asr(slice, { language: 'chinese', task: 'transcribe', return_timestamps: true });
      const off = p.start / SR, pieceEnd = p.end / SR;
      const chunks = out.chunks?.length ? out.chunks : [{ timestamp: [0, null], text: out.text }];
      for (const c of chunks) {
        const text = (c.text || '').trim();
        if (!text || HALLUCINATION.test(text)) continue;
        const s = off + (c.timestamp?.[0] ?? 0);
        const e = c.timestamp?.[1] != null ? off + c.timestamp[1] : pieceEnd;
        const prev = segments[segments.length - 1];
        if (prev && prev.text === text) continue; // repeated hallucination
        segments.push({ s, e: Math.max(e, s + 0.5), text });
      }
    }
    postMessage({ type: 'progress', id, done: pieces.length, total: pieces.length });
    postMessage({ type: 'result', id, segments });
  } catch (e) {
    postMessage({ type: 'error', id, message: String(e?.message || e) });
  }
};
