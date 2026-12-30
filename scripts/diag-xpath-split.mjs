// #v1.4 跨路径首裂诊断：包装 GameEngine.prototype 全部方法，逐调用记录 rngA，双模式 diff
// 用法：node scripts/diag-xpath-split.mjs <wasm:1|0> [ticks]  → 输出 [seq] name rngA 行流
// 对比两侧首个分歧行 = 首裂调用点（v0.98 跨路径分歧根因定位仪）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USE_WASM = process.argv[2] === '1';
const N_TICKS = Number(process.argv[3] ?? 2);
const WRAP_RE = process.env.WRAP_RE ?? '.*'; // 仪器保真二分：仅包匹配方法（'.*' = 全部；空串 = 不包）
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop,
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

const eng = new GameEngine(992211);
if (process.env.LAW_REPRO === '0') eng.laws.reproduction = false; // 分歧分类：关繁衍后仍分 → 移动/觅食语义；不再分 → 繁衍路径
if (process.env.MINIMAL) {
  // 最小世界：2 只羊（无文明/无船/无战斗）——跨路径分歧触发面分类实验
  const rng0 = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) {
    const t = eng.terrain[i];
    if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
  }
  const i0 = land[(rng0() * land.length) | 0];
  const i1 = land[(rng0() * land.length) | 0];
  eng.spawnUnit(R.SHEEP, (i0 % W) + 0.5, ((i0 / W) | 0) + 0.5, { civ: -1 });
  eng.spawnUnit(R.SHEEP, (i1 % W) + 0.5, ((i1 / W) | 0) + 0.5, { civ: -1 });
} else {
const rng = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
const civIds = [];
for (let c = 0; c < 4; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
for (let k = 0; k < 220; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
  else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 });
}
{
  const i = land[(rng() * land.length) | 0];
  const bx = (i % W) + 2, by = ((i / W) | 0) + 2;
  for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 });
}
}

// —— 全自动相位包装：每个原型方法调用后记录 [name] rngA（tick 内调用序）——
const log = [];
let seq = 0;
for (const name of Object.getOwnPropertyNames(GameEngine.prototype)) {
  if (name === 'constructor') continue; // 构造器不可包：engine.constructor 被用作静态表入口（FAM_PRE 等）
  if (!new RegExp(`^${WRAP_RE}$`).test(name)) continue;
  const desc = Object.getOwnPropertyDescriptor(GameEngine.prototype, name);
  if (typeof desc?.value !== 'function') continue;
  const orig = desc.value;
  GameEngine.prototype[name] = function (...args) {
    const r = orig.apply(this, args);
    log.push(`${++seq} ${name} ${this.rngA >>> 0} u${this.units.length}`);
    return r;
  };
}

for (let t = 0; t < N_TICKS; t++) eng.tick();
console.log(log.join('\n'));
// 指纹（与 v099-parity-check tickHashes 同构）：验证仪器保真性
let sx = 0, sy = 0, sh = 0;
for (const u of eng.units) { sx = (sx + u.x) | 0; sy = (sy + u.y) | 0; sh = (sh + (u.hp | 0)) | 0; }
console.error(`[fp] ${eng.units.length}:${sx}:${sy}:${sh}:${eng.rngA >>> 0}`);
