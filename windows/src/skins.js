// Варианты внешнего вида аномалии («скины»).
// Встроенные лежат здесь, свои: JSON-файлы в папке %APPDATA%\Пульс\skins.
// Пульс может сам придумать новый вариант: он присылает блок JSON с полем "pulsSkin",
// а в чате под ответом появляется кнопка «Добавить аномалию».

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const BUILTIN = [
  { id: 'plasma', name: 'Плазма (синяя)', colors: { a: [70, 190, 255], b: [70, 90, 255], c: [225, 245, 255] }, veins: 26, bolts: 6, spin: 0.25, sparks: 1, core: 0.28, shell: 1, body: 0.6 },
  { id: 'cyan', name: 'Голубая энергия', colors: { a: [60, 235, 255], b: [30, 160, 230], c: [220, 255, 255] }, veins: 40, bolts: 4, spin: 0.35, sparks: 1.5, core: 0.32, shell: 1.1, body: 0.4 },
  { id: 'storm', name: 'Фиолетовая буря', colors: { a: [190, 100, 255], b: [120, 60, 255], c: [245, 225, 255] }, veins: 18, bolts: 10, spin: 0.5, sparks: 2, core: 0.3, shell: 1.2, body: 0.5 },
  { id: 'white', name: 'Белая молния', colors: { a: [210, 225, 255], b: [120, 140, 200], c: [255, 255, 255] }, veins: 8, bolts: 14, spin: 0.2, sparks: 1, core: 0.36, shell: 0.6, body: 0.3 },
  { id: 'sapphire', name: 'Сапфировая сфера', colors: { a: [90, 140, 255], b: [40, 60, 200], c: [200, 220, 255] }, veins: 60, bolts: 2, spin: 0.15, sparks: 0.5, core: 0.2, shell: 1.4, body: 0.9 },
  { id: 'sun', name: 'Солнечное ядро', colors: { a: [255, 170, 60], b: [255, 90, 40], c: [255, 240, 200] }, veins: 30, bolts: 7, spin: 0.3, sparks: 2, core: 0.34, shell: 1, body: 0.5 },
  { id: 'emerald', name: 'Изумруд', colors: { a: [60, 255, 160], b: [20, 160, 120], c: [220, 255, 235] }, veins: 30, bolts: 6, spin: 0.3, sparks: 1, core: 0.28, shell: 1, body: 0.6 },
];

const LIMITS = { veins: [0, 80], bolts: [0, 24], spin: [0, 2], sparks: [0, 4], core: [0.1, 0.6], shell: [0, 1.6], body: [0, 1] };

function dir() {
  return path.join(app.getPath('userData'), 'skins');
}

function clamp(v, [lo, hi], def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}

function color(v, def) {
  if (typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v)) {
    const h = v.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  if (Array.isArray(v) && v.length === 3) return v.map((x) => clamp(x, [0, 255], 0) | 0);
  return def;
}

// Приводит любой присланный объект к безопасному виду.
function normalize(raw, id) {
  const base = BUILTIN[0];
  const src = raw && typeof raw === 'object' ? raw : {};
  const colors = src.colors || {};
  const out = {
    id: String(id || src.id || 'custom').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'custom',
    name: String(src.name || 'Своя аномалия').slice(0, 60),
    colors: {
      a: color(colors.a, base.colors.a),
      b: color(colors.b, base.colors.b),
      c: color(colors.c, base.colors.c),
    },
  };
  for (const [k, lim] of Object.entries(LIMITS)) out[k] = clamp(src[k], lim, base[k]);
  return out;
}

function list() {
  const user = [];
  try {
    for (const f of fs.readdirSync(dir())) {
      if (!f.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8'));
        user.push({ ...normalize(raw, 'user-' + f.slice(0, -5)), custom: true });
      } catch {
        /* битый файл пропускаем */
      }
    }
  } catch {
    /* папки ещё нет */
  }
  return [...BUILTIN, ...user];
}

function get(id) {
  return list().find((s) => s.id === id) || BUILTIN[0];
}

function add(raw) {
  const skin = normalize(raw);
  const slug = (skin.name.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-|-$/g, '') || 'skin')
    .replace(/[а-яё]/gi, (ch) => TRANSLIT[ch.toLowerCase()] || '')
    .slice(0, 30) || 'skin';
  fs.mkdirSync(dir(), { recursive: true });
  let file = slug;
  let i = 2;
  while (fs.existsSync(path.join(dir(), file + '.json'))) file = `${slug}-${i++}`;
  const { id, ...data } = skin;
  fs.writeFileSync(path.join(dir(), file + '.json'), JSON.stringify({ pulsSkin: 1, ...data }, null, 2));
  return 'user-' + file;
}

const TRANSLIT = Object.fromEntries(
  'а:a б:b в:v г:g д:d е:e ё:e ж:zh з:z и:i й:y к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:h ц:c ч:ch ш:sh щ:sch ъ: ы:y ь: э:e ю:yu я:ya'
    .split(' ')
    .map((p) => p.split(':'))
);

// Подсказка для Пульса: как придумать новый вариант.
const PROMPT = `Придумай новый вариант моей аномалии (сферы на рабочем столе). Пришли его одним блоком кода JSON в таком формате:
\`\`\`json
{"pulsSkin": 1, "name": "Название", "colors": {"a": "#46beff", "b": "#465aff", "c": "#e1f5ff"}, "veins": 26, "bolts": 6, "spin": 0.25, "sparks": 1, "core": 0.28, "shell": 1, "body": 0.6}
\`\`\`
Где a: основной цвет, b: второй оттенок, c: цвет ядра и молний; veins: прожилки на поверхности (0–80); bolts: молнии от ядра (0–24); spin: скорость вращения (0–2); sparks: искры снаружи (0–4); core: размер ядра (0.1–0.6); shell: яркость оболочки (0–1.6); body: плотность шара (0–1).
Моё пожелание: `;

module.exports = { list, get, add, dir, normalize, PROMPT };
