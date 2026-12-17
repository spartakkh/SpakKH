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
  if (role === 'bot') {
    el.innerHTML = md.render(text);
    decorate(el, text);
  } else el.textContent = text;
  log.appendChild(el);
  scroll();
  if (store && role !== 'info') remember(role, text);
  return el;
}

// Кнопки под ответом: копировать и, если Пульс прислал вариант аномалии, добавить его.
function decorate(el, text) {
  if (!text || !text.trim()) return;
  const bar = document.createElement('div');
  bar.className = 'msg-actions';
  const copy = document.createElement('button');
  copy.textContent = 'Копировать';
  copy.onclick = async () => {
    await navigator.clipboard.writeText(text);
    copy.textContent = 'Скопировано ✓';
    setTimeout(() => (copy.textContent = 'Копировать'), 1500);
  };
  bar.appendChild(copy);
  for (const skin of findSkins(text)) {
    const b = document.createElement('button');
    b.className = 'skin';
    b.textContent = `✨ Добавить аномалию «${skin.name || 'новая'}»`;
    b.onclick = async () => {
      const r = await puls.addSkin(skin);
      b.textContent = `✓ «${r.name}» включена`;
      b.disabled = true;
    };
    bar.appendChild(b);
    bar.classList.add('always');
  }
  el.appendChild(bar);
}

function findSkins(text) {
  const out = [];
  const re = /```(?:json)?\s*([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) {
    try {
      const obj = JSON.parse(m[1]);
      if (obj && obj.pulsSkin) out.push(obj);
    } catch {
      /* не JSON */
    }
  }
  return out;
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
  decorate(current.el, current.text);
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

puls.onPrefill((p) => {
  closeSettings();
  if (p.info) return add('info', p.info, { store: false });
  if (p.send) return send(p.text);
  input.value = p.text || '';
  autosize();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
});

// ---------- перетаскивание файлов ----------

const TEXT_EXT = /\.(txt|md|csv|tsv|json|xml|html?|css|js|ts|py|php|sql|log|ini|conf|ya?ml|env|sh|bat|ps1|dxf|scr|lsp)$/i;
let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  dragDepth++;
  $('dropZone').classList.remove('hidden');
});
document.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $('dropZone').classList.add('hidden');
  }
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('dropZone').classList.add('hidden');
  const parts = [];
  for (const f of e.dataTransfer.files) {
    const isText = TEXT_EXT.test(f.name) || f.type.startsWith('text/');
    if (isText && f.size <= 150 * 1024) {
      const body = await f.text();
      parts.push(`Файл ${f.name}:\n\`\`\`\n${body}\n\`\`\``);
    } else {
      add('info', `${f.name}: передать можно только текстовые файлы до 150 КБ. Большие файлы и DWG положите в папку на NAS и назовите Пульсу путь.`, { store: false });
    }
  }
  if (parts.length) {
    input.value = (input.value ? input.value + '\n\n' : '') + parts.join('\n\n');
    autosize();
    input.focus();
  }
});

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
    showBanner(/^Доступ закрыт/.test(s.lastError || '') ? s.lastError : 'Cloudflare просит войти: почта и код из письма.', 'Войти', () => puls.accessLogin());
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
    let res = null;
    if (settings.voiceEngine !== 'local') {
      res = await puls.transcribeServer(new Uint8Array(await blob.arrayBuffer()), 'audio/webm');
      if (!res.ok && !res.fallback) throw new Error(res.error);
      if (!res.ok) {
        info.textContent = 'Сервер не распознал речь, распознаю на этом компьютере…';
        res = null;
      }
    }
    if (!res) res = await transcribeLocal(blob);
    if (!res.ok) throw new Error(res.error);
    handleTranscript(res.text);
  } catch (err) {
    puls.voiceState('idle');
    info.textContent = err.message;
    info.classList.remove('hidden');
    setTimeout(() => info.classList.add('hidden'), 6000);
  }
}

async function transcribeLocal(blob) {
  const decodeCtx = new AudioContext({ sampleRate: 16000 });
  const audioBuf = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
  decodeCtx.close();
  return puls.transcribe(audioBuf.getChannelData(0));
}

function handleTranscript(text) {
  const info = $('voiceInfo');
  info.classList.add('hidden');
  if (!text) {
    info.textContent = 'Не разобрал слов. Попробуйте ещё раз.';
    info.classList.remove('hidden');
    setTimeout(() => info.classList.add('hidden'), 3000);
    return;
  }
  if (settings.voiceAutoSend) send(text);
  else {
    input.value = (input.value ? input.value + ' ' : '') + text;
    autosize();
    input.focus();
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

let audioEl = null;
async function speak(text) {
  const plain = md.plain(text);
  if (!plain) return;
  const ru = /[а-яё]/i.test(plain);
  if (settings.ttsEngine !== 'windows') {
    const r = await puls.ttsServer(plain, ru ? 'ru' : 'en');
    if (r.ok) return playMp3(r.audio);
  }
  speakWindows(plain, ru);
}

function playMp3(bytes) {
  stopSpeaking();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
  audioEl = new Audio(url);
  audioEl.playbackRate = Number(settings.ttsRate) || 1;
  const ctx = new AudioContext();
  const src = ctx.createMediaElementSource(audioEl);
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  src.connect(an);
  an.connect(ctx.destination);
  const buf = new Float32Array(an.fftSize);
  let timer = null;
  const done = () => {
    clearInterval(timer);
    puls.voiceLevel(0);
    puls.voiceState('idle');
    URL.revokeObjectURL(url);
    ctx.close();
    audioEl = null;
  };
  audioEl.onplay = () => {
    puls.voiceState('speaking');
    // шар пульсирует по громкости речи
    timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      puls.voiceLevel(Math.min(1, Math.sqrt(sum / buf.length) * 6));
    }, 60);
  };
  audioEl.onended = audioEl.onerror = audioEl.onpause = done;
  audioEl.play().catch(done);
}

function speakWindows(plain, ru) {
  if (!window.speechSynthesis) return;
  const voices = speechSynthesis.getVoices();
  const chosen = settings.ttsVoice && voices.find((v) => v.name === settings.ttsVoice);
  const voice = chosen || voices.find((v) => v.lang.toLowerCase().startsWith(ru ? 'ru' : 'en'));
  const u = new SpeechSynthesisUtterance(plain.slice(0, 3000));
  if (voice) u.voice = voice;
  u.lang = voice ? voice.lang : ru ? 'ru-RU' : 'en-US';
  u.rate = Number(settings.ttsRate) || 1;
  let wobble = null;
  u.onstart = () => {
    puls.voiceState('speaking');
    // шар «говорит»: пульсирует в такт речи
    wobble = setInterval(() => puls.voiceLevel(0.25 + Math.random() * 0.45), 90);
  };
  u.onboundary = () => puls.voiceLevel(0.8);
  u.onend = u.onerror = () => {
    clearInterval(wobble);
    puls.voiceLevel(0);
    puls.voiceState('idle');
  };
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function stopSpeaking() {
  if (audioEl) audioEl.pause();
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
  $('sEngine').value = settings.voiceEngine;
  $('sTtsEngine').value = settings.ttsEngine;
  $('sLang').value = settings.voiceLang;
  $('sAutoSend').checked = settings.voiceAutoSend;
  $('sSpeak').checked = settings.speak;
  $('sOrb').checked = settings.orbVisible;
  $('sAutostart').checked = settings.autostart;
  $('sHotkey').value = settings.hotkey;
  $('sVoiceHotkey').value = settings.voiceHotkey;
  $('version').textContent = 'Версия программы ' + settings.version;
  $('sNotify').checked = settings.notify;
  $('sOrbSize').value = settings.orbSize;
  $('sOrbSizeVal').textContent = settings.orbSize + ' px';
  $('sRate').value = settings.ttsRate;
  $('sRateVal').textContent = Number(settings.ttsRate).toFixed(1) + '×';
  fillVoices();
  const sk = await puls.listSkins();
  skinPrompt = sk.prompt;
  const sel = $('sSkin');
  sel.innerHTML = '';
  for (const s of sk.list) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.custom ? `${s.name} (своя)` : s.name;
    sel.appendChild(o);
  }
  sel.value = sk.current;
}

function openSettings() {
  $('devices').classList.add('hidden');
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

let skinPrompt = '';
function fillVoices() {
  const sel = $('sVoice');
  const voices = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  sel.innerHTML = '<option value="">Выбирать сам (русский или английский)</option>';
  for (const v of voices.filter((v) => /^(ru|en)/i.test(v.lang))) {
    const o = document.createElement('option');
    o.value = v.name;
    o.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(o);
  }
  sel.value = settings.ttsVoice || '';
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = fillVoices;

$('sSkin').addEventListener('change', () => puls.selectSkin($('sSkin').value));
$('sOrbSize').addEventListener('input', () => {
  $('sOrbSizeVal').textContent = $('sOrbSize').value + ' px';
});
$('sOrbSize').addEventListener('input', () => puls.orbSetSize(Number($('sOrbSize').value)));
$('sRate').addEventListener('input', () => {
  $('sRateVal').textContent = Number($('sRate').value).toFixed(1) + '×';
});
$('btnSkinDir').onclick = () => puls.openSkinsDir();
$('btnSkinNew').onclick = () => {
  closeSettings();
  input.value = skinPrompt;
  autosize();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
};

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
    voiceEngine: $('sEngine').value,
    ttsEngine: $('sTtsEngine').value,
    voiceLang: $('sLang').value,
    voiceAutoSend: $('sAutoSend').checked,
    speak: $('sSpeak').checked,
    orbVisible: $('sOrb').checked,
    autostart: $('sAutostart').checked,
    hotkey: $('sHotkey').value.trim(),
    voiceHotkey: $('sVoiceHotkey').value.trim(),
    notify: $('sNotify').checked,
    orbSize: Number($('sOrbSize').value),
    ttsVoice: $('sVoice').value,
    ttsRate: Number($('sRate').value),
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
