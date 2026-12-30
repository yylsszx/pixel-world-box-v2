// PHYLIST 探针：读内核软分离配对清单，验证 t144 分离对是否含 u1310(slot 476)/u1315(slot 1037)
// 用法：node scripts/diag-phylist.mjs <wasm:1|0>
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

const HUNT = Number(process.env.PWB_HUNT_TICK ?? 146);
const N_TICKS = Number(process.env.PWB_TICKS ?? 146);
const slotsOf = new Map();
for (let t = 0; t < N_TICKS; t++) {
  eng.tick();
  if (t >= 140) {
    for (const u of eng.units) if ([1310, 1315].includes(u.id)) slotsOf.set(u.id, u.slot);
    const pl = WBB.phyList;
    const cnt = pl[0];
    if (t >= HUNT - 3) {
      const pairs = [];
      if (cnt < 8192) {
        for (let k = 0; k < cnt; k += 2) pairs.push(`${pl[1 + k]}↔${pl[2 + k]}`);
      } else pairs.push('OVERFLOW');
      const hit = pairs.filter((p) => p.includes('476') || p.includes('1037') || p.includes(String(slotsOf.get(1310) ?? -1)) || p.includes(String(slotsOf.get(1315) ?? -1)));
      console.error(`t${t} phyCount=${cnt} u1310slot=${slotsOf.get(1310)} u1315slot=${slotsOf.get(1315)} hits=[${hit.join(', ')}] pairs=[${pairs.join(' ')}]`);
    }
  }
}
process.exit(0);
