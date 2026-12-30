import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
const ROOT = '/home/z/pwb2';
const noop = () => {};
const makeCtx = () => new Proxy({ canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, drawImage: noop, fillText: noop, measureText: () => ({ width: 0 }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(4 * w * h) }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(4 * w * h) }), putImageData: noop, createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) }, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (u) => { if (String(u).includes('wbcore.wasm')) { const b = fs.readFileSync(ROOT + '/public/wasm/wbcore.wasm'); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; } return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }; };
const jiti = createJiti(import.meta.url, { alias: { '@': ROOT + '/src' } });
const { GameEngine } = await jiti.import(ROOT + '/src/lib/game/engine.ts');
const { W, H } = await jiti.import(ROOT + '/src/lib/game/worldSize.ts');
const { R, T } = await jiti.import(ROOT + '/src/lib/game/types.ts');
const wasmMod = await jiti.import(ROOT + '/src/lib/wasm/wbspatial.ts');
await (globalThis.__wbbatchBootBytes)(new Uint8Array(fs.readFileSync(ROOT + '/public/wasm/wbcore.wasm')));
// 探针：touchMeta 调用者统计（栈顶函数名）
const tmCounts = new Map();
const wbb = wasmMod.WBB;
const proto = Object.getPrototypeOf(wbb);
const orig = proto.touchMeta;
proto.touchMeta = function (...a) {
  const stack = new Error().stack.split('\n');
  let caller = 'root';
  for (let k = 2; k < Math.min(stack.length, 8); k++) {
    const m = stack[k].match(/at (\S+)/);
    if (m && m[1] !== 'GameEngine.tick' && m[1] !== 'GameEngine.unitsTick' && m[1] !== 'GameEngine.unitsTickCore' && m[1] !== 'GameEngine.civsTick') { caller = m[1]; break; }
    if (m && (m[1] === 'GameEngine.tick' || m[1] === 'GameEngine.unitsTick' || m[1] === 'GameEngine.unitsTickCore')) break;
  }
  tmCounts.set(caller, (tmCounts.get(caller) ?? 0) + 1);
  return orig.apply(this, a);
};
const eng = new GameEngine(424299);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i); }
const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const civIds = [];
for (let c = 0; c < 8; c++) { const i = land[(rng() * land.length) | 0]; civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c % 4], (i % W) + 0.5, ((i / W) | 0) + 0.5)); }
const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.BOAR, R.CHICKEN, R.COW, R.SNAKE, R.HORSE, R.PIG, R.FISH];
for (let k = 0; k < 1200; k++) { const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5; if (k % 10 < 6) eng.spawnUnit(eng.civs[civIds[k % 8]].race, x, y, { civ: civIds[k % 8] }); else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 }); }
for (let i = 0; i < 200; i++) eng.tick();
tmCounts.clear();
for (let i = 0; i < 600; i++) eng.tick();
console.log('touchMeta 调用者（600 tick）:', JSON.stringify([...tmCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)));
