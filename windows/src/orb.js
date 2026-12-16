// «Аномалия»: живая сфера Пульса. Рисуется на canvas, меняет цвет и характер
// движения в зависимости от того, что делает Пульс.
'use strict';

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');

// Палитры и характер движения для каждого состояния.
const MODES = {
  idle:      { a: [80, 200, 255], b: [70, 90, 255],  c: [170, 240, 255], speed: 0.5, wobble: 0.07, glow: 0.55, swirl: 0.4 },
  thinking:  { a: [190, 90, 255], b: [255, 70, 200], c: [230, 200, 255], speed: 1.6, wobble: 0.12, glow: 0.8,  swirl: 1.8 },
  listening: { a: [60, 255, 170], b: [20, 190, 255], c: [200, 255, 230], speed: 0.9, wobble: 0.09, glow: 0.75, swirl: 0.7 },
  speaking:  { a: [255, 170, 60], b: [255, 90, 80],  c: [255, 230, 190], speed: 1.1, wobble: 0.1,  glow: 0.8,  swirl: 0.9 },
  attention: { a: [255, 200, 60], b: [255, 120, 40], c: [255, 240, 200], speed: 0.6, wobble: 0.06, glow: 0.6,  swirl: 0.4 },
  offline:   { a: [120, 120, 140], b: [160, 60, 70], c: [190, 190, 200], speed: 0.25, wobble: 0.04, glow: 0.3, swirl: 0.2 },
};

let target = MODES.idle;
let cur = JSON.parse(JSON.stringify(MODES.idle));
let mode = 'idle';
let level = 0;        // громкость микрофона 0..1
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

// Набор гармоник для «мембраны»: у каждого слоя свои частоты и фазы.
const layers = Array.from({ length: 5 }, (_, i) => ({
  harmonics: Array.from({ length: 4 }, (_, k) => ({
    n: 2 + k + (i % 2),
    amp: 0.35 + Math.random() * 0.65,
    w: (Math.random() - 0.5) * 2.2,
    ph: Math.random() * Math.PI * 2,
  })),
  scale: 0.78 + i * 0.06,
  alpha: 0.55 - i * 0.08,
  mix: i / 4,
}));

const particles = Array.from({ length: 70 }, () => ({
  r: 0.15 + Math.random() * 0.75,
  a: Math.random() * Math.PI * 2,
  w: 0.3 + Math.random() * 1.2,
  s: 0.4 + Math.random() * 1.4,
  ph: Math.random() * 10,
}));

const lerp = (a, b, t) => a + (b - a) * t;
const mixc = (c1, c2, t) => c1.map((v, i) => Math.round(lerp(v, c2[i], t)));
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

let t = 0;
let last = performance.now();

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  // плавный переход между состояниями
  const k = 1 - Math.pow(0.02, dt);
  for (const key of ['a', 'b', 'c']) cur[key] = cur[key].map((v, i) => lerp(v, target[key][i], k));
  for (const key of ['speed', 'wobble', 'glow', 'swirl']) cur[key] = lerp(cur[key], target[key], k);
  levelSmooth = lerp(levelSmooth, level, 1 - Math.pow(0.001, dt));
  hover = lerp(hover, hovering ? 1 : 0, 1 - Math.pow(0.01, dt));

  t += dt * cur.speed;
  draw();
  requestAnimationFrame(frame);
}

function draw() {
  const W = canvas.width;
  const H = canvas.height;
  const cx = W / 2;
  const cy = H / 2;
  const base = Math.min(W, H) * 0.3;
  // дыхание + реакция на голос + наведение
  const breathe = 1 + Math.sin(t * 1.3) * 0.025 + levelSmooth * 0.18 + hover * 0.04;
  const blink = mode === 'attention' ? 0.75 + 0.25 * Math.sin(performance.now() / 400) : 1;
  const R = base * breathe;

  ctx.clearRect(0, 0, W, H);

  // внешнее свечение
  const glow = ctx.createRadialGradient(cx, cy, R * 0.4, cx, cy, Math.min(W, H) * 0.5);
  glow.addColorStop(0, rgba(cur.a, 0.35 * cur.glow * blink));
  glow.addColorStop(0.5, rgba(cur.b, 0.12 * cur.glow * blink));
  glow.addColorStop(1, rgba(cur.b, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // тёмное ядро
  const core = ctx.createRadialGradient(cx - R * 0.2, cy - R * 0.25, R * 0.1, cx, cy, R);
  core.addColorStop(0, 'rgba(20,24,40,0.95)');
  core.addColorStop(1, 'rgba(4,6,14,0.92)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.9, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'lighter';

  // слои мембраны
  for (const L of layers) {
    const col = mixc(cur.a, cur.b, L.mix);
    ctx.beginPath();
    const steps = 120;
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * Math.PI * 2;
      let d = 0;
      for (const h of L.harmonics) d += h.amp * Math.sin(h.n * th + h.w * t * 2 + h.ph);
      const r = R * L.scale * (1 + (cur.wobble + levelSmooth * 0.12) * d / 2);
      const x = cx + Math.cos(th + t * 0.15 * cur.swirl) * r;
      const y = cy + Math.sin(th + t * 0.15 * cur.swirl) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = rgba(col, L.alpha * blink);
    ctx.lineWidth = Math.max(1, R * 0.025);
    ctx.shadowColor = rgba(col, 0.9);
    ctx.shadowBlur = R * 0.15;
    ctx.stroke();
    const fill = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * L.scale);
    fill.addColorStop(0, rgba(col, 0));
    fill.addColorStop(0.75, rgba(col, 0.025));
    fill.addColorStop(1, rgba(col, 0.09 * blink));
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.shadowBlur = 0;

  // искры внутри
  for (const p of particles) {
    p.a += p.w * 0.01 * cur.swirl * (1 + levelSmooth * 3);
    const rr = R * 0.82 * (p.r + Math.sin(t * p.s + p.ph) * 0.08);
    const x = cx + Math.cos(p.a) * rr;
    const y = cy + Math.sin(p.a * 1.07) * rr * 0.92;
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 2 * p.s + p.ph));
    ctx.fillStyle = rgba(cur.c, 0.55 * tw * blink);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.6, R * 0.018 * tw), 0, Math.PI * 2);
    ctx.fill();
  }

  // яркий центр
  const heart = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.45);
  const pulse = 0.5 + 0.5 * Math.sin(t * 3);
  heart.addColorStop(0, rgba(cur.c, (0.35 + pulse * 0.25 + levelSmooth * 0.4) * blink));
  heart.addColorStop(0.4, rgba(cur.a, 0.12 * blink));
  heart.addColorStop(1, rgba(cur.a, 0));
  ctx.fillStyle = heart;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.45, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'source-over';
}

requestAnimationFrame(frame);

// ---------- связь с программой ----------

if (window.puls) {
  const applyState = (s) => {
    mode = s.mode;
    target = MODES[s.mode] || MODES.idle;
    if (s.mode !== 'listening') level = 0;
  };
  window.puls.onState(applyState);
  window.puls.getState().then(applyState);
  window.puls.onVoiceLevel((l) => { level = Math.min(1, l); });
}

// ---------- мышь: клик открывает чат, перетаскивание двигает сферу ----------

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
