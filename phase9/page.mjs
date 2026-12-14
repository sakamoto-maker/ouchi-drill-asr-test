import { cacheName, here, models, program } from './manifest.mjs';

const prompts = ['赤です', '5個です', '右です', 'チューリップです', 'うさぎです',
  '雨が降っているからです', '男の子が公園に行きました',
  'ブロックで遊ぶことが好きです', 'うさぎが森で友達に会いました'];
const get = id => document.getElementById(id);
const status = get('status');
const report = get('report');
const audio = get('audio');
const prompt = get('prompt');
for (const text of prompts) prompt.add(new Option(text, text));
const mode = () => navigator.onLine ? 'オンライン' : 'オフライン';
const ms = n => Number.isFinite(n) && n >= 0 ? Math.round(n) + ' ms' : '取得不可';
const heap = n => Number.isFinite(n) && n >= 0 ? (n / 1048576).toFixed(2) + ' MiB' : '取得不可';
const normalize = text => text.normalize('NFKC').replace(/五(?=個)/g, '5').replace(/[\s\p{P}]/gu, '');
let cache, worker, timer, limit, stream, recorder, decoder, objectURL;
let busy = false, cached = false, initialized = false, cold = true;
let startAt, stopAt, reviewable = false, attempt = 0;
let generation = 0;
let recordingPending = false, inferencePending = false;
const chunks = [];

function log(message) {
  report.value += message + '\n';
  report.scrollTop = report.scrollHeight;
}

function update() {
  get('network').textContent = mode();
  get('prepare').disabled = !cache || busy || !navigator.onLine;
  get('init').disabled = !cached || busy || initialized;
  get('start').disabled = !initialized || busy;
  get('stop').disabled = recorder?.state !== 'recording';
  get('release').disabled = !worker;
  get('discard').disabled = !recordingPending && !objectURL;
  prompt.disabled = busy;
  for (const id of ['correct', 'incorrect', 'hold']) get(id).disabled = !reviewable || busy;
}

function finish(message) {
  clearTimeout(timer);
  busy = false;
  status.textContent = message;
  update();
}

function clearAudio() {
  generation++;
  recordingPending = inferencePending = false;
  chunks.length = 0;
  clearTimeout(limit);
  if (recorder) {
    recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
    if (recorder.state !== 'inactive') recorder.stop();
  }
  recorder = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  decoder?.close().catch(() => {});
  decoder = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  audio.hidden = true;
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = undefined;
  get('result').textContent = '';
  reviewable = false;
}

function terminate() {
  clearAudio();
  worker?.terminate();
  worker = undefined;
  initialized = false;
}

function fail(stage, detail) {
  terminate();
  log('エラー ｜ ' + stage + ' ｜ ' + detail);
  finish(stage + 'で停止しました。');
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
  const summary = 'モデル ' + modelCount + '/' + models.length + ' ｜ プログラム ' + programCount + '/' + program.length;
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

function send(data, transfer = []) {
  clearTimeout(timer);
  timer = setTimeout(() => fail(data.type, '180秒でタイムアウト'), 180000);
  worker.postMessage(data, transfer);
}

get('init').onclick = () => {
  busy = true;
  status.textContent = 'モデル初期化中…';
  update();
  try {
    const activeWorker = worker = new Worker(here('./worker.mjs'), { type: 'module' });
    worker.onerror = event => { if (worker === activeWorker) fail('Worker', event.message); };
    worker.onmessageerror = () => { if (worker === activeWorker) fail('Worker', '結果を受信できません'); };
    worker.onmessage = ({ data }) => {
      if (worker !== activeWorker) return;
      const receivedAt = performance.timeOrigin + performance.now();
      if (data.type === 'error') return fail(data.stage, data.detail + ' ｜ WASM ' + heap(data.heap));
      if (data.type === 'init') {
        initialized = cold = true;
        log('モデル初期化・再初期化 ' + ms(data.ms) + ' ｜ WASM ' + heap(data.heap) + ' ｜ ' + mode());
        return finish('モデル初期化完了');
      }
      inferencePending = recordingPending = false;
      const text = data.text;
      const match = !text ? '認識不能' : text === prompt.value ? '完全一致'
        : normalize(text) === normalize(prompt.value) ? '表記ゆれ一致' : '差異あり';
      get('result').textContent = (text || '認識結果なし') + ' ｜ ' + match + ' ｜ 判定保留';
      const updatedAt = performance.now();
      log('認識「' + text + '」 ｜ ' + match + ' ｜ 判定保留 ｜ ' + (cold ? '初回' : 'ウォーム'));
      log('推論 ' + ms(data.ms) + ' ｜ 推論開始→結果受信 ' + ms(receivedAt - data.started)
        + ' ｜ 録音終了操作→結果欄更新 ' + ms(updatedAt - stopAt)
        + ' ｜ WASM ' + heap(data.heap) + ' ｜ ' + mode());
      cold = false;
      reviewable = Boolean(text);
      finish('文字起こし完了。認識結果を確認してください。');
    };
    send({ type: 'init' });
  } catch (error) {
    fail('モデル初期化', String(error));
  }
};

function stopRecording() {
  if (recorder?.state !== 'recording') return;
  stopAt = performance.now();
  clearTimeout(limit);
  recorder.stop();
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  status.textContent = '録音データ確定・変換中…';
  update();
}

async function convert(blob, context, current) {
  // Phase 3: decode the actual recorder format and render 16 kHz mono.
  const decoded = await context.decodeAudioData(await blob.arrayBuffer());
  if (current !== generation) return;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const offline = new Offline(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

get('start').onclick = async () => {
  clearAudio();
  const current = generation;
  recordingPending = true;
  busy = true;
  status.textContent = 'マイク許可を確認中…';
  update();
  const expected = prompt.value;
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    const context = decoder = new Audio();
    const input = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (current !== generation) {
      input.getTracks().forEach(track => track.stop());
      return;
    }
    stream = input;
    const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
      .find(type => MediaRecorder.isTypeSupported(type));
    const active = recorder = new MediaRecorder(input, mimeType ? { mimeType } : undefined);
    active.ondataavailable = event => { if (current === generation && event.data.size) chunks.push(event.data); };
    active.onerror = event => fail('録音', String(event.error ?? 'MediaRecorderエラー'));
    active.onstop = async () => {
      const finalized = performance.now();
      try {
        if (current !== generation) return;
        active.onstop = active.ondataavailable = active.onerror = null;
        recorder = undefined;
        const blob = new Blob(chunks, { type: active.mimeType || chunks[0]?.type });
        chunks.length = 0;
        log('試行 ' + ++attempt + ' ｜ 期待「' + expected + '」 ｜ 録音 ' + ms(stopAt - startAt)
          + ' ｜ 録音終了操作→データ確定 ' + ms(finalized - stopAt));
        if (!blob.size) {
          get('result').textContent = '録音データなし ｜ 判定保留';
          log('録音データなし ｜ 判定保留');
          recordingPending = false;
          return finish('音声が取得できませんでした。');
        }
        audio.src = objectURL = URL.createObjectURL(blob);
        audio.hidden = false;
        const converting = performance.now();
        const pcm = await convert(blob, context, current);
        if (current !== generation) return;
        log('音声変換 ' + ms(performance.now() - converting) + ' ｜ ' + blob.type);
        let energy = 0;
        for (const value of pcm) energy += value * value;
        if (!pcm.length || !Number.isFinite(energy) || Math.sqrt(energy / pcm.length) < 0.002) {
          get('result').textContent = '無音または音量不足 ｜ 判定保留';
          log('無音または音量不足 ｜ 判定保留');
          recordingPending = false;
          return finish('音声を確認してください。');
        }
        status.textContent = '文字起こし中…';
        inferencePending = true;
        send({ type: 'run', pcm }, [pcm.buffer]);
      } catch (error) {
        if (current === generation) fail('録音データ処理', String(error));
      } finally {
        if (decoder === context) {
          context.close().catch(() => {});
          decoder = undefined;
        }
      }
    };
    active.start();
    startAt = performance.now();
    status.textContent = '録音中（最長15秒）';
    limit = setTimeout(stopRecording, 15000);
    update();
  } catch (error) {
    if (current === generation) fail('録音開始', String(error));
  }
};

get('stop').onclick = stopRecording;
get('release').onclick = () => {
  terminate();
  log('モデル解放・録音破棄');
  finish('モデルを解放しました。');
};
get('discard').onclick = () => {
  if (inferencePending) terminate();
  else clearAudio();
  log('録音を破棄');
  finish('録音を破棄しました。');
};
prompt.onchange = () => { clearAudio(); update(); };
for (const [id, label] of [['correct', '成人確認：意味一致'], ['incorrect', '成人確認：誤認識'], ['hold', '成人確認：判定保留']]) {
  get(id).onclick = () => {
    log('試行 ' + attempt + ' ｜ ' + label);
    status.textContent = label;
  };
}
get('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(report.value);
    status.textContent = '計測結果をコピーしました。';
  } catch {
    report.focus();
    report.select();
    status.textContent = '選択した計測結果をコピーしてください。';
  }
};
window.addEventListener('pagehide', terminate);
window.addEventListener('pageshow', event => {
  if (event.persisted) finish('復帰しました。モデルを再初期化してください。');
});
for (const event of ['online', 'offline']) window.addEventListener(event, update);

async function start() {
  update();
  log('Phase 9 ｜ Whisper tiny FP32/q8 ｜ WASM 512 MiB ｜ CPU 1');
  try {
    const serviceWorker = navigator.serviceWorker;
    if (serviceWorker.controller?.scriptURL !== here('./sw.js')) {
      await serviceWorker.register(here('./sw.js'), { scope: './', type: 'module' });
    }
    cache = await caches.open(cacheName);
    await inspect();
    finish('準備完了');
  } catch (error) {
    fail('キャッシュ確認', String(error));
  }
}
start();
