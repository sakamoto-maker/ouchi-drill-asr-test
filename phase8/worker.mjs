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
let pcm;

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
    stage = '合成音声の準備';
    const cached = await (await caches.open(cacheName)).match(here('./sample-aka.f32'));
    if (!cached) throw new Error('合成音声のキャッシュがありません。');
    const bytes = pcm ? null : await cached.arrayBuffer();
    started = performance.now();
    // The fixture is the exact little-endian 16 kHz mono PCM from ASR-P7.
    if (!pcm) {
      if (bytes.byteLength !== 96000) throw new Error('合成音声のサイズが一致しません。');
      pcm = new Float32Array(24000);
      const view = new DataView(bytes);
      for (let i = 0; i < pcm.length; i++) pcm[i] = view.getFloat32(i * 4, true);
    }
    const conversionMs = bytes ? elapsed(started) : 0;
    for (let i = 1; i <= data.count; i++) {
      stage = '推論 ' + i + '/' + data.count;
      started = performance.now();
      const result = await transcribe(pcm, {
        language: 'japanese', task: 'transcribe', return_timestamps: false,
        do_sample: false, num_beams: 1, max_new_tokens: 80,
      });
      self.postMessage({
        type: 'result', index: i, count: data.count, text: result.text.trim(),
        ms: elapsed(started), started: performance.timeOrigin + started,
        conversionMs: i === 1 ? conversionMs : 0, heap: heap(),
      });
    }
  } catch (error) {
    self.postMessage({ type: 'error', stage, detail: String(error), heap: heap() });
  }
};
