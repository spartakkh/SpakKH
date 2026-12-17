// Пульс в Телеграме.
// Бот сам обращается к серверам Телеграма (long polling), поэтому порты на роутере
// открывать не нужно. Отвечает только тем, чьи Telegram ID перечислены в
// TELEGRAM_ALLOWED_IDS; остальным сообщает их ID и больше ничего не делает.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_MESSAGE = 4000; // лимит Телеграма 4096 символов, оставляем запас

function createTelegramBot({ token, allowedIds, stateDir, runClaude, running, log, apiBase, audit, users, version, inboxDir, drawingsDir, pdfDir, officeDir, voice }) {
  const fileBase = `${apiBase || 'https://api.telegram.org'}/file/bot${token}`;
  const MAX_FILE = 20 * 1024 * 1024; // больше Телеграм ботам не отдаёт

  // Скачивает файл из сообщения в папку «входящие» и возвращает путь.
  const DRAWING_EXT = /\.(dwg|dxf|dwf|dws|dwt)$/i;
  const PDF_EXT = /\.pdf$/i;
  const OFFICE_EXT = /\.(docx?|docm|dotx?|rtf|odt|xlsx?|xlsm|xlsb|xltx?|csv|ods|pptx?|pptm|ppsx?|potx?|odp|vsdx?|mpp|one)$/i;
  function canWrite(dir) {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  async function fetchFile(fileId) {
    const info = await call('getFile', { file_id: fileId });
    if (!info.file_path) throw new Error('Телеграм не отдал файл');
    const res = await fetch(`${fileBase}/${info.file_path}`, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`скачивание: HTTP ${res.status}`);
    return { info, buf: Buffer.from(await res.arrayBuffer()) };
  }

  async function downloadFile(fileId, wantedName) {
    const { info, buf } = await fetchFile(fileId);
    // Дата по часам NAS (TZ контейнера), а не по UTC.
    const day = new Date().toLocaleDateString('sv-SE');
    // Чертежи, PDF и документы Office кладём в свои папки (если они подключены), остальное во «входящие».
    const name = wantedName || '';
    let base = inboxDir;
    if (DRAWING_EXT.test(name) && drawingsDir && canWrite(drawingsDir)) base = path.join(drawingsDir, 'Входящие');
    else if (PDF_EXT.test(name) && pdfDir && canWrite(pdfDir)) base = path.join(pdfDir, 'Входящие');
    else if (OFFICE_EXT.test(name) && officeDir && canWrite(officeDir)) base = path.join(officeDir, 'Входящие');
    const dir = path.join(base, day);
    fs.mkdirSync(dir, { recursive: true });
    const safe = (wantedName || path.basename(info.file_path))
      .replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_')
      .replace(/^\.+/, '_')
      .slice(0, 120) || 'file';
    let target = path.join(dir, safe);
    for (let i = 2; fs.existsSync(target); i++) {
      const ext = path.extname(safe);
      target = path.join(dir, `${path.basename(safe, ext)} (${i})${ext}`);
    }
    fs.writeFileSync(target, buf);
    return { path: target, size: buf.length };
  }
  let botName = '';
  const api = `${apiBase || 'https://api.telegram.org'}/bot${token}`;
  const allowed = new Set(allowedIds.map(String));
  const stateFile = path.join(stateDir, 'telegram-sessions.json');
  let sessions = {};
  try {
    sessions = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    sessions = {};
  }
  const busy = new Map(); // chatId -> child
  const waiters = new Map(); // chatId -> [resolve] очередь сообщений, ждущих ответа
  const placeholder = { kill() {} };
  function waitTurn(chatId) {
    if (!busy.has(chatId)) {
      busy.set(chatId, placeholder);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const q = waiters.get(chatId) || [];
      q.push(resolve);
      waiters.set(chatId, q);
    });
  }
  function releaseTurn(chatId) {
    const q = waiters.get(chatId);
    if (q && q.length) {
      busy.set(chatId, placeholder);
      q.shift()();
    } else {
      waiters.delete(chatId);
      busy.delete(chatId);
    }
  }
  // Голосовые ответы: auto (голосом на голосовое), on (всегда), off. Хранится по чатам.
  const voiceFile = path.join(stateDir, 'telegram-voice.json');
  let voicePrefs = {};
  try {
    voicePrefs = JSON.parse(fs.readFileSync(voiceFile, 'utf8'));
  } catch {
    voicePrefs = {};
  }
  const defaultVoiceMode = ['auto', 'on', 'off'].includes(process.env.PULS_VOICE_REPLY) ? process.env.PULS_VOICE_REPLY : 'auto';
  const voiceMode = (chatId) => voicePrefs[chatId] || defaultVoiceMode;
  function saveVoicePrefs() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(voiceFile, JSON.stringify(voicePrefs, null, 2));
    } catch (err) {
      log('telegram: не удалось сохранить настройки голоса:', err.message);
    }
  }

  async function sendVoice(chatId, mp3) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('voice', new Blob([mp3], { type: 'audio/mpeg' }), 'puls.mp3');
    const res = await fetch(`${api}/sendVoice`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(data.description || `sendVoice: HTTP ${res.status}`);
  }
  let offset = 0;
  let stopped = false;
  const floods = new Map(); // chatId -> [timestamps]
  const strangerSeen = new Map(); // userId -> время последнего ответа

  function flooded(chatId, limit) {
    const now = Date.now();
    const list = (floods.get(chatId) || []).filter((t) => now - t < 60e3);
    list.push(now);
    floods.set(chatId, list);
    return list.length > limit;
  }

  function saveSessions() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(sessions, null, 2));
    } catch (err) {
      log('telegram: не удалось сохранить беседы:', err.message);
    }
  }

  async function call(method, body, { timeoutMs = 30000 } = {}) {
    const res = await fetch(`${api}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) {
      const err = new Error(data.description || `Telegram ${method}: HTTP ${res.status}`);
      err.code = data.error_code || res.status;
      throw err;
    }
    return data.result;
  }

  function splitText(text) {
    const parts = [];
    let rest = text || '…';
    while (rest.length > MAX_MESSAGE) {
      let cut = rest.lastIndexOf('\n', MAX_MESSAGE);
      if (cut < MAX_MESSAGE / 2) cut = MAX_MESSAGE;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^\n/, '');
    }
    parts.push(rest);
    return parts;
  }

  async function send(chatId, text) {
    for (const part of splitText(text)) {
      await call('sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
    }
  }

  async function handleMessage(msg) {
    const chatId = msg.chat.id;
    const userId = msg.from && msg.from.id;
    // «/invite@ИмяБота Анна» → «/invite Анна»
    const text = (msg.text || msg.caption || '').trim().replace(/^(\/[a-z_]+)@[A-Za-z0-9_]+/i, '$1');

    const isOwner = allowed.has(String(userId));
    let guest = !isOwner && users ? users.byTelegram(userId) : null;

    // Гость пришёл по ссылке-приглашению: /start КОД
    const startCode = text.match(/^\/start\s+([A-Za-z0-9_-]{8,64})$/);
    if (!isOwner && !guest && startCode && users && msg.chat.type === 'private') {
      const r = users.accept(startCode[1], msg.from);
      if (r.error) {
        if (audit) audit.write({ ev: 'invite_bad', user: userId });
        await send(chatId, r.error + ' Попросите хозяина прислать новое.');
        return;
      }
      if (audit) {
        audit.write({ ev: 'invite_accepted', user: userId, name: r.user.name });
        audit.alert(`гость «${r.user.name}» (${msg.from.username ? '@' + msg.from.username : 'ID ' + userId}) принял приглашение. Отозвать: /revoke ${userId}`);
      }
      await send(
        chatId,
        `Здравствуйте, ${r.user.name}! Я Пульс. Пишите мне, я отвечу и могу поискать в интернете.\n\n` +
          `Ваш личный ключ для веб-версии (сохраните, больше он не покажется):\n${r.webKey}`
      );
      return;
    }

    // Хозяин или уже приглашённый гость открыл ссылку-приглашение: не тратим её и не отдаём ИИ.
    if ((isOwner || guest) && /^\/start\s+\S+/.test(text)) {
      await send(
        chatId,
        isOwner
          ? 'Это ссылка-приглашение для гостя. Вы хозяин, вам она не нужна, и она осталась неиспользованной: перешлите её человеку, которого приглашаете.'
          : 'У вас уже есть доступ к Пульсу, просто напишите сообщение.'
      );
      return;
    }

    if (!isOwner && !guest) {
      const uname = msg.from && msg.from.username ? '@' + msg.from.username : 'без имени';
      log(`telegram: чужой пользователь ${userId} (${uname})`);
      if (audit) audit.write({ ev: 'tg_stranger', user: userId, username: uname });
      const last = strangerSeen.get(userId) || 0;
      if (Date.now() - last < 60 * 60e3) return; // отвечаем чужому не чаще раза в час
      strangerSeen.set(userId, Date.now());
      if (audit && allowed.size) audit.alert(`чужой человек пишет боту: ${uname}, ID ${userId}, текст: «${text.slice(0, 80)}»`);
      await send(
        chatId,
        `Это личный бот. Ваш Telegram ID: ${userId}. ` +
          'Если вы хозяин, добавьте его в TELEGRAM_ALLOWED_IDS и перезапустите Пульса.'
      );
      return;
    }
    if (msg.chat.type !== 'private') return; // в группах молчим
    if (flooded(chatId, isOwner ? 20 : 10)) {
      if (floods.get(chatId).length === 21) await send(chatId, 'Слишком много сообщений подряд, подождите минуту.');
      return;
    }

    // Команды хозяина: приглашения и гости.
    if (isOwner && users) {
      const inv = text.match(/^\/invite(?:\s+(.+?))?(?:\s+(\d{1,3})ч)?$/i);
      if (inv) {
        const name = (inv[1] || 'Гость').trim();
        const hours = Math.min(Number(inv[2] || 24), 168);
        const code = users.createInvite(name, hours);
        if (audit) audit.write({ ev: 'invite_created', name, hours });
        await send(
          chatId,
          `Приглашение для «${name}», действует ${hours} ч, сработает один раз.\n` +
            `Перешлите эту ссылку человеку:\nhttps://t.me/${botName}?start=${code}\n\n` +
            'Гость сможет разговаривать с Пульсом и искать в интернете, но не увидит ваш NAS, сайт и файлы.'
        );
        return;
      }
      if (text === '/users') {
        const l = users.list();
        const lines = l.users.map((u) => `• ${u.name}${u.username ? ' @' + u.username : ''}, ID ${u.id}, с ${u.added.slice(0, 10)}`);
        await send(
          chatId,
          (lines.length ? 'Гости:\n' + lines.join('\n') : 'Гостей нет.') +
            `\nНеиспользованных приглашений: ${l.invites.length}.\nОтозвать: /revoke ID или имя`
        );
        return;
      }
      const rv = text.match(/^\/revoke\s+(.+)$/);
      if (rv) {
        const u = users.revoke(rv[1]);
        if (u && audit) audit.write({ ev: 'revoked', user: u.id, name: u.name });
        await send(chatId, u ? `Доступ гостя «${u.name}» отозван.` : 'Такого гостя нет. Список: /users');
        return;
      }
    }

    if (text === '/version') {
      await send(chatId, `Пульс ${version || '?'}`);
      return;
    }
    if (text === '/start' || text === '/help') {
      if (!isOwner) {
        await send(chatId, 'Я Пульс. Пишите мне как обычно.\n/new: новая беседа\n/stop: остановить ответ');
        return;
      }
      await send(
        chatId,
        'Я Пульс. Пишите мне как обычно.\n/new: начать новую беседу\n/stop: остановить текущий ответ\n' +
          '/invite Имя: приглашение гостю (можно добавить срок, например /invite Анна 48ч)\n' +
          '/users: гости\n/revoke ID: отозвать доступ\n' +
          '/voice: голосовые ответы (auto, on, off). Голосовые сообщения я понимаю сам.'
      );
      return;
    }
    const vm = text.match(/^\/voice(?:\s+(on|off|auto|вкл|выкл|авто))?$/i);
    if (vm) {
      const map = { вкл: 'on', выкл: 'off', авто: 'auto' };
      if (vm[1]) {
        const m = map[vm[1].toLowerCase()] || vm[1].toLowerCase();
        voicePrefs[chatId] = m;
        saveVoicePrefs();
      }
      const cur = voiceMode(chatId);
      const desc = { auto: 'отвечаю голосом на голосовые', on: 'отвечаю голосом всегда', off: 'отвечаю только текстом' };
      await send(
        chatId,
        `Голосовые ответы: ${desc[cur]}.` + (voice ? '' : '\nОзвучка на сервере не настроена.') +
          '\nИзменить: /voice auto, /voice on или /voice off'
      );
      return;
    }
    if (text === '/new') {
      delete sessions[chatId];
      saveSessions();
      await send(chatId, 'Начинаю новую беседу.');
      return;
    }
    if (text === '/stop') {
      const child = busy.get(chatId);
      if (child) child.kill('SIGTERM');
      await send(chatId, child ? 'Останавливаю.' : 'Сейчас ничего не выполняется.');
      return;
    }
    // Голосовое сообщение, кружок или аудио: распознаём и отвечаем как на текст.
    let prompt = text;
    let fromVoice = false;
    const audioMsg = msg.voice || msg.video_note || msg.audio;
    if (audioMsg) {
      if (!voice) {
        await send(chatId, 'Распознавание голоса на сервере не настроено.');
        return;
      }
      if (audioMsg.file_size && audioMsg.file_size > MAX_FILE) {
        await send(chatId, 'Запись больше 20 МБ: Телеграм не даёт ботам скачивать такие.');
        return;
      }
      call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
      try {
        const { info, buf } = await fetchFile(audioMsg.file_id);
        const ext = path.extname(info.file_path || '') || (msg.video_note ? '.mp4' : '.ogg');
        const heard = await voice.transcribe(buf, { ext });
        if (!heard) {
          await send(chatId, 'Не разобрал слов в записи. Попробуйте ещё раз.');
          return;
        }
        if (audit) audit.write({ ev: 'tg_voice', chars: heard.length, user: userId });
        await send(chatId, `🎙 ${heard.length > 400 ? heard.slice(0, 400) + '…' : heard}`);
        prompt = text ? `${text}\n\n${heard}` : heard;
        fromVoice = true;
      } catch (err) {
        log('telegram: не удалось распознать голос:', err.message);
        await send(chatId, `Не удалось распознать голос: ${err.message}`);
        return;
      }
    }
    const wantVoice = Boolean(voice) && (voiceMode(chatId) === 'on' || (voiceMode(chatId) === 'auto' && fromVoice));
    if (fromVoice) {
      prompt += '\n\n[Сообщение продиктовано голосом и распознано автоматически, в словах возможны ошибки распознавания.]';
    }
    if (wantVoice) {
      prompt += '\n[Ответ будет озвучен голосом: отвечай коротко и разговорно, без таблиц, списков и блоков кода, если о них не просят.]';
    }

    // Файл (документ или фото): сохраняем во «входящие» и говорим Пульсу, где он лежит.
    const doc = msg.document || (Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null);
    if (doc) {
      if (!isOwner) {
        await send(chatId, 'Файлы может присылать только хозяин.');
        return;
      }
      if (!inboxDir) {
        await send(chatId, 'Приём файлов не настроен.');
        return;
      }
      if (doc.file_size && doc.file_size > MAX_FILE) {
        await send(chatId, 'Файл больше 20 МБ: Телеграм не даёт ботам скачивать такие. Положите его на NAS и скажите Пульсу путь.');
        return;
      }
      try {
        const name = msg.document ? msg.document.file_name : `photo-${Date.now()}.jpg`;
        const saved = await downloadFile(doc.file_id, name);
        if (audit) audit.write({ ev: 'tg_file', path: saved.path, size: saved.size });
        prompt =
          (text || 'Посмотри этот файл и коротко скажи, что в нём.') +
          `\n\n[Хозяин прислал файл через Телеграм. Он сохранён: ${saved.path} (${Math.round(saved.size / 1024)} КБ)]`;
      } catch (err) {
        log('telegram: не удалось скачать файл:', err.message);
        await send(chatId, `Не удалось получить файл: ${err.message}`);
        return;
      }
    }
    if (!prompt) {
      await send(chatId, 'Я понимаю текст, голосовые, документы и фото. Это сообщение пустое.');
      return;
    }
    // Пока Пульс отвечает, новые сообщения ждут своей очереди (не больше двух).
    const queued = busy.has(chatId);
    if (queued && (waiters.get(chatId) || []).length >= 2) {
      await send(chatId, 'Я ещё отвечаю, и в очереди уже два сообщения. Подождите или отправьте /stop.');
      return;
    }
    const turn = waitTurn(chatId); // место в очереди занимаем сразу, до любых await
    if (queued) await send(chatId, 'Принял, отвечу сразу после текущего ответа.');
    await turn;

    const sessionId = sessions[chatId] || null;
    if (sessionId && running.has(sessionId)) {
      releaseTurn(chatId);
      await send(chatId, 'Эта беседа сейчас занята в другом окне. Подождите или отправьте /new.');
      return;
    }

    const typing = () => call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    typing();
    const typingTimer = setInterval(typing, 4500);
    const tools = [];

    await new Promise((resolve) => {
      const user = isOwner ? undefined : { role: 'guest', id: guest.id, name: guest.name };
      const child = runClaude({ message: prompt, sessionId, source: isOwner ? 'telegram' : 'telegram-guest', user }, (ev) => {
        if (ev.type === 'session') {
          sessions[chatId] = ev.session_id;
          saveSessions();
        } else if (ev.type === 'tool') {
          tools.push(ev.name);
        } else if (ev.type === 'done' || ev.type === 'error') {
          clearInterval(typingTimer);
          if (ev.type === 'done' && ev.session_id) {
            sessions[chatId] = ev.session_id;
            saveSessions();
          }
          const reply = ev.type === 'done' ? ev.reply : `Ошибка: ${ev.message}`;
          send(chatId, reply)
            .then(async () => {
              if (!wantVoice || ev.type !== 'done' || !reply) return;
              call('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => {});
              try {
                await sendVoice(chatId, await voice.speak(reply));
              } catch (err) {
                log('telegram: не удалось озвучить ответ:', err.message);
              }
            })
            .catch((err) => log('telegram: не удалось отправить ответ:', err.message))
            .finally(() => {
              releaseTurn(chatId);
              resolve();
            });
        }
      });
      busy.set(chatId, child);
    });
    log(`telegram: ответ отправлен chat=${chatId} tools=${tools.length}`);
  }

  async function loop() {
    try {
      const me = await call('getMe');
      botName = me.username;
      log(`telegram: бот @${me.username} запущен, разрешённых ID: ${allowed.size}`);
      await call('setMyCommands', {
        commands: [
          { command: 'new', description: 'Новая беседа' },
          { command: 'stop', description: 'Остановить ответ' },
          { command: 'voice', description: 'Голосовые ответы: auto, on, off' },
        ],
      }).catch(() => {});
    } catch (err) {
      log('telegram: неверный токен бота или нет связи с Телеграмом:', err.message);
    }

    let delay = 1000;
    while (!stopped) {
      try {
        const updates = await call(
          'getUpdates',
          { offset, timeout: 50, allowed_updates: ['message'] },
          { timeoutMs: 60000 }
        );
        delay = 1000;
        for (const u of updates) {
          offset = u.update_id + 1;
          if (u.message) {
            // Не ждём ответа: пока Пульс думает, бот принимает /stop и другие команды.
            handleMessage(u.message).catch((err) => log('telegram: ошибка:', err.message));
          }
        }
      } catch (err) {
        if (stopped) break;
        log('telegram: нет связи, повтор через', delay / 1000, 'с:', err.message);
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 60000);
      }
    }
  }

  return {
    notify(text) {
      for (const id of allowed) {
        send(id, text).catch((err) => log('telegram: не удалось отправить тревогу:', err.message));
      }
    },
    start() {
      loop();
    },
    stop() {
      stopped = true;
      for (const child of busy.values()) child.kill('SIGTERM');
    },
  };
}

module.exports = { createTelegramBot };
