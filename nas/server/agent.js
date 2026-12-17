'use strict';
// Канал «ядро → программа на ПК»: Пульс ставит задачу (открыть приложение, медиаклавиша),
// программа Windows забирает её долгим опросом и присылает результат.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');

const ACTIONS = new Set(['pc.open', 'pc.media', 'pc.search']);

function createAgent({ catalogFile, log = () => {} }) {
  let catalog = null;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  } catch {
    catalog = null;
  }
  let lastSeen = catalog ? catalog.seen || null : null;
  const queue = []; // задачи, ещё не отданные программе
  const pending = new Map(); // id -> { resolve, timer }
  let poller = null; // { res, timer }

  function online() {
    return Boolean(poller) || (lastSeen && Date.now() - lastSeen < 60e3);
  }

  function flush() {
    if (!poller || !queue.length) return;
    const tasks = queue.splice(0, queue.length);
    const { res, timer } = poller;
    poller = null;
    clearTimeout(timer);
    const body = JSON.stringify({ tasks });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }

  // GET /api/agent/poll?wait=25
  function poll(req, res, waitSec) {
    lastSeen = Date.now();
    if (poller) {
      // Один открытый опрос: старый закрываем пустым ответом.
      clearTimeout(poller.timer);
      poller.res.writeHead(204).end();
      poller = null;
    }
    const wait = Math.max(0, Math.min(Number(waitSec) || 25, 25)) * 1000;
    const timer = setTimeout(() => {
      if (poller && poller.res === res) {
        poller = null;
        res.writeHead(204).end();
      }
    }, wait);
    poller = { res, timer };
    req.on('close', () => {
      if (poller && poller.res === res) {
        clearTimeout(timer);
        poller = null;
      }
    });
    flush();
  }

  function result(body) {
    lastSeen = Date.now();
    const p = pending.get(String(body.id || ''));
    if (!p) return false;
    pending.delete(String(body.id));
    clearTimeout(p.timer);
    p.resolve(body.ok ? { ok: true, result: body.result ?? 'готово' } : { ok: false, error: String(body.error || 'ошибка на ПК') });
    return true;
  }

  function setCatalog(body) {
    lastSeen = Date.now();
    const clean = {
      pcApps: Array.isArray(body.pcApps) ? body.pcApps.slice(0, 200) : [],
      searchable: Array.isArray(body.searchable) ? body.searchable.slice(0, 50).map(String) : [],
      devices: Array.isArray(body.devices) ? body.devices.slice(0, 200) : [],
      agent: body.agent && typeof body.agent === 'object' ? { name: String(body.agent.name || '').slice(0, 60), version: String(body.agent.version || '').slice(0, 20) } : {},
      seen: lastSeen,
    };
    catalog = clean;
    try {
      fs.writeFileSync(catalogFile, JSON.stringify(clean), { mode: 0o600 });
    } catch (err) {
      log('agent: не удалось сохранить каталог:', err.message);
    }
  }

  // Ставит задачу и ждёт результат (до timeoutMs).
  function run(action, args, timeoutMs = 30000) {
    if (!ACTIONS.has(action)) return Promise.resolve({ ok: false, error: `неизвестное действие ${action}, есть: ${[...ACTIONS].join(', ')}` });
    if (!online()) return Promise.resolve({ ok: false, error: 'Программа на ПК не подключена' });
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const i = queue.findIndex((t) => t.id === id);
        if (i >= 0) queue.splice(i, 1);
        resolve({ ok: false, error: 'Программа на ПК не ответила за 30 секунд' });
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      queue.push({ id, action, args: args && typeof args === 'object' ? args : {} });
      flush();
    });
  }

  function status() {
    return { online: online(), last_seen: lastSeen ? new Date(lastSeen).toISOString() : null, catalog };
  }

  // Внутренний вход для команды puls-pc: unix-сокет внутри контейнера, без сети.
  function listenLocal(sockPath) {
    try {
      fs.rmSync(sockPath, { force: true });
    } catch {
      /* нет файла */
    }
    const srv = http.createServer((req, res) => {
      const send = (code, obj) => {
        const b = JSON.stringify(obj);
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(b);
      };
      if (req.method === 'GET' && req.url === '/status') return send(200, status());
      if (req.method === 'POST' && req.url === '/run') {
        let raw = '';
        req.on('data', (c) => {
          raw += c;
          if (raw.length > 64 * 1024) req.destroy();
        });
        req.on('end', async () => {
          let body;
          try {
            body = JSON.parse(raw || '{}');
          } catch {
            return send(400, { ok: false, error: 'ожидался JSON' });
          }
          send(200, await run(String(body.action || ''), body.args));
        });
        return;
      }
      send(404, { ok: false, error: 'не найдено' });
    });
    srv.listen(sockPath, () => {
      try {
        fs.chmodSync(sockPath, 0o600);
      } catch {
        /* не страшно */
      }
    });
    srv.on('error', (err) => log('agent: локальный сокет не открылся:', err.message));
    return srv;
  }

  return { poll, result, setCatalog, run, status, listenLocal };
}

module.exports = { createAgent };
