'use strict';
// Голос: обёртка над утилитой puls-voice (распознавание и озвучка).
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createVoice({ tmpDir, bin = process.env.PULS_VOICE_BIN || 'puls-voice', log = () => {} }) {
  fs.mkdirSync(tmpDir, { recursive: true });
  // Распознавание на процессоре NAS тяжёлое: по одному за раз.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  function run(args, input, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || '').trim().split('\n').pop() || err.message;
          return reject(new Error(msg.replace(/^puls-voice:\s*/, '')));
        }
        resolve(stdout);
      });
      if (input !== undefined) child.stdin.end(input);
    });
  }

  const tmpName = (ext) => path.join(tmpDir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);

  // file: путь к аудио или Buffer. Возвращает распознанный текст.
  async function transcribe(file, { lang = 'auto', ext = '.ogg' } = {}) {
    let p = file;
    let temp = null;
    if (Buffer.isBuffer(file)) {
      temp = p = tmpName(ext);
      fs.writeFileSync(p, file);
    }
    try {
      const out = await serial(() => run(['stt', p, '--lang', lang], undefined, 300000));
      return out.trim();
    } finally {
      if (temp) fs.rm(temp, { force: true }, () => {});
    }
  }

  // Возвращает MP3 (Buffer).
  async function speak(text, { lang = 'auto' } = {}) {
    const out = tmpName('.mp3');
    try {
      await run(['tts', out, '--lang', lang], String(text || ''), 120000);
      return fs.readFileSync(out);
    } finally {
      fs.rm(out, { force: true }, () => {});
    }
  }

  return { transcribe, speak };
}

module.exports = { createVoice };
