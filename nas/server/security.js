// Защита Пульса: блокировка подбора пароля, проверка Cloudflare Access,
// журнал действий и тревоги в Телеграм.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// ---------- адрес клиента ----------

function isPrivate(ip) {
  return (
    !ip ||
    ip === '::1' ||
    ip.startsWith('127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    ip.startsWith('fc') ||
    ip.startsWith('fd') ||
    ip.startsWith('fe80')
  );
}

// Запросы через туннель Cloudflare приходят с адреса внутри дома, а настоящий адрес
// посетителя в заголовке CF-Connecting-IP. Заголовку верим, только если запрос
// пришёл изнутри сети (снаружи его можно подделать).
function clientIp(req) {
  const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const cf = req.headers['cf-connecting-ip'];
  if (cf && isPrivate(remote)) return String(cf).trim();
  return remote;
}

// ---------- блокировка подбора пароля ----------

function createLockout({ maxFails = 5, windowMs = 15 * 60e3, banMs = 60 * 60e3, onBan } = {}) {
  const fails = new Map(); // ip -> [timestamps]
  const bans = new Map(); // ip -> until
  let globalFails = [];

  function cleanup(now) {
    for (const [ip, until] of bans) if (until < now) bans.delete(ip);
    for (const [ip, list] of fails) {
      const fresh = list.filter((t) => now - t < windowMs);
      if (fresh.length) fails.set(ip, fresh);
      else fails.delete(ip);
    }
    globalFails = globalFails.filter((t) => now - t < windowMs);
  }
  setInterval(() => cleanup(Date.now()), 60e3).unref();

  return {
    isBanned(ip) {
      const until = bans.get(ip);
      return until && until > Date.now() ? Math.ceil((until - Date.now()) / 1000) : 0;
    },
    // Глобальный режим осады: слишком много неудач со всех адресов сразу.
    underSiege() {
      return globalFails.filter((t) => Date.now() - t < windowMs).length >= maxFails * 6;
    },
    fail(ip) {
      const now = Date.now();
      const list = (fails.get(ip) || []).filter((t) => now - t < windowMs);
      list.push(now);
      fails.set(ip, list);
      globalFails.push(now);
      if (list.length >= maxFails) {
        bans.set(ip, now + banMs);
        fails.delete(ip);
        if (onBan) onBan(ip, list.length);
      }
    },
    success(ip) {
      fails.delete(ip);
    },
  };
}

// ---------- Cloudflare Access ----------

function b64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function createAccessVerifier({ teamDomain, aud }) {
  if (!teamDomain || !aud) return null;
  const domain = teamDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  // http:// оставлен только для проверок на тестовом сервере.
  const issuer = /^http:\/\//.test(teamDomain) ? teamDomain.replace(/\/+$/, '') : `https://${domain}`;
  let keys = new Map();
  let fetchedAt = 0;

  async function loadKeys(force) {
    if (!force && Date.now() - fetchedAt < 60 * 60e3 && keys.size) return;
    const res = await fetch(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10000) });
    const data = await res.json();
    const next = new Map();
    for (const jwk of data.keys || []) {
      try {
        next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
      } catch {
        /* пропускаем непонятный ключ */
      }
    }
    if (next.size) {
      keys = next;
      fetchedAt = Date.now();
    }
  }

  return async function verify(token) {
    if (!token) return { ok: false, reason: 'нет пропуска Cloudflare Access' };
    const parts = String(token).split('.');
    if (parts.length !== 3) return { ok: false, reason: 'неверный формат пропуска' };
    let header, payload;
    try {
      header = b64urlJson(parts[0]);
      payload = b64urlJson(parts[1]);
    } catch {
      return { ok: false, reason: 'неверный формат пропуска' };
    }
    if (header.alg !== 'RS256') return { ok: false, reason: 'неподдерживаемая подпись' };
    try {
      await loadKeys(false);
      if (!keys.has(header.kid)) await loadKeys(true);
    } catch {
      return { ok: false, reason: 'не удалось получить ключи Cloudflare' };
    }
    const key = keys.get(header.kid);
    if (!key) return { ok: false, reason: 'неизвестный ключ подписи' };
    const valid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2], 'base64url')
    );
    if (!valid) return { ok: false, reason: 'подпись пропуска неверна' };
    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return { ok: false, reason: 'пропуск выдан для другого приложения' };
    if (payload.iss && payload.iss !== issuer) return { ok: false, reason: 'пропуск выдан не вашей командой' };
    if (!payload.exp || payload.exp < now - 30) return { ok: false, reason: 'пропуск просрочен' };
    if (payload.nbf && payload.nbf > now + 30) return { ok: false, reason: 'пропуск ещё не действует' };
    return { ok: true, who: payload.email || payload.common_name || 'service-token' };
  };
}

// ---------- журнал действий ----------

const SUSPICIOUS = [
  [/\b(chmod|chown|setfacl|chattr)\b/, 'смена прав на файлы'],
  [/\brm\s+-[a-z]*r[a-z]*f?\s+(\/|\/site|\/workspace|~)(\s|$)/, 'удаление больших папок'],
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/, 'запуск скрипта из интернета'],
  [/\b(nc|ncat|netcat|socat)\b.*\s-(e|c)\b/, 'удалённая оболочка'],
  [/\b(mkfs|fdisk|parted|wipefs)\b|\bdd\b.*\bof=\/dev\//, 'операции с дисками'],
  [/\b(crontab|systemctl|ssh-keygen|authorized_keys)\b/, 'автозапуск или ключи доступа'],
  [/(\.env|puls\.env|\.credentials\.json|_API_KEY|_TOKEN|TG_API_HASH)/i, 'обращение к секретам'],
  [/base64\s+-d.*\|\s*(ba)?sh/, 'запуск закодированной команды'],
];

function classify(text) {
  for (const [re, label] of SUSPICIOUS) if (re.test(text)) return label;
  return '';
}

function createAudit({ file, notify, log }) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    /* ignore */
  }
  let lastAlert = 0;
  let queued = [];
  function write(entry) {
    const line = JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n';
    fs.appendFile(file, line, (err) => err && log('audit: не удалось записать:', err.message));
  }
  function alert(text) {
    if (!notify) return;
    queued.push(text);
    const now = Date.now();
    // Не чаще одного сообщения в 20 секунд: копим и отправляем пачкой.
    if (now - lastAlert < 20e3) return;
    setTimeout(() => {
      const batch = queued.splice(0);
      if (!batch.length) return;
      lastAlert = Date.now();
      notify('⚠️ Пульс, безопасность:\n' + batch.slice(0, 10).join('\n'));
    }, 2000).unref();
  }
  return {
    write,
    alert,
    tool(source, name, input) {
      const risk = classify(`${name} ${input}`);
      write({ ev: 'tool', source, name, input, risk: risk || undefined });
      if (risk) alert(`${source}: ${name} «${String(input).slice(0, 120)}» (${risk})`);
    },
  };
}

module.exports = { clientIp, isPrivate, createLockout, createAccessVerifier, createAudit, classify };
