const start = document.querySelector('#start');
const matrix = document.querySelector('#matrix');
const stop = document.querySelector('#stop');
const status = document.querySelector('#status');
const results = document.querySelector('#results');
let worker, timeout, row;
let memoryPassed = false;
const ceilings = [128, 256, 512, 1024, 2048];
const memoryCases = [true, false].flatMap(shared => ceilings.map(maxMiB => ({ shared, maxMiB })));
const envText = values => Object.entries(values).map(([name, value]) => name + '=' + value).join(' ｜ ');
document.querySelector('#page-env').textContent = 'ページ環境 ' + envText({
  crossOriginIsolated: self.crossOriginIsolated,
  isSecureContext: self.isSecureContext,
  SharedArrayBuffer: typeof SharedArrayBuffer,
  WebAssembly: typeof WebAssembly,
});

function release() {
  clearTimeout(timeout);
  worker?.terminate();
  worker = null;
}
function finish(message) {
  release();
  status.textContent = message;
  start.disabled = false;
  matrix.disabled = false;
  stop.disabled = true;
}
function run(mode, onMatrixResult) {
  const label = onMatrixResult
    ? (mode.shared ? '共有' : '非共有') + '・上限 ' + mode.maxMiB + ' MiB 用Worker'
    : mode === 'memory' ? '共有メモリ用Worker' : 'ランタイム用Worker';
  row = document.createElement('li');
  row.textContent = label + 'を起動中';
  results.append(row);
  const began = performance.now();
  const fail = message => {
    row.textContent += ' ｜ 失敗 ｜ ' + (performance.now() - began).toFixed(0) + ' ms ｜ ' + message;
    if (onMatrixResult) { release(); onMatrixResult(false); }
    else finish('診断を終了しました。');
  };
  try { worker = new Worker(new URL('./wasm-diagnostic-worker.mjs', import.meta.url), { type: 'module' }); }
  catch (error) { fail(String(error)); return; }
  worker.onerror = event => fail(event.message || 'Workerエラー。SafariがWorkerを停止した可能性があります。');
  worker.onmessageerror = () => fail('Workerの診断結果を受信できませんでした。');
  const seconds = onMatrixResult ? 10 : 90;
  timeout = setTimeout(() => fail(seconds + '秒以内に完了しませんでした。'), seconds * 1000);
  worker.onmessage = ({ data }) => {
    if (data.ready) {
      document.querySelector('#worker-env').textContent = 'Worker環境 ' + envText(data.environment);
      row.textContent = label + ' ｜ 成功 ｜ ' + (performance.now() - began).toFixed(0) + ' ms';
      return;
    }
    if (data.stage) {
      if (data.state === '開始') {
        row = document.createElement('li');
        results.append(row);
      }
      row.textContent = [data.stage, data.state, data.ms == null ? '' : data.ms + ' ms', data.detail].filter(Boolean).join(' ｜ ');
      return;
    }
    release();
    if (onMatrixResult) onMatrixResult(data.ok);
    else if (mode === 'memory') {
      memoryPassed = data.ok;
      run('runtime');
    } else {
      finish(data.ok
        ? (memoryPassed ? '診断完了。共有メモリとWASMランタイムが起動しました。' : 'ランタイムは起動しました。独立した共有メモリ確認は失敗しました。')
        : 'WASMランタイム単体の起動に失敗しました。');
    }
  };
  worker.postMessage(mode);
}

function begin() {
  results.replaceChildren();
  document.querySelector('#worker-env').textContent = '';
  start.disabled = true;
  matrix.disabled = true;
  stop.disabled = false;
  status.textContent = '診断中…';
}

start.onclick = () => {
  begin();
  run('memory');
};
matrix.onclick = () => {
  begin();
  let index = 0;
  let passed = 0;
  const next = () => {
    if (index === memoryCases.length) {
      finish('比較完了。成功 ' + passed + '/10、失敗 ' + (10 - passed) + '/10。');
      return;
    }
    status.textContent = 'メモリ比較中 ' + (index + 1) + '/10';
    run(memoryCases[index++], ok => {
      if (ok) passed++;
      next();
    });
  };
  next();
};
stop.onclick = () => finish('診断を中止しました。');
window.addEventListener('pagehide', () => finish('診断を終了しました。'));
