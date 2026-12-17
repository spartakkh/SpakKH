// «Плеер Пульса»: отдельное окно браузера для медиасервисов, где вы один раз входите
// в свои аккаунты (Яндекс, VK, YouTube…), и вход запоминается в программе.
// Пароли вводятся на официальных страницах сервисов; программа их не видит и не хранит.
// Пульс может открыть сервис или поиск в нём по вашей просьбе.

'use strict';

const { BrowserWindow, session, shell } = require('electron');

const PARTITION = 'persist:puls-media';

// drm: сервис показывает фильмы с защитой Widevine. В окне программы такие фильмы не
// воспроизводятся, поэтому их всегда открываем в обычном браузере (вход там).
const SERVICES = [
  {
    id: 'yandex-music', name: 'Яндекс Музыка', home: 'https://music.yandex.ru',
    login: 'https://passport.yandex.ru/auth?retpath=https%3A%2F%2Fmusic.yandex.ru',
    search: 'https://music.yandex.ru/search?text={q}',
    cookie: { url: 'https://yandex.ru', name: 'Session_id' },
  },
  {
    id: 'vk-music', name: 'VK Музыка', home: 'https://vk.com/audio',
    login: 'https://vk.com/login', search: 'https://vk.com/audio?q={q}',
    cookie: { url: 'https://vk.com', name: 'remixsid' },
  },
  {
    id: 'vk-video', name: 'VK Видео', home: 'https://vkvideo.ru',
    login: 'https://vk.com/login', search: 'https://vkvideo.ru/?q={q}',
    cookie: { url: 'https://vk.com', name: 'remixsid' },
  },
  {
    id: 'youtube', name: 'YouTube', home: 'https://www.youtube.com',
    login: 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fwww.youtube.com',
    search: 'https://www.youtube.com/results?search_query={q}',
    cookie: { url: 'https://www.youtube.com', name: 'LOGIN_INFO' },
  },
  {
    id: 'youtube-music', name: 'YouTube Music', home: 'https://music.youtube.com',
    login: 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com',
    search: 'https://music.youtube.com/search?q={q}',
    cookie: { url: 'https://www.youtube.com', name: 'LOGIN_INFO' },
  },
  {
    id: 'rutube', name: 'Rutube', home: 'https://rutube.ru', login: 'https://rutube.ru',
    search: 'https://rutube.ru/search/?query={q}',
  },
  {
    id: 'kinopoisk', name: 'Кинопоиск', home: 'https://hd.kinopoisk.ru', drm: true,
    search: 'https://www.kinopoisk.ru/index.php?kp_query={q}',
  },
  { id: 'okko', name: 'Okko', home: 'https://okko.tv', drm: true },
  { id: 'ivi', name: 'Иви', home: 'https://www.ivi.ru', drm: true, search: 'https://www.ivi.ru/search/?q={q}' },
];

function ses() {
  const s = session.fromPartition(PARTITION);
  if (!s.__pulsReady) {
    s.__pulsReady = true;
    // Некоторые сайты не пускают «встроенные» браузеры: представляемся обычным Chrome.
    s.setUserAgent(s.getUserAgent().replace(/\s(Electron|puls-windows|Пульс)\/\S+/g, ''));
    // Полный экран можно, микрофон и камеру сайтам не даём.
    s.setPermissionRequestHandler((wc, permission, cb) => cb(['fullscreen', 'clipboard-sanitized-write'].includes(permission)));
  }
  return s;
}

let win = null;

function playerWindow() {
  if (win && !win.isDestroyed()) return win;
  win = new BrowserWindow({
    width: 1150,
    height: 760,
    title: 'Плеер Пульса',
    autoHideMenuBar: true,
    backgroundColor: '#0b0f1a',
    webPreferences: { session: ses(), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // Окна входа (VK ID, Яндекс ID, Google) открываем в том же сеансе, чтобы вход сохранился.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!/^https:\/\//.test(url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 560, height: 720, autoHideMenuBar: true,
        webPreferences: { session: ses(), contextIsolation: true, sandbox: true, nodeIntegration: false },
      },
    };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!/^https?:\/\//.test(url)) e.preventDefault();
  });
  win.webContents.on('page-title-updated', (e, title) => {
    e.preventDefault();
    win.setTitle(`Плеер Пульса — ${title}`);
  });
  win.on('closed', () => { win = null; });
  return win;
}

function find(id) {
  const q = String(id || '').toLowerCase();
  return SERVICES.find((s) => s.id === q || s.name.toLowerCase() === q);
}

async function isSignedIn(s) {
  if (!s.cookie) return null; // не умеем проверить
  const c = await ses().cookies.get(s.cookie);
  return c.length > 0;
}

async function list({ openIn } = {}) {
  const out = [];
  for (const s of SERVICES) {
    out.push({
      id: s.id,
      name: s.name,
      drm: Boolean(s.drm),
      canSearch: Boolean(s.search),
      canLogin: Boolean(s.login) && !s.drm,
      signedIn: s.drm ? null : await isSignedIn(s),
      where: s.drm ? 'browser' : (openIn && openIn[s.id]) || 'player',
    });
  }
  return out;
}

function show(url) {
  const w = playerWindow();
  w.loadURL(url);
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function login(id) {
  const s = find(id);
  if (!s || !s.login) throw new Error('Для этого сервиса вход в программе не нужен');
  show(s.login);
  return `Открыл вход в ${s.name}. Войдите как обычно, программа запомнит вход.`;
}

async function logout(id) {
  const s = find(id);
  if (!s || !s.cookie) return 'Нечего выходить';
  const host = new URL(s.cookie.url).hostname.replace(/^www\./, '');
  const cookies = await ses().cookies.get({});
  for (const c of cookies) {
    const d = c.domain.replace(/^\./, '');
    if (d === host || d.endsWith('.' + host)) {
      const url = `http${c.secure ? 's' : ''}://${d}${c.path}`;
      await ses().cookies.remove(url, c.name);
    }
  }
  return `Вышли из ${s.name} в программе`;
}

// Открыть сервис (или поиск в нём): в плеере Пульса или в браузере (для DRM-фильмов).
function open(id, { query, where, openBrowser } = {}) {
  const s = find(id);
  if (!s) throw new Error(`Нет сервиса «${id}»`);
  let url = s.home;
  if (query) {
    if (!s.search) throw new Error(`В «${s.name}» поиск по просьбе не поддерживается`);
    url = s.search.replace('{q}', encodeURIComponent(String(query).slice(0, 200)));
  }
  if (s.drm || where === 'browser') {
    if (openBrowser) return openBrowser(url).replace(url, query ? `поиск «${query}» в ${s.name}` : s.name);
    shell.openExternal(url);
    return `Открыл ${s.name} в браузере`;
  }
  show(url);
  return query ? `Открыл поиск «${query}» в ${s.name}` : `Открыл ${s.name}`;
}

module.exports = { SERVICES, list, login, logout, open, find };
