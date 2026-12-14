export const version = '1.0.0';
export const cacheName = 'ouchi-asr-phase8-v1';
export const model = 'Xenova/whisper-tiny';
export const here = path => new URL(path, import.meta.url).href;

export const shell = ['./', './index.html', './manifest.mjs', './page.mjs', './style.css'];
export const program = [
  './worker.mjs',
  '../vendor/transformers.min.js',
  '../phase2/ort-wasm-simd-threaded.jsep.mjs',
  '../phase2/ort-wasm-simd-threaded.jsep.wasm',
  './sample-aka.f32',
];

export const models = [
  'config.json', 'generation_config.json', 'preprocessor_config.json',
  'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
].map(file => {
  const key = here('../models/' + model + '/' + file);
  return [key, file === 'onnx/encoder_model.onnx' ? here('./encoder_model.onnx') : key];
});
