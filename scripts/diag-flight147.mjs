// #v1.5-2 parity 长尾二期：t147 蛇-僵首裂聚焦诊断
// 用法：node --experimental-vm-modules scripts/diag-flight147.mjs <wasm:1|0>
// 拦截 collector.collectDecision（engine JS 路径与 wbspatial 回放路径共用同一模块实例）——
// 记录每次战或逃决策的 9 特征（f64 位级 hex）+ 动作 + tick + 单位。
// 世界与 diag-drawseq 完全一致（同种子同序）。输出 JSON：decisions + 快照 + wasm 扫描流。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 150);
const FROM_TICK = Number(process.env.FROM_TICK ?? 140); // 只记录此 tick 后的决策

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

// —— collector shim：先建 shim 文件，jiti alias 把两处 import 都指过来 ——
const SHIM = path.join(ROOT, 'scripts/.diag-collector-shim.mjs');
const REAL = path.join(ROOT, 'src/lib/game/online/collector.ts').replaceAll('\\', '/');
fs.writeFileSync(SHIM, `export { collectorStats, collectKill, collectUnitDead, collectFleeEnd, collectEnemyGone, collectSweep, collectReset, collectDrainBatch } from ${JSON.stringify(REAL)};
import * as real from ${JSON.stringify(REAL)};
const fb = new Float64Array(1); const ub = new Uint32Array(fb.buffer);
const hex = (v) => { fb[0] = v; return ub[1].toString(16).padStart(8, '0') + ub[0].toString(16).padStart(8, '0'); };
export function collectDecision(unitId, tick, herbivore, f, a) {
  if (tick >= ${FROM_TICK}) (globalThis.__decLog ??= []).push([unitId, tick, herbivore ? 1 : 0,
    [0,1,2,3,4,5,6,7,8].map((k) => hex(f[k])), a]);
  return real.collectDecision(unitId, tick, herbivore, f, a);
}
`);

const jiti = createJiti(import.meta.url, {
  alias: {
    '@': path.join(ROOT, 'src'),
    // 两种导入形式都映射到 shim（jiti alias 精确匹配；相对路径形式以 /src/lib/game 为锚）
    '@/lib/game/online/collector': SHIM,
    './online/collector': SHIM,
  },
});
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const collectorMod = await jiti.import(REAL);

async function main() {
  if (USE_WASM) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
    await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  }
  // 采集器开启（纯 JS 簿记零引擎副作用——wasm 侧 COLEN 置位后批内核写 TL_DECISION 遥测）
  collectorMod.collectorStats.enabled = true;
  const eng = new GameEngine(992211);
  // —— 世界构造：与 diag-drawseq 逐字一致 ——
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

  // 逐 tick 位级快照（只记蛇 242 / 僵 1155 与全体 id/dead）
  const fbuf = new Float64Array(1); const ubuf = new Uint32Array(fbuf.buffer);
  const fb = (v) => { fbuf[0] = v; return (ubuf[1] * 4294967296 + ubuf[0]).toString(16).padStart(13, '0'); };
  const snaps = [];
  const TRACE_FROM = Number(process.env.TRACE_FROM ?? 145);
  if (USE_WASM && TRACE_FROM > 0 && TRACE_FROM <= N_TICKS) { /* 延迟开 */ }
  else if (USE_WASM) wasmMod.WBB.traceCtrl(true);
  for (let t = 0; t < N_TICKS; t++) {
    if (USE_WASM && t === TRACE_FROM) wasmMod.WBB.traceCtrl(true);
    eng.tick();
    const m = [];
    for (const u of eng.units) m.push([u.id, fb(u.x), fb(u.y), u.race, u.dead ? 1 : 0]);
    m.rngA = eng.rngA >>> 0;
    snaps.push(m);
  }
  if (USE_WASM) wasmMod.WBB.traceCtrl(false);
  const dump = wasmMod.WBB.traceDump();
  const out = {
    mode: USE_WASM ? 'wasm' : 'js',
    decLog: globalThis.__decLog ?? [],
    snaps,
    draws: dump ? Array.from(dump.draws).slice(-30000) : null,
    marks: dump ? Array.from(dump.marks) : null,
    scans: dump ? Array.from(dump.scans) : null,
    posts: dump ? Array.from(dump.posts) : null,
  };
  process.stdout.write(JSON.stringify(out));
  fs.rmSync(SHIM, { force: true });
}
main().catch((e) => { console.error(e); process.exit(1); });
