const runtimeName = 'ort-wasm-simd-threaded.jsep';
const wasmURL = new URL('./vendor/' + runtimeName + '.wasm', import.meta.url);
const errorText = error => String(error);
async function step(stage, action) {
  const start = performance.now();
  self.postMessage({ stage, state: '開始' });
  try {
    const value = await action();
    self.postMessage({ stage, state: '成功', ms: Math.round(performance.now() - start),
      detail: typeof value === 'string' ? value : '' });
    return value;
  } catch (error) {
    self.postMessage({ stage, state: '失敗', ms: Math.round(performance.now() - start), detail: errorText(error) });
    throw error;
  }
}
self.onmessage = async ({ data: mode }) => {
  self.postMessage({ ready: true, environment: {
    crossOriginIsolated: self.crossOriginIsolated,
    isSecureContext: self.isSecureContext,
    SharedArrayBuffer: typeof SharedArrayBuffer,
    Atomics: typeof Atomics,
    WebAssembly: typeof WebAssembly,
  } });
  try {
    if (mode === 'memory' || typeof mode === 'object') {
      const { shared, maxMiB } = mode === 'memory' ? { shared: true, maxMiB: 4096 } : mode;
      const label = (shared ? '共有' : '非共有') + '線形メモリ確保（初期16 MiB、上限' + maxMiB + ' MiB）';
      await step(label, () => {
        const memory = new WebAssembly.Memory({ initial: 256, maximum: maxMiB * 16, shared });
        new Uint8Array(memory.buffer)[0] = 1;
        return memory.buffer.byteLength.toLocaleString() + ' B ｜ ' + Object.prototype.toString.call(memory.buffer);
      });
    } else {
      let response;
      await step('WASM取得', async () => {
        response = await fetch(wasmURL);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return 'HTTP ' + response.status + ' / ' + (response.headers.get('content-length') || 'サイズ不明') + ' B（ヘッダー）';
      });
      const compiled = await step('WASMコンパイル', () => {
        if (WebAssembly.compileStreaming && response.headers.get('content-type')?.includes('application/wasm')) {
          return WebAssembly.compileStreaming(response);
        }
        return response.arrayBuffer().then(bytes => WebAssembly.compile(bytes));
      });
      const { default: createRuntime } = await step('現行ランタイムローダー読込', () => import('./vendor/ort-wasm-simd-threaded.jsep.mjs'));
      const runtime = await step('WASMインスタンス化・Emscripten起動', () => new Promise((resolve, reject) => {
        // Use the existing loader's imports and memory, without recompiling the module.
        createRuntime({
          numThreads: 1,
          onAbort: reject,
          instantiateWasm(imports, receive) {
            try { receive(new WebAssembly.Instance(compiled, imports), compiled); }
            catch (error) { reject(error); }
          },
        }).then(resolve, reject);
      }));
      await step('ONNX Runtime CPU初期化（_OrtInit）', () => {
        const code = runtime._OrtInit(1, 2); // One thread, warning logging level.
        if (code !== 0) throw new Error('ONNX Runtime status ' + code);
        runtime.asyncInit?.();
      });
    }
    self.postMessage({ ok: true });
  } catch {
    self.postMessage({ ok: false });
  }
};
