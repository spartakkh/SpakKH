// Приложения и сервисы на этом компьютере, которые может открывать Пульс:
// Яндекс Музыка, Кинопоиск, YouTube и другие, нужный браузер, медиаклавиши.
// Пульс может открыть только то, что вы включили в списке, и только адреса http(s).

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { shell, app: electronApp } = require('electron');
const config = require('./config');
const mediaSvc = require('./media');

const BUILTIN = [
  { id: 'yandex-music', name: 'Яндекс Музыка', url: 'https://music.yandex.ru', protocol: 'yandexmusic://' },
  { id: 'kinopoisk', name: 'Кинопоиск', url: 'https://hd.kinopoisk.ru' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com' },
  { id: 'youtube-music', name: 'YouTube Music', url: 'https://music.youtube.com' },
  { id: 'vk-music', name: 'VK Музыка', url: 'https://vk.com/audio' },
  { id: 'vk-video', name: 'VK Видео', url: 'https://vkvideo.ru' },
  { id: 'okko', name: 'Okko', url: 'https://okko.tv' },
  { id: 'ivi', name: 'Иви', url: 'https://www.ivi.ru' },
  { id: 'rutube', name: 'Rutube', url: 'https://rutube.ru' },
  { id: 'yandex', name: 'Яндекс (поиск)', url: 'https://ya.ru' },
  { id: 'gmail', name: 'Почта Gmail', url: 'https://mail.google.com' },
  { id: 'yandex-mail', name: 'Яндекс Почта', url: 'https://mail.yandex.ru' },
];

// Где обычно стоят браузеры в Windows.
function browserCandidates() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  return [
    { id: 'yandex', name: 'Яндекс Браузер', paths: [path.join(local, 'Yandex', 'YandexBrowser', 'Application', 'browser.exe')] },
    { id: 'chrome', name: 'Google Chrome', paths: [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')] },
    { id: 'edge', name: 'Microsoft Edge', paths: [path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] },
    { id: 'firefox', name: 'Firefox', paths: [path.join(pf, 'Mozilla Firefox', 'firefox.exe'), path.join(pf86, 'Mozilla Firefox', 'firefox.exe')] },
    { id: 'opera', name: 'Opera', paths: [path.join(local, 'Programs', 'Opera', 'opera.exe')] },
  ];
}

function browsers() {
  const found = [{ id: 'default', name: 'Браузер по умолчанию' }];
  for (const b of browserCandidates()) {
    const exe = b.paths.find((p) => p && fs.existsSync(p));
    if (exe) found.push({ id: b.id, name: b.name, exe });
  }
  return found;
}

function customApps() {
  const list = config.get('pcCustomApps');
  return Array.isArray(list) ? list : [];
}

// Всё, что показывается в списке, с отметкой «включено для Пульса».
function list() {
  const enabled = new Set(config.get('pcAppsEnabled') || []);
  return [...BUILTIN, ...customApps().map((a) => ({ ...a, custom: true }))].map((a) => ({
    id: a.id,
    name: a.name,
    url: a.url || '',
    exe: a.exe || '',
    custom: Boolean(a.custom),
    enabled: enabled.has(a.id),
  }));
}

function find(idOrName) {
  const q = String(idOrName || '').trim().toLowerCase();
  return list().find((a) => a.id === q || a.name.toLowerCase() === q);
}

function isWebUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:';
  } catch {
    return false;
  }
}

function openUrl(url, browserId) {
  if (!isWebUrl(url)) throw new Error('Открываю только адреса, начинающиеся с http:// или https://');
  const id = browserId || config.get('pcBrowser') || 'default';
  const b = browsers().find((x) => x.id === id);
  if (b && b.exe) {
    spawn(b.exe, [url], { detached: true, stdio: 'ignore' }).unref();
    return `Открыл ${url} в ${b.name}`;
  }
  shell.openExternal(url);
  return `Открыл ${url}`;
}

// Открыть приложение из списка. fromPuls: просьба пришла от Пульса, тогда только включённые.
async function open({ app, url, browser }, { fromPuls = false } = {}) {
  if (url && !app) {
    if (fromPuls && !config.get('pcAllowAnyUrl')) {
      throw new Error('Открывать любые адреса не разрешено. Включите это в программе: Устройства → Приложения.');
    }
    return openUrl(url, browser);
  }
  const a = find(app);
  if (!a) throw new Error(`Нет приложения «${app}» в списке программы`);
  if (fromPuls && !a.enabled) throw new Error(`«${a.name}» не включено для Пульса в программе на ПК`);
  if (a.exe) {
    if (!fs.existsSync(a.exe)) throw new Error(`Файл не найден: ${a.exe}`);
    spawn(a.exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(a.exe) }).unref();
    return `Запустил ${a.name}`;
  }
  // Медиасервисы со входом открываются в «Плеере Пульса» (если не выбран браузер).
  if (mediaSvc.find(a.id) && !browser && whereFor(a.id) === 'player' && !useDesktop(b0(a.id))) {
    return mediaSvc.open(a.id, { openBrowser: (u) => openUrl(u) });
  }
  const b = BUILTIN.find((x) => x.id === a.id);
  if (!browser && useDesktop(b)) {
    // Если установлено приложение (например Яндекс Музыка), откроется оно.
    try {
      await shell.openExternal(b.protocol);
      return `Открыл ${a.name} (приложение)`;
    } catch {
      /* приложение не установлено: откроем сайт */
    }
  }
  return openUrl(a.url, browser).replace(a.url, a.name);
}

// Медиаклавиши Windows: управляют тем, что сейчас играет (музыка, видео в браузере).
const MEDIA_KEYS = { play_pause: 179, next: 176, prev: 177, volume_up: 175, volume_down: 174, mute: 173, stop: 178 };

function media(key, times = 1) {
  const code = MEDIA_KEYS[key];
  if (!code) throw new Error(`Неизвестная клавиша: ${key}`);
  if (process.platform !== 'win32') return `(не Windows) клавиша ${key}`;
  const n = Math.max(1, Math.min(25, Number(times) || 1));
  const script = `$w = New-Object -ComObject WScript.Shell; 1..${n} | ForEach-Object { $w.SendKeys([char]${code}) }`;
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { stdio: 'ignore', windowsHide: true });
  const names = { play_pause: 'Пауза/воспроизведение', next: 'Следующий трек', prev: 'Предыдущий трек', volume_up: 'Громче', volume_down: 'Тише', mute: 'Звук вкл/выкл', stop: 'Стоп' };
  return names[key];
}

// Установлено ли настольное приложение сервиса (например Яндекс Музыка) и хотим ли его.
function useDesktop(b) {
  if (!b || !b.protocol || config.get('pcPreferDesktop') === false) return false;
  try {
    return Boolean(electronApp.getApplicationNameForProtocol(b.protocol));
  } catch {
    return false;
  }
}

function b0(id) {
  return BUILTIN.find((x) => x.id === id);
}

function whereFor(id) {
  const m = config.get('mediaWhere') || {};
  return m[id] || 'player';
}

// Найти и открыть в сервисе: «включи Нирвану в Яндекс Музыке».
function search({ app, query, browser }, { fromPuls = false } = {}) {
  const a = find(app);
  if (!a) throw new Error(`Нет сервиса «${app}»`);
  if (fromPuls && !a.enabled) throw new Error(`«${a.name}» не включено для Пульса в программе на ПК`);
  if (!mediaSvc.find(a.id)) throw new Error(`В «${a.name}» поиск не поддерживается`);
  const where = browser ? 'browser' : whereFor(a.id);
  return mediaSvc.open(a.id, { query, where, openBrowser: (u) => openUrl(u, browser) });
}

function addCustom({ name, url, exe }) {
  name = String(name || '').trim().slice(0, 60);
  if (!name) throw new Error('Укажите название');
  if (url && !isWebUrl(url)) throw new Error('Адрес должен начинаться с http:// или https://');
  if (!url && !exe) throw new Error('Укажите адрес сайта или выберите программу');
  const id = 'my-' + Date.now().toString(36);
  config.set({ pcCustomApps: [...customApps(), { id, name, url: url || '', exe: exe || '' }] });
  setEnabled(id, true);
  return id;
}

function removeCustom(id) {
  config.set({ pcCustomApps: customApps().filter((a) => a.id !== id) });
  setEnabled(id, false);
}

function setEnabled(id, on) {
  const set = new Set(config.get('pcAppsEnabled') || []);
  if (on) set.add(id);
  else set.delete(id);
  config.set({ pcAppsEnabled: [...set] });
}

// Что знает о ПК Пульс: только включённые приложения и браузеры.
function catalog() {
  return {
    pcApps: list().filter((a) => a.enabled).map((a) => ({ id: a.id, name: a.name })),
    browsers: browsers().map((b) => ({ id: b.id, name: b.name })),
    mediaKeys: Object.keys(MEDIA_KEYS),
    searchable: list().filter((a) => a.enabled && mediaSvc.find(a.id) && mediaSvc.find(a.id).search).map((a) => a.id),
    anyUrl: Boolean(config.get('pcAllowAnyUrl')),
  };
}

module.exports = { list, browsers, open, search, whereFor, media, addCustom, removeCustom, setEnabled, catalog, MEDIA_KEYS };
