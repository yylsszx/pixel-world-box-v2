// #v1.6 parity 长尾·t633 逐单位 RNG 流对账：tick633 每单位 update 起/止状态（js 全量 + wasm 内核标记）
// 用法：node scripts/diag-f633b.mjs <wasm:1|0>  → 对比两侧首个「出口状态分歧单位」
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 634);
const T_FOCUS = 633; // 分歧 tick（tickCount 值）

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

async function main() {
  if (USE_WASM) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
    await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  }
  const eng = new GameEngine(992211);
  const rng0 = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) {
    const t = eng.terrain[i];
    if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
  }
  const civIds = [];
  for (let c = 0; c < 4; c++) {
    const i = land[(rng0() * land.length) | 0];
    civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
  }
  const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
  for (let k = 0; k < 220; k++) {
    const i = land[(rng0() * land.length) | 0];
    const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
    if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
    else eng.spawnUnit(wilds[(rng0() * wilds.length) | 0], x, y, { civ: -1 });
  }
  {
    const i = land[(rng0() * land.length) | 0];
    const bx = (i % W) + 2, by = ((i / W) | 0) + 2;
    for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 });
  }

  // —— 仪器：T_FOCUS tick 内每次 updateUnit 的 [序, id, 入态, 出态, cd, hp, x, y] ——
  const updLog = [];
  const fxLog = [];
  const origFx = eng.fx.bind(eng);
  eng.fx = function (kind, x, y, ttl, opts) {
    if (this.tickCount === T_FOCUS && updLog.length < 900) fxLog.push([kind, +(+x).toFixed(3), +(+y).toFixed(3), opts?.text ?? '', updLog.length]);
    return origFx(kind, x, y, ttl, opts);
  };
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  let idxMap = null;
  GameEngine.prototype.updateUnit = function (u) {
    if (this.tickCount !== T_FOCUS) return origUpd.call(this, u);
    if (!idxMap) { idxMap = new Map(); for (let k = 0; k < this.units.length; k++) idxMap.set(this.units[k].id, k); }
    const pre = [u.id, this.rngA >>> 0, u.cd ?? 0, +u.hp.toFixed(2), +u.x.toFixed(3), +u.y.toFixed(3), u.atk ?? 0, u.kills ?? 0, +(u.food ?? NaN).toFixed(1)];
    const r = origUpd.call(this, u);
    updLog.push([idxMap.get(u.id) ?? -1, ...pre, this.rngA >>> 0, u.cd ?? 0, +u.hp.toFixed(2), +u.x.toFixed(3), +u.y.toFixed(3), u.atk ?? 0, u.kills ?? 0, +(u.food ?? NaN).toFixed(1), u.dead ? 1 : 0]);
    return r;
  };

  // wasm：T_FOCUS 前开追踪，跑完 T_FOCUS 即关（trace 段只含本 tick）
  if (USE_WASM && typeof wasmMod.WBB.traceCtrl === 'function') {
    // 逐 tick 手动驱动，在 T_FOCUS 前开启
    for (let t = 0; t < T_FOCUS - 1; t++) eng.tick();
    wasmMod.WBB.traceCtrl(true);
    eng.tick(); // T_FOCUS
    wasmMod.WBB.traceCtrl(false);
    for (let t = 0; t < N_TICKS - T_FOCUS; t++) eng.tick();
  } else {
    for (let t = 0; t < N_TICKS; t++) eng.tick();
  }

  let trace = null;
  if (USE_WASM) {
    const d = wasmMod.WBB.traceDump();
    // marks stride 3：[slot, state, cur]
    const marks = [];
    for (let i = 0; i + 2 < d.marks.length; i += 3) marks.push([d.marks[i], d.marks[i + 1], d.marks[i + 2]]);
    trace = { marks, draws: Array.from(d.draws), scans: Array.from(d.scans), posts: Array.from(d.posts) };
  }
  const out = { mode: USE_WASM ? 'wasm' : 'js', tickCount: eng.tickCount, rngA: eng.rngA >>> 0, updLog, fxLog, trace };
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { console.error(e); process.exit(1); });
