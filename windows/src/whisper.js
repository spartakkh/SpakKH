// Распознавание речи Whisper прямо на компьютере, без облака.
// Модель скачивается один раз при первом нажатии на микрофон и дальше лежит
// в папке программы (%APPDATA%\Пульс\models). Понимает русский и английский.

'use strict';

const path = require('node:path');
const { app } = require('electron');

const MODELS = {
  base: 'Xenova/whisper-base',     // ~80 МБ, быстро, попроще
  small: 'Xenova/whisper-small',   // ~250 МБ, хороший баланс
  medium: 'Xenova/whisper-medium', // ~800 МБ, точнее, медленнее
};

let current = { name: null, promise: null };

async function getPipeline(name, onProgress) {
  const id = MODELS[name] || MODELS.small;
  if (current.name === id && current.promise) return current.promise;
  current = {
    name: id,
    promise: (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = path.join(app.getPath('userData'), 'models');
      env.allowLocalModels = false;
      return pipeline('automatic-speech-recognition', id, {
        dtype: 'q8',
        device: 'cpu',
        progress_callback: (p) => {
          if (onProgress && p && p.status === 'progress' && p.total) {
            onProgress({ file: p.file, loaded: p.loaded, total: p.total });
          }
        },
      });
    })(),
  };
  current.promise.catch(() => {
    current = { name: null, promise: null };
  });
  return current.promise;
}

// audio: Float32Array, 16 кГц, моно.
async function transcribe(audio, { model = 'small', lang = 'auto', onProgress } = {}) {
  const asr = await getPipeline(model, onProgress);
  const opts = { task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 };
  if (lang === 'ru') opts.language = 'russian';
  if (lang === 'en') opts.language = 'english';
  const out = await asr(audio, opts);
  return String((out && out.text) || '').trim();
}

module.exports = { transcribe, MODELS };
