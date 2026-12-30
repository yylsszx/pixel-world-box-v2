// #v1.5-2 parity 长尾·t513 新生儿首拍聚焦：双侧新生儿首拍前的完整状态 + 扫描结果 + 抽签位
// 用法：node scripts/diag-f513.mjs <wasm:1|0>
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 515);
const WATCH = new Set((process.env.WATCH_IDS ?? '969,1864').split(',').map(Number));
const SKIP_BEFORE = Number(process.env.SKIP_BEFORE ?? 511);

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
  const births = [];
  const spawnDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'spawnUnit');
  const origSpawn = spawnDesc.value;
  GameEngine.prototype.spawnUnit = function (race, x, y, opts) {
    const u = origSpawn.call(this, race, x, y, opts);
    if (this.tickCount >= Number(process.env.SKIP_BEFORE ?? 511) - 2 && births.length < 60) {
      births.push([this.tickCount, u.id, race, +x.toFixed(4), +y.toFixed(4), +u.hp.toFixed(2), +u.maxHp.toFixed(2),
        opts?.gene ? [opts.gene.s, opts.gene.d, opts.gene.h, opts.gene.r].map((v) => +v.toFixed(4)) : null, u.civ, this.rngA >>> 0]);
    }
    return u;
  };
  const jobLog = [];
  const rjDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'rollJob');
  const origRJ = rjDesc.value;
  GameEngine.prototype.rollJob = function () {
    const before = this.rngA >>> 0;
    const j = origRJ.call(this);
    if (this.tickCount >= Number(process.env.SKIP_BEFORE ?? 511) - 2) jobLog.push(['roll', this.tickCount, before, this.rngA >>> 0, j]);
    return j;
  };
  const sjDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'setJob');
  const origSJ = sjDesc.value;
  GameEngine.prototype.setJob = function (u, job) {
    const old = u.job;
    const r = origSJ.call(this, u, job);
    if (this.tickCount >= Number(process.env.SKIP_BEFORE ?? 511) - 2) {
      const lines = ((new Error()).stack ?? '').split('\n').filter((l) => l.includes('at '));
      jobLog.push(['set', this.tickCount, u.id, old, u.job, (lines[1] ?? '').trim().slice(0, 90)]);
    }
    return r;
  };
  const st = (u) => [u.id, +u.x.toFixed(6), +u.y.toFixed(6), +u.tx.toFixed(4), +u.ty.toFixed(4), u.race, u.civ, +u.hp.toFixed(2), u.job ?? -1, u.panic ?? 0, u.fleeT ?? 0, u.hurt ?? 0, u.dead ? 1 : 0];
  // updateUnit 包装：完整前后状态（js 主循环 / 预通道 / 接力）
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  GameEngine.prototype.updateUnit = function (u) {
    const pre = st(u);
    const r = origUpd.call(this, u);
    if (WATCH.has(u.id) && this.tickCount >= SKIP_BEFORE) log.push(['upd', this.tickCount, pre, st(u)]);
    return r;
  };
  // 逐抽签记录（js 侧）：进入观察单位更新期间记录每次 draw 值与调用点
  let inWatch = 0;
  const draws = [];
  const origRng = eng.rng;
  eng.rng = function () {
    const v = origRng.call(eng);
    if (inWatch > 0 && eng.tickCount >= SKIP_BEFORE) {
      const lines = ((new Error()).stack ?? '').split('\n').filter((l) => l.includes('at '));
      draws.push([eng.tickCount, inWatch, eng.rngA >>> 0, (lines[1] ?? '').trim().slice(0, 110)]);
    }
    return v;
  };
  const origUpd2 = GameEngine.prototype.updateUnit;
  GameEngine.prototype.updateUnit = function (u) {
    if (WATCH.has(u.id)) { inWatch = u.id; const r = origUpd2.call(this, u); inWatch = 0; return r; }
    return origUpd2.call(this, u);
  };
  // wasm：批前 dump 观察槽位的 arena 行（tx/ty/hp/race/civ/fleeT）
  const WBB = wasmMod.WBB;
  const preBatch = [];
  if (USE_WASM) {
    const origBatch = WBB.batch.bind(WBB);
    WBB.batch = (engine, from) => {
      if (engine.tickCount >= SKIP_BEFORE && preBatch.length < 40) {
        const priv = WBB;
        const rows = [];
        for (const uid of WATCH) {
          const s = engine.units.findIndex((x) => x.id === uid);
          if (s >= 0 && s < priv.nu) rows.push([uid, s, +priv.row.tx[s].toFixed(4), +priv.row.ty[s].toFixed(4), +priv.row.hp[s].toFixed(2), priv.row.par[s], +priv.row.fleet[s].toFixed(1),
            [priv.row.gene[s*4], priv.row.gene[s*4+1], priv.row.gene[s*4+2], priv.row.gene[s*4+3]].map((v) => +v.toFixed(4)),
            +priv.row.maxHp[s].toFixed(1), priv.row.job[s], engine.units[s] && engine.units[s].gene ? [engine.units[s].gene.s, engine.units[s].gene.d, engine.units[s].gene.h, engine.units[s].gene.r].map((v)=>+v.toFixed(4)) : null]);
        }
        preBatch.push([engine.tickCount, from, rows]);
      }
      return origBatch(engine, from);
    };
  }
  const TRACE_FROM = Number(process.env.TRACE_FROM ?? 512);
  if (USE_WASM && TRACE_FROM === 0) wasmMod.WBB.traceCtrl(true);
  for (let t = 0; t < N_TICKS; t++) {
    if (USE_WASM && t === TRACE_FROM) wasmMod.WBB.traceCtrl(true);
    eng.tick();
  }
  if (USE_WASM) { wasmMod.WBB.traceCtrl(false); }
  const dump = USE_WASM ? wasmMod.WBB.traceDump() : null;
  process.stdout.write(JSON.stringify({
    mode: USE_WASM ? 'wasm' : 'js',
    log, draws, preBatch, births, jobLog,
    marks: dump ? Array.from(dump.marks) : null,
    posts: dump ? Array.from(dump.posts) : null,
    scans: dump ? Array.from(dump.scans) : null,
  }));
}
main().catch((e) => { console.error(e); process.exit(1); });
