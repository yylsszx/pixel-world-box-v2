// 相位猎手：t144 位移差发生在 unitsTick 与 physicsTick 之间的哪个子系统？
// 用法：node scripts/diag-phase-hunt.mjs <wasm:1|0>
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USE_WASM = process.argv[2] === '1';

const noop = () => {};
const makeRecordingCtx = () => {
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
    ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} }
    : { style: {}, appendChild: noop },
  addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} },
};
globalThis.localStorage = { getItem: () => (USE_WASM ? null : '0'), setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;
globalThis.fetch = async (url) => {
  if (String(url).includes('wbcore.wasm')) {
    const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'));
    return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
};

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}

const eng = new GameEngine(777333);
const waterCells = [];
for (let i = 0; i < eng.terrain.length; i++) if (eng.terrain[i] === T.DEEP || eng.terrain[i] === T.WATER) waterCells.push(i);
const rng = (() => { let s = 8888; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
for (let k = 0; k < 260 && waterCells.length > 0; k++) {
  const i = waterCells[(rng() * waterCells.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  const roll = rng();
  const race = roll < 0.55 ? R.FISH : roll < 0.70 ? R.SHARK : roll < 0.80 ? (R.TURTLE ?? 44) : roll < 0.90 ? (R.CRAB ?? 43) : roll < 0.95 ? (R.CROCODILE ?? 47) : R.HUMAN;
  eng.spawnUnit(race, x, y, { civ: -1 });
}

// 相位猎手 v2：劫持 u1310 的 x/y 写入（实例级 defineProperty 遮蔽原型访问器）→ 抓移动调用栈
const HUNT_TICK = Number(process.env.PWB_HUNT_TICK ?? 145);
const TARGET = 1310;
let armed = false;
const armTrap = () => {
  if (armed) return;
  const u = eng.units.find((q) => q.id === TARGET);
  if (!u) return;
  armed = true;
  const proto = Object.getPrototypeOf(u);
  const xd = Object.getOwnPropertyDescriptor(proto, 'x');
  const yd = Object.getOwnPropertyDescriptor(proto, 'y');
  const log = (axis, v) => {
    const st = (new Error().stack ?? '').split('\n').slice(2, 6).map((s) => s.trim()).join(' << ');
    console.error(`[trap] t${eng.tickCount} ${axis}=${v} @ ${st}`);
  };
  Object.defineProperty(u, 'x', { get: () => xd.get.call(u), set: (v) => { log('x', v); xd.set.call(u, v); }, configurable: true });
  Object.defineProperty(u, 'y', { get: () => yd.get.call(u), set: (v) => { log('y', v); yd.set.call(u, v); }, configurable: true });
  console.error(`[trap] armed on u${TARGET}`);
};
const origTick = eng.tick.bind(eng);
eng.tick = () => { armTrap(); origTick(); };

const N_TICKS = Number(process.env.PWB_TICKS ?? 146);
for (let t = 0; t < N_TICKS; t++) eng.tick();

process.exit(0);
