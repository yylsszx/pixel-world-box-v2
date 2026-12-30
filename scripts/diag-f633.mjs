// #v1.6 parity 长尾·t633 狼群猎杀聚焦：狼1410/1971 + 鹿1833 在分歧 tick 的完整决策前状态（cd/hurt/panic/gIds/atk）
// 用法：node scripts/diag-f633.mjs <wasm:1|0>   → 对比两侧输出
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 634);
const WATCH = new Set((process.env.WATCH_IDS ?? '1833,1971,1410').split(',').map(Number));
const SKIP_BEFORE = Number(process.env.SKIP_BEFORE ?? 625);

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

  // —— 仪器：updateUnit 前后全状态（含 cd/atk/hurt/panic/gIds） ——
  const log = [];
  const full = (u) => [u.id, +u.x.toFixed(6), +u.y.toFixed(6), +u.tx.toFixed(4), +u.ty.toFixed(4), u.race, +u.hp.toFixed(3),
    u.cd ?? 0, u.atk ?? 0, u.hurt ?? 0, +(u.panic ?? 0).toFixed(4), u.fleeT ?? 0, +(u.food ?? NaN).toFixed(1),
    u.kills ?? 0, u.dead ? 1 : 0, u.sleep ?? 0, u.parity, (u.gIds ?? null) ? u.gIds.length : -1, u.haste ?? 0, u.stun ?? 0];
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  GameEngine.prototype.updateUnit = function (u) {
    const pre = full(u);
    const r = origUpd.call(this, u);
    if (WATCH.has(u.id) && this.tickCount >= SKIP_BEFORE) log.push(['upd', this.tickCount, pre, full(u), this.rngA >>> 0]);
    return r;
  };
  // 每条 tick 起点快照：WATCH 单位状态（tick 级，不依赖 updateUnit——内核路径批内不调 JS）
  const tickPre = [];
  const origTick = eng.tick.bind(eng);
  // tick 包装（tickCount 在 tick() 内自增 → 进入时 tickCount 即「即将执行的 tick 编号 - 1」）
  eng.tick = function () {
    const aboutTo = this.tickCount + 1;
    if (aboutTo >= SKIP_BEFORE && aboutTo <= N_TICKS) {
      const snap = [];
      for (const u of this.units) if (WATCH.has(u.id)) snap.push(full(u));
      tickPre.push([aboutTo, this.rngA >>> 0, snap]);
    }
    return origTick();
  };

  for (let t = 0; t < N_TICKS; t++) eng.tick();

  // 终态
  const fin = [];
  for (const u of eng.units) if (WATCH.has(u.id)) fin.push(full(u));
  const out = { mode: USE_WASM ? 'wasm' : 'js', tickCount: eng.tickCount, rngA: eng.rngA >>> 0, tickPre, log, fin, dead: WATCH.size - fin.length };
  process.stdout.write(JSON.stringify(out));
}
main().catch((e) => { console.error(e); process.exit(1); });
