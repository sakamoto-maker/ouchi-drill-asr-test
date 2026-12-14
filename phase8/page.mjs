import { cacheName, here, models, program, version } from './manifest.mjs';

const get = id => document.getElementById(id);
const status = get('status');
const report = get('report');
const runButtons = [...document.querySelectorAll('[data-count]')];
const marker = 'ouchi-asr-phase8-v1-operation';
const expected = '赤です';
const heap = value => value == null ? '取得不可' : (value / 1048576).toFixed(2) + ' MiB';
const mode = () => navigator.onLine ? 'オンライン' : 'オフライン';
let cache, worker, timer;
let busy = false, cached = false, initialized = false, cold = true;
let correct = 0;
let operation = '';
let sessionCheck = '利用可';

function storedStep(value) {
  try {
    if (value === undefined) return sessionStorage.getItem(marker);
    if (value) sessionStorage.setItem(marker, value);
    else sessionStorage.removeItem(marker);
  } catch {
    sessionCheck = '取得不可';
  }
}

function log(message) {
  report.value += message + '\n';
  report.scrollTop = report.scrollHeight;
}

function update() {
  get('prepare').disabled = !cache || busy || !navigator.onLine;
  get('init').disabled = !cached || busy || initialized;
  get('stop').disabled = !worker;
  for (const button of runButtons) button.disabled = !initialized || busy;
  get('network').textContent = mode() + (navigator.serviceWorker?.controller ? ' · オフライン再読込用の制御あり' : ' · オフライン再読込用の制御なし');
}

function finish(message) {
  clearTimeout(timer);
  busy = false;
  operation = '';
  storedStep('');
  status.textContent = message;
  update();
}

function terminate() {
  worker?.terminate();
  worker = undefined;
  initialized = false;
}

function fail(stage, detail) {
  log('失敗 ｜ ' + stage + ' ｜ ' + detail);
  terminate();
  finish(stage + 'で失敗。計測結果に詳細を表示しました。');
}

async function countPresent(urls) {
  let count = 0;
  for (const url of urls) if (await cache.match(url)) count++;
  return count;
}

async function inspect() {
  const modelCount = await countPresent(models.map(([, url]) => url));
  const programCount = await countPresent(program.map(here));
  cached = modelCount === models.length && programCount === program.length;
  const summary = 'モデル ' + modelCount + '/' + models.length + ' ｜ プログラム・合成音声 ' + programCount + '/' + program.length;
  get('cache').textContent = summary;
  update();
  return summary;
}

get('prepare').onclick = async () => {
  busy = true;
  update();
  let current;
  let modelMs = 0;
  let downloads = 0;
  const started = performance.now();
  try {
    for (const [url, modelFile] of [
      ...program.map(path => [here(path), false]),
      ...models.map(([, path]) => [path, true]),
    ]) {
      if (await cache.match(url)) continue;
      current = new URL(url).pathname.split('/').pop();
      status.textContent = '取得中… ' + current;
      const startFile = performance.now();
      await cache.add(new Request(url, { credentials: 'omit', cache: 'reload' }));
      if (modelFile) {
        modelMs += performance.now() - startFile;
        downloads++;
      }
    }
    const summary = await inspect();
    log(summary + ' ｜ 新規モデル ' + downloads + '件・' + Math.round(modelMs) + ' ms ｜ 全体 ' + Math.round(performance.now() - started) + ' ms');
    finish('キャッシュ準備完了。');
  } catch (error) {
    await inspect().catch(() => {});
    fail('キャッシュ準備 ' + (current ?? ''), String(error));
  }
};

function setTimer() {
  clearTimeout(timer);
  timer = setTimeout(() => fail(operation, '180秒で応答がありません。'), 180000);
}

function handle({ data }) {
  const receivedAt = performance.timeOrigin + performance.now();
  if (data.type === 'error') {
    fail(data.stage, data.detail + ' ｜ WASM確保 ' + heap(data.heap));
    return;
  }
  if (data.type === 'init') {
    initialized = true;
    cold = true;
    log('モデル初期化 ｜ ' + data.ms + ' ms ｜ WASM確保 ' + heap(data.heap) + ' ｜ ' + mode());
    finish('モデル初期化完了。');
    return;
  }
  const matches = data.text === expected;
  correct += Number(matches);
  const label = cold ? '初回' : 'ウォーム';
  cold = false;
  const prefix = data.index + '/' + data.count + ' ' + label + ' ｜ 「' + data.text + '」 ' + (matches ? '一致' : '不一致');
  status.textContent = prefix + ' ｜ 推論 ' + data.ms + ' ms';
  log(prefix);
  const receiveMs = receivedAt - data.started;
  const receiveTime = Number.isFinite(receiveMs) && receiveMs >= 0
    ? Math.round(receiveMs) + ' ms'
    : '取得不可';
  log('音声変換 ' + data.conversionMs + ' ms ｜ 推論 ' + data.ms + ' ms ｜ 推論開始→結果受信 ' + receiveTime + ' ｜ WASM確保 ' + heap(data.heap) + ' ｜ ' + mode());
  if (data.index === data.count) {
    log('推論完了 ' + data.count + '/' + data.count + ' ｜ 一致 ' + correct + '/' + data.count);
    finish('推論完了 ' + data.count + '/' + data.count + '（一致 ' + correct + '件）');
  } else {
    setTimer();
  }
}

function dispatch(type, label, count) {
  busy = true;
  operation = label;
  status.textContent = label + '中…';
  storedStep(label);
  try {
    worker ??= new Worker(here('./worker.mjs'), { type: 'module' });
    worker.onmessage = handle;
    worker.onerror = event => fail(operation, event.message || 'Workerが停止しました。');
    worker.onmessageerror = () => fail(operation, 'Workerの結果を受け取れませんでした。');
    setTimer();
    worker.postMessage({ type, count });
    update();
  } catch (error) {
    fail(label, String(error));
  }
}

get('init').onclick = () => dispatch('init', 'モデル初期化');
for (const button of runButtons) {
  button.onclick = () => {
    correct = 0;
    dispatch('run', button.dataset.count + '回推論', Number(button.dataset.count));
  };
}
get('stop').onclick = () => {
  if (busy) log('操作で中断 ｜ ' + operation);
  terminate();
  finish('Workerを終了しました。');
};
get('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(report.value);
    get('copy-status').textContent = 'コピーしました。';
  } catch {
    report.focus();
    report.select();
    get('copy-status').textContent = '計測結果を選択しました。Safariのメニューからコピーしてください。';
  }
};

for (const event of ['online', 'offline']) window.addEventListener(event, () => {
  log('接続状態 ｜ ' + mode());
  update();
});
navigator.serviceWorker?.addEventListener('controllerchange', update);

async function start() {
  get('version').textContent = 'v' + version;
  const previous = storedStep();
  const navigation = performance.getEntriesByType('navigation')[0]?.type ?? '取得不可';
  log('Phase 8 v' + version + ' ｜ Xenova/whisper-tiny 5332fcc ｜ FP32/q8 ｜ CPU 1 ｜ 512 MiB');
  log('Transformers.js 3.5.2 ｜ ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4');
  log(navigator.userAgent);
  log('端末情報 ｜ プラットフォーム ' + navigator.platform + ' ｜ タッチ点数 ' + navigator.maxTouchPoints);
  log('ナビゲーション ' + navigation + ' ｜ 前回の未完了操作 ' + (previous ?? (sessionCheck === '利用可' ? '検出なし' : sessionCheck)) + ' ｜ クラッシュ判定 取得不可');
  log('起動時 ' + mode() + ' ｜ 期待文「' + expected + '」');
  storedStep('');
  try {
    const serviceWorker = navigator.serviceWorker;
    if (serviceWorker.controller?.scriptURL !== here('./sw.js')) {
      await serviceWorker.register(here('./sw.js'), { scope: './', type: 'module' });
    }
  } catch (error) {
    log('Service Worker登録エラー ｜ ' + String(error));
  }
  try {
    cache = await caches.open(cacheName);
    log('起動時キャッシュ ｜ ' + await inspect());
    status.textContent = cached ? '初期化できます。' : '最初に資産を取得してください。';
  } catch (error) {
    fail('キャッシュの確認', String(error));
  }
  update();
}
start();
