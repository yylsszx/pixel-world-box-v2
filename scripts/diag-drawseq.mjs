// #v1.5 跨路径 parity 专项：逐 draw 序列追踪仪
// 用法：node scripts/diag-drawseq.mjs <wasm:1|0> [ticks]  → stdout JSON（draw 状态流 + 单位标记流）
// 对比：node scripts/diag-drawseq.mjs diff [ticks]  → 双进程跑，逐 draw diff 首裂定位
//   js  模式：包装 eng.rng（记录推进后状态 + 调用栈顶帧）+ updateUnit（单位起点标记）+ unitsReap（窗口边界）
//   wasm 模式：wbcore v6 追踪段（rng_next 逐 draw + 批驱动单位标记）+ JS 侧 rng 包装（接力/收尸段）
// 世界：与 diag-xpath-split 完全一致（同种子同序 —— 保证双模式起点状态逐位相同）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? 'diff';
const N_TICKS = Number(process.argv[3] ?? 1);
const MINIMAL = process.env.MINIMAL === '1';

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
globalThis.localStorage = { getItem: () => (MODE === '1' ? null : '0'), setItem: noop, removeItem: noop };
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
  const USE_WASM = MODE === '1';
  if (USE_WASM) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
    await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  }
  const eng = new GameEngine(992211);
  if (process.env.LAW_REPRO === '0') eng.laws.reproduction = false;
  // —— 世界构造：与 diag-xpath-split 逐字一致 ——
  const rng0 = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) {
    const t = eng.terrain[i];
    if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
  }
  if (MINIMAL) {
    const i0 = land[(rng0() * land.length) | 0];
    const i1 = land[(rng0() * land.length) | 0];
    eng.spawnUnit(R.SHEEP, (i0 % W) + 0.5, ((i0 / W) | 0) + 0.5, { civ: -1 });
    eng.spawnUnit(R.SHEEP, (i1 % W) + 0.5, ((i1 / W) | 0) + 0.5, { civ: -1 });
  } else {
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
  }

  // —— 仪器装配 ——
  const jsDraws = [];
  const fxLog = []; // [drawIdx, kind, x, y]
  const origFx = eng.fx.bind(eng);
  eng.fx = function (kind, x, y, ttl, opts) {
    let caller = '';
    { const st = (new Error()).stack ?? ''; const lines = st.split('\n').filter((l) => l.includes('at ')); caller = (lines[1] ?? '').trim().slice(0, 120); }
    fxLog.push([jsDraws.length, kind, +x.toFixed(2), +y.toFixed(2), caller]);
    return origFx(kind, x, y, ttl, opts);
  };   // [state, siteFrame]
  const unitMarks = []; // [unitId, state] —— updateUnit 入口（js 循环/预通道/接力全记）
  let reapAt = -1;      // jsDraws.length @ unitsReap 入口（批窗口结束边界）
  const STACK_CAP = 65536; // 栈捕获上限（小世界足够；超出后 site 记 '(over)'）
  const SITE_ID = process.env.SITE_ID ? +process.env.SITE_ID : 0; // 定点栈捕获：仅该单位更新中的 draw 记调用点（其余跳过——免全量栈开销）
  let curSiteId = 0;
  const origRng = eng.rng;
  eng.rng = function () {
    const v = origRng.call(eng);
    let site = '';
    if (SITE_ID && curSiteId === SITE_ID) {
      const st = (new Error()).stack ?? '';
      const lines = st.split('\n').filter((l) => l.includes('at '));
      site = (lines[1] ?? '').trim().slice(0, 160);
    } else if (SITE_ID) site = '(skip)';
    else if (jsDraws.length < STACK_CAP) {
      const st = (new Error()).stack ?? '';
      const lines = st.split('\n').filter((l) => l.includes('at '));
      site = (lines[1] ?? '').trim().slice(0, 160);
    } else site = '(over)';
    jsDraws.push([eng.rngA >>> 0, site]);
    return v;
  };
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  const postUpd = []; // [id, x, y, tx, ty, race, dead] 逐单位更新后状态
  GameEngine.prototype.updateUnit = function (u) {
    unitMarks.push([u.id, this.rngA >>> 0, jsDraws.length]);
    curSiteId = u.id;
    const r = origUpd.call(this, u);
    curSiteId = 0;
    postUpd.push([u.id, +u.x.toFixed(6), +u.y.toFixed(6), +u.tx.toFixed(6), +u.ty.toFixed(6), u.race, u.dead ? 1 : 0, +u.hp.toFixed(4)]);
    return r;
  };
  const reapDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'unitsReap');
  const origReap = reapDesc.value;
  const deadList = []; // 每次收尸前的死亡名单 [tick, id, race, x, y, hp, food]
  GameEngine.prototype.unitsReap = function () {
    if (reapAt < 0) reapAt = jsDraws.length;
    for (const u of this.units) {
      if (u.dead) deadList.push([this.tickCount, u.id, u.race, +u.x.toFixed(3), +u.y.toFixed(3), +u.hp.toFixed(2), +(u.food ?? NaN)]);
    }
    return origReap.call(this);
  };

  // PHYS_OFF=1：双侧关闭物理推挤（js 物理方法 no-op + wasm 桥接返回 -1）——隔离运动学位差与物理位差
  if (process.env.PHYS_OFF === '1') {
    const physDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'physicsTick');
    GameEngine.prototype.physicsTick = function () {
      this._physKernelDone = false;
      // v1.5.1：收尸已移入 physicsTick（分离段后）——PHYS_OFF 兜底分离可跳，收尸不可跳
      this.unitsReap();
    };
    void physDesc;
    const WBBx = wasmMod.WBB;
    WBBx.physicsTick = () => -1;
  }
  let wasmDump = null;
  // v1.5：逐 tick 快照（跨路径对账——免疫流错位）
  const snapPerTick = [];
  const fbuf = new Float64Array(1);
  const ubuf = new Uint32Array(fbuf.buffer);
  const fb = (v) => { fbuf[0] = v; return (ubuf[1] * 4294967296 + ubuf[0]).toString(16).padStart(13, '0'); }; // f64 位级
  const RAW = process.env.RAW_SNAP === '1';
  const snap = () => {
    const m = [];
    for (const u of eng.units) m.push(RAW ? [u.id, fb(u.x), fb(u.y), u.race, u.dead ? 1 : 0] : [u.id, +u.x.toFixed(6), +u.y.toFixed(6), +u.tx.toFixed(6), +u.ty.toFixed(6), u.race, u.dead ? 1 : 0, +u.hp.toFixed(4), +u.age.toFixed(6), +u.maxAge.toFixed(3), (+(u.food ?? NaN)).toFixed(3)]);
    m.rngA = eng.rngA >>> 0;
    return m;
  };
  const TRACE_FROM = process.env.TRACE_FROM ? +process.env.TRACE_FROM : 0; // 尾部窗口：从此 tick 起开追踪（免标记流容量截断）
  const traceOn = () => { if (USE_WASM) wasmMod.WBB.traceCtrl(true); };
  if (USE_WASM && TRACE_FROM === 0) traceOn();
  for (let t = 0; t < N_TICKS; t++) {
    if (USE_WASM && TRACE_FROM > 0 && t === TRACE_FROM) traceOn();
    eng.tick();
    snapPerTick.push(snap());
  }
  if (USE_WASM) wasmMod.WBB.traceCtrl(false);
  wasmDump = USE_WASM ? wasmMod.WBB.traceDump() : null;
  void traceOn;
  // 指纹（与 v099-parity-check 同构）
  let sx = 0, sy = 0, sh = 0;
  for (const u of eng.units) { sx = (sx + u.x) | 0; sy = (sy + u.y) | 0; sh = (sh + (u.hp | 0)) | 0; }
  const postTick = eng.units.map((u) => [u.id, +u.x.toFixed(6), +u.y.toFixed(6), +u.tx.toFixed(6), +u.ty.toFixed(6), u.race, u.dead ? 1 : 0, +u.hp.toFixed(4)]);
  // 世界网格哈希（地形/火/建筑/道路/辐射——跨路径对账）
  const gridHash = (arr) => {
    let h = 5381;
    for (let i = 0; i < arr.length; i++) h = ((h * 33) ^ arr[i]) >>> 0;
    return h.toString(16);
  };
  const itemsDump = eng.items.map((it) => [it.id, it.kind, +it.x.toFixed(4), +it.y.toFixed(4)]);
  const grids = {
    terr: gridHash(eng.terrain),
    fire: gridHash(eng.fire),
    road: gridHash(eng.road),
    bldk: gridHash(eng.building),
    own: gridHash(eng.owner),
  };
  const out = {
    mode: USE_WASM ? 'wasm' : 'js',
    ticks: N_TICKS,
    minimal: MINIMAL,
    fp: `${eng.units.length}:${sx}:${sy}:${sh}:${eng.rngA >>> 0}`,
    postUpd,
    postTick,
    deadList,
    grids,
    fxLog,
    itemsDump,
    startRng: unitMarks.length > 0 ? unitMarks[0][1] : (eng.rngA >>> 0),
    reapAt,
    jsDraws,
    unitMarks,
    snapPerTick,
    wasmDraws: wasmDump ? Array.from(wasmDump.draws) : null,
    wasmMarks: wasmDump ? Array.from(wasmDump.marks) : null,
    wasmScans: wasmDump ? Array.from(wasmDump.scans) : null,
    wasmPosts: wasmDump ? Array.from(wasmDump.posts) : null,
  };
  process.stdout.write(JSON.stringify(out));
}

main().catch((e) => { console.error(e); process.exit(1); });
