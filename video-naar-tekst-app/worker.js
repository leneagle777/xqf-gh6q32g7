// Runs Whisper speech recognition off the main thread, entirely on this device.
// Only the model files are downloaded (once) from Hugging Face; audio never leaves the device.
import { pipeline, env } from './lib/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL('./lib/', self.location.href).href; // self-hosted runtime, no CDN
if (typeof caches === 'undefined') env.useBrowserCache = false;

// Pinned model versions (Hugging Face commit), so a changed model is never loaded silently.
const REVISION = {
  'onnx-community/whisper-small': 'main',
  'onnx-community/whisper-base': 'main',
};

let pipe = null, key = null;
const post = m => self.postMessage(m);

self.onmessage = async ({ data }) => {
  try {
    if (!(data.model in REVISION)) throw new Error('Onbekend model');
    let gpu = false;
    try { gpu = !!(self.navigator.gpu && await self.navigator.gpu.requestAdapter()); } catch (e) {}

    if (key !== data.model + gpu) {
      if (pipe && pipe.dispose) { try { await pipe.dispose(); } catch (e) {} }
      pipe = null;
      const files = {};
      const progress_callback = p => {
        if (p.status === 'progress' && p.total) {
          files[p.file] = [p.loaded, p.total];
          let l = 0, t = 0;
          for (const k in files) { l += files[k][0]; t += files[k][1]; }
          post({ type: 'dl', loaded: l, total: t });
        }
      };
      post({ type: 'loading' });
      const load = opts => pipeline('automatic-speech-recognition', data.model, { revision: REVISION[data.model], progress_callback, ...opts });
      if (gpu) {
        try { pipe = await load({ device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } }); }
        catch (e) { gpu = false; }
      }
      if (!pipe) pipe = await load({ device: 'wasm', dtype: 'q8' });
      key = data.model + gpu;
    }

    post({ type: 'working', gpu });
    const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: 'transcribe' };
    if (data.lang) opts.language = data.lang;
    const res = await pipe(data.audio, opts);
    post({ type: 'done', text: res.text, chunks: res.chunks || [] });
  } catch (e) {
    post({ type: 'error', message: String((e && e.message) || e) });
  }
};
