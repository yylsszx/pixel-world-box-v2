import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = '/home/z/my-project/repos/pixel-world-box-v2';
const WASM_PATH = process.argv[2];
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
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

// 注入【陈旧】wasm（模拟 SW 缓存命中旧文件）
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const bytes = new Uint8Array(fs.readFileSync(WASM_PATH));
await globalThis.__wbbatchBootBytes(bytes);
console.log(`wasm=${WASM_PATH} active=${wasmMod.WBB.active()}`);
if (!wasmMod.WBB.active()) { console.log('版本守卫拒绝了陈旧 wasm（安全回退）'); process.exit(0); }

// 生成世界 + 单位，跑 tick —— 复刻线上场景
const eng = new GameEngine(778899);
const rng = (() => { let s = 4321; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST) land.push(i);
}
const civIds = [];
for (let c = 0; c < 3; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
for (let k = 0; k < 400; k++) {
  const i = land[(rng() * land.length) | 0];
  eng.spawnUnit(k % 5 === 0 ? R.WOLF : [R.HUMAN, R.ELF][k % 2], (i % W) + 0.5, ((i / W) | 0) + 0.5, { civ: k % 5 === 0 ? -1 : civIds[k % 3] });
}
let threw = 0, firstErr = null, lastTick = -1;
for (let f = 0; f < 300; f++) {
  try { eng.frame(50); if (eng.tickCount > lastTick) lastTick = eng.tickCount; }
  catch (e) { threw++; if (!firstErr) firstErr = e; }
}
console.log(`frames=300 threw=${threw} tick=${lastTick} year=${Math.floor(eng.yearF)} units=${eng.units.length}`);
if (firstErr) {
  console.log('首个异常:\n' + (firstErr.stack || firstErr).toString().split('\n').slice(0, 8).join('\n'));
}
// NaN 检测
let nanUnits = 0;
for (const u of eng.units) { if (!Number.isFinite(u.x) || !Number.isFinite(u.y) || !Number.isFinite(u.hp ?? 1)) nanUnits++; }
console.log(`NaN 单位数: ${nanUnits}/${eng.units.length}`);
