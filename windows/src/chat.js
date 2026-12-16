// Окно чата Пульса: переписка, голос, настройки.
'use strict';

const $ = (id) => document.getElementById(id);
const log = $('log');
const input = $('input');

let settings = {};
let busy = false;
let current = null; // { el, text } ответ, который сейчас пишется

// ---------- история ----------

const HISTORY_KEY = 'puls_history';
let history = [];
try {
  history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
} catch {
  history = [];
}
function saveHistory() {
  history = history.slice(-200);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}
function remember(role, text) {
  history.push({ role, text });
  saveHistory();
}

function add(role, text, { store = true } = {}) {
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  if (role === 'bot') el.innerHTML = md.render(text);
  else el.textContent = text;
  log.appendChild(el);
  scroll();
  if (store && role !== 'info') remember(role, text);
  return el;
}

function scroll() {
  log.scrollTop = log.scrollHeight;
}

for (const m of history) add(m.role, m.text, { store: false });
if (!history.length) add('info', 'Привет! Напишите или скажите, что сделать. Ctrl+Пробел открывает и прячет это окно.', { store: false });

// ---------- отправка ----------

function setBusy(v) {
  busy = v;
  const b = $('btnSend');
  b.textContent = v ? '■' : '➤';
  b.title = v ? 'Остановить' : 'Отправить';
  b.classList.toggle('stop', v);
  b.classList.toggle('primary', !v);
}

async function send(text) {
  text = (text || '').trim();
  if (!text || busy) return;
  stopSpeaking();
  input.value = '';
  autosize();
  add('user', text);
  current = null;
  setBusy(true);
  await puls.send(text);
  setBusy(false);
}

function botMsg() {
  if (!current) {
    const el = add('bot', '', { store: false });
    el.classList.add('cursor');
    current = { el, text: '' };
  }
  return current;
}

let renderQueued = false;
function renderCurrent() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (current) {
      current.el.innerHTML = md.render(current.text);
      scroll();
    }
  });
}

function closeCurrent() {
  if (!current) return;
  current.el.classList.remove('cursor');
  current.el.innerHTML = md.render(current.text);
  if (current.text.trim()) remember('bot', current.text);
  else current.el.remove();
  current = null;
}

puls.onChatEvent((ev) => {
  if (ev.type === 'delta') {
    botMsg().text += ev.text;
    renderCurrent();
  } else if (ev.type === 'tool') {
    closeCurrent();
    add('tool', ev.input ? `${ev.name}: ${ev.input}` : ev.name, { store: false });
  } else if (ev.type === 'done') {
    const hadText = current && current.text.trim();
    if (!hadText && ev.reply && !log.lastElementChild?.classList.contains('bot')) {
      botMsg().text = ev.reply;
    }
    closeCurrent();
    if (ev.is_error) add('err', 'Пульс сообщил об ошибке.');
    if (settings.speak && ev.reply) speak(ev.reply);
  } else if (ev.type === 'error') {
    closeCurrent();
    add('err', ev.message, { store: false });
  }
});

$('btnSend').onclick = () => (busy ? puls.stop() : send(input.value));

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send(input.value);
  }
});
function autosize() {
  input.style.height = 'auto';
  input.style.height = Math.min(160, input.scrollHeight) + 'px';
}
input.addEventListener('input', () => {
  autosize();
  stopSpeaking();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('settings').classList.contains('hidden')) closeSettings();
    else puls.hide();
  }
});

$('btnNew').onclick = async () => {
  if (busy) return;
  await puls.newChat();
  history = [];
  saveHistory();
  log.innerHTML = '';
  add('info', 'Новая беседа', { store: false });
};
$('btnClose').onclick = () => puls.hide();
$('btnMin').onclick = () => puls.minimize();

puls.onFocus((opts) => {
  if (opts && opts.settings) openSettings();
  else input.focus();
});

// ---------- состояние связи ----------

function applyState(s) {
  const dot = $('dot');
  const text = $('statusText');
  dot.className = 'dot';
  const banner = $('banner');
  banner.classList.add('hidden');
  if (s.busy) {
    dot.classList.add('busy');
    text.textContent = 'думает…';
  } else if (s.conn === 'ok') {
    dot.classList.add('ok');
    text.textContent = 'на связи';
  } else if (s.conn === 'offline') {
    dot.classList.add('offline');
    text.textContent = 'нет связи';
    showBanner(s.lastError || 'Нет связи с NAS', 'Проверить', () => puls.checkConnection());
  } else if (s.conn === 'login') {
    dot.classList.add('attention');
    text.textContent = 'нужен вход';
    showBanner('Cloudflare просит войти: почта и код из письма.', 'Войти', () => puls.accessLogin());
  } else if (s.conn === 'token') {
    dot.classList.add('attention');
    text.textContent = 'нужен пароль';
    showBanner(s.lastError || 'Введите пароль Пульса.', 'Настройки', openSettings);
  } else {
    text.textContent = 'подключаюсь…';
  }
  if (s.voice === 'listening') text.textContent = 'слушаю…';
  if (s.voice === 'transcribing') text.textContent = 'распознаю речь…';
}
puls.onState(applyState);
puls.getState().then(applyState);

function showBanner(msg, label, fn) {
  const b = $('banner');
  b.textContent = msg;
  const btn = document.createElement('button');
  btn.textContent = label;
  btn.onclick = fn;
  b.appendChild(btn);
  b.classList.remove('hidden');
}

// ---------- голос: запись и распознавание ----------

let rec = null;

async function toggleVoice() {
  if (rec) return stopRecording();
  stopSpeaking();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    add('err', 'Нет доступа к микрофону: ' + err.message, { store: false });
    return;
  }
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const started = performance.now();
  let heard = false;
  let lastLoud = performance.now();

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const level = Math.min(1, rms * 8);
    puls.voiceLevel(level);
    const now = performance.now();
    if (rms > 0.02) {
      heard = true;
      lastLoud = now;
    }
    // Сами останавливаемся после паузы в речи или через минуту.
    if ((heard && now - lastLoud > 1600) || now - started > 60000) stopRecording();
    if (!heard && now - started > 8000) stopRecording();
  }, 50);

  rec = { recorder, stream, ctx, timer, chunks };
  recorder.onstop = () => finishRecording(chunks, heard);
  recorder.start(250);
  $('btnMic').classList.add('rec');
  $('voiceInfo').textContent = 'Слушаю… Говорите. Остановлюсь сам после паузы.';
  $('voiceInfo').classList.remove('hidden');
  puls.voiceState('listening');
}

function stopRecording() {
  if (!rec) return;
  const r = rec;
  rec = null;
  clearInterval(r.timer);
  puls.voiceLevel(0);
  $('btnMic').classList.remove('rec');
  try {
    r.recorder.stop();
  } catch {
    /* уже остановлен */
  }
  r.stream.getTracks().forEach((t) => t.stop());
  r.ctx.close();
}

async function finishRecording(chunks, heard) {
  const info = $('voiceInfo');
  if (!heard || !chunks.length) {
    puls.voiceState('idle');
    info.textContent = 'Ничего не услышал. Проверьте микрофон.';
    setTimeout(() => info.classList.add('hidden'), 3000);
    return;
  }
  info.textContent = 'Распознаю речь…';
  try {
    const blob = new Blob(chunks, { type: 'audio/webm' });
    const decodeCtx = new AudioContext({ sampleRate: 16000 });
    const audioBuf = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
    decodeCtx.close();
    const pcm = audioBuf.getChannelData(0);
    const res = await puls.transcribe(pcm);
    if (!res.ok) throw new Error(res.error);
    info.classList.add('hidden');
    if (!res.text) {
      info.textContent = 'Не разобрал слов. Попробуйте ещё раз.';
      info.classList.remove('hidden');
      setTimeout(() => info.classList.add('hidden'), 3000);
      return;
    }
    if (settings.voiceAutoSend) send(res.text);
    else {
      input.value = (input.value ? input.value + ' ' : '') + res.text;
      autosize();
      input.focus();
    }
  } catch (err) {
    puls.voiceState('idle');
    info.textContent = err.message;
    setTimeout(() => info.classList.add('hidden'), 6000);
  }
}

puls.onVoiceProgress((p) => {
  const info = $('voiceInfo');
  info.classList.remove('hidden');
  const pct = Math.round((p.loaded / p.total) * 100);
  info.textContent = `Первый запуск: скачиваю модель распознавания (${p.file}) ${pct}%…`;
});

$('btnMic').onclick = toggleVoice;
puls.onVoiceToggle(toggleVoice);

// ---------- озвучка ответов ----------

function speak(text) {
  const plain = md.plain(text);
  if (!plain || !window.speechSynthesis) return;
  const ru = /[а-яё]/i.test(plain);
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang.toLowerCase().startsWith(ru ? 'ru' : 'en'));
  const u = new SpeechSynthesisUtterance(plain.slice(0, 3000));
  if (voice) u.voice = voice;
  u.lang = ru ? 'ru-RU' : 'en-US';
  u.onstart = () => puls.voiceState('speaking');
  u.onend = u.onerror = () => puls.voiceState('idle');
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function stopSpeaking() {
  if (window.speechSynthesis && speechSynthesis.speaking) {
    speechSynthesis.cancel();
    puls.voiceState('idle');
  }
}

// ---------- настройки ----------

async function loadSettings() {
  settings = await puls.getSettings();
  $('sUrl').value = settings.serverUrl || '';
  $('sToken').value = '';
  $('sTokenHint').textContent = settings.token ? 'Пароль сохранён. Оставьте поле пустым, чтобы не менять.' : 'Пароль ещё не введён.';
  for (const r of document.querySelectorAll('input[name=access]')) r.checked = r.value === settings.accessMode;
  $('serviceFields').classList.toggle('hidden', settings.accessMode !== 'service');
  $('sCfId').value = settings.cfClientId || '';
  $('sCfSecret').value = '';
  $('sCfHint').textContent = settings.cfClientSecret ? 'Секрет сохранён.' : '';
  $('sModel').value = settings.voiceModel;
  $('sLang').value = settings.voiceLang;
  $('sAutoSend').checked = settings.voiceAutoSend;
  $('sSpeak').checked = settings.speak;
  $('sOrb').checked = settings.orbVisible;
  $('sAutostart').checked = settings.autostart;
  $('sHotkey').value = settings.hotkey;
  $('sVoiceHotkey').value = settings.voiceHotkey;
  $('version').textContent = 'Версия программы ' + settings.version;
}

function openSettings() {
  loadSettings();
  $('saveResult').textContent = '';
  $('settings').classList.remove('hidden');
}
function closeSettings() {
  $('settings').classList.add('hidden');
  input.focus();
}

for (const r of document.querySelectorAll('input[name=access]')) {
  r.addEventListener('change', () => $('serviceFields').classList.toggle('hidden', r.value !== 'service' || !r.checked));
}

$('btnSettings').onclick = () => ($('settings').classList.contains('hidden') ? openSettings() : closeSettings());
$('btnSettingsClose').onclick = closeSettings;
$('btnAccess').onclick = () => puls.accessLogin();

$('btnSave').onclick = async () => {
  const out = $('saveResult');
  out.textContent = 'Сохраняю и проверяю связь…';
  const access = document.querySelector('input[name=access]:checked');
  const res = await puls.setSettings({
    serverUrl: $('sUrl').value.trim(),
    token: $('sToken').value.trim(),
    accessMode: access ? access.value : 'login',
    cfClientId: $('sCfId').value.trim(),
    cfClientSecret: $('sCfSecret').value.trim(),
    voiceModel: $('sModel').value,
    voiceLang: $('sLang').value,
    voiceAutoSend: $('sAutoSend').checked,
    speak: $('sSpeak').checked,
    orbVisible: $('sOrb').checked,
    autostart: $('sAutostart').checked,
    hotkey: $('sHotkey').value.trim(),
    voiceHotkey: $('sVoiceHotkey').value.trim(),
  });
  await loadSettings();
  const msgs = {
    ok: '✅ Связь есть, пароль верный.',
    login: '🔑 Сервер найден, нужен вход через Cloudflare. Нажмите «Войти в Cloudflare заново».',
    token: '❌ ' + (res.lastError || 'Неверный пароль Пульса.'),
    offline: '❌ ' + (res.lastError || 'Нет связи с NAS.'),
  };
  out.textContent = msgs[res.conn] || '';
  if (res.hotkeyProblems && res.hotkeyProblems.length) {
    out.textContent += ` Не удалось занять сочетание: ${res.hotkeyProblems.join(', ')} (его уже использует другая программа).`;
  }
};

loadSettings();
input.focus();
