// Пульс для Windows: сфера на рабочем столе, окно чата, Ctrl+Пробел, иконка у часов, голос.

'use strict';

const path = require('node:path');
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, nativeImage, session, dialog,
  clipboard, Notification,
} = require('electron');
const config = require('./config');
const api = require('./api');
const skins = require('./skins');
const pcapps = require('./pcapps');
const media = require('./media');
const { createAgent } = require('./agent');

const ASSETS = path.join(__dirname, '..', 'assets');
const IS_DEV = process.argv.includes('--dev');

let orbWin = null;
let chatWin = null;
let tray = null;
let quitting = false;

const state = {
  conn: 'unknown',   // ok | offline | login | token | unknown
  busy: false,       // Пульс отвечает
  voice: 'idle',     // idle | listening | transcribing | speaking
  lastError: '',
};
let chatAbort = null;
// После неверного пароля сервер считает попытки (5 подряд блокируют адрес на час),
// поэтому, пока пароль не исправлен, программа не стучится с ним снова.
let tokenRejected = false;
let pauseUntil = 0;
const MAX_MESSAGE_BYTES = 200 * 1024;
let currentSkin = null;
let agent = null;

function sendSkin(skin) {
  if (orbWin && !orbWin.isDestroyed()) orbWin.webContents.send('orb:skin', skin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showChat());
  app.whenReady().then(start);
}

app.setAppUserModelId('com.spakkh.puls');

function start() {
  config.load();
  currentSkin = skins.get(config.get('skin'));
  Menu.setApplicationMenu(null);

  // Микрофон разрешаем только нашим собственным окнам.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const own = String(details.requestingUrl || wc.getURL()).startsWith('file://');
    cb(own && (permission === 'media' || permission === 'clipboard-sanitized-write'));
  });

  createOrb();
  createChat();
  createTray();
  registerHotkeys();
  applyAutostart();
  healthLoop();
  agent = createAgent({
    canRun: () => state.conn === 'ok' && !tokenRejected,
    onAction: (text) => {
      if (!chatWin.isDestroyed()) chatWin.webContents.send('chat:prefill', { info: text });
      if (config.get('notify') && Notification.isSupported() && !(chatWin.isVisible() && chatWin.isFocused())) {
        new Notification({ title: 'Пульс', body: text, icon: path.join(ASSETS, 'icon.png'), silent: true }).show();
      }
    },
  });
}

// ---------- окна ----------

function webPrefs() {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
  };
}

function guardNavigation(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
}

function createOrb() {
  const size = clampSize(config.get('orbSize'));
  const area = screen.getPrimaryDisplay().workArea;
  let pos = config.get('orbPos');
  if (!pos || !screen.getAllDisplays().some((d) => inside(d.workArea, pos.x + size / 2, pos.y + size / 2))) {
    pos = { x: area.x + area.width - size - 24, y: area.y + area.height - size - 24 };
  }
  orbWin = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: size,
    height: size,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    show: false,
    webPreferences: webPrefs(),
  });
  orbWin.setAlwaysOnTop(true, 'floating');
  orbWin.setVisibleOnAllWorkspaces(true);
  orbWin.loadFile(path.join(__dirname, 'orb.html'));
  guardNavigation(orbWin);
  orbWin.once('ready-to-show', () => {
    if (config.get('orbVisible')) orbWin.showInactive();
    pushState();
  });
  orbWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      setOrbVisible(false);
    }
  });
}

function clampSize(v) {
  return Math.round(Math.min(480, Math.max(100, Number(v) || 200)));
}

// Меняет размер сферы, сохраняя её центр на месте.
function resizeOrb(size) {
  size = clampSize(size);
  const b = orbWin.getBounds();
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  orbWin.setBounds({ x: Math.round(cx - size / 2), y: Math.round(cy - size / 2), width: size, height: size });
  config.set({ orbSize: size, orbPos: { x: Math.round(cx - size / 2), y: Math.round(cy - size / 2) } });
}

function inside(r, x, y) {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

function createChat() {
  chatWin = new BrowserWindow({
    width: 440,
    height: 640,
    minWidth: 340,
    minHeight: 420,
    frame: false,
    show: false,
    skipTaskbar: false,
    backgroundColor: '#0b0f1a',
    title: 'Пульс',
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: webPrefs(),
  });
  chatWin.loadFile(path.join(__dirname, 'chat.html'));
  guardNavigation(chatWin);
  chatWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      chatWin.hide();
    }
  });
  if (IS_DEV) chatWin.webContents.openDevTools({ mode: 'detach' });
}

function placeChat() {
  const [w, h] = chatWin.getSize();
  let area;
  let x;
  let y;
  if (orbWin && orbWin.isVisible()) {
    const ob = orbWin.getBounds();
    area = screen.getDisplayNearestPoint({ x: ob.x, y: ob.y }).workArea;
    x = ob.x + ob.width / 2 > area.x + area.width / 2 ? ob.x - w - 8 : ob.x + ob.width + 8;
    y = ob.y + ob.height - h;
  } else {
    area = screen.getPrimaryDisplay().workArea;
    x = area.x + area.width - w - 24;
    y = area.y + area.height - h - 24;
  }
  x = Math.min(Math.max(x, area.x + 8), area.x + area.width - w - 8);
  y = Math.min(Math.max(y, area.y + 8), area.y + area.height - h - 8);
  chatWin.setPosition(Math.round(x), Math.round(y));
}

let chatPlaced = false;
function showChat(opts = {}) {
  if (!chatWin) return;
  if (!chatPlaced || !chatWin.isVisible()) {
    if (!chatPlaced) placeChat();
    chatPlaced = true;
  }
  chatWin.show();
  chatWin.focus();
  chatWin.webContents.send('chat:focus', opts);
}

function toggleChat() {
  if (chatWin.isVisible() && chatWin.isFocused()) chatWin.hide();
  else showChat();
}

function setOrbVisible(v) {
  config.set({ orbVisible: v });
  if (v) orbWin.showInactive();
  else orbWin.hide();
  rebuildTrayMenu();
}

// ---------- иконка у часов ----------

function createTray() {
  const img = nativeImage.createFromPath(path.join(ASSETS, 'tray.png'));
  tray = new Tray(img);
  tray.setToolTip('Пульс');
  tray.on('click', toggleChat);
  rebuildTrayMenu();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const hk = config.get('hotkey').replace('Control', 'Ctrl').replace('Space', 'Пробел');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Открыть чат (${hk})`, click: () => showChat() },
    { label: 'Сказать голосом', click: () => startVoice() },
    { label: 'Текст из буфера обмена', submenu: clipboardMenu() },
    { type: 'separator' },
    { label: 'Показывать сферу', type: 'checkbox', checked: config.get('orbVisible'), click: (m) => setOrbVisible(m.checked) },
    { label: 'Запускать вместе с Windows', type: 'checkbox', checked: config.get('autostart'), click: (m) => { config.set({ autostart: m.checked }); applyAutostart(); } },
    { label: 'Настройки', click: () => showChat({ settings: true }) },
    { type: 'separator' },
    { label: 'Выйти из Пульса', click: () => { quitting = true; app.quit(); } },
  ]));
}

const CLIP_ACTIONS = [
  { label: 'Объяснить', prompt: 'Объясни простыми словами:' },
  { label: 'Перевести (русский ↔ английский)', prompt: 'Переведи на русский, а если текст уже на русском, то на английский:' },
  { label: 'Исправить ошибки', prompt: 'Исправь ошибки и улучши стиль, верни готовый текст:' },
  { label: 'Кратко пересказать', prompt: 'Кратко перескажи главное:' },
  { label: 'Ответить на письмо', prompt: 'Составь вежливый ответ на это сообщение:' },
];

function clipboardMenu() {
  return CLIP_ACTIONS.map((a) => ({ label: a.label, click: () => askAboutClipboard(a.prompt) }));
}

function askAboutClipboard(prompt) {
  const text = clipboard.readText().trim();
  showChat();
  if (!text) {
    chatWin.webContents.send('chat:prefill', { info: 'В буфере обмена нет текста. Скопируйте текст (Ctrl+C) и попробуйте снова.' });
    return;
  }
  chatWin.webContents.send('chat:prefill', { text: `${prompt}\n\n${text.slice(0, 20000)}`, send: true });
}

function notifyReply(text) {
  if (!config.get('notify') || !Notification.isSupported()) return;
  if (chatWin.isVisible() && chatWin.isFocused()) return;
  const body = String(text || '').replace(/[`*#>_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180) || 'Ответ готов';
  const n = new Notification({ title: 'Пульс ответил', body, icon: path.join(ASSETS, 'icon.png'), silent: false });
  n.on('click', () => showChat());
  n.show();
}

function applyAutostart() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: Boolean(config.get('autostart')) });
}

// ---------- горячие клавиши ----------

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const problems = [];
  const hk = config.get('hotkey');
  const vhk = config.get('voiceHotkey');
  if (hk && !safeRegister(hk, toggleChat)) problems.push(hk);
  if (vhk && !safeRegister(vhk, startVoice)) problems.push(vhk);
  rebuildTrayMenu();
  return problems;
}

function safeRegister(accel, fn) {
  try {
    return globalShortcut.register(accel, fn);
  } catch {
    return false;
  }
}

function startVoice() {
  showChat();
  chatWin.webContents.send('voice:toggle');
}

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* живём в трее */ });

// ---------- состояние сферы ----------

function orbMode() {
  if (state.voice === 'listening') return 'listening';
  if (state.voice === 'speaking') return 'speaking';
  if (state.busy || state.voice === 'transcribing') return 'thinking';
  if (state.conn === 'offline') return 'offline';
  if (state.conn === 'login' || state.conn === 'token') return 'attention';
  return 'idle';
}

function pushState() {
  const payload = { mode: orbMode(), ...state, skin: currentSkin };
  for (const w of [orbWin, chatWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('state', payload);
  }
  if (tray) {
    const tips = {
      idle: 'Пульс: на связи',
      thinking: 'Пульс думает…',
      listening: 'Пульс слушает',
      speaking: 'Пульс говорит',
      offline: 'Пульс: нет связи с NAS',
      attention: state.conn === 'token' ? 'Пульс: нужен пароль' : 'Пульс: нужен вход через Cloudflare',
    };
    tray.setToolTip(tips[payload.mode] || 'Пульс');
  }
}

function setConn(conn, err = '') {
  state.conn = conn;
  state.lastError = err;
  pushState();
}

function handleServerError(err) {
  if (err.code === 'ACCESS') setConn('login', err.message);
  else if (err.code === 'ACCESS_DENIED') setConn('login', err.message);
  else if (err.code === 'TOKEN') {
    tokenRejected = true;
    setConn('token', err.message);
  } else if (err.code === 'LIMIT') {
    pauseUntil = Date.now() + (err.retryAfter || 60) * 1000;
    setConn('offline', err.message);
  } else setConn('offline', err.message);
}

async function checkConnection() {
  try {
    await api.health();
    if (!config.get('token')) return setConn('token', 'Введите пароль Пульса в настройках');
    if (tokenRejected) return setConn('token', 'Неверный пароль Пульса. Введите его заново в настройках.');
    if (Date.now() < pauseUntil) return { ...state };
    await api.status();
    setConn('ok');
  } catch (err) {
    handleServerError(err);
  }
  return { ...state };
}

let firstCheck = true;
async function healthLoop() {
  await checkConnection();
  if (firstCheck) {
    firstCheck = false;
    const noToken = !config.get('token');
    if (state.conn === 'token' || state.conn === 'login') showChat({ settings: noToken || state.conn === 'token' });
    // Без пароля сначала просим пароль; окно Cloudflare откроется после «Сохранить».
    if (!noToken && state.conn === 'login' && config.get('accessMode') === 'login') {
      if (await api.login(chatWin)) await checkConnection();
    }
  }
  setTimeout(healthLoop, state.conn === 'ok' ? 60000 : 20000);
}

// ---------- обмен с окнами ----------

ipcMain.handle('settings:get', () => ({ ...config.publicView(), version: app.getVersion() }));

ipcMain.handle('settings:set', async (e, patch) => {
  const clean = { ...patch };
  // Пустое поле пароля значит «не менять».
  for (const k of ['token', 'cfClientSecret']) if (clean[k] === '' || clean[k] == null) delete clean[k];
  if ('serverUrl' in clean && !api.isAllowedUrl(clean.serverUrl)) {
    return { ...state, conn: 'offline', lastError: `Адрес не подходит. Можно только ${api.OFFICIAL_URL} или адрес NAS в домашней сети (например http://192.168.1.10:8787).` };
  }
  if (clean.token || clean.cfClientId || clean.cfClientSecret || 'serverUrl' in clean) tokenRejected = false;
  try {
    config.set(clean);
  } catch (err) {
    return { ...state, conn: 'offline', lastError: err.message };
  }
  const problems = registerHotkeys();
  applyAutostart();
  if ('orbVisible' in clean) setOrbVisible(Boolean(clean.orbVisible));
  if ('orbSize' in clean) resizeOrb(clean.orbSize);
  let result = await checkConnection();
  if (result.conn === 'login' && config.get('accessMode') === 'login') {
    if (await api.login(chatWin)) result = await checkConnection();
  }
  return { ...result, hotkeyProblems: problems };
});

ipcMain.handle('conn:check', () => checkConnection());
ipcMain.handle('state:get', () => ({ mode: orbMode(), ...state, skin: currentSkin }));

ipcMain.handle('skins:list', () => ({ list: skins.list(), current: config.get('skin'), prompt: skins.PROMPT }));
ipcMain.handle('skins:select', (e, id) => {
  currentSkin = skins.get(id);
  config.set({ skin: currentSkin.id });
  sendSkin(currentSkin);
  return currentSkin.id;
});
ipcMain.handle('skins:preview', (e, id) => {
  sendSkin(skins.get(id));
  return true;
});
ipcMain.handle('skins:add', (e, raw) => {
  const id = skins.add(raw);
  currentSkin = skins.get(id);
  config.set({ skin: currentSkin.id });
  sendSkin(currentSkin);
  if (orbWin && !orbWin.isVisible()) setOrbVisible(true);
  return { id, name: currentSkin.name };
});
ipcMain.handle('skins:openDir', () => {
  require('node:fs').mkdirSync(skins.dir(), { recursive: true });
  return shell.openPath(skins.dir());
});

ipcMain.handle('access:login', async () => {
  await api.logoutAccess();
  const ok = await api.login(chatWin);
  await checkConnection();
  return ok;
});

ipcMain.handle('chat:send', async (e, message) => {
  if (state.busy) return { ok: false, error: 'Пульс ещё отвечает' };
  if (Buffer.byteLength(String(message)) > MAX_MESSAGE_BYTES) {
    const error = 'Сообщение слишком большое (больше 200 КБ). Сократите текст или файл.';
    chatWin.webContents.send('chat:event', { type: 'error', message: error });
    return { ok: false, error };
  }
  if (tokenRejected) {
    const error = 'Пароль Пульса не подошёл. Откройте ⚙ и введите его заново.';
    chatWin.webContents.send('chat:event', { type: 'error', message: error });
    return { ok: false, error };
  }
  state.busy = true;
  pushState();
  const send = (ev) => {
    if (ev.type === 'session' || (ev.type === 'done' && ev.session_id)) config.set({ sessionId: ev.session_id });
    if (ev.type === 'done') notifyReply(ev.reply);
    if (!chatWin.isDestroyed()) chatWin.webContents.send('chat:event', ev);
  };
  const attempt = async () => {
    chatAbort = new AbortController();
    await api.chat({ message, sessionId: config.get('sessionId'), onEvent: send, signal: chatAbort.signal });
  };
  try {
    try {
      await attempt();
    } catch (err) {
      if (err.code !== 'ACCESS' && err.code !== 'ACCESS_DENIED') throw err;
      setConn('login', err.message);
      if (config.get('accessMode') !== 'login') throw new Error('Cloudflare не пропускает служебный токен. Проверьте его в настройках.');
      if (!(await api.login(chatWin))) throw new Error('Вход через Cloudflare не завершён');
      await attempt();
    }
    if (state.conn !== 'ok') checkConnection();
    return { ok: true };
  } catch (err) {
    if (err.code) handleServerError(err);
    send({ type: 'error', message: err.message });
    return { ok: false, error: err.message };
  } finally {
    chatAbort = null;
    state.busy = false;
    pushState();
  }
});

ipcMain.handle('chat:stop', async () => {
  await api.stop(config.get('sessionId'));
  return true;
});

ipcMain.handle('chat:new', () => {
  config.set({ sessionId: null });
  return true;
});

ipcMain.handle('voice:transcribe', async (e, audio, model, lang) => {
  state.voice = 'transcribing';
  pushState();
  try {
    const whisper = require('./whisper');
    const text = await whisper.transcribe(audio, {
      model: model || config.get('voiceModel'),
      lang: lang || config.get('voiceLang'),
      onProgress: (p) => !chatWin.isDestroyed() && chatWin.webContents.send('voice:progress', p),
    });
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: 'Не удалось распознать речь: ' + err.message };
  } finally {
    state.voice = 'idle';
    pushState();
  }
});

// ---------- техника дома (через NAS) ----------

async function wrap(fn) {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (['TOKEN', 'LIMIT', 'ACCESS', 'ACCESS_DENIED'].includes(err.code)) handleServerError(err);
    return { ok: false, code: err.code || '', error: err.message };
  }
}
ipcMain.handle('devices:list', () => wrap(() => api.devices.list()));
ipcMain.handle('devices:scan', () => wrap(() => api.devices.scan()));
ipcMain.handle('devices:save', (e, id, data) => wrap(() => api.devices.save(id, data)));
ipcMain.handle('devices:remove', (e, id) => wrap(() => api.devices.remove(id)));
ipcMain.handle('devices:pair', (e, id, data) => wrap(() => api.devices.pair(id, data)));
ipcMain.handle('devices:command', (e, id, command, value) => wrap(() => api.devices.command(id, command, value)));

// ---------- приложения на ПК ----------

function pcView() {
  return {
    apps: pcapps.list(),
    browsers: pcapps.browsers().map((b) => ({ id: b.id, name: b.name })),
    browser: config.get('pcBrowser'),
    anyUrl: config.get('pcAllowAnyUrl'),
    preferDesktop: config.get('pcPreferDesktop'),
    agentEnabled: config.get('agentEnabled'),
    agentStatus: agent ? agent.status() : 'off',
  };
}
function pcChanged() {
  if (agent) agent.catalogChanged();
  return pcView();
}
ipcMain.handle('pc:view', () => pcView());
ipcMain.handle('pc:open', (e, args) => wrap(() => pcapps.open(args)));
ipcMain.handle('pc:media', (e, key) => wrap(async () => pcapps.media(key)));
ipcMain.handle('pc:enable', (e, id, on) => {
  pcapps.setEnabled(id, on);
  return pcChanged();
});
ipcMain.handle('pc:settings', (e, patch) => {
  const allowed = {};
  for (const k of ['pcBrowser', 'pcAllowAnyUrl', 'pcPreferDesktop', 'agentEnabled']) if (k in patch) allowed[k] = patch[k];
  config.set(allowed);
  return pcChanged();
});
ipcMain.handle('pc:add', async (e, data) => {
  try {
    pcapps.addCustom(data);
    return { ok: true, view: pcChanged() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('pc:remove', (e, id) => {
  pcapps.removeCustom(id);
  return pcChanged();
});
ipcMain.handle('media:list', () => media.list({ openIn: config.get('mediaWhere') }));
ipcMain.handle('media:login', (e, id) => wrap(async () => media.login(id)));
ipcMain.handle('media:logout', (e, id) => wrap(() => media.logout(id)));
ipcMain.handle('media:where', (e, id, where) => {
  config.set({ mediaWhere: { ...(config.get('mediaWhere') || {}), [id]: where === 'browser' ? 'browser' : 'player' } });
  return media.list({ openIn: config.get('mediaWhere') });
});
ipcMain.handle('media:search', (e, id, query) => wrap(async () => pcapps.search({ app: id, query })));

ipcMain.handle('pc:pickExe', async () => {
  const r = await dialog.showOpenDialog(chatWin, {
    title: 'Выберите программу',
    properties: ['openFile'],
    filters: [{ name: 'Программы', extensions: ['exe', 'lnk'] }],
  });
  return r.canceled ? '' : r.filePaths[0];
});

// Распознавание на сервере; если сервер не умеет или недоступен, на этом ПК.
ipcMain.handle('voice:stt', async (e, bytes, mime) => {
  state.voice = 'transcribing';
  pushState();
  try {
    const text = await api.voiceStt(bytes, mime, config.get('voiceLang'));
    return { ok: true, text };
  } catch (err) {
    if (['TOKEN', 'LIMIT'].includes(err.code)) {
      handleServerError(err);
      return { ok: false, error: err.message };
    }
    return { ok: false, fallback: true, error: err.message };
  } finally {
    state.voice = 'idle';
    pushState();
  }
});

ipcMain.handle('voice:tts', async (e, text, lang) => {
  try {
    const buf = await api.voiceTts(String(text).slice(0, 4000), lang);
    return { ok: true, audio: new Uint8Array(buf) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.on('voice:state', (e, v) => {
  state.voice = v;
  pushState();
});

ipcMain.on('voice:level', (e, level) => {
  if (orbWin && !orbWin.isDestroyed()) orbWin.webContents.send('voice:level', level);
});

ipcMain.on('chat:hide', () => chatWin.hide());
ipcMain.on('chat:minimize', () => chatWin.minimize());

ipcMain.on('orb:click', () => toggleChat());

ipcMain.on('orb:menu', () => {
  Menu.buildFromTemplate([
    { label: 'Открыть чат', click: () => showChat() },
    { label: 'Сказать голосом', click: () => startVoice() },
    { label: 'Текст из буфера обмена', submenu: clipboardMenu() },
    { label: 'Размер сферы', submenu: [
      { label: 'Маленькая', click: () => resizeOrb(130) },
      { label: 'Средняя', click: () => resizeOrb(200) },
      { label: 'Большая', click: () => resizeOrb(300) },
      { label: 'Огромная', click: () => resizeOrb(420) },
    ] },
    { label: 'Настройки', click: () => showChat({ settings: true }) },
    { type: 'separator' },
    { label: 'Спрятать сферу', click: () => setOrbVisible(false) },
    { label: 'Выйти из Пульса', click: () => { quitting = true; app.quit(); } },
  ]).popup({ window: orbWin });
});

ipcMain.on('orb:drag', (e, { dx, dy }) => {
  const [x, y] = orbWin.getPosition();
  orbWin.setPosition(Math.round(x + dx), Math.round(y + dy));
});

ipcMain.on('orb:dragend', () => {
  const [x, y] = orbWin.getPosition();
  config.set({ orbPos: { x, y } });
});

ipcMain.on('orb:size', (e, size) => resizeOrb(size));

ipcMain.on('orb:resize', (e, factor) => {
  resizeOrb(orbWin.getBounds().width * Number(factor || 1));
});

ipcMain.on('orb:ignore', (e, ignore) => {
  orbWin.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
});

process.on('uncaughtException', (err) => {
  console.error(err);
  if (app.isReady() && !quitting) {
    dialog.showErrorBox('Пульс: ошибка', String(err && err.stack || err));
  }
});
