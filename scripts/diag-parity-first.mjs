// parity 首分歧 tick 定位：JS 路径先行逐 tick 记录 rngA/单位数/单位和，再启 wasm 同脚本重放对比
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, strokeText: noop,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}),
  };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (url) => { if (String(url).includes('wbcore.wasm')) { const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')); return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }; } return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }; };
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const N = parseInt(process.argv[2] ?? '150', 10);
const build = () => {
  const eng = new GameEngine(424299);
  const land = []; for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i); }
  const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const civIds = []; for (let c = 0; c < 4; c++) { const i = land[(rng() * land.length) | 0]; civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5)); }
  const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG, R.SNAKE, R.HORSE, R.FISH];
  for (let k = 0; k < 600; k++) { const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5; if (k % 10 < 6) eng.spawnUnit(eng.civs[civIds[k % 4]].race, x, y, { civ: civIds[k % 4] }); else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 }); }
  return eng;
};
const trace = (eng) => {
  const rows = [];
  for (let t = 0; t < N; t++) {
    eng.tick();
    let sx = 0, shp = 0, ndead = 0;
    for (const u of eng.units) { sx += u.x; shp += u.hp; if (u.dead) ndead++; }
    rows.push([eng.rngA, eng.units.length, Math.round(sx * 1e6), Math.round(shp * 1e6), ndead]);
  }
  return rows;
};
console.log('[js] running');
const a = trace(build());
console.log('[wasm] boot + running');
await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'))));
const b = trace(build());
let first = -1;
for (let t = 0; t < N; t++) { if (JSON.stringify(a[t]) !== JSON.stringify(b[t])) { first = t; break; } }
console.log('first divergent tick:', first);
if (first >= 0) {
  for (let t = Math.max(0, first - 2); t <= first; t++) console.log(`  t=${t + 1} js=${JSON.stringify(a[t])} wasm=${JSON.stringify(b[t])}`);
}
