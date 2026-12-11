const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const status = document.querySelector('#status');
const results = document.querySelector('#results');
let worker, timeout, row;
let memoryPassed = false;

function release() {
  clearTimeout(timeout);
  worker?.terminate();
  worker = null;
}
function finish(message) {
  release();
  status.textContent = message;
  start.disabled = false;
  stop.disabled = true;
}
function run(mode) {
  const label = mode === 'memory' ? '共有メモリ用Worker' : 'ランタイム用Worker';
  row = document.createElement('li');
  row.textContent = label + 'を起動中';
  results.append(row);
  const began = performance.now();
  const fail = message => {
    row.textContent += ' ｜ 失敗 ｜ ' + (performance.now() - began).toFixed(0) + ' ms ｜ ' + message;
    finish('診断を終了しました。');
  };
  try { worker = new Worker(new URL('./wasm-diagnostic-worker.mjs', import.meta.url), { type: 'module' }); }
  catch (error) { fail(String(error)); return; }
  worker.onerror = event => fail(event.message || 'Workerエラー。SafariがWorkerを停止した可能性があります。');
  worker.onmessageerror = () => fail('Workerの診断結果を受信できませんでした。');
  timeout = setTimeout(() => fail('90秒以内に完了しませんでした。'), 90000);
  worker.onmessage = ({ data }) => {
    if (data.ready) {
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
    if (mode === 'memory') {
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

start.onclick = () => {
  results.replaceChildren();
  start.disabled = true;
  stop.disabled = false;
  status.textContent = '診断中…';
  run('memory');
};
stop.onclick = () => finish('診断を中止しました。');
window.addEventListener('pagehide', () => finish('診断を終了しました。'));
