// RNG 流对账探针：定位 tickCount 734 内首个分歧 draw 与所属单位
// 用法：node scripts/diag-rngdiff.mjs <wasm:1|0>  → 输出逐 draw 流 + updateUnit 打点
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

const HUNT = Number(process.env.PWB_HUNT_TICK ?? 734); // tickCount 目标（分歧拍）
const WARM = HUNT - 1;
for (let t = 0; t < WARM; t++) eng.tick();

// —— JS 侧逐 draw 日志：包 rng()（记录推进后状态）+ updateUnit 打点 ——
const draws = [];
const marks = []; // [drawCursor, unitId, label]
let tracing = false;
const tickStartState = eng.rngA >>> 0;
let curUnitId = -1;
const FOCUS = Number(process.env.PWB_FOCUS ?? 0);
const focusStacks = [];
const origUpd = eng.updateUnit.bind(eng);
eng.updateUnit = (u, ...a) => {
  if (tracing) { marks.push([draws.length, u.id, 'upd']); curUnitId = u.id; }
  const r = origUpd(u, ...a);
  if (tracing) curUnitId = -1;
  return r;
};
const origRng = eng.rng.bind(eng);
eng.rng = () => {
  const v = origRng();
  if (tracing) {
    draws.push(eng.rngA >>> 0);
    if (FOCUS > 0 && curUnitId === FOCUS) {
      const st = (new Error().stack ?? '').split('\n').slice(2, 4).map((s) => s.trim().replace(/.*pixel-world-box-v2\//, '')).join(' << ');
      focusStacks.push([draws.length - 1, eng.rngA >>> 0, st]);
    }
  }
  return v;
};
// 批后收尸前的 slot→id 映射（收尸压缩会改变槽位——marks 里的 slot 是批时点真相）
let slotMapAtBatch = null;
const origReap = eng.unitsReap.bind(eng);
eng.unitsReap = () => { if (tracing && !slotMapAtBatch) slotMapAtBatch = eng.units.map((u) => [u.slot, u.id]); origReap(); };

// —— wasm 侧：开内核 trace ——
if (USE_WASM) WBB.traceCtrl(true);
tracing = true;
eng.tick(); // ← 分歧拍
tracing = false;

if (USE_WASM) {
  const d = WBB.traceDump();
  const out = { draws: Array.from(d.draws), marks: Array.from(d.marks), scans: Array.from(d.scans), posts: Array.from(d.posts), slot2id: slotMapAtBatch ?? [], tickStartState };
  fs.writeFileSync('/tmp/rng-wasm.json', JSON.stringify(out));
  console.error(`[rngdiff] wasm: draws=${out.draws.length} marks=${out.marks.length / 3} scans=${out.scans.length / 4} posts=${out.posts.length / 5} slotMap=${slotMapAtBatch?.length ?? 0}`);
} else {
  const out = { draws, marks, tickStartState, focusStacks };
  fs.writeFileSync('/tmp/rng-js.json', JSON.stringify(out));
  console.error(`[rngdiff] js: draws=${draws.length} marks=${marks.length} focus=${focusStacks.length}`);
}
process.exit(0);
