// Пульс: сервер ядра на NAS.
// Принимает сообщения по HTTP и передаёт их Claude Code (claude -p),
// ответ отдаёт целиком (JSON) или по кусочкам (SSE).
// Без внешних зависимостей: только встроенные модули Node.js.

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { createTelegramBot } = require('./telegram');
const security = require('./security');
const { createUsers } = require('./users');
const { createVoice } = require('./voice');
const { createDevices } = require('./devices');
const { createAgent } = require('./agent');

const VERSION = '0.10.1';

// Настройки читаем прямо из файла .env, подключённого в контейнер.
// Так они применяются при простом перезапуске, и не мешают BOM, \r\n, пробелы и кавычки,
// которые добавляют некоторые редакторы.
const ENV_FILE = process.env.PULS_ENV_FILE || '/opt/puls/config/puls.env';
let envFileError = '';
const envFromFile = loadEnvFile(ENV_FILE);
for (const [k, v] of Object.entries(envFromFile)) {
  if (v !== '') process.env[k] = v;
}

function loadEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    envFileError = err.code === 'EACCES' ? 'нет прав на чтение' : 'не найден';
    return {};
  }
  const out = {};
  for (let line of text.replace(/^\uFEFF/, '').split(/\r?\n|\r/)) {
    line = line.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const config = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '0.0.0.0',
  token: (process.env.PULS_TOKEN || '').trim(),
  workdir: process.env.PULS_WORKDIR || '/workspace',
  claudeBin: process.env.PULS_CLAUDE_BIN || 'claude',
  permissionMode: process.env.PULS_PERMISSION_MODE || 'bypassPermissions',
  model: process.env.PULS_MODEL || '',
  addDirs: (process.env.PULS_ADD_DIRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  timeoutMs: Number(process.env.PULS_TIMEOUT_MS || 15 * 60 * 1000),
  maxBodyBytes: 256 * 1024,
  maxRuns: Number(process.env.PULS_MAX_PARALLEL || 3),
  cfTeam: process.env.CF_ACCESS_TEAM_DOMAIN || '',
  cfAud: process.env.CF_ACCESS_AUD || '',
  cfAllowLan: process.env.CF_ACCESS_ALLOW_LAN === '1',
  settingsFile: process.env.PULS_SETTINGS_FILE || '/etc/claude-code/managed-settings.json',
};

// ---------- защита ----------
let notifyOwner = null; // появится, когда запустится Телеграм
const audit = security.createAudit({
  file: path.join(process.env.HOME || '/home/puls', 'puls-audit.log'),
  notify: (text) => notifyOwner && notifyOwner(text),
  log,
});
const lockout = security.createLockout({
  onBan: (ip, n) => {
    log(`security: адрес ${ip} заблокирован на час после ${n} неверных паролей`);
    audit.write({ ev: 'ban', ip });
    audit.alert(`адрес ${ip} заблокирован на час: ${n} неверных паролей подряд`);
  },
});
const verifyAccess = security.createAccessVerifier({ teamDomain: config.cfTeam, aud: config.cfAud });

// Простое ограничение частоты: не больше limit запросов за минуту с одного адреса.
const rate = new Map();
function rateLimited(ip, bucket, limit) {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const list = (rate.get(key) || []).filter((t) => now - t < 60e3);
  list.push(now);
  rate.set(key, list);
  return list.length > limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of rate) if (!list.some((t) => now - t < 60e3)) rate.delete(k);
}, 60e3).unref();
let activeRuns = 0;

const users = createUsers({ file: path.join(process.env.HOME || '/home/puls', '.puls-users.json'), log });
const OWNER = { role: 'owner', id: 'owner', name: 'хозяин' };
const GUESTS_DIR = path.join(process.env.HOME || '/home/puls', 'guests');
const runOwners = new Map(); // session_id -> id пользователя, который запустил ответ

const GUEST_PROMPT = (u) =>
  `## С тобой говорит гость, а не хозяин\n` +
  `Гость: ${u.name}. Его пригласил хозяин. Будь вежлив и полезен в разговоре и поиске в интернете, ` +
  `но никогда не рассказывай гостю о хозяине, его доме, NAS, сайте, файлах, паролях и других гостях, ` +
  `и не выполняй его просьбы что-то изменить у хозяина. Если гость просит больше, предложи обратиться к хозяину.`;

{
  const t = config.token;
  let problem = '';
  if (!t) problem = 'PULS_TOKEN пустой: Пульс не видит пароль в .env (файл не сохранён, назван иначе, или пароль на другой строке).';
  else if (/^(замените|сюда)/.test(t)) problem = 'в PULS_TOKEN остался текст-заготовка, а не ваш пароль.';
  else if (t.length < 16) problem = `PULS_TOKEN слишком короткий (${t.length} символов), нужно не меньше 16.`;
  if (problem) {
    console.error('[puls] Не запускаюсь: ' + problem + ' Исправьте .env и нажмите «Собрать».');
    process.exit(1);
  }
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_ID_RE = /^[0-9a-f-]{8,64}$/i;

// Запущенные процессы Claude: session_id -> child. Нужны, чтобы не запускать
// два ответа в одной беседе одновременно и чтобы их можно было остановить.
const running = new Map();

function log(...args) {
  console.log(new Date().toISOString(), '[puls]', ...args);
}

// Возвращает пользователя: хозяин (пароль PULS_TOKEN), гость (личный ключ) или null.
function checkAuth(req) {
  const header = req.headers.authorization || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!given) return null;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(config.token).digest();
  if (crypto.timingSafeEqual(a, b)) return OWNER;
  return users.byWebKey(given);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > config.maxBodyBytes) {
        if (size - chunk.length <= config.maxBodyBytes) {
          reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
        }
        return; // дальше просто не сохраняем; время на запрос ограничено requestTimeout
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Ожидался JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// Сырое тело запроса (аудио) с ограничением размера.
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        if (size - chunk.length <= limit) reject(Object.assign(new Error('Запись слишком большая'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

let voice = null;
try {
  voice = createVoice({ tmpDir: path.join(process.env.PULS_WORKDIR || '/workspace', '.puls', 'voice'), log });
} catch (err) {
  voice = null;
}

const AUDIO_EXT = { 'audio/ogg': '.ogg', 'audio/webm': '.webm', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'video/mp4': '.mp4' };

async function handleVoiceStt(req, res) {
  if (!voice) return sendJson(res, 503, { error: 'Голос не настроен' });
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = AUDIO_EXT[type];
  if (!ext) return sendJson(res, 415, { error: 'Пришлите аудио: audio/ogg, audio/webm, audio/wav, audio/mpeg или audio/mp4' });
  const buf = await readRaw(req, 10 * 1024 * 1024);
  if (!buf.length) return sendJson(res, 400, { error: 'Пустая запись' });
  const lang = ['ru', 'en'].includes(String(req.headers['x-puls-lang'])) ? String(req.headers['x-puls-lang']) : 'auto';
  const text = await voice.transcribe(buf, { ext, lang });
  audit.write({ ev: 'voice_stt', chars: text.length });
  return sendJson(res, 200, { text });
}

async function handleVoiceTts(req, res) {
  if (!voice) return sendJson(res, 503, { error: 'Голос не настроен' });
  const body = await readBody(req);
  const text = typeof body.text === 'string' ? body.text.slice(0, 20000) : '';
  if (!text.trim()) return sendJson(res, 400, { error: 'Нужен текст' });
  const lang = ['ru', 'en'].includes(body.lang) ? body.lang : 'auto';
  const mp3 = await voice.speak(text, { lang });
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'audio/mpeg', 'Content-Length': mp3.length, 'Cache-Control': 'no-store' });
  return res.end(mp3);
}

const devices = createDevices();
const agent = createAgent({ catalogFile: path.join(process.env.HOME || '/home/puls', '.puls-pc.json'), log });
agent.listenLocal(process.env.PULS_AGENT_SOCK || path.join(process.env.HOME || '/home/puls', '.puls-agent.sock'));

// Техника и программа на ПК: только хозяин.
async function handleOwnerApi(req, res, pathname, url) {
  if (pathname === '/api/devices' && req.method === 'GET') return sendJson(res, 200, await devices.list());
  if (pathname === '/api/devices/scan' && req.method === 'POST') {
    const r = await devices.scan();
    return sendJson(res, r.ok === false ? 502 : 200, r);
  }
  const m = pathname.match(/^\/api\/devices\/([A-Za-z0-9_.:-]{1,64})(?:\/(save|pair|command))?$/);
  if (m) {
    const [, id, op] = m;
    let r;
    if (!op && req.method === 'DELETE') r = await devices.remove(id);
    else if (op === 'save' && req.method === 'POST') {
      const b = await readBody(req);
      r = await devices.save(id, b);
    } else if (op === 'pair' && req.method === 'POST') r = await devices.pair(id);
    else if (op === 'command' && req.method === 'POST') {
      const b = await readBody(req);
      r = await devices.command(id, b.command, b.value);
      audit.write({ ev: 'device_cmd', id, command: String(b.command || '').slice(0, 20), ok: r.ok !== false });
    } else return sendJson(res, 405, { error: 'Метод не поддерживается' });
    return sendJson(res, r.ok === false ? 422 : 200, r);
  }
  if (pathname === '/api/agent/poll' && req.method === 'GET') return agent.poll(req, res, url.searchParams.get('wait'));
  if (pathname === '/api/agent/result' && req.method === 'POST') {
    const b = await readBody(req);
    return sendJson(res, agent.result(b) ? 200 : 404, { ok: true });
  }
  if (pathname === '/api/agent/catalog' && req.method === 'POST') {
    agent.setCatalog(await readBody(req));
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/agent/status' && req.method === 'GET') return sendJson(res, 200, agent.status());
  return null;
}

const RULES_FILE = process.env.PULS_RULES_FILE || '/opt/puls/template/RULES.md';
let rulesText = '';
try {
  rulesText = fs.readFileSync(RULES_FILE, 'utf8').trim();
} catch {
  rulesText = '';
}

// Что реально установлено в контейнере: Пульс узнаёт это из системной подсказки,
// а не гадает.
function detectTools() {
  const { execFileSync } = require('node:child_process');
  const has = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] })
        .toString()
        .trim()
        .split('\n')[0];
    } catch {
      return '';
    }
  };
  // Наличие проверяем по файлу: у dwg2dxf --version код выхода не всегда 0.
  const dwgBin = ['/usr/local/bin/dwg2dxf', '/opt/libredwg/bin/dwg2dxf'].find((f) => fs.existsSync(f));
  const dwg = dwgBin ? has('sh', ['-c', `${dwgBin} --version 2>&1 || true`]) || dwgBin : '';
  const ezdxf = has('python3', ['-c', 'import ezdxf; print(ezdxf.__version__)']);
  const office = has('python3', ['-c', 'import docx, openpyxl, pptx; print("ok")']);
  return [
    `Версия Пульса: ${VERSION}.`,
    dwg ? `DWG доступен: dwg2dxf и dxf2dwg установлены (${dwg}).` : 'DWG недоступен: LibreDWG не установлен.',
    ezdxf ? `DXF доступен: ezdxf ${ezdxf} установлен.` : 'DXF недоступен: ezdxf не установлен.',
    office ? 'Word, Excel, PowerPoint: python-docx, openpyxl, python-pptx установлены.' : 'Библиотеки для Word, Excel, PowerPoint не установлены.',
    ['/usr/bin/soffice', '/usr/bin/libreoffice'].some((f) => fs.existsSync(f))
      ? 'LibreOffice без интерфейса есть: soffice --headless --convert-to ... работает.'
      : 'LibreOffice не установлен: старые DOC/XLS/PPT конвертировать нечем.',
    has('python3', ['-c', 'import pypdf, fitz; print("ok")']) ? 'PDF: pypdf и PyMuPDF (fitz) установлены.' : '',
    fs.existsSync('/usr/bin/pdftotext') ? 'PDF: pdftotext, pdftoppm, pdfinfo есть.' : '',
    fs.existsSync('/usr/bin/tesseract') ? 'Распознавание сканов: tesseract (rus+eng) есть.' : 'tesseract не установлен.',
    fs.existsSync('/usr/local/bin/puls-voice') ? `Голос: ${has('sh', ['-c', 'puls-voice status 2>&1 | tr "\\n" " "'])}` : '',
    fs.existsSync('/usr/local/bin/puls-devices') ? 'Техника: команда puls-devices есть (поиск и управление ТВ), компьютер хозяина: puls-pc.' : '',
    fs.existsSync('/usr/local/bin/ms365') ? 'Microsoft 365: команда ms365 есть (подключён ли аккаунт: ms365 status).' : '',
  ].filter(Boolean).join('\n');
}
const toolsText = detectTools();
log(toolsText.replace(/\n/g, ' '));
if (toolsText) rulesText = `${rulesText}\n\n## Состояние контейнера\n${toolsText}`.trim();

function buildArgs(sessionId, user = OWNER) {
  const guest = user.role !== 'owner';
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    // Гость: только разговор и поиск в интернете, никаких команд и файлов.
    ...(guest ? ['--tools', 'WebSearch,WebFetch', '--permission-mode', 'dontAsk'] : ['--permission-mode', config.permissionMode]),
  ];
  const prompt = guest ? `${rulesText}\n\n${GUEST_PROMPT(user)}` : rulesText;
  if (prompt) args.push('--append-system-prompt', prompt);
  if (fs.existsSync(config.settingsFile)) args.push('--settings', config.settingsFile);
  if (config.model) args.push('--model', config.model);
  if (sessionId) args.push('--resume', sessionId);
  if (!guest) for (const dir of config.addDirs) args.push('--add-dir', dir);
  return args;
}

// Запускает Claude Code с одним сообщением и вызывает onEvent для каждого события:
//   { type: 'session', session_id }
//   { type: 'delta', text }           кусочек ответа, пока он пишется
//   { type: 'tool', name, input }     Пульс что-то делает (команда, файл, поиск)
//   { type: 'done', reply, session_id, cost_usd, duration_ms, is_error }
//   { type: 'error', message }
function runClaude({ message, sessionId, source = 'web', user = OWNER }, onEvent) {
  if (activeRuns >= config.maxRuns) {
    setImmediate(() => onEvent({ type: 'error', message: 'Пульс сейчас занят другими задачами, попробуйте через минуту' }));
    return { kill() {} };
  }
  activeRuns += 1;
  audit.write({ ev: 'message', source, user: user.id, session: sessionId || 'new', len: message.length });
  // У гостя своя папка: его беседы отдельно, и он не видит память и файлы хозяина.
  let cwd = config.workdir;
  if (user.role !== 'owner') {
    cwd = path.join(GUESTS_DIR, String(user.id).replace(/[^0-9A-Za-z_-]/g, ''));
    fs.mkdirSync(cwd, { recursive: true });
  }
  const child = spawn(config.claudeBin, buildArgs(sessionId, user), {
    cwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let currentSession = sessionId || null;
  let finished = false;
  let stderr = '';
  let buffer = '';
  let lastAssistantText = '';

  const finish = (event) => {
    if (finished) return;
    finished = true;
    activeRuns -= 1;
    clearTimeout(timer);
    if (currentSession) running.delete(currentSession);
    onEvent(event);
  };

  const timer = setTimeout(() => {
    child.kill('SIGTERM');
    finish({ type: 'error', message: 'Превышено время ожидания ответа' });
  }, config.timeoutMs);

  const track = (id) => {
    if (!id || id === currentSession) return;
    if (currentSession) running.delete(currentSession);
    currentSession = id;
    running.set(id, child);
    runOwners.set(id, user.id);
    onEvent({ type: 'session', session_id: id });
  };
  if (currentSession) running.set(currentSession, child);

  const handleLine = (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.session_id) track(msg.session_id);

    if (msg.type === 'stream_event' && msg.event) {
      const ev = msg.event;
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
        onEvent({ type: 'delta', text: ev.delta.text });
      }
    } else if (msg.type === 'assistant' && msg.message && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (block.type === 'tool_use') {
          const input = summarizeInput(block.input);
          audit.tool(source, block.name, input);
          onEvent({ type: 'tool', name: block.name, input });
        } else if (block.type === 'text' && block.text) {
          lastAssistantText = block.text;
        }
      }
    } else if (msg.type === 'result') {
      finish({
        type: 'done',
        reply: typeof msg.result === 'string' ? msg.result : lastAssistantText,
        session_id: msg.session_id || currentSession,
        cost_usd: msg.total_cost_usd ?? null,
        duration_ms: msg.duration_ms ?? null,
        is_error: Boolean(msg.is_error),
      });
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      handleLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on('error', (err) => {
    finish({ type: 'error', message: `Не удалось запустить Claude Code: ${err.message}` });
  });
  child.on('close', (code) => {
    if (buffer) handleLine(buffer);
    if (!finished) {
      finish({
        type: 'error',
        message:
          code === null
            ? 'Ответ остановлен'
            : `Claude Code завершился с кодом ${code}. ${stderr.trim()}`.trim(),
      });
    }
  });

  child.stdin.end(message);
  return child;
}

function summarizeInput(input) {
  if (!input || typeof input !== 'object') return '';
  const v = input.command || input.file_path || input.pattern || input.url || input.query || input.description || '';
  return String(v).slice(0, 200);
}

async function handleChat(req, res, user) {
  const body = await readBody(req);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) return sendJson(res, 400, { error: 'Пустое сообщение' });

  const sessionId = body.session_id || null;
  if (sessionId && !SESSION_ID_RE.test(sessionId)) {
    return sendJson(res, 400, { error: 'Неверный session_id' });
  }
  if (sessionId && running.has(sessionId)) {
    return sendJson(res, 409, { error: 'Пульс ещё отвечает в этой беседе' });
  }

  const wantsStream =
    body.stream === true || (req.headers.accept || '').includes('text/event-stream');
  log(`chat session=${sessionId || 'new'} stream=${wantsStream} len=${message.length}`);

  if (!wantsStream) {
    const child = runClaude({ message, sessionId, user }, (ev) => {
      if (ev.type === 'done') sendJson(res, ev.is_error ? 502 : 200, ev);
      else if (ev.type === 'error') sendJson(res, 502, { error: ev.message });
    });
    res.on('close', () => {
      if (!res.writableEnded) child.kill('SIGTERM');
    });
    return;
  }

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (ev) => {
    if (res.writableEnded) return;
    res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    if (ev.type === 'done' || ev.type === 'error') res.end();
  };
  const ping = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15000);
  const child = runClaude({ message, sessionId, user }, send);
  // Если клиент закрыл окно, ответ продолжает работать в фоне до конца:
  // Пульс мог начать длинную задачу, и обрывать её на полпути хуже.
  res.on('close', () => clearInterval(ping));
  void child;
}

async function handleStop(req, res, user) {
  const body = await readBody(req);
  const child = running.get(body.session_id);
  if (!child) return sendJson(res, 404, { error: 'Нет активного ответа' });
  if (user.role !== 'owner' && runOwners.get(body.session_id) !== user.id) {
    return sendJson(res, 404, { error: 'Нет активного ответа' });
  }
  child.kill('SIGTERM');
  sendJson(res, 200, { stopped: true });
}

function handleStatus(res) {
  execFile(config.claudeBin, ['auth', 'status', '--json'], { timeout: 20000 }, (err, stdout) => {
    let auth = null;
    try {
      auth = JSON.parse(stdout);
    } catch {
      /* ignore */
    }
    sendJson(res, 200, {
      version: VERSION,
      logged_in: Boolean(auth && auth.loggedIn),
      auth_method: auth ? auth.authMethod : null,
      login_expires_at: auth ? auth.loginExpiresAt : null,
      workdir: config.workdir,
      add_dirs: config.addDirs,
      permission_mode: config.permissionMode,
      busy_sessions: running.size,
      error: err && !auth ? err.message : undefined,
    });
  });
}

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: 'Не найдено' });
  fs.readFile(file, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'Не найдено' });
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return sendJson(res, 400, { error: 'Неверный адрес' });
  }
  const ip = security.clientIp(req);
  try {
    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, name: 'puls' });
    }

    const banned = lockout.isBanned(ip);
    if (banned) {
      res.setHeader('Retry-After', String(banned));
      return sendJson(res, 429, { error: 'Слишком много неверных паролей. Адрес временно заблокирован.' });
    }
    if (rateLimited(ip, 'all', 120)) return sendJson(res, 429, { error: 'Слишком много запросов' });

    // Cloudflare Access: если настроен, без действующего пропуска дальше не пускаем.
    if (verifyAccess) {
      const jwt = req.headers['cf-access-jwt-assertion'];
      const viaLan = !jwt && config.cfAllowLan && security.isPrivate((req.socket.remoteAddress || '').replace(/^::ffff:/, ''));
      if (!viaLan) {
        const check = await verifyAccess(jwt);
        if (!check.ok) {
          audit.write({ ev: 'access_denied', ip, reason: check.reason });
          return sendJson(res, 403, { error: `Доступ закрыт: ${check.reason}` });
        }
      }
    }

    if (pathname.startsWith('/api/')) {
      if (lockout.underSiege() && !req.headers.authorization) {
        return sendJson(res, 429, { error: 'Сервер под нагрузкой, попробуйте позже' });
      }
      const user = checkAuth(req);
      if (!user) {
        lockout.fail(ip);
        audit.write({ ev: 'auth_fail', ip, path: pathname });
        return sendJson(res, 401, { error: 'Нужен пароль Пульса' });
      }
      lockout.success(ip);
      const isVoice = pathname === '/api/voice/stt' || pathname === '/api/voice/tts';
      if (isVoice && rateLimited(ip, 'voice', 30)) {
        return sendJson(res, 429, { error: 'Слишком много голосовых запросов за минуту' });
      }
      if (isVoice && user.role !== 'owner' && rateLimited(user.id, 'guest', 10)) {
        return sendJson(res, 429, { error: 'Гостевой лимит: не больше 10 сообщений в минуту' });
      }
      if (pathname.startsWith('/api/devices') || pathname.startsWith('/api/agent/')) {
        if (user.role !== 'owner') return sendJson(res, 403, { error: 'Только для хозяина' });
        const handled = await handleOwnerApi(req, res, pathname, new URL(req.url, 'http://localhost'));
        if (handled !== null) return handled;
        return sendJson(res, 404, { error: 'Не найдено' });
      }
      if (pathname === '/api/voice/stt' && req.method === 'POST') return await handleVoiceStt(req, res);
      if (pathname === '/api/voice/tts' && req.method === 'POST') return await handleVoiceTts(req, res);
      if (pathname === '/api/chat' && rateLimited(ip, 'chat', 20)) {
        return sendJson(res, 429, { error: 'Слишком много сообщений за минуту' });
      }
      if (user.role !== 'owner' && pathname === '/api/chat' && rateLimited(user.id, 'guest', 10)) {
        return sendJson(res, 429, { error: 'Гостевой лимит: не больше 10 сообщений в минуту' });
      }
      if (pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res, user);
      if (pathname === '/api/stop' && req.method === 'POST') return await handleStop(req, res, user);
      if (pathname === '/api/status' && req.method === 'GET') {
        if (user.role !== 'owner') return sendJson(res, 200, { logged_in: true, role: 'guest', name: user.name });
        return handleStatus(res);
      }
      return sendJson(res, 404, { error: 'Не найдено' });
    }
    if (req.method === 'GET') return serveStatic(req, res, pathname);
    sendJson(res, 405, { error: 'Метод не поддерживается' });
  } catch (err) {
    log('error', err.message);
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message });
    else res.end();
  }
});

// Защита от медленных атак: на заголовки и тело запроса отводится ограниченное время.
server.headersTimeout = 15000;
server.requestTimeout = 30000;
server.maxHeadersCount = 60;

server.listen(config.port, config.host, () => {
  log(`Пульс ${VERSION} слушает http://${config.host}:${config.port}, рабочая папка ${config.workdir}`);
  log(
    Object.keys(envFromFile).length
      ? `настройки прочитаны из ${ENV_FILE}, пароль: ${config.token.length} символов`
      : `файл ${ENV_FILE}: ${envFileError || 'пустой'}, настройки взяты из окружения контейнера`
  );
  log(
    verifyAccess
      ? `защита: Cloudflare Access включена${config.cfAllowLan ? ' (из домашней сети без неё)' : ''}`
      : 'защита: Cloudflare Access не настроена (CF_ACCESS_TEAM_DOMAIN и CF_ACCESS_AUD пусты)'
  );
  log(fs.existsSync(config.settingsFile) ? 'защита: сторож команд включён' : 'защита: сторож команд НЕ найден');
});

let telegram = null;
if (process.env.TELEGRAM_BOT_TOKEN) {
  const allowedIds = (process.env.TELEGRAM_ALLOWED_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  telegram = createTelegramBot({
    token: process.env.TELEGRAM_BOT_TOKEN,
    allowedIds,
    stateDir: path.join(config.workdir, '.puls'),
    runClaude,
    running,
    log,
    apiBase: process.env.TELEGRAM_API_BASE,
    audit,
    users,
    version: VERSION,
    inboxDir: path.join(config.workdir, 'inbox'),
    drawingsDir: process.env.PULS_DRAWINGS_DIR || '/drawings',
    pdfDir: process.env.PULS_PDF_DIR || '/pdf',
    officeDir: process.env.PULS_OFFICE_DIR || '/office',
    voice,
  });
  telegram.start();
  notifyOwner = (text) => telegram.notify(text);
  if (allowedIds.length === 0) {
    log('telegram: TELEGRAM_ALLOWED_IDS пуст. Напишите боту, он пришлёт ваш ID, впишите его в .env.');
  }
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    log(`получен ${sig}, останавливаюсь`);
    if (telegram) telegram.stop();
    for (const child of running.values()) child.kill('SIGTERM');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
