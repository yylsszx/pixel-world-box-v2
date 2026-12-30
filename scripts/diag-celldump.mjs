// CELL 网格倾倒探针：tick 145 结束后读 CELL_START/CELL_ITEMS，验证槽 1037 的成员资格与所在格
// 用法：node scripts/diag-celldump.mjs 1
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

const HUNT = Number(process.env.PWB_HUNT_TICK ?? 145); // tickCount 目标
const N_TICKS = HUNT;
for (let t = 0; t < N_TICKS; t++) eng.tick();

// tick 结束即读（下一 tick pack 前网格未变）
const at = WBB.at.bind(WBB);
const mem = WBB.mem;
const OFF_CELL_START = 9, OFF_CELL_ITEMS = 10;
const bw = 64, bh = 64, cells = bw * bh;
const cellStart = new Uint32Array(mem, at(OFF_CELL_START), cells + 1);
const cellItems = new Uint32Array(mem, at(OFF_CELL_ITEMS), 8192);
const total = cellStart[cells];
console.error(`[grid] total-in-grid=${total} units.length=${eng.units.length}`);
// 槽 1037 / 476 成员资格
let found = [];
for (let ci = 0; ci < cells; ci++) {
  const s0 = cellStart[ci], s1 = cellStart[ci + 1];
  for (let k = s0; k < s1; k++) {
    const s = cellItems[k];
    if (s === 1037 || s === 476) found.push(`slot${s}@cell(${ci % bw},${(ci / bw) | 0})[${k}]`);
  }
}
console.error(`[grid] membership: ${found.join(' ') || 'NONE'}`);
// u1310/u1315 当前位置与所在格
for (const uid of [1310, 1315]) {
  const u = eng.units.find((q) => q.id === uid);
  if (u) console.error(`[grid] u${uid} slot=${u.slot} pos=(${u.x.toFixed(4)},${u.y.toFixed(4)}) cell=(${(u.x / 4) | 0},${(u.y / 4) | 0})`);
}
// 格 (12,18) 的成员
{
  const ci = 18 * bw + 12;
  const s0 = cellStart[ci], s1 = cellStart[ci + 1];
  const members = [];
  for (let k = s0; k < s1; k++) {
    const s = cellItems[k];
    const u = eng.units[s];
    members.push(`${s}:${u ? (u.dead ? 'DEAD' : u.id) : 'NOROW'}`);
  }
  console.error(`[grid] cell(12,18)=[${members.join(' ')}]`);
}
process.exit(0);
