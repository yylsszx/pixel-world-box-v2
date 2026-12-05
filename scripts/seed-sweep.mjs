// 种子扫雷：大量随机种子下 new GameEngine(seed) + frame() 跑帧，找抛错种子
// 复刻浏览器开机自动世界（每次加载随机种子）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const N = parseInt(process.argv[2] || '300', 10);
const FRAMES = parseInt(process.argv[3] || '150', 10);
const BASE_SEED = parseInt(process.argv[4] || String((Math.random() * 1e9) | 0), 10);

const noop = () => {};
const makeCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop, strokeText: noop,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    putImageData: noop, measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
  };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = {
  createElement: (t) => t === 'canvas'
    ? { width: 0, height: 0, getContext: () => makeCtx(), style: {} }
    : { style: {}, appendChild: noop },
  addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} },
};
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;
globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));

let crashed = 0, froze = 0, ok = 0;
const crashes = [];
for (let k = 0; k < N; k++) {
  const seed = (BASE_SEED + k * 7919) % 1_000_000_000;
  let eng;
  try {
    eng = new GameEngine(seed);
  } catch (e) {
    crashed++;
    crashes.push({ seed, phase: 'constructor', err: String(e && e.message || e).slice(0, 150) });
    continue;
  }
  let threw = 0, firstErr = null;
  for (let f = 0; f < FRAMES; f++) {
    try { eng.frame(50); } catch (e) { threw++; if (!firstErr) firstErr = e; }
  }
  if (threw === FRAMES && FRAMES > 0) {
    crashed++;
    crashes.push({ seed, phase: 'every-frame', err: String(firstErr && firstErr.message || firstErr).slice(0, 150) });
  } else if (threw > 0) {
    froze++;
    crashes.push({ seed, phase: `partial ${threw}/${FRAMES}`, err: String(firstErr && firstErr.message || firstErr).slice(0, 150) });
  } else {
    ok++;
  }
  // 世界太安静的也算异常（tickCount 应接近 FRAMES * 3 @50ms 1x）
  if (threw === 0 && eng.tickCount < FRAMES * 1.5) {
    console.log(`[warn] seed=${seed} tick=${eng.tickCount} units=${eng.units.length}（tick 偏少）`);
  }
}
console.log(`\n=== SEED SWEEP: base=${BASE_SEED} ok=${ok} partial=${froze} crash=${crashed} / ${N}`);
for (const c of crashes.slice(0, 12)) console.log('  CRASH', JSON.stringify(c));
