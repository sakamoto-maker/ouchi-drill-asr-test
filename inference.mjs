import { env, pipeline } from './vendor/transformers.min.js';
import { MODELS, MODEL_CACHE, MODEL_FILES, ML_DIR } from './core.mjs';

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL('./models/', import.meta.url).href;
env.useBrowserCache = false;
env.useFSCache = false;
env.useCustomCache = true;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;
env.backends.onnx.wasm.wasmPaths = new URL(ML_DIR, import.meta.url).href;

const localModels = new Set(Object.values(MODELS).flatMap(model =>
  MODEL_FILES.map(file => new URL(model.id + '/' + file, env.localModelPath).href)));
const post = (type, data = {}) => self.postMessage({ type, ...data });
let transcriber;

function cacheAdapter(cache) {
  return {
    async match(key) {
      if (!cache || !localModels.has(key)) return undefined;
      try { return await cache.match(key); } catch { return undefined; }
    },
    async put(key, response) {
      if (!cache || !localModels.has(key)) return;
      await cache.put(key, response);
    },
  };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      let cache;
      try { cache = await caches.open(MODEL_CACHE); } catch { /* In-memory inference is still available. */ }
      env.customCache = cacheAdapter(cache);
      const model = MODELS[data.model];
      const keys = MODEL_FILES.map(file => new URL(model.id + '/' + file, env.localModelPath).href);
      const cacheCount = async () => (await Promise.all(keys.map(key => env.customCache.match(key)))).filter(Boolean).length;
      const before = await cacheCount();
      let lastProgress = 0;
      transcriber = await pipeline('automatic-speech-recognition', model.id, {
        device: 'wasm', dtype: 'q8', local_files_only: true,
        progress_callback(event) {
          if (event.status === 'progress' && performance.now() - lastProgress < 100 && event.progress < 100) return;
          lastProgress = performance.now();
          post('progress', { file: event.file, loaded: event.loaded, total: event.total, state: event.status });
        },
      });
      post('loaded', { before, after: await cacheCount(), cacheAvailable: Boolean(cache), files: keys.length });
    } else if (data.type === 'recognize' && transcriber) {
      const begin = performance.now();
      const result = await transcriber(data.pcm, {
        language: 'japanese', task: 'transcribe', return_timestamps: false,
        do_sample: false, num_beams: 1, max_new_tokens: 80,
      });
      post('recognized', { text: result.text.trim(), ms: performance.now() - begin });
    } else {
      throw new Error('モデルが読み込まれていません。');
    }
  } catch (error) {
    post('failed', { message: String(error.message || error).slice(0, 300) });
  }
};
