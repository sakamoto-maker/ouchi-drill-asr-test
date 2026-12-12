import { MODELS, MODEL_CACHE, MODEL_FILES, ML_DIR } from './core.mjs';

const modelRoot = new URL('./models/', import.meta.url).href;
const vendorRoot = new URL(ML_DIR, import.meta.url).href;
const localModels = new Set(Object.values(MODELS).flatMap(model =>
  MODEL_FILES.map(file => new URL(model.id + '/' + file, modelRoot).href)));
const post = (type, data = {}) => self.postMessage({ type, ...data });
const diagnose = (file, stage, details = {}) => post('diagnostic', { file, stage, ...details });
const errorText = error => error instanceof Error ? error.name + ': ' + error.message : String(error);
const fileName = url => url.replace(modelRoot, '').replace(vendorRoot, '');
const nativeFetch = self.fetch.bind(self);
let transcriber;

self.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, self.location.href).href;
  if (!localModels.has(url) && !url.startsWith(vendorRoot)) return nativeFetch(input, init);
  const file = fileName(url);
  diagnose(file, '取得要求', { status: null, bytes: null });
  try {
    const response = await nativeFetch(input, init);
    diagnose(file, response.ok ? '取得応答・本文待ち' : 'HTTPエラー', {
      status: response.status, bytes: Number(response.headers.get('content-length')) || null,
    });
    return response;
  } catch (error) {
    diagnose(file, '取得失敗', { detail: errorText(error) });
    throw error;
  }
};

async function prepareFiles(cache, keys) {
  let before = 0;
  for (const key of keys) {
    const file = fileName(key);
    diagnose(file, 'キャッシュ確認');
    let cached;
    try { cached = await cache?.match(key); }
    catch (error) { diagnose(file, 'キャッシュ読出し失敗', { detail: errorText(error) }); }
    if (cached) {
      before++;
      diagnose(file, 'キャッシュ再利用', { status: cached.status, bytes: Number(cached.headers.get('content-length')) || null });
      continue;
    }
    if (!cache) continue;

    // Cache the network response directly, before the library materializes the model bytes.
    // Cache.put consumes the body and does not require a second JS-sized model buffer.
    const response = await self.fetch(key);
    if (!response.ok) throw new Error(file + ' HTTP ' + response.status);
    diagnose(file, '本文取得・キャッシュ保存中');
    try {
      await cache.put(key, response);
      diagnose(file, 'キャッシュ保存済み');
    } catch (error) {
      diagnose(file, '本文取得またはキャッシュ保存失敗', { detail: errorText(error) });
      throw new Error(file + ' の取得・保存に失敗しました。' + errorText(error));
    }
  }
  return before;
}

function cacheAdapter(cache) {
  return {
    async match(key) {
      if (!cache || !localModels.has(key)) return undefined;
      try { return await cache.match(key); }
      catch (error) { diagnose(fileName(key), 'キャッシュ読出し失敗', { detail: errorText(error) }); return undefined; }
    },
    async put(key, response) {
      if (!cache || !localModels.has(key)) return;
      diagnose(fileName(key), 'ライブラリからキャッシュ保存中');
      try { await cache.put(key, response); }
      catch (error) { diagnose(fileName(key), 'キャッシュ保存失敗', { detail: errorText(error) }); throw error; }
    },
  };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      diagnose('transformers.min.js', '推論ライブラリ読込中');
      const { env, pipeline } = await import('./vendor/transformers.min.js');
      diagnose('transformers.min.js', '推論ライブラリ読込済み');
      env.allowLocalModels = true;
      env.allowRemoteModels = false;
      env.localModelPath = modelRoot;
      env.useBrowserCache = false;
      env.useFSCache = false;
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.proxy = false;
      env.backends.onnx.wasm.wasmPaths = data.phase3
        ? {
            mjs: new URL('./phase2/ort-wasm-simd-threaded.jsep.mjs', import.meta.url).href,
            wasm: new URL('./phase2/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href,
          }
        : vendorRoot;

      let cache;
      try { cache = await caches.open(MODEL_CACHE); }
      catch (error) { diagnose('Cache API', 'キャッシュを利用できません', { detail: errorText(error) }); }
      env.useCustomCache = Boolean(cache);
      env.customCache = cacheAdapter(cache);
      const model = MODELS[data.phase3 ? 'tiny' : data.model];
      const keys = MODEL_FILES.map(file => new URL(model.id + '/' + file, modelRoot).href);
      const cacheCount = async () => (await Promise.all(keys.map(key => env.customCache.match(key)))).filter(Boolean).length;
      const before = await prepareFiles(cache, keys);
      diagnose('ONNX / WASM', 'モデル読出し・セッション初期化中');
      let lastProgress = 0;
      const readFiles = new Set();
      transcriber = await pipeline('automatic-speech-recognition', model.id, {
        device: 'wasm', dtype: 'q8', local_files_only: true,
        progress_callback(event) {
          if (event.status === 'progress' && performance.now() - lastProgress < 100 && event.progress < 100) return;
          lastProgress = performance.now();
          const file = event.file && model.id + '/' + event.file;
          if (file && event.status === 'progress') diagnose(file, '推論用に読出し中', { bytes: event.loaded });
          if (file && event.status === 'done') {
            readFiles.add(event.file);
            diagnose(file, '推論用に読出し完了');
            if (MODEL_FILES.every(name => readFiles.has(name))) {
              diagnose('ONNX / WASM', '全ファイル読出し済み・セッション初期化待ち');
            }
          }
          post('progress', { file: event.file, loaded: event.loaded, total: event.total, state: event.status });
        },
      });
      diagnose('ONNX / WASM', 'セッション初期化完了');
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
    post('failed', { message: errorText(error).slice(0, 800) });
  }
};
