// «Аномалия»: плазменный шар Пульса. Вращающаяся сфера с сеткой электрических прожилок,
// молнии от яркого ядра к оболочке, мягкая пульсация и искры вокруг.
// Цвет и характер разрядов меняются в зависимости от того, что делает Пульс.
'use strict';

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');

// Вид шара задаёт вариант («скин»), а состояние Пульса подмешивает свой цвет и характер.
// tint: цвет состояния, mix: насколько сильно он перекрывает цвета скина.
const MODES = {
  idle:      { tint: null, mix: 0, spin: 1, bolts: 0, flicker: 0.7, glow: 0.85, pulse: 0.7 },
  thinking:  { tint: { a: [170, 90, 255], b: [110, 70, 255], c: [240, 220, 255] }, mix: 0.3, spin: 3, bolts: 5, flicker: 2.2, glow: 1.0, pulse: 1.6 },
  listening: { tint: { a: [60, 230, 255], b: [40, 150, 255], c: [230, 255, 255] }, mix: 0.2, spin: 1.5, bolts: 2, flicker: 1.2, glow: 0.95, pulse: 1.0 },
  speaking:  { tint: { a: [140, 210, 255], b: [150, 110, 255], c: [255, 255, 255] }, mix: 0.15, spin: 1.8, bolts: 4, flicker: 1.8, glow: 1.05, pulse: 1.4 },
  attention: { tint: null, mix: 0, spin: 0.8, bolts: -2, flicker: 0.6, glow: 0.7, pulse: 0.8 },
  offline:   { tint: { a: [110, 120, 150], b: [80, 80, 110], c: [190, 195, 210] }, mix: 0.55, spin: 0.3, bolts: -10, flicker: 0.3, glow: 0.5, pulse: 0.3 },
};

let skin = { colors: { a: [70, 190, 255], b: [70, 90, 255], c: [225, 245, 255] }, veins: 26, bolts: 6, spin: 0.25, sparks: 1, core: 0.28, shell: 1, body: 0.6 };
let modeName = 'idle';

// Целевые параметры = скин + состояние.
function computeTarget() {
  const m = MODES[modeName] || MODES.idle;
  const col = (k) => (m.tint ? skin.colors[k].map((v, i) => v + (m.tint[k][i] - v) * m.mix) : skin.colors[k].slice());
  return {
    a: col('a'), b: col('b'), c: col('c'),
    spin: skin.spin * m.spin + (m.spin > 1 ? 0.2 : 0),
    bolts: Math.max(0, skin.bolts + m.bolts),
    flicker: m.flicker, glow: m.glow, pulse: m.pulse,
    sparks: skin.sparks, core: skin.core, shell: skin.shell, body: skin.body,
  };
}
let target = computeTarget();
const cur = JSON.parse(JSON.stringify(target));
let mode = 'idle';
let level = 0;
let levelSmooth = 0;
let hover = 0;
let hovering = false;

const dpr = () => window.devicePixelRatio || 1;
function resize() {
  canvas.width = Math.round(innerWidth * dpr());
  canvas.height = Math.round(innerHeight * dpr());
}
addEventListener('resize', resize);
resize();

const rand = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
const mixc = (c1, c2, t) => c1.map((v, i) => Math.round(lerp(v, c2[i], t)));
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a))})`;

function randUnit() {
  const z = rand(-1, 1);
  const t = rand(0, Math.PI * 2);
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(t), z, r * Math.sin(t)];
}
function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// ---------- прожилки на поверхности: случайные блуждания по сфере ----------

function makeVein() {
  let p = randUnit();
  let dir = norm([rand(-1, 1), rand(-1, 1), rand(-1, 1)]);
  const pts = [p];
  const n = (10 + Math.random() * 18) | 0;
  for (let i = 0; i < n; i++) {
    dir = norm([dir[0] + rand(-0.9, 0.9), dir[1] + rand(-0.9, 0.9), dir[2] + rand(-0.9, 0.9)]);
    p = norm([p[0] + dir[0] * 0.09, p[1] + dir[1] * 0.09, p[2] + dir[2] * 0.09]);
    pts.push(p);
  }
  return { pts, life: rand(1.5, 5), age: 0, w: rand(0.5, 1) };
}
let veins = Array.from({ length: 26 }, makeVein);

// ---------- молнии от ядра к оболочке ----------

function makeBolt() {
  return { to: randUnit(), age: 0, life: rand(0.15, 0.6), seed: Math.random() * 1e6, w: rand(0.6, 1.2) };
}
let bolts = Array.from({ length: 6 }, makeBolt);

// Ломаная линия молнии методом смещения середины.
function boltPath(x1, y1, x2, y2, rough, depth, rnd, out) {
  if (depth === 0) {
    out.push([x2, y2]);
    return;
  }
  const mx = (x1 + x2) / 2 + (rnd() - 0.5) * rough;
  const my = (y1 + y2) / 2 + (rnd() - 0.5) * rough;
  boltPath(x1, y1, mx, my, rough / 2, depth - 1, rnd, out);
  boltPath(mx, my, x2, y2, rough / 2, depth - 1, rnd, out);
}
function seeded(seed) {
  let s = (Math.abs(seed | 0) % 2147483646) + 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// ---------- искры снаружи ----------

let sparks = [];
function makeSpark() {
  return { a: rand(0, Math.PI * 2), len: rand(0.08, 0.3), age: 0, life: rand(0.08, 0.3), seed: Math.random() * 1e6 };
}

// ---------- вращение ----------

let rotY = 0;
const tiltX = 0.35;
function rotate(p) {
  const cy = Math.cos(rotY);
  const sy = Math.sin(rotY);
  const x = p[0] * cy + p[2] * sy;
  let z = -p[0] * sy + p[2] * cy;
  const ct = Math.cos(tiltX);
  const st = Math.sin(tiltX);
  const y = p[1] * ct - z * st;
  z = p[1] * st + z * ct;
  return [x, y, z];
}

// ---------- кадр ----------

let t = 0;
let last = performance.now();

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const k = 1 - Math.pow(0.03, dt);
  for (const key of ['a', 'b', 'c']) for (let i = 0; i < 3; i++) cur[key][i] = lerp(cur[key][i], target[key][i], k);
  for (const key of ['spin', 'bolts', 'flicker', 'glow', 'pulse', 'sparks', 'core', 'shell', 'body']) cur[key] = lerp(cur[key], target[key], k);
  levelSmooth = lerp(levelSmooth, level, 1 - Math.pow(0.001, dt));
  hover = lerp(hover, hovering ? 1 : 0, 1 - Math.pow(0.01, dt));
  t += dt;
  rotY += dt * (cur.spin + levelSmooth * 1.2);

  for (let i = 0; i < veins.length; i++) {
    veins[i].age += dt;
    if (veins[i].age > veins[i].life) veins[i] = makeVein();
  }
  const wantVeins = Math.round(skin.veins);
  while (veins.length < wantVeins) veins.push(makeVein());
  if (veins.length > wantVeins) veins = veins.slice(0, wantVeins);
  const flick = cur.flicker * (1 + levelSmooth * 3);
  bolts = bolts.filter((b) => (b.age += dt * flick) < b.life);
  const want = Math.round(cur.bolts + levelSmooth * 8);
  while (bolts.length < want) bolts.push(makeBolt());
  sparks = sparks.filter((s) => (s.age += dt) < s.life);
  if (Math.random() < dt * cur.sparks * (4 + cur.flicker * 6 + levelSmooth * 20)) sparks.push(makeSpark());

  draw();
  requestAnimationFrame(frame);
}

// Слой для разрядов: рисуем их отдельно, а потом накладываем размытую копию (свечение, «bloom»).
const fx = document.createElement('canvas');
const fctx = fx.getContext('2d');

// Туманности внутри шара: мягкие пятна, которые медленно плывут вместе с вращением.
const clouds = Array.from({ length: 7 }, () => ({ p: randUnit(), r: rand(0.35, 0.7), k: Math.random() }));

function draw() {
  const W = canvas.width;
  const H = canvas.height;
  if (fx.width !== W || fx.height !== H) {
    fx.width = W;
    fx.height = H;
  }
  const cx = W / 2;
  const cy = H / 2;
  const pulse = 1 + Math.sin(t * 2.1) * 0.022 * cur.pulse + Math.sin(t * 5.3) * 0.007 * cur.pulse;
  const R = Math.min(W, H) * 0.31 * pulse * (1 + levelSmooth * 0.1 + hover * 0.03);
  const G = cur.glow;
  const lw = Math.max(1, R / 70);

  ctx.clearRect(0, 0, W, H);

  // 1. внешнее свечение: узкое, чтобы на светлом фоне не было «грязного» ореола
  let g = ctx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.45);
  g.addColorStop(0, rgba(cur.a, 0.42 * G));
  g.addColorStop(0.35, rgba(cur.b, 0.16 * G));
  g.addColorStop(1, rgba(cur.b, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.45, 0, Math.PI * 2);
  ctx.fill();

  // 2. тело шара: плотная тёмная сфера, на ней всё хорошо видно и на белом, и на тёмном фоне
  const deep = mixc(cur.b, [4, 6, 18], 0.82);
  g = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.05, cx, cy, R);
  g.addColorStop(0, rgba(mixc(cur.b, [20, 24, 50], 0.55), 0.9 + 0.1 * cur.body));
  g.addColorStop(0.75, rgba(deep, 0.94));
  g.addColorStop(1, rgba(mixc(cur.b, [8, 10, 30], 0.5), 0.96));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // 3. туманности внутри (обрезаны по шару)
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.99, 0, Math.PI * 2);
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  for (const c of clouds) {
    const p = rotate(c.p);
    const x = cx + p[0] * R * 0.6;
    const y = cy + p[1] * R * 0.6;
    const rr = R * c.r * (0.9 + 0.1 * Math.sin(t * 1.3 + c.k * 9));
    const col = mixc(cur.a, cur.b, c.k);
    const cg = ctx.createRadialGradient(x, y, 0, x, y, rr);
    cg.addColorStop(0, rgba(col, (0.1 + 0.12 * cur.body) * (0.6 + 0.4 * (p[2] + 1) / 2) * G));
    cg.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = cg;
    ctx.fillRect(x - rr, y - rr, rr * 2, rr * 2);
  }
  ctx.restore();

  // 4. разряды на отдельном слое
  fctx.clearRect(0, 0, W, H);
  fctx.globalCompositeOperation = 'lighter';
  fctx.lineCap = 'round';
  fctx.lineJoin = 'round';

  for (const v of veins) {
    const fade = Math.min(1, v.age / 0.6, (v.life - v.age) / 0.6);
    const p = v.pts.map(rotate);
    for (let i = 1; i < p.length; i++) {
      const z = (p[i][2] + p[i - 1][2]) / 2;
      const front = (z + 1) / 2;
      const a = fade * v.w * (0.1 + 0.8 * front * front) * G;
      fctx.beginPath();
      fctx.moveTo(cx + p[i - 1][0] * R, cy + p[i - 1][1] * R);
      fctx.lineTo(cx + p[i][0] * R, cy + p[i][1] * R);
      fctx.strokeStyle = rgba(mixc(cur.a, cur.c, front * 0.6), a);
      fctx.lineWidth = lw * (0.5 + front * 1.1);
      fctx.stroke();
    }
  }

  for (const b of bolts) {
    const p = rotate(b.to);
    const front = (p[2] + 1) / 2;
    const x2 = cx + p[0] * R * 0.97;
    const y2 = cy + p[1] * R * 0.97;
    const rnd = seeded(b.seed);
    const pts = [[cx, cy]];
    boltPath(cx, cy, x2, y2, R * 0.33, 6, rnd, pts);
    const life = 1 - b.age / b.life;
    const a = Math.min(1, life * 2.2) * (0.3 + 0.7 * front) * G;
    strokeBolt(pts, a, lw * b.w * 1.2);
    for (let j = 0; j < 3; j++) {
      const from = pts[(6 + rnd() * (pts.length - 12)) | 0];
      if (!from) continue;
      const ang = Math.atan2(y2 - cy, x2 - cx) + (rnd() - 0.5) * 1.7;
      const len = R * (0.12 + rnd() * 0.3);
      const br = [from];
      boltPath(from[0], from[1], from[0] + Math.cos(ang) * len, from[1] + Math.sin(ang) * len, len * 0.5, 4, rnd, br);
      strokeBolt(br, a * 0.55, lw * b.w * 0.6);
    }
  }

  for (const sp of sparks) {
    const rnd = seeded(sp.seed);
    const a0 = sp.a + rotY * 0.3;
    const x1 = cx + Math.cos(a0) * R;
    const y1 = cy + Math.sin(a0) * R;
    const len = R * sp.len;
    const ang = a0 + (rnd() - 0.5) * 0.9;
    const pts = [[x1, y1]];
    boltPath(x1, y1, x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len, len * 0.6, 4, rnd, pts);
    strokeBolt(pts, (1 - sp.age / sp.life) * 0.85 * G, lw * 0.7);
  }

  // свечение: две размытые копии слоя и затем чёткая
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.filter = `blur(${Math.max(2, R * 0.06)}px)`;
  ctx.globalAlpha = 0.9;
  ctx.drawImage(fx, 0, 0);
  ctx.filter = `blur(${Math.max(1, R * 0.018)}px)`;
  ctx.globalAlpha = 0.8;
  ctx.drawImage(fx, 0, 0);
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.drawImage(fx, 0, 0);
  ctx.restore();

  ctx.globalCompositeOperation = 'lighter';

  // 5. оболочка: светящийся край (как стекло плазменной лампы)
  g = ctx.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.06);
  g.addColorStop(0, rgba(cur.a, 0));
  g.addColorStop(0.62, rgba(cur.a, 0.45 * G * cur.shell));
  g.addColorStop(0.72, rgba(cur.c, 0.55 * G * cur.shell));
  g.addColorStop(0.8, rgba(cur.a, 0.25 * G * cur.shell));
  g.addColorStop(1, rgba(cur.b, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.06, 0, Math.PI * 2);
  ctx.fill();

  // 6. яркое ядро
  const coreR = R * (cur.core + 0.035 * Math.sin(t * 3.1) * cur.pulse + levelSmooth * 0.1);
  const fl = 0.88 + 0.12 * Math.sin(t * 23) * Math.sin(t * 7);
  g = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 1.7);
  g.addColorStop(0, rgba([255, 255, 255], 0.95 * G * fl));
  g.addColorStop(0.12, rgba(cur.c, 0.85 * G * fl));
  g.addColorStop(0.4, rgba(cur.a, 0.35 * G));
  g.addColorStop(1, rgba(cur.a, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, coreR * 1.7, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'source-over';

  // 7. блик на стекле
  g = ctx.createRadialGradient(cx - R * 0.38, cy - R * 0.45, 0, cx - R * 0.38, cy - R * 0.45, R * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(cx - R * 0.38, cy - R * 0.45, R * 0.45, R * 0.3, -0.6, 0, Math.PI * 2);
  ctx.fill();

  // 8. значок проблемы (нужен пароль или вход) вместо перекраски всего шара
  if (mode === 'attention') {
    const bx = cx + R * 0.72;
    const by = cy - R * 0.72;
    const br = Math.max(6, R * 0.13) * (1 + 0.08 * Math.sin(t * 5));
    ctx.fillStyle = 'rgba(255,190,60,0.95)';
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1a1205';
    ctx.font = `bold ${Math.round(br * 1.5)}px Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', bx, by + br * 0.05);
  }
}

// Нить молнии: мягкий ореол и яркая середина (основное свечение добавляет размытие слоя).
function strokeBolt(pts, a, w) {
  if (pts.length < 2 || a <= 0) return;
  fctx.beginPath();
  fctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) fctx.lineTo(pts[i][0], pts[i][1]);
  fctx.strokeStyle = rgba(cur.a, a * 0.5);
  fctx.lineWidth = w * 2.6;
  fctx.stroke();
  fctx.strokeStyle = rgba(cur.c, a);
  fctx.lineWidth = w;
  fctx.stroke();
}

requestAnimationFrame(frame);

// ---------- связь с программой ----------

if (window.puls) {
  const applyState = (s) => {
    mode = s.mode;
    modeName = MODES[s.mode] ? s.mode : 'idle';
    if (s.skin) skin = s.skin;
    target = computeTarget();
    if (s.mode !== 'listening' && s.mode !== 'speaking') level = 0;
  };
  window.puls.onSkin((sk) => { skin = sk; target = computeTarget(); });
  window.puls.onState(applyState);
  window.puls.getState().then(applyState);
  window.puls.onVoiceLevel((l) => { level = Math.min(1, l); });
}

// ---------- мышь: клик открывает чат, перетаскивание двигает, Ctrl+колесо меняет размер ----------

let ignoring = false;
function setIgnore(v) {
  if (v === ignoring || !window.puls) return;
  ignoring = v;
  window.puls.orbIgnore(v);
}

function insideOrb(e) {
  const dx = e.clientX - innerWidth / 2;
  const dy = e.clientY - innerHeight / 2;
  return Math.hypot(dx, dy) < Math.min(innerWidth, innerHeight) * 0.36;
}

let drag = null;
canvas.addEventListener('pointermove', (e) => {
  if (drag) {
    const dx = e.screenX - drag.x;
    const dy = e.screenY - drag.y;
    if (!drag.moved && Math.hypot(e.screenX - drag.sx, e.screenY - drag.sy) > 4) drag.moved = true;
    if (drag.moved && (dx || dy)) {
      window.puls.orbDrag(dx, dy);
      drag.x = e.screenX;
      drag.y = e.screenY;
    }
    return;
  }
  const inside = insideOrb(e);
  hovering = inside;
  setIgnore(!inside);
});
canvas.addEventListener('pointerleave', () => {
  if (!drag) hovering = false;
});
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !insideOrb(e)) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.screenX, y: e.screenY, sx: e.screenX, sy: e.screenY, moved: false };
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag) return;
  canvas.releasePointerCapture(e.pointerId);
  if (drag.moved) window.puls.orbDragEnd();
  else window.puls.orbClick();
  drag = null;
});
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (insideOrb(e)) window.puls.orbMenu();
});
canvas.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !insideOrb(e)) return;
  e.preventDefault();
  window.puls.orbResize(e.deltaY < 0 ? 1.1 : 1 / 1.1);
}, { passive: false });
