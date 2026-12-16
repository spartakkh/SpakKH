// Пульс в Телеграме.
// Бот сам обращается к серверам Телеграма (long polling), поэтому порты на роутере
// открывать не нужно. Отвечает только тем, чьи Telegram ID перечислены в
// TELEGRAM_ALLOWED_IDS; остальным сообщает их ID и больше ничего не делает.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_MESSAGE = 4000; // лимит Телеграма 4096 символов, оставляем запас

function createTelegramBot({ token, allowedIds, stateDir, runClaude, running, log, apiBase, audit }) {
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
    const text = (msg.text || msg.caption || '').trim();

    if (!allowed.has(String(userId))) {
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
    if (flooded(chatId, 20)) {
      if (floods.get(chatId).length === 21) await send(chatId, 'Слишком много сообщений подряд, подождите минуту.');
      return;
    }

    if (text === '/start' || text === '/help') {
      await send(
        chatId,
        'Я Пульс. Пишите мне как обычно.\n/new: начать новую беседу\n/stop: остановить текущий ответ'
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
    if (!text) {
      await send(chatId, 'Пока я понимаю только текст. Голосовые добавим позже.');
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
      const child = runClaude({ message: text, sessionId, source: 'telegram' }, (ev) => {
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
