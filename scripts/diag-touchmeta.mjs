// 诊断：touchMeta 触发源直方图（谁在每 tick 打脏 meta 列）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = { canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop, setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, strokeText: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (url) => {
  if (String(url).includes('wbcore.wasm')) { const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')); return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }; }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
};
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
await globalThis.__wbbatchBootBytes(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'))));
const { WBB } = wasmMod;
const { R } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

const orig = WBB.touchMeta.bind(WBB);
const hist = new Map();
WBB.touchMeta = function () {
  const st = (new Error().stack ?? '').split('\n');
  // 取第一帧非 wbspatial 的 engine 行号
  let key = '?';
  for (const line of st) {
    if (line.includes('engine.ts')) { key = line.trim().slice(0, 80); break; }
  }
  hist.set(key, (hist.get(key) ?? 0) + 1);
  orig();
};

const eng = new GameEngine(424299);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === R.GRASS || t === R.FOREST || t === R.SNOW || t === R.SAND) land.push(i); }
const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
for (let c = 0; c < 8; c++) { const i = land[(rng() * land.length) | 0]; civIds.push(eng.createCiv(civRaces[c % civRaces.length], (i % W) + 0.5, ((i / W) | 0) + 0.5)); }
const wildRaces = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.BOAR, R.CHICKEN, R.COW, R.SNAKE, R.HORSE, R.PIG, R.FISH];
for (let k = 0; k < 1200; k++) {
  const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  let u;
  if (k % 10 < 6) { const civ = civIds[k % civIds.length]; u = eng.spawnUnit(eng.civs[civ].race, x, y, { civ }); }
  else u = eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
  if (u) u.age = 12 + rng() * 20;
}
// 开战：全部互宣
for (let a = 0; a < civIds.length; a++) for (let b = a + 1; b < civIds.length; b++) eng.declareWar(civIds[a], civIds[b], "conquest", { force: true, quiet: true });
hist.clear();
for (let t = 0; t < 300; t++) eng.tick();
console.log('== touchMeta 触发源（300 tick）==');
for (const [k, v] of [...hist.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12)) console.log(String(v).padStart(6), k);
