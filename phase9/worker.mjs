import { cacheName, here, model, models } from './manifest.mjs';

let memory;
const Memory = WebAssembly.Memory;
WebAssembly.Memory = new Proxy(Memory, {
  construct(target, args) {
    const instance = new target(...args);
    if (args[0]?.shared && args[0]?.maximum === 8192) memory = instance;
    return instance;
  },
});

const heap = () => memory?.buffer.byteLength ?? null;
const elapsed = started => Math.round(performance.now() - started);
let transcribe;

async function initialize() {
  const cache = await caches.open(cacheName);
  const locations = new Map(models);
  const { env, pipeline } = await import(here('../vendor/transformers.min.js'));
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = here('../models/');
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useCustomCache = true;
  env.customCache = {
    async match(key) {
      const url = locations.get(key);
      if (!url) throw new Error('未登録のモデル資産: ' + key);
      const response = await cache.match(url);
      if (!response) throw new Error('専用キャッシュにありません: ' + new URL(url).pathname);
      return response;
    },
    async put() {},
  };
  const wasm = env.backends.onnx.wasm;
  wasm.numThreads = 1;
  wasm.proxy = false;
  const runtime = here('../phase2/ort-wasm-simd-threaded.jsep');
  wasm.wasmPaths = { mjs: runtime + '.mjs', wasm: runtime + '.wasm' };
  transcribe = await pipeline('automatic-speech-recognition', model, {
    device: 'wasm', local_files_only: true,
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
  });
}

self.onmessage = async ({ data }) => {
  let stage = 'モデル初期化';
  let started = performance.now();
  try {
    if (data.type === 'init') {
      await initialize();
      self.postMessage({ type: 'init', ms: elapsed(started), heap: heap() });
      return;
    }
    stage = '推論';
    started = performance.now();
    const result = await transcribe(data.pcm, {
      language: 'japanese', task: 'transcribe', return_timestamps: false,
      do_sample: false, num_beams: 1, max_new_tokens: 80,
    });
    self.postMessage({ type: 'result', text: result.text.trim(), ms: elapsed(started),
      started: performance.timeOrigin + started, heap: heap() });
  } catch (error) {
    self.postMessage({ type: 'error', stage, detail: String(error), heap: heap() });
  }
};
