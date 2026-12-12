import { accuracy, APP_CACHE, grade, hasVoice, MODEL_CACHE, MODEL_FILES, MODELS, QUESTIONS } from './core.mjs';

const phase3 = document.documentElement.dataset.trial === 'phase3';
const trial = phase3 ? await import('./phase3/scoring.mjs') : null;
const wasmFile = phase3 ? '../phase2/ort-wasm-simd-threaded.jsep.wasm' : './vendor/ort-wasm-simd-threaded.jsep.wasm';
const el = id => document.getElementById(id);
const fmt = ms => ms == null ? '—' : (ms / 1000).toFixed(2) + ' 秒';
const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
const micAvailable = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && (window.AudioContext || window.webkitAudioContext) && (window.OfflineAudioContext || window.webkitOfflineAudioContext));
const audio = el('audio');
let worker, workerTimer, loadStarted, activeModel, ready = false, tinyChecked = false;
let phase = 'idle', discarded = false, recorder, stream, context, stopMax, displayTimer;
let captureId = 0, recorderTimer;
let startTime, stopTime, chunks = [], playbackURL, lastRun, runs = [], loads = [], savedRun;
let currentFormat = '', progressFiles = new Map();
const capabilityRows = new Map();
const loadDiagnostics = new Map();

for (const [index, question] of (trial?.questions ?? QUESTIONS).entries()) el('question').add(new Option(question.text, index));
function setCapability(key, value) {
  if (!capabilityRows.has(key)) {
    const row = document.createElement('div');
    const title = document.createElement('dt');
    title.textContent = key;
    const detail = document.createElement('dd');
    row.append(title, detail);
    el('capabilities').append(row);
    capabilityRows.set(key, detail);
  }
  capabilityRows.get(key).textContent = value;
}
const yes = value => value ? '対応' : '未対応';
const mimeTypes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
const availableMimes = mimeTypes.filter(mime => window.MediaRecorder?.isTypeSupported?.(mime));
setCapability('ブラウザ', navigator.userAgent);
setCapability('安全なコンテキスト', yes(window.isSecureContext));
setCapability('WebAssembly', yes(window.WebAssembly));
const simd = window.WebAssembly?.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,22,1,20,0,253,12,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,11]));
setCapability('WASM SIMD', yes(simd));
setCapability('WebGPU', navigator.gpu ? 'APIあり・推論には使いません' : 'APIなし');
if (navigator.gpu) navigator.gpu.requestAdapter().then(adapter => {
  setCapability('WebGPU', adapter ? 'アダプターあり・推論には使いません' : '利用可能なアダプターなし');
}).catch(() => setCapability('WebGPU', 'アダプターの取得に失敗'));
setCapability('マイクAPI', navigator.mediaDevices?.getUserMedia ? '対応・許可は未確認' : '未対応 / HTTPSを確認');
setCapability('MediaRecorder', yes(window.MediaRecorder));
setCapability('録音形式の候補', availableMimes.join(' / ') || 'ブラウザ既定を試します');
setCapability('Web Audio', yes(window.AudioContext || window.webkitAudioContext));
setCapability('OfflineAudioContext（16 kHz変換）', yes(window.OfflineAudioContext || window.webkitOfflineAudioContext));
setCapability('Web Worker', yes(window.Worker));
setCapability('Cache API', yes(window.caches));
setCapability('IndexedDB', window.indexedDB ? 'APIあり・このページでは未使用' : '未対応');
setCapability('Service Worker', yes(navigator.serviceWorker));
setCapability('WASM実行設定', '1スレッド・CPU');

function showError(message) {
  el('error').textContent = message;
  el('error').hidden = !message;
}
function setPhase(next) {
  phase = next;
  document.body.dataset.phase = next;
  refresh();
}
function refresh() {
  const idle = phase === 'idle';
  el('model').disabled = !idle;
  el('load').disabled = !idle || !window.Worker || !window.WebAssembly || !simd || !window.isSecureContext ||
    (ready && activeModel === el('model').value);
  el('release').disabled = !ready || !idle;
  el('unlock').disabled = !tinyChecked || !idle || !el('model').options[1].disabled;
  el('clear-cache').disabled = !idle || !window.caches;
  el('mic-check').disabled = !idle || !navigator.mediaDevices?.getUserMedia;
  el('question').disabled = !idle;
  if (phase3) el('confirmed').disabled = !idle || !lastRun?.transcript || lastRun === savedRun;
  el('speaker').disabled = !idle;
  el('start').disabled = !idle || !ready || !micAvailable;
  el('stop').disabled = phase !== 'recording';
  el('play').disabled = !idle || !playbackURL;
  el('discard').disabled = !(idle && (playbackURL || lastRun) || ['recording', 'processing'].includes(phase));
  el('save-run').disabled = !idle || !lastRun || lastRun === savedRun;
  el('copy').disabled = !runs.length;
  el('clear-runs').disabled = !runs.length;
}
function updateSize() {
  el('model-size').textContent = 'ONNX重み 合計 ' + mb(MODELS[el('model').value].bytes) + '（設定・ランタイム別）';
}
async function updateCache() {
  const model = MODELS[el('model').value];
  const indicator = el('cache-status');
  try {
    const cache = await caches.open(MODEL_CACHE);
    const found = await Promise.all(MODEL_FILES.map(file => cache.match(new URL('./models/' + model.id + '/' + file, import.meta.url).href)));
    if (MODELS[el('model').value] === model) indicator.textContent = '選択モデルのキャッシュ ' + found.filter(Boolean).length + '/' + MODEL_FILES.length + ' ファイル';
  } catch {
    indicator.textContent = 'モデルキャッシュを利用できません。';
  }
}
async function activateOffline() {
  if (!navigator.serviceWorker || !window.caches) {
    el('offline-status').textContent = 'ページのオフライン準備にはHTTPSとService Workerが必要です。';
    return;
  }
  const refreshStatus = async () => {
    try {
      const cache = await caches.open(phase3 ? 'ouchi-asr-phase3-static-v3' : APP_CACHE);
      const cached = await cache.match(wasmFile);
      el('offline-status').textContent = navigator.serviceWorker.controller?.scriptURL === new URL('./sw.js', location.href).href && cached
        ? 'ページ・ランタイムをキャッシュ済み。モデルを読み込んでから通信を切断してください。'
        : 'ページ・ランタイムのキャッシュを準備中';
    } catch {
      el('offline-status').textContent = 'ページのキャッシュに失敗しました。';
    }
  };
  navigator.serviceWorker.addEventListener('controllerchange', refreshStatus);
  try {
    const registration = await navigator.serviceWorker.register('./sw.js');
    registration.installing?.addEventListener('statechange', function () {
      if (this.state === 'redundant' && !registration.active) el('offline-status').textContent = 'オフライン準備に失敗しました。接続を確認してページを再読み込みしてください。';
    });
    await refreshStatus();
  } catch {
    el('offline-status').textContent = 'Service Workerの登録に失敗しました。';
  }
}
function reportLoad(data) {
  const previous = loadDiagnostics.get(data.file);
  const entry = { ...previous, ...data };
  if (!entry.row) {
    entry.row = document.createElement('li');
    el('load-files').append(entry.row);
  }
  entry.row.textContent = [entry.file, entry.stage,
    entry.bytes == null ? 'サイズ未取得' : entry.bytes.toLocaleString('ja-JP') + ' B',
    entry.status == null ? 'HTTP 未取得' : 'HTTP ' + entry.status,
    entry.detail,
  ].filter(Boolean).join(' ｜ ');
  loadDiagnostics.set(entry.file, entry);
}

function releaseWorker() {
  clearTimeout(workerTimer);
  worker?.terminate();
  worker = null;
  ready = false;
  activeModel = null;
}
function modelFailure(message) {
  const duringRun = phase === 'processing';
  releaseWorker();
  if (duringRun) {
    el('model-status').textContent = '認識に失敗したためモデルを解放しました。';
    cleanCapture();
    complete('', null, 'retry', message);
  } else {
    el('model-status').textContent = 'モデル読込に失敗しました。下の診断を確認して再試行できます。';
    el('load-error').textContent = message;
    el('load-diagnostics').open = true;
    setPhase('idle');
    void updateCache();
  }
}
function loadModel() {
  showError('');
  releaseWorker();
  activeModel = el('model').value;
  loadStarted = performance.now();
  progressFiles = new Map();
  loadDiagnostics.clear();
  el('load-files').replaceChildren();
  el('load-error').textContent = '';
  el('load-diagnostics').hidden = false;
  el('load-diagnostics').open = true;
  for (const file of MODEL_FILES) reportLoad({ file: MODELS[activeModel].id + '/' + file, stage: '待機中' });
  reportLoad({ file: 'inference.mjs', stage: 'Module Worker 起動中' });
  el('progress').removeAttribute('value');
  el('model-status').textContent = activeModel + ' を準備中…';
  setPhase('loading');
  try { worker = new Worker(new URL(phase3 ? './phase3/inference-entry.mjs' : './inference.mjs', import.meta.url), { type: 'module' }); }
  catch (error) { modelFailure('Workerを起動できません。 ' + error.message); return; }
  worker.onerror = event => modelFailure('認識Workerを停止しました。 ' + (event.message || 'Safariの互換性、空きメモリ、キャッシュを確認してください。'));
  worker.onmessageerror = () => modelFailure('認識Workerからの応答を読み取れませんでした。');
  worker.onmessage = ({ data }) => {
    if (data.type === 'diagnostic') {
      reportLoad({ file: 'inference.mjs', stage: 'Module Worker 起動済み' });
      reportLoad(data);
    }
    if (data.type === 'progress') updateProgress(data);
    if (data.type === 'loaded') {
      clearTimeout(workerTimer);
      const log = { model: activeModel, ms: Math.round(performance.now() - loadStarted), cacheBefore: data.before, cacheAfter: data.after, fileCount: data.files };
      loads.push(log);
      const pass = loads.filter(item => item.model === activeModel).length;
      el('progress').value = 100;
      el('model-status').textContent = activeModel + ' の読み込み ' + fmt(log.ms) + '（このページで ' + pass + ' 回目、読込前キャッシュ ' + data.before + '/' + data.files + '）';
      ready = true;
      setPhase('idle');
      updateCache();
    }
    if (data.type === 'failed') {
      if (phase === 'processing') {
        clearTimeout(workerTimer);
        complete('', null, 'retry', '認識に失敗しました。 ' + data.message);
      } else modelFailure('モデルの読み込みに失敗しました。 ' + data.message);
    }
    if (data.type === 'recognized') {
      clearTimeout(workerTimer);
      if (activeModel === 'tiny' && data.text) tinyChecked = true;
      complete(data.text, data.ms);
    }
  };
  workerTimer = setTimeout(() => modelFailure('読み込みが3分以内に完了しませんでした。接続と空き容量を確認してください。'), 180000);
  worker.postMessage({ type: 'load', model: activeModel, phase3 });
}
function updateProgress(data) {
  if (!data.file || !data.total || !data.file.endsWith('.onnx')) return;
  progressFiles.set(data.file, data.loaded || 0);
  const received = [...progressFiles.values()].reduce((sum, size) => sum + size, 0);
  const total = MODELS[activeModel].bytes;
  el('progress').value = Math.min(100, received * 100 / total);
  el('model-status').textContent = '重みの取得・キャッシュ読出し ' + mb(received) + ' / ' + mb(total);
  if (received >= total) el('model-status').textContent = '重みの取得完了・推論セッションを準備中…';
}

function stopTracks() {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
}
function cleanCapture() {
  clearTimeout(stopMax);
  clearInterval(displayTimer);
  clearTimeout(recorderTimer);
  stopTracks();
  if (context) context.close().catch(() => {});
  context = null;
}
function clearAnswer() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (playbackURL) URL.revokeObjectURL(playbackURL);
  playbackURL = null;
  lastRun = null;
  savedRun = null;
  el('transcript').textContent = '—';
  el('grade').textContent = '';
  el('format').textContent = '';
  if (phase3) { el('confirmed').checked = false; el('grade-time').textContent = '—'; }
  for (const id of ['record-time', 'convert-time', 'infer-time', 'total-time']) el(id).textContent = '—';
  updateAccuracy();
}
function makeRecorder(input) {
  for (const mimeType of availableMimes) {
    try { return new MediaRecorder(input, { mimeType }); } catch { /* Try the next supported format. */ }
  }
  return new MediaRecorder(input);
}
function micMessage(error) {
  if (error.name === 'NotAllowedError') return 'マイクが許可されていません。Safariのサイト設定で許可してからやり直してください。';
  if (error.name === 'NotFoundError') return 'マイクが見つかりません。';
  return '録音を開始できませんでした。 ' + (error.message || error.name);
}
async function beginRecording() {
  showError('');
  clearAnswer();
  discarded = false;
  captureId++;
  chunks = [];
  currentFormat = '';
  setPhase('permission');
  el('record-status').textContent = 'マイクの許可を確認中…';
  const Audio = window.AudioContext || window.webkitAudioContext;
  try {
    context = new Audio();
    const resumed = context.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
    if (document.hidden || phase !== 'permission') { cleanCapture(); setPhase('idle'); return; }
    await resumed;
    if (document.hidden || phase !== 'permission' || !stream) { cleanCapture(); setPhase('idle'); return; }
    recorder = makeRecorder(stream);
    recorder.ondataavailable = ({ data }) => { if (!discarded && data.size) chunks.push(data); };
    recorder.onstop = () => { void finishRecording(); };
    recorder.onerror = () => {
      discarded = true;
      cleanCapture();
      chunks = [];
      recorder = null;
      showError('録音中にエラーが発生しました。録音をやり直してください。');
      el('record-status').textContent = '録音エラー';
      setPhase('idle');
    };
    recorder.start();
    startTime = performance.now();
    setCapability('マイクAPI', '許可・取得成功');
    setPhase('recording');
    el('record-status').textContent = '録音中';
    displayTimer = setInterval(() => { el('record-time').textContent = fmt(performance.now() - startTime); }, 200);
    stopMax = setTimeout(requestStop, 20000);
  } catch (error) {
    cleanCapture();
    recorder = null;
    const message = micMessage(error);
    setCapability('マイクAPI', message);
    showError(message);
    el('record-status').textContent = '録音を開始できませんでした。';
    setPhase('idle');
  }
}
function requestStop() {
  if (phase !== 'recording') return;
  stopTime = performance.now();
  clearTimeout(stopMax);
  clearInterval(displayTimer);
  audio.pause();
  el('record-time').textContent = fmt(stopTime - startTime);
  el('record-status').textContent = '音声を変換中…';
  setPhase('processing');
  try {
    recorder.stop();
    recorderTimer = setTimeout(() => {
      if (!recorder || phase !== 'processing') return;
      cleanCapture();
      recorder = null;
      chunks = [];
      complete('', null, 'retry', '録音が確定しませんでした。');
    }, 5000);
  }
  catch {
    cleanCapture();
    recorder = null;
    chunks = [];
    complete('', null, 'retry', '録音を停止できませんでした。');
  }
}
async function convert(blob, decoder) {
  const source = await decoder.decodeAudioData(await blob.arrayBuffer());
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const output = new Offline(1, Math.max(1, Math.ceil(source.duration * 16000)), 16000);
  const player = output.createBufferSource();
  player.buffer = source;
  player.connect(output.destination);
  player.start();
  const pcm = (await output.startRendering()).getChannelData(0);
  return new Float32Array(pcm);
}
async function finishRecording() {
  if (!recorder || discarded) return;
  clearTimeout(recorderTimer);
  if (phase === 'recording') {
    stopTime = performance.now();
    cleanCapture();
    recorder = null;
    chunks = [];
    setPhase('processing');
    complete('', null, 'retry', '録音が中断されました。もう一度録音してください。');
    return;
  }
  const capture = captureId;
  stopTracks();
  const blob = new Blob(chunks, { type: chunks[0]?.type || recorder.mimeType || '' });
  chunks = [];
  recorder = null;
  currentFormat = blob.type || 'ブラウザ既定';
  el('format').textContent = '録音形式 ' + currentFormat;
  if (!blob.size || stopTime - startTime < 250) {
    cleanCapture();
    complete('', null, 'retry', '', null, '録音が短いか、音声が取得できませんでした。');
    return;
  }
  const convertStart = performance.now();
  const decoder = context;
  context = null;
  const conversionTimeout = setTimeout(() => {
    if (capture !== captureId || phase !== 'processing') return;
    captureId++;
    decoder.close().catch(() => {});
    complete('', null, 'retry', '音声を変換できませんでした。録音形式を確認してください。');
  }, 15000);
  try {
    playbackURL = URL.createObjectURL(blob);
    audio.src = playbackURL;
    refresh();
    const pcm = await convert(blob, decoder);
    if (capture !== captureId || discarded || phase !== 'processing') return;
    const conversion = performance.now() - convertStart;
    el('convert-time').textContent = fmt(conversion);
    el('convert-time').dataset.ms = String(conversion);
    if (!hasVoice(pcm)) {
      complete('', null, 'retry', '', conversion, '声が聞き取れませんでした。もう一度録音してください。');
      return;
    }
    el('record-status').textContent = '端末内で音声認識中…';
    workerTimer = setTimeout(() => modelFailure('90秒以内に認識が完了しなかったため停止しました。'), 90000);
    worker.postMessage({ type: 'recognize', pcm }, [pcm.buffer]);
  } catch (error) {
    if (capture === captureId && !discarded && phase === 'processing') complete('', null, 'retry', '音声を変換または処理できませんでした。 ' + error.message);
  } finally {
    clearTimeout(conversionTimeout);
    if (decoder.state !== 'closed') decoder.close().catch(() => {});
  }
}
function complete(text, inference, forced, error = '', conversion = null, note = '') {
  const gradeStart = performance.now();
  const questionIndex = Number(el('question').value);
  const result = phase3 ? trial.evaluate(forced ? '' : text, questionIndex, false)
    : grade(forced ? '' : text, questionIndex);
  const gradeMs = performance.now() - gradeStart;
  if (phase3) el('grade-time').textContent = gradeMs.toFixed(2) + ' ms';
  el('transcript').textContent = text || '—';
  el('grade').textContent = result.label;
  el('infer-time').textContent = fmt(inference);
  el('record-status').textContent = note || (error ? '処理エラー' : '処理完了');
  showError(error);
  lastRun = {
    model: activeModel || loads.at(-1)?.model,
    question: el('question').selectedOptions[0].textContent,
    audioCategory: el('speaker').value,
    recordingFormat: currentFormat,
    audioMs: Math.round(stopTime - startTime),
    conversionMs: conversion == null ? Number(el('convert-time').dataset.ms) || null : Math.round(conversion),
    inferenceMs: inference == null ? null : Math.round(inference),
    transcript: text, grade: result.code, error: Boolean(error),
    ...(phase3 ? { gradeMs, questionIndex, confirmed: false } : {}),
    note: note || (error ? '処理エラー（ページ内表示を確認）' : ''),
  };
  const run = lastRun;
  let measured = false;
  const visibleResult = () => {
    if (measured || lastRun !== run) return;
    measured = true;
    run.stopToDisplayMs = Math.round(performance.now() - stopTime);
    el('total-time').textContent = fmt(run.stopToDisplayMs);
    setPhase('idle');
  };
  requestAnimationFrame(() => requestAnimationFrame(visibleResult));
  setTimeout(visibleResult, 250);
  updateAccuracy();
}
function discard() {
  discarded = true;
  captureId++;
  if (phase === 'recording' && recorder?.state === 'recording') {
    recorder.onstop = null;
    recorder.stop();
  }
  if (phase === 'processing') {
    releaseWorker();
    el('model-status').textContent = '処理を取り消したためモデルを解放しました。';
  }
  recorder = null;
  chunks = [];
  cleanCapture();
  clearAnswer();
  clearTimeout(workerTimer);
  el('expected').value = '';
  el('record-status').textContent = '現在の録音と回答を消去しました。';
  setPhase('idle');
}
function updateAccuracy() {
  const value = lastRun && accuracy(el('expected').value, lastRun.transcript);
  el('accuracy').textContent = value ? '文字誤り率 ' + (100 * value.cer).toFixed(1) + '%（編集距離 ' + value.errors + ' / 期待文 ' + value.characters + ' 文字）' : '期待文を入力すると、文字誤り率（CER）を計算します。';
}
function clearCopy() {
  el('copy-fallback').hidden = true;
  el('copy-fallback').value = '';
  el('copy-status').textContent = '';
}
function updateCount() { el('run-count').textContent = runs.length ? runs.length + '件をこのページ内で記録中' : '記録なし'; }
function saveRun() {
  if (!lastRun || lastRun === savedRun) return;
  const expected = el('expected').value;
  const history = loads.filter(load => load.model === lastRun.model);
  runs.push({
    ...lastRun, device: el('device-name').value || navigator.userAgent, browser: navigator.userAgent,
    modelWeightBytes: MODELS[lastRun.model]?.bytes,
    firstLoadMs: history[0]?.ms ?? null, laterLoadsMs: history.slice(1).map(load => load.ms),
    modelCacheBeforeLastLoad: history.at(-1)?.cacheBefore ?? null,
    expected, accuracy: accuracy(expected, lastRun.transcript),
  });
  savedRun = lastRun;
  updateCount();
  refresh();
}
async function copyResults() {
  clearCopy();
  const include = el('include-text').checked;
  const safeRuns = runs.map(({ transcript, expected, device, browser, ...rest }) =>
    include ? { ...rest, device, browser, expected, transcript } : { ...rest, device: browser });
  const value = JSON.stringify({ schema: 1, timingUnit: 'ms', modelLoads: loads, runs: safeRuns }, null, 2);
  try {
    await navigator.clipboard.writeText(value);
    el('copy-status').textContent = '記録をコピーしました。';
  } catch {
    const fallback = el('copy-fallback');
    fallback.value = value;
    fallback.hidden = false;
    fallback.focus();
    fallback.select();
    el('copy-status').textContent = '下の欄を長押しして、すべて選択してコピーしてください。';
  }
}

el('model').onchange = () => { updateSize(); updateCache(); refresh(); };
el('load').onclick = loadModel;
el('release').onclick = () => {
  releaseWorker();
  el('model-status').textContent = '推論Workerを終了し、モデルを解放しました。';
  el('progress').value = 0;
  refresh();
};
if (!phase3) el('unlock').onclick = () => { el('model').options[1].disabled = false; refresh(); };
if (!phase3) el('clear-cache').onclick = async () => {
  setPhase('maintenance');
  try { await caches.delete(MODEL_CACHE); await updateCache(); }
  catch { showError('モデルキャッシュを削除できませんでした。'); }
  finally { setPhase('idle'); }
};
el('mic-check').onclick = async () => {
  showError('');
  setPhase('permission');
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach(track => track.stop());
    setCapability('マイクAPI', '許可・取得成功');
  } catch (error) { setCapability('マイクAPI', micMessage(error)); showError(micMessage(error)); }
  finally { setPhase('idle'); }
};
el('start').onclick = () => { delete el('convert-time').dataset.ms; void beginRecording(); };
el('stop').onclick = requestStop;
el('play').onclick = () => { audio.currentTime = 0; audio.play().catch(() => showError('録音を再生できませんでした。')); };
el('discard').onclick = discard;
el('expected').oninput = updateAccuracy;
if (phase3) el('confirmed').onchange = () => {
  if (!lastRun?.transcript) return;
  lastRun.confirmed = el('confirmed').checked;
  const checked = trial.evaluate(lastRun.transcript, lastRun.questionIndex, lastRun.confirmed);
  lastRun.grade = checked.code;
  el('grade').textContent = checked.label;
};
el('save-run').onclick = saveRun;
el('copy').onclick = copyResults;
el('include-text').onchange = clearCopy;
el('clear-runs').onclick = () => { runs = []; clearCopy(); updateCount(); refresh(); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    audio.pause();
    if (['recording', 'processing'].includes(phase)) discard();
  }
});
window.addEventListener('pagehide', () => {
  if (['recording', 'processing'].includes(phase)) discard();
  releaseWorker();
  clearAnswer();
  runs = [];
  loads = [];
  el('expected').value = '';
  el('device-name').value = '';
  clearCopy();
  updateCount();
  setPhase('idle');
});
updateSize();
updateCache();
activateOffline();
updateAccuracy();
refresh();
