export const MODELS = {
  tiny: { id: 'Xenova/whisper-tiny', bytes: 40852675 },
  base: { id: 'Xenova/whisper-base', bytes: 76908389 },
};

export const QUESTIONS = [
  { text: 'りんごは何色ですか？', answers: ['赤', 'あか', '赤い', 'あかい', '赤色', 'あか色', 'あかいろ'] },
  { text: '2と3を合わせるといくつですか？', answers: ['5', '五', 'ご', 'いつつ'] },
  { text: '春に咲く花を一つ教えてください。', answers: ['ちゅーりっぷ', 'ちゅうりっぷ', '桜', 'さくら', '菜の花', 'なのはな', 'たんぽぽ', 'すみれ', '梅', 'うめ', '桃', 'もも', 'れんげ', 'すいせん', 'ひやしんす', '芝桜', 'しばざくら'] },
  { text: '好きな動物は何ですか？' },
  { text: '幼稚園では何をして遊ぶのが好きですか？' },
  { text: 'お休みの日に何をしましたか？' },
  { text: 'お父さんやお母さんのお手伝いをしたことがありますか？' },
];

export const MODEL_FILES = [
  'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer_config.json', 'tokenizer.json',
  'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx',
];
export const MODEL_CACHE = 'ouchi-ipad-asr-models-20261210-v1';
export const APP_CACHE = 'ouchi-ipad-asr-app-20261211-v2';
export const ML_DIR = './vendor/';
export const WASM_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

export function canonical(text) {
  return text.normalize('NFKC').replace(/[ァ-ヶ]/gu, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

export function grade(text, index) {
  if (!canonical(text)) return { code: 'retry', label: 'もういちど おしえてね。' };
  const question = QUESTIONS[index];
  if (!question.answers) return { code: 'free', label: '自由回答を文字起こししました。' };
  const answer = canonical(text)
    .replace(/^(?:えっと|えーと|答えは|こたえは|リンゴは|りんごは)/u, '')
    .replace(/(?:でした|です|だよ|だとおもいます|だと思います|とおもいます|と思います|かな|だね|だ)$/u, '');
  const withoutUnit = answer.replace(index === 1 ? /(?:個|こ|つ)$/u : /(?:の花|のはな)$/u, '');
  if (question.answers.some(value => [answer, withoutUnit].includes(canonical(value)))) {
    return { code: 'correct', label: 'せいかい！' };
  }
  return { code: 'review', label: '答えを確認しましょう。聞き取り違いや別の正解も考えられるため、採点を保留しました。' };
}

export function accuracy(expected, actual) {
  const ref = [...canonical(expected)];
  const hyp = [...canonical(actual)];
  if (!ref.length) return null;
  let prev = Array.from({ length: hyp.length + 1 }, (_, i) => i);
  for (let i = 0; i < ref.length; i++) {
    const row = [i + 1];
    for (let j = 0; j < hyp.length; j++) {
      row.push(Math.min(row[j] + 1, prev[j + 1] + 1, prev[j] + Number(ref[i] !== hyp[j])));
    }
    prev = row;
  }
  const errors = prev[hyp.length];
  return { errors, characters: ref.length, cer: errors / ref.length };
}

export function hasVoice(pcm) {
  // About 80 ms above a conservative amplitude floor. This gates silence, not speech identity.
  let above = 0;
  for (let i = 0; i + 320 <= pcm.length; i += 320) {
    let power = 0;
    for (let j = i; j < i + 320; j++) power += pcm[j] * pcm[j];
    if (power / 320 > 0.000004) above++;
    if (above >= 4) return true;
  }
  return false;
}
