// Гости Пульса: приглашения, список, отзыв доступа.
// Хозяин один: его Telegram ID в TELEGRAM_ALLOWED_IDS и пароль PULS_TOKEN.
// Гости попадают только по одноразовому приглашению с ограниченным сроком
// и получают ограниченные права (разговор и поиск в интернете, без доступа к NAS).

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function createUsers({ file, log }) {
  let db = { users: {}, invites: {} };
  try {
    db = { users: {}, invites: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    /* первый запуск */
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(db, null, 2), { mode: 0o600 });
    } catch (err) {
      log('users: не удалось сохранить:', err.message);
    }
  }

  function purgeInvites() {
    const now = Date.now();
    let changed = false;
    for (const [code, inv] of Object.entries(db.invites)) {
      if (inv.expires < now) {
        delete db.invites[code];
        changed = true;
      }
    }
    if (changed) save();
  }

  return {
    // Приглашение: одноразовое, действует ttlHours часов.
    createInvite(name, ttlHours = 24) {
      purgeInvites();
      const code = crypto.randomBytes(12).toString('base64url');
      db.invites[sha(code)] = {
        name: String(name || 'Гость').slice(0, 40),
        expires: Date.now() + ttlHours * 3600e3,
        created: new Date().toISOString(),
      };
      save();
      return code;
    },

    // Принять приглашение по Телеграму. Возвращает гостя и его личный ключ для сайта
    // (ключ показывается один раз, хранится только его хеш).
    accept(code, tg) {
      purgeInvites();
      const key = sha(code);
      const inv = db.invites[key];
      if (!inv) return { error: 'Приглашение недействительно или уже использовано.' };
      delete db.invites[key];
      const id = String(tg.id);
      const webKey = 'g_' + crypto.randomBytes(24).toString('base64url');
      db.users[id] = {
        name: inv.name,
        username: tg.username || '',
        role: 'guest',
        added: new Date().toISOString(),
        webKeyHash: sha(webKey),
      };
      save();
      log(`users: гость ${inv.name} (${id}) принял приглашение`);
      return { user: { id, ...db.users[id] }, webKey };
    },

    byTelegram(id) {
      const u = db.users[String(id)];
      return u ? { id: String(id), ...u } : null;
    },

    byWebKey(key) {
      if (!key || !String(key).startsWith('g_')) return null;
      const h = sha(key);
      for (const [id, u] of Object.entries(db.users)) {
        const a = Buffer.from(u.webKeyHash || '', 'hex');
        const b = Buffer.from(h, 'hex');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return { id, ...u };
      }
      return null;
    },

    // Отзыв по Telegram ID или по имени.
    revoke(who) {
      const q = String(who || '').trim().replace(/^@/, '').toLowerCase();
      for (const [id, u] of Object.entries(db.users)) {
        if (id === q || u.name.toLowerCase() === q || (u.username || '').toLowerCase() === q) {
          delete db.users[id];
          save();
          log(`users: доступ гостя ${u.name} (${id}) отозван`);
          return { id, ...u };
        }
      }
      return null;
    },

    list() {
      purgeInvites();
      return {
        users: Object.entries(db.users).map(([id, u]) => ({ id, ...u })),
        invites: Object.values(db.invites),
      };
    },
  };
}

module.exports = { createUsers };
