// 全息时序探针：tick 145 内的 pack2/grow/physics/reap/spawn/birth 事件流 + 数组长度演化
// 用法：node scripts/diag-seq.mjs 1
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
const WBB = wasmMod.WBB;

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

const HUNT = Number(process.env.PWB_HUNT_TICK ?? 145);
const ON = () => eng.tickCount === HUNT;
const log = (msg) => { if (ON()) console.error(`[seq t${eng.tickCount}] ${msg}`); };

// —— 钩子面 ——
const origPack2 = WBB.pack2.bind(WBB);
WBB.pack2 = (engine, full, sections) => { log(`pack2 n=${engine.units.length} full=${!!full} sec=${sections}`); origPack2(engine, full, sections); };
const origGrow = WBB.grow?.bind(WBB);
if (origGrow) WBB.grow = (n) => { log(`grow n=${n}`); origGrow(n); };
const origPhys = WBB.physicsTick.bind(WBB);
WBB.physicsTick = (engine) => { const r = origPhys(engine); log(`physicsTick -> ${r} (units=${engine.units.length})`); return r; };
const origReap = eng.unitsReap.bind(eng);
eng.unitsReap = () => { const before = eng.units.length; origReap(); log(`unitsReap ${before} -> ${eng.units.length}`); };
const origSpawn = eng.spawnUnit.bind(eng);
eng.spawnUnit = (...a) => {
  const r = origSpawn(...a);
  if (r?.id === 1315 || a[0] === 0) {
    const st = (new Error().stack ?? '').split('\n').slice(2, 8).map((s) => s.trim().replace(/.*pixel-world-box-v2\//, '')).join(' << ');
    log(`spawnUnit race=${a[0]} -> id=${r?.id ?? r} units=${eng.units.length} STACK ${st}`);
  } else log(`spawnUnit race=${a[0]} -> id=${r?.id ?? r} units=${eng.units.length}`);
  return r;
};
// units 数组 push/pop 监视（出生/收尸的底层真相）
{
  const arr = eng.units;
  const push = arr.push.bind(arr);
  arr.push = (...items) => { const r = push(...items); log(`units.push id=${items[0]?.id} slot=${items[0]?.slot} len=${arr.length}`); return r; };
}
const origBatch = WBB.batch.bind(WBB);
WBB.batch = (engine, from) => { const r = origBatch(engine, from); log(`batch from=${from} code=${r.code} kind=${r.kind} slot=${r.slot} units=${engine.units.length}`); return r; };
const origReplay = WBB.replayActions.bind(WBB);
WBB.replayActions = (engine) => { const before = engine.units.length; origReplay(engine); log(`replayActions ${before} -> ${engine.units.length}`); };

const N_TICKS = Number(process.env.PWB_TICKS ?? 146);
for (let t = 0; t < N_TICKS; t++) {
  const tc = eng.tickCount + 1;
  eng.tick();
  if (tc === HUNT) {
    const u1310 = eng.units.find((q) => q.id === 1310);
    const u1315 = eng.units.find((q) => q.id === 1315);
    log(`END u1310@${u1310?.x.toFixed(6)},${u1310?.y.toFixed(6)} slot=${u1310?.slot} | u1315@${u1315?.x.toFixed(6)},${u1315?.y.toFixed(6)} slot=${u1315?.slot}`);
  }
}
process.exit(0);
