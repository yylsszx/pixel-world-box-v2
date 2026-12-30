// # v1.3.2 定向实验：speciate() 种化写点收口验证（宁静世界——touchMeta 零撞车环境）
// 2 和平王国 + 斑马群 → 直接调用 speciate(R.ZEBRA) → 逐 tick verifyMeta：
//   收口正确：种化 tick 漂移 1 tick 后自愈（metaDirty 兑现）；
//   未收口：漂移长期持续（宁静世界无无关 touchMeta 撞车治愈）。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = { canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop, setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) };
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
const { R, RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

const driftLines = [];
const origWarn = console.warn;
console.warn = (...args) => { if (String(args[0]).includes('verifyMeta')) driftLines.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')); else origWarn(...args); };

// —— 宁静世界：2 和平王国 + 斑马大群（远离王国——种化转化全斑马种群）——
const eng = new GameEngine(20260102);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === R.GRASS || t === R.FOREST) land.push(i); }
const rng = (() => { let s = 555; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
for (let c = 0; c < 2; c++) { const i = land[(rng() * land.length) | 0]; eng.createCiv(c === 0 ? R.HUMAN : R.ELF, (i % W) + 0.5, ((i / W) | 0) + 0.5); }
// 斑马群：固定一团（便于全量转化）
const zi = land[(rng() * land.length) | 0];
const zx = (zi % W) + 8, zy = ((zi / W) | 0) + 8;
let spawned = 0;
for (let k = 0; k < 60 && spawned < 40; k++) {
  const u = eng.spawnUnit(R.ZEBRA, zx + (rng() - 0.5) * 10, zy + (rng() - 0.5) * 10, { civ: -1 });
  if (u) { u.age = 5 + rng() * 8; spawned++; }
}
console.error(`[speciate-test] 和平世界就绪：斑马 ${spawned} 只；WBB.active=${WBB.active()}`);
// —— 静息 40 tick（镜像稳定 + 确认基线零漂移）——
for (let t = 0; t < 40; t++) eng.tick();
console.error(`[speciate-test] 静息后基线漂移 = ${WBB.verifyMeta(eng)}（预期 0）`);
// —— 直接驱动种化（emergence speciate 真身：野生物种全种群 35-55% 转化）——
// 守卫：dynRaces<64 + base.gen≥3 + 漂移≥32% + pop≥25 + rng≤0.3（概率门需重试）
const base = { gene: { s: 1, d: 1, h: 1, r: 1 }, gen: 3 };
const avg = { s: 1.45, d: 1.45, h: 1.45, r: 1.45 }; // 45% 漂移 > 32% 门
let ok = false;
for (let attempt = 0; attempt < 12 && !ok; attempt++) ok = eng.speciate(R.ZEBRA, base, avg, spawned);
console.error(`[speciate-test] speciate() 返回 ${ok}（重试后）；种化瞬间 metaDirty=${WBB.metaDirty}（true=本修复打的；true(基线)=上一 tick 遗产治愈通道）`);
// 诊断：种化后立即种族直方图 + 立即校验（不等 tick——看转化面与漂移窗口原点）
{
  const hist = new Map();
  for (const u of eng.units) if (!u.dead) hist.set(u.race, (hist.get(u.race) ?? 0) + 1);
  console.error(`[speciate-test] 种化后种族直方图: ${[...hist.entries()].map(([r, n]) => `${RACES[r]?.name ?? r}×${n}`).join(' ')}`);
  console.error(`[speciate-test] 种化后立即校验漂移 = ${WBB.verifyMeta(eng)}（预期 >0——写点刚发生，镜像未重灌）`);
}
// —— 种化后逐 tick 观测漂移持续性（宁静世界：无战争/无贸易/无转职 → touchMeta 零撞车）——
let maxStreak = 0;
let firstTickDrift = -1;
for (let t = 0; t < 12; t++) {
  eng.tick();
  const before = driftLines.length;
  const d = WBB.verifyMeta(eng);
  if (d > 0 && firstTickDrift < 0) firstTickDrift = t;
  if (d > 0) maxStreak = t + 1;
  const wb = WBB;
  console.error(`[speciate-test] 种化后 tick+${t + 1}: 漂移行=${d} metaDirty=${wb.metaDirty} rowDirtyN=${wb.rowDirtyN}${d > 0 ? ' 样例: ' + (driftLines[before] ?? '').slice(0, 160) : ''}`);
}
console.warn = origWarn;
console.log('== speciate 收口定向实验 ==');
console.log(`speciate=${ok} 首漂移 tick=${firstTickDrift} 末次观测漂移 tick=${maxStreak}`);
console.log(maxStreak <= 1 ? '[PASS] 漂移 ≤1 tick 自愈 —— 种化写点已收口（metaDirty 兑现）' : `[FAIL] 漂移持续 ${maxStreak} tick —— 未收口写点暴露`);
// —— 决定性检验：末次种族直方图（新物种存活 = 修复生效；新物种消失 = 写回回滚种化）——
{
  const hist = new Map();
  for (const u of eng.units) if (!u.dead) hist.set(u.race, (hist.get(u.race) ?? 0) + 1);
  const zebra = hist.get(R.ZEBRA) ?? 0;
  const dyn = [...hist.entries()].filter(([r]) => RACES[r]?.key?.startsWith('dyn')).reduce((s, [, n]) => s + n, 0);
  console.log(`终态：斑马=${zebra} 动态新种=${dyn} ${dyn > 0 ? '【新物种存活——种化未被回滚】' : '【新物种消失——写回静默回滚种化（v1.3.1 损坏）】'}`);
}
