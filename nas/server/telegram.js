// Пульс в Телеграме.
// Бот сам обращается к серверам Телеграма (long polling), поэтому порты на роутере
// открывать не нужно. Отвечает только тем, чьи Telegram ID перечислены в
// TELEGRAM_ALLOWED_IDS; остальным сообщает их ID и больше ничего не делает.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_MESSAGE = 4000; // лимит Телеграма 4096 символов, оставляем запас

function createTelegramBot({ token, allowedIds, stateDir, runClaude, running, log, apiBase, audit, users, version, inboxDir, drawingsDir, pdfDir, officeDir }) {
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

  async function downloadFile(fileId, wantedName) {
    const info = await call('getFile', { file_id: fileId });
    if (!info.file_path) throw new Error('Телеграм не отдал файл');
    const res = await fetch(`${fileBase}/${info.file_path}`, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`скачивание: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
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
          '/users: гости\n/revoke ID: отозвать доступ'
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
    // Файл (документ или фото): сохраняем во «входящие» и говорим Пульсу, где он лежит.
    let prompt = text;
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
      await send(chatId, 'Пока я понимаю текст, документы и фото. Голосовые добавим позже.');
      return;
    }
    if (busy.has(chatId)) {
      await send(chatId, 'Я ещё отвечаю на прошлое сообщение. Подождите или отправьте /stop.');
      return;
    }

    const sessionId = sessions[chatId] || null;
    if (sessionId && running.has(sessionId)) {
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
          busy.delete(chatId);
          if (ev.type === 'done' && ev.session_id) {
            sessions[chatId] = ev.session_id;
            saveSessions();
          }
          const reply = ev.type === 'done' ? ev.reply : `Ошибка: ${ev.message}`;
          send(chatId, reply)
            .catch((err) => log('telegram: не удалось отправить ответ:', err.message))
            .finally(resolve);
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
