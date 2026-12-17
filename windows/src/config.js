// Настройки программы: обычный JSON в папке пользователя.
// Пароль Пульса и секрет Cloudflare шифруются средствами Windows (safeStorage),
// поэтому в файле их не прочитать на другом компьютере или под другим пользователем.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const DEFAULTS = {
  serverUrl: 'https://puls.pulsfin.com',
  token: '',            // зашифрованный пароль Пульса (PULS_TOKEN)
  accessMode: 'login',  // login: вход по почте в окне; service: служебный токен Cloudflare
  cfClientId: '',
  cfClientSecret: '',   // зашифрован
  sessionId: null,
  orbVisible: true,
  orbPos: null,
  orbSize: 200,
  notify: true,
  pcAppsEnabled: ['yandex-music', 'kinopoisk', 'youtube'],
  pcCustomApps: [],
  pcBrowser: 'default',
  pcAllowAnyUrl: false,
  pcPreferDesktop: true,
  mediaWhere: {},
  agentEnabled: true,
  skin: 'plasma',
  ttsVoice: '',
  ttsRate: 1,
  voiceEngine: 'server', // server: распознаёт ядро на NAS; local: Whisper на этом ПК
  ttsEngine: 'server',   // server: голос Пульса с NAS; windows: голоса Windows
  voiceModel: 'small',  // base | small | medium
  voiceLang: 'auto',    // auto | ru | en
  voiceAutoSend: true,
  speak: false,
  autostart: true,
  hotkey: 'Control+Space',
  voiceHotkey: 'Control+Shift+Space',
};

const SECRET_KEYS = ['token', 'cfClientSecret'];

let file = null;
let data = { ...DEFAULTS };

function load() {
  file = path.join(app.getPath('userData'), 'settings.json');
  try {
    data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    data = { ...DEFAULTS };
  }
  return data;
}

function save() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function get(key) {
  if (SECRET_KEYS.includes(key)) return decrypt(data[key]);
  return data[key];
}

function set(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue;
    data[k] = SECRET_KEYS.includes(k) ? encrypt(v) : v;
  }
  save();
}

// Для окна настроек: секреты не отдаём, только «задан / не задан».
function publicView() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) {
    out[k] = SECRET_KEYS.includes(k) ? Boolean(data[k]) : data[k];
  }
  return out;
}

function encrypt(text) {
  if (!text) return '';
  // В Windows safeStorage шифрует через DPAPI текущего пользователя.
  if (safeStorage.isEncryptionAvailable()) {
    return 'enc:' + safeStorage.encryptString(String(text)).toString('base64');
  }
  if (process.platform === 'win32') throw new Error('Windows не дала зашифровать пароль, он не сохранён');
  return 'b64:' + Buffer.from(String(text)).toString('base64'); // только для разработки не в Windows
}

function decrypt(stored) {
  if (!stored) return '';
  try {
    if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    if (stored.startsWith('b64:')) return Buffer.from(stored.slice(4), 'base64').toString('utf8');
  } catch {
    return '';
  }
  return '';
}

module.exports = { load, get, set, publicView, DEFAULTS };
