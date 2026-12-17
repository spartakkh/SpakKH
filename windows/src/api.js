// Связь с ядром Пульса на NAS.
//
// Как программа проходит Cloudflare Access:
//  * Режим «Вход по почте» (по умолчанию). Программа открывает своё маленькое окно
//    со страницей входа Cloudflare, вы вводите почту и код из письма, как в браузере.
//    Cloudflare выдаёт пропуск (cookie CF_Authorization), программа хранит его у себя
//    и прикладывает к каждому запросу. Когда пропуск истечёт, окно входа откроется снова.
//  * Режим «Служебный токен». В Cloudflare создаётся пара Client ID / Client Secret,
//    программа отправляет их в заголовках, и вход по почте не нужен совсем.
// Если адрес Пульса домашний (например http://192.168.1.10:8787), Cloudflare не участвует.
//
// Все запросы идут через сетевой стек Chromium (net.request), поэтому работают
// прокси и сертификаты Windows.

'use strict';

const { net, session, BrowserWindow } = require('electron');
const config = require('./config');

const PARTITION = 'persist:puls';

class AccessError extends Error {
  constructor() {
    super('Нужен вход через Cloudflare');
    this.code = 'ACCESS';
  }
}

function ses() {
  return session.fromPartition(PARTITION);
}

// Пароль Пульса уходит только на его настоящий адрес или на NAS в домашней сети.
const OFFICIAL_URL = 'https://puls.pulsfin.com';
function isAllowedUrl(u) {
  u = String(u || '').trim().replace(/\/+$/, '');
  if (u === OFFICIAL_URL) return true;
  const m = u.match(/^https?:\/\/(\d+)\.(\d+)\.(\d+)\.(\d+)(:\d{1,5})?$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
function baseUrl() {
  const u = String(config.get('serverUrl') || '').trim().replace(/\/+$/, '');
  return isAllowedUrl(u) ? u : OFFICIAL_URL;
}

class ServerError extends Error {
  constructor(message, code, retryAfter) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// Общая обработка ответов ядра 0.7+: 401 пароль, 403 пропуск Access, 429 блокировка или лимит.
function checkReply(r) {
  const msg = (r.json && r.json.error) || '';
  if (r.status === 401) return new ServerError('Неверный пароль Пульса. Введите его заново в настройках.', 'TOKEN');
  if (r.status === 403) return new ServerError(msg || 'Доступ закрыт Cloudflare Access', 'ACCESS_DENIED');
  if (r.status === 429) {
    const sec = Number(r.retryAfter) || 60;
    const wait = sec >= 120 ? `${Math.ceil(sec / 60)} мин` : `${sec} с`;
    return new ServerError(`${msg || 'Слишком много запросов'}. Подождите ${wait}.`, 'LIMIT', sec);
  }
  return null;
}

function accessHeaders() {
  if (config.get('accessMode') !== 'service') return {};
  const id = config.get('cfClientId');
  const secret = config.get('cfClientSecret');
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {};
}

// Один запрос. onChunk (необязательно) получает кусочки ответа по мере прихода.
function request({ method = 'GET', path, body, raw, rawType, binary = false, headers = {}, auth = true, onChunk, signal }) {
  return new Promise((resolve, reject) => {
    const url = baseUrl() + path;
    if (!/^https?:\/\//.test(url)) return reject(new Error('Не задан адрес Пульса в настройках'));
    let req;
    try {
      req = net.request({
        method,
        url,
        session: ses(),
        useSessionCookies: true,
        redirect: 'manual',
        cache: 'no-store',
      });
    } catch (err) {
      return reject(err);
    }
    const all = { ...accessHeaders(), ...headers };
    if (auth) all.Authorization = 'Bearer ' + config.get('token');
    if (body !== undefined) all['Content-Type'] = 'application/json';
    if (raw !== undefined) all['Content-Type'] = rawType || 'application/octet-stream';
    for (const [k, v] of Object.entries(all)) req.setHeader(k, v);

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    // Cloudflare Access без пропуска отправляет на свою страницу входа.
    req.on('redirect', (status, m, redirectUrl) => {
      req.abort();
      if (/cloudflareaccess\.com|\/cdn-cgi\/access\//.test(redirectUrl)) fail(new AccessError());
      else fail(new Error(`Сервер перенаправил на ${redirectUrl}. Проверьте адрес Пульса.`));
    });

    req.on('response', (res) => {
      const type = String(res.headers['content-type'] || '');
      const status = res.statusCode;
      // 401/403 не от Пульса (Пульс всегда отвечает JSON): это Cloudflare.
      if ((status === 401 || status === 403) && !type.includes('json')) {
        res.on('data', () => {});
        return fail(new AccessError());
      }
      const chunks = [];
      res.on('data', (chunk) => {
        if (onChunk && status === 200) onChunk(chunk.toString('utf8'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const buf = Buffer.concat(chunks);
        const text = binary && status === 200 ? '' : buf.toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          /* не JSON */
        }
        const ra = res.headers['retry-after'];
        resolve({ status, json, text, type, buf, retryAfter: Array.isArray(ra) ? ra[0] : ra });
      });
      res.on('error', fail);
    });
    req.on('error', (err) => fail(new Error(humanNetError(err))));
    req.on('abort', () => fail(Object.assign(new Error('Запрос отменён'), { code: 'ABORTED' })));
    if (signal) signal.addEventListener('abort', () => req.abort(), { once: true });
    if (body !== undefined) req.write(JSON.stringify(body));
    if (raw !== undefined) req.write(raw);
    req.end();
  });
}

function humanNetError(err) {
  const m = String(err && err.message || err);
  if (/NAME_NOT_RESOLVED/.test(m)) return 'Адрес Пульса не найден. Проверьте его в настройках и интернет.';
  if (/CONNECTION_REFUSED|ADDRESS_UNREACHABLE|CONNECTION_TIMED_OUT|TIMED_OUT/.test(m)) return 'NAS не отвечает. Включён ли контейнер puls-core?';
  if (/INTERNET_DISCONNECTED/.test(m)) return 'Нет интернета.';
  if (/CERT/.test(m)) return 'Проблема с сертификатом сайта: ' + m;
  return m;
}

async function health() {
  const r = await request({ path: '/api/health', auth: false });
  if (r.status !== 200 || !r.json || !r.json.ok) throw new Error(`Пульс ответил кодом ${r.status}`);
  return r.json;
}

async function status() {
  const r = await request({ path: '/api/status' });
  const e = checkReply(r);
  if (e) throw e;
  if (r.status !== 200) throw new Error((r.json && r.json.error) || `Код ${r.status}`);
  return r.json;
}

// Сообщение Пульсу с потоковым ответом. onEvent получает события сервера:
// session, delta, tool, done, error.
async function chat({ message, sessionId, onEvent, signal }) {
  let buffer = '';
  let finished = false;
  const parse = (chunk) => {
    buffer += chunk.replace(/\r\n/g, '\n');
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = block.split('\n').filter((l) => l.startsWith('data:'));
      if (!dataLines.length) continue;
      try {
        const ev = JSON.parse(dataLines.map((l) => l.slice(5).trim()).join('\n'));
        if (ev.type === 'done' || ev.type === 'error') finished = true;
        onEvent(ev);
      } catch {
        /* пропускаем битый кусок */
      }
    }
  };
  const r = await request({
    method: 'POST',
    path: '/api/chat',
    headers: { Accept: 'text/event-stream' },
    body: { message, session_id: sessionId || undefined, stream: true },
    onChunk: parse,
    signal,
  });
  const e = checkReply(r);
  if (e) throw e;
  if (r.status === 409) throw new Error('Пульс ещё отвечает в этой беседе. Подождите или нажмите «Стоп».');
  if (r.status !== 200) throw new Error((r.json && r.json.error) || `Пульс ответил кодом ${r.status}`);
  if (buffer.trim()) parse('\n\n');
  if (!finished) onEvent({ type: 'error', message: 'Связь оборвалась до конца ответа' });
}

// Голос на сервере Пульса (ядро 0.9.6+): распознавание и озвучка без ключей на ПК.
async function voiceStt(audio, mime, lang) {
  const headers = {};
  if (lang === 'ru' || lang === 'en') headers['X-Puls-Lang'] = lang;
  const r = await request({ method: 'POST', path: '/api/voice/stt', raw: Buffer.from(audio), rawType: mime || 'audio/webm', headers });
  const e = checkReply(r);
  if (e) throw e;
  if (r.status !== 200) throw new ServerError((r.json && r.json.error) || `Код ${r.status}`, r.status === 404 || r.status === 503 ? 'NO_VOICE' : 'VOICE');
  return String((r.json && r.json.text) || '').trim();
}

async function voiceTts(text, lang) {
  const r = await request({ method: 'POST', path: '/api/voice/tts', body: { text, lang }, binary: true });
  const e = checkReply(r);
  if (e) throw e;
  if (r.status !== 200) throw new ServerError((r.json && r.json.error) || `Код ${r.status}`, 'VOICE');
  return r.buf;
}

// Обычный JSON-запрос к ядру с разбором ошибок.
async function call(method, path, body, opts = {}) {
  const r = await request({ method, path, body, ...opts });
  const e = checkReply(r);
  if (e) throw e;
  if (r.status === 404 && (!r.json || r.json.error === 'Не найдено')) {
    throw new ServerError('Ядро Пульса на NAS ещё не умеет это. Обновите puls-core.', 'NOT_SUPPORTED');
  }
  if (r.status === 204) return null;
  if (r.status < 200 || r.status >= 300) throw new ServerError((r.json && r.json.error) || `Код ${r.status}`, 'HTTP');
  return r.json;
}

// Техника дома: поиск, сопряжение и управление делает NAS, программа только показывает.
const devices = {
  list: () => call('GET', '/api/devices'),
  scan: () => call('POST', '/api/devices/scan', {}),
  save: (id, data) => call('POST', `/api/devices/${encodeURIComponent(id)}/save`, data || {}),
  remove: (id) => call('DELETE', `/api/devices/${encodeURIComponent(id)}`),
  pair: (id, data) => call('POST', `/api/devices/${encodeURIComponent(id)}/pair`, data || {}),
  command: (id, command, value) => call('POST', `/api/devices/${encodeURIComponent(id)}/command`, value === undefined ? { command } : { command, value }),
};

// Канал «ядро → ПК»: Пульс просит открыть приложение или нажать медиаклавишу.
const agent = {
  poll: (signal) => call('GET', '/api/agent/poll?wait=25', undefined, { signal }),
  result: (data) => call('POST', '/api/agent/result', data),
  catalog: (data) => call('POST', '/api/agent/catalog', data),
};

async function stop(sessionId) {
  if (!sessionId) return;
  await request({ method: 'POST', path: '/api/stop', body: { session_id: sessionId } }).catch(() => {});
}

// Окно входа Cloudflare. Возвращает true, когда пропуск получен.
let loginPromise = null;
function login(parent) {
  if (loginPromise) return loginPromise;
  loginPromise = new Promise((resolve) => {
    const target = baseUrl() + '/api/health';
    const win = new BrowserWindow({
      width: 520,
      height: 720,
      title: 'Пульс: вход через Cloudflare',
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true },
    });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      loginPromise = null;
      if (!win.isDestroyed()) win.close();
      resolve(ok);
    };
    const check = async (url) => {
      if (!url.startsWith(baseUrl())) return;
      const cookies = await ses().cookies.get({ url: baseUrl(), name: 'CF_Authorization' });
      if (cookies.length) finish(true);
    };
    win.webContents.on('did-navigate', (e, url) => check(url));
    win.webContents.on('did-redirect-navigation', (e, url) => check(url));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => finish(false));
    win.loadURL(target).catch(() => {});
  });
  return loginPromise;
}

async function logoutAccess() {
  await ses().clearStorageData({ storages: ['cookies'] });
}

module.exports = { health, status, chat, stop, voiceStt, voiceTts, devices, agent, login, logoutAccess, AccessError, isAllowedUrl, OFFICIAL_URL };
