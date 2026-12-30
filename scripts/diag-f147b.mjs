// #v1.5-2 parity 长尾二期：t147 蛇-僵首裂通道归属诊断
// 用法：node scripts/diag-f147b.mjs <wasm:1|0>
// 通道归属：updateUnit（JS 主循环/预通道/接力） / WBB.physicsTick（Rust 物理） / 批处理 post（内核）
// 记录目标单位（蛇 242 / 僵 1155 + 邻域）每 tick 各通道的位置变化。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 152);
const WATCH = new Set((process.env.WATCH_IDS ?? "242,1155").split(",").map(Number));
const SKIP_BEFORE = Number(process.env.SKIP_BEFORE ?? 140);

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

  const log = [];
  const wch = (u) => WATCH.has(u.id);
  // updateUnit 包装：通道 = js 主循环/预通道/接力（wasm 模式下 = 接力/预通道）
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  GameEngine.prototype.updateUnit = function (u) {
    const bx = u.x, by = u.y;
    const r = origUpd.call(this, u);
    if (wch(u) && this.tickCount >= SKIP_BEFORE) log.push(['upd', this.tickCount, u.id, bx, by, u.x, u.y]);
    return r;
  };
  // physicsTick 包装：Rust 物理通道（wasm）/ JS 物理（js 模式）—— 记录目标单位前后位置
  const physDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'physicsTick');
  const origPhys = physDesc.value;
  GameEngine.prototype.physicsTick = function () {
    const before = new Map(this.units.filter(wch).map((u) => [u.id, [u.x, u.y]]));
    const r = origPhys.call(this);
    if (this.tickCount >= SKIP_BEFORE) for (const u of this.units) if (wch(u)) {
      const b = before.get(u.id);
      if (b && (b[0] !== u.x || b[1] !== u.y)) log.push(['phys', this.tickCount, u.id, b[0], b[1], u.x, u.y]);
    }
    return r;
  };
  // wasm 模式：批 post 流（槽位→单位映射）—— 简化：直接读 traceDump
  let dump = null;
  const TRACE_FROM = Number(process.env.TRACE_FROM ?? 145);
  if (USE_WASM && TRACE_FROM === 0) wasmMod.WBB.traceCtrl(true);
  const tickStartPos = [];
  for (let t = 0; t < N_TICKS; t++) {
    if (USE_WASM && t === TRACE_FROM) wasmMod.WBB.traceCtrl(true);
    const pre = new Map(eng.units.filter(wch).map((u) => [u.id, [u.x, u.y]]));
    eng.tick();
    if (t >= SKIP_BEFORE) tickStartPos.push([t, Object.fromEntries([...pre].map(([k, v]) => [k, v]))]);
    if (USE_WASM && t === TRACE_FROM - 1) { /* noop */ }
  }
  if (USE_WASM) { wasmMod.WBB.traceCtrl(false); dump = wasmMod.WBB.traceDump(); }
  const out = {
    mode: USE_WASM ? 'wasm' : 'js',
    log,
    tickStartPos: tickStartPos.map(([t, m]) => [t, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map((n) => +n.toFixed(8))]))]),
    posts: dump ? Array.from(dump.posts) : null,
    marks: dump ? Array.from(dump.marks) : null,
  };
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { console.error(e); process.exit(1); });
