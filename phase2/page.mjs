const get = id => document.getElementById(id);
const [boot, model, audio, recognize, release, status, results, transcript] =
  ['boot', 'model', 'audio', 'recognize', 'release', 'status', 'results', 'transcript'].map(get);
let worker, timer;
let busy = false, booted = false, loaded = false;

function update() {
  boot.disabled = busy || loaded;
  model.disabled = busy || !booted || loaded;
  audio.disabled = busy || !loaded;
  recognize.disabled = busy || !loaded || !audio.files.length;
  release.disabled = !worker;
}

function terminate() {
  clearTimeout(timer);
  worker?.terminate();
  worker = undefined;
}

function report(label, message) {
  const row = document.createElement('li');
  row.textContent = label + ' ｜ ' + message;
  results.append(row);
  status.textContent = message;
}

function run(type, label, pcm) {
  busy = true;
  status.textContent = label + '中…';
  const fail = message => {
    terminate();
    loaded = false;
    busy = false;
    report(label, '失敗 ｜ ' + message);
    update();
  };
  try {
    worker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    worker.onerror = event => fail(event.message || 'Workerが停止しました。');
    worker.onmessageerror = () => fail('Workerの結果を受信できませんでした。');
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      busy = false;
      if (!data.ok) { fail(data.message + ' ｜ ' + data.ms + ' ms'); return; }
      if (type === 'boot') {
        booted = true;
        terminate();
      }
      if (type === 'model') loaded = true;
      if (type === 'recognize') transcript.textContent = data.transcript || '（認識結果なし）';
      report(label, (data.message || '完了') + ' ｜ ' + data.ms + ' ms');
      update();
    };
    timer = setTimeout(() => fail('180秒でタイムアウト'), 180000);
    worker.postMessage({ type, pcm }, pcm ? [pcm.buffer] : []);
    update();
  } catch (error) {
    fail(String(error));
  }
}

boot.onclick = () => {
  booted = false;
  run('boot', 'WASM単独起動');
};
model.onclick = () => run('model', 'tiny初期化');
audio.onchange = () => {
  transcript.textContent = '';
  update();
};
recognize.onclick = async () => {
  const file = audio.files[0];
  if (!file) return;
  const currentWorker = worker;
  busy = true;
  transcript.textContent = '';
  update();
  let context;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('10 MiB以下の音声を選択してください。');
    const Audio = window.AudioContext || window.webkitAudioContext;
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    context = new Audio();
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (decoded.duration > 20) throw new Error('20秒以下の音声を選択してください。');
    const output = new Offline(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000);
    const source = output.createBufferSource();
    source.buffer = decoded;
    source.connect(output.destination);
    source.start();
    const rendered = await output.startRendering();
    if (loaded && worker === currentWorker) run('recognize', '文字起こし', new Float32Array(rendered.getChannelData(0)));
  } catch (error) {
    if (worker !== currentWorker) return;
    busy = false;
    report('音声変換', '失敗 ｜ ' + String(error));
    update();
  } finally {
    context?.close().catch(() => {});
  }
};
release.onclick = () => {
  terminate();
  busy = false;
  loaded = false;
  audio.value = '';
  transcript.textContent = '';
  status.textContent = 'Workerを終了しました。';
  update();
};
window.addEventListener('pagehide', () => release.click());
