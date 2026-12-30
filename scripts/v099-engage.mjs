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
// 钩子：计数内核调用
let atmCalls = 0, physCalls = 0, physPairs = 0, physMoved = 0;
const origStep = wasmMod.WBB.atmStep.bind(wasmMod.WBB);
wasmMod.WBB.atmStep = () => { atmCalls++; return origStep(); };
const origPhys = wasmMod.WBB.physicsTick.bind(wasmMod.WBB);
wasmMod.WBB.physicsTick = (e) => { physCalls++; const r = origPhys(e); if (r > 0) physPairs += r; return r; };
const eng = new GameEngine(992211);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i); }
const rng = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
for (let c = 0; c < 4; c++) { const i = land[(rng() * land.length) | 0]; eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5); }
const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
for (let k = 0; k < 220; k++) { const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5; if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: k % 4 }); else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 }); }
{ const i = land[(rng() * land.length) | 0]; const bx = (i % W) + 2, by = ((i / W) | 0) + 2; for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 }); }
for (let t = 0; t < 800; t++) eng.tick();
console.log(JSON.stringify({ atmKernelCalls: atmCalls, physKernelCalls: physCalls, physPairsTotal: physPairs, bailKinds: eng.bailKinds, wasmActive: wasmMod.WBB.active() }));
