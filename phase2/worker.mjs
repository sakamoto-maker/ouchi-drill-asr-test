import { MODEL_CACHE, MODEL_FILES, MODELS } from '../core.mjs';

const runtime = './ort-wasm-simd-threaded.jsep';
const wasmURL = new URL(runtime + '.wasm', import.meta.url);
const loaderURL = new URL(runtime + '.mjs', import.meta.url);
const modelRoot = new URL('../models/', import.meta.url).href;
const model = MODELS.tiny.id;
const cacheKeys = MODEL_FILES.map(file => new URL(model + '/' + file, modelRoot).href);
let transcriber;

async function boot() {
  const { default: create } = await import(loaderURL.href);
  const module = await create({ numThreads: 1, locateFile: () => wasmURL.href });
  const code = module._OrtInit(1, 2);
  if (code) throw new Error('ONNX Runtime status ' + code);
  module.asyncInit?.();
  return 'WASM CPU初期化成功、線形メモリ ' + module.HEAPU8.byteLength.toLocaleString('ja-JP') + ' B';
}

async function load() {
  const { env, pipeline } = await import('../vendor/transformers.min.js');
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = modelRoot;
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useCustomCache = true;
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.wasmPaths = { mjs: loaderURL.href, wasm: wasmURL.href };

  const hits = new Set();
  env.customCache = {
    async match(key) {
      if (!cacheKeys.includes(key) || !self.caches) return;
      try {
        const hit = await caches.match(key, { cacheName: MODEL_CACHE });
        if (hit) hits.add(key);
        return hit;
      } catch {
        // Cache Storage may be unavailable in private browsing.
      }
    },
    async put() {}, // Read the existing cache without creating or modifying entries.
  };
  transcriber = await pipeline('automatic-speech-recognition', model, {
    device: 'wasm', dtype: 'q8', local_files_only: true,
  });
  return 'tiny初期化成功、既存モデルキャッシュ読出し ' + hits.size + '/7';
}

self.onmessage = async ({ data }) => {
  const started = performance.now();
  try {
    let message;
    if (data.type === 'boot') message = await boot();
    if (data.type === 'model') message = await load();
    if (data.type === 'recognize') {
      const result = await transcriber(data.pcm, {
        language: 'japanese', task: 'transcribe', return_timestamps: false,
        do_sample: false, num_beams: 1, max_new_tokens: 80,
      });
      self.postMessage({ ok: true, transcript: result.text.trim(), ms: Math.round(performance.now() - started) });
      return;
    }
    self.postMessage({ ok: true, message, ms: Math.round(performance.now() - started) });
  } catch (error) {
    self.postMessage({ ok: false, message: String(error), ms: Math.round(performance.now() - started) });
  }
};
