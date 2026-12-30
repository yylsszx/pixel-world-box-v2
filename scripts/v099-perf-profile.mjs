// #v0.99 性能剖析台（无头）：定位 JS 侧热点，指导 Rust 内核主攻方向
// 用法：node scripts/v099-perf-profile.mjs [units] [ticks] [wasm=1|0]
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // v1.3：绝对路径 → 仓库相对（Phase 0）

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
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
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

const N_UNITS = parseInt(process.argv[2] ?? '1200', 10);
const N_TICKS = parseInt(process.argv[3] ?? '900', 10);
const USE_WASM = (process.argv[4] ?? '1') !== '0';

if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  console.log(`[boot] WBB ready=${wasmMod.WBB.ready} failed=${wasmMod.WBB.failed}`);
}

// —— 方法级计时：一次性存原函数，双阶段（预热/测量）清零 ——
const timers = new Map(); // name -> {acc, calls, orig}
function instrument(obj, name, label) {
  const key = label ?? name;
  const orig = obj[name];
  if (typeof orig !== 'function') return;
  const rec = { acc: 0, calls: 0, orig };
  timers.set(key, rec);
  obj[name] = function (...a) {
    const t = performance.now();
    const r = orig.apply(this, a);
    rec.acc += performance.now() - t; rec.calls++;
    return r;
  };
}
function resetTimers() { for (const r of timers.values()) { r.acc = 0; r.calls = 0; } }

const eng = new GameEngine(424299);

// 引擎方法群（tick 主干 + 周期系统）
for (const n of ['physicsTick', 'fireTick', 'rebuildBuckets', 'unitsTickCore', 'civsTick', 'effectsTick',
  'decalsTick', 'fpTick', 'sleepTick', 'beachedAquaticTick', 'unitsReap', 'angelAuraTick',
  'predatorHuntTick', 'civHuntTick', 'meatSweepTick', 'armyTick', 'garrisonTick', 'regrowTick',
  'panicTick', 'radTick', 'frontTick', 'economyTick', 'tradeTick', 'defenseTick', 'templeTick',
  'barracksTick', 'banditRaidTick', 'statsTick', 'checkTriggers', 'iceTick', 'snowmanTick',
  'historyTick', 'victoryTick', 'warTick', 'worldWarTick', 'terraformTick', 'warInfoTick',
  'directiveTick', 'techTick', 'wonderTick', 'siegeTick', 'civAirTick', 'mineCollapseTick',
  'fishingBoatTick', 'coralReefTick', 'societyTick', 'allianceTick', 'armoryTick', 'ecoTick',
  'evolutionTick', 'sampleHistory', 'achievementsTick', 'rebuildCivBuildCounts']) {
  instrument(GameEngine.prototype, n);
}
// 自然引擎 / 深时引擎
for (const n of ['atmTick', 'stormTick', 'hydroTick', 'seasonCheck', 'tectonicTick', 'geologyTick']) {
  instrument(Object.getPrototypeOf(eng.nature), n, 'nature.' + n);
}
for (const n of ['oceanTick', 'tempTick', 'glacierTick', 'hydroTick', 'coastTick', 'biomeTick']) {
  instrument(Object.getPrototypeOf(eng.worldsim), n, 'worldsim.' + n);
}

// —— 陆地格清单 ——
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
console.log(`[world] seed=424299 land=${land.length}/${eng.terrain.length}`);

// —— 重世界配方：8 王国 × 文明人 + 野生动物 ——
const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
for (let c = 0; c < 8; c++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  civIds.push(eng.createCiv(civRaces[c % civRaces.length], x, y));
}
const wildRaces = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.BOAR, R.CHICKEN, R.COW, R.SNAKE, R.HORSE, R.PIG, R.FISH];
let spawned = 0;
for (let k = 0; k < N_UNITS; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  let u;
  if (k % 10 < 6) {
    const civ = civIds[k % civIds.length];
    const def = eng.civs[civ];
    u = eng.spawnUnit(def.race, x, y, { civ });
  } else {
    u = eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
  }
  if (u) { u.age = 12 + rng() * 20; spawned++; }
}
console.log(`[spawn] ${spawned}/${N_UNITS} 单位（${eng.civs.filter(c => c && c.alive).length} 王国）`);

// —— 预热 200 tick（表/LUT/EMA 就位）——
for (let i = 0; i < 200; i++) eng.tick();
resetTimers();

// —— 主测量 ——
const tAll0 = performance.now();
for (let i = 0; i < N_TICKS; i++) eng.tick();
const tAll = performance.now() - tAll0;
const perTick = tAll / N_TICKS;

console.log(`\n===== 剖析：${N_UNITS} 单位(活 ${eng.units.length}) × ${N_TICKS} tick =====`);
console.log(`总 ${tAll.toFixed(0)}ms | 均 tick ${perTick.toFixed(3)}ms | 理论上限 ${(1000 / perTick / 15.15).toFixed(1)}×（真 20× 需 ≤3.30ms）`);
console.log(`WASM 批 active=${wasmMod.WBB.active()} | bailKinds=${JSON.stringify(eng.bailKinds)}`);
console.log(`\n-- 方法级（ms/tick，降序）--`);
const rows = [...timers.entries()].map(([n, r]) => ({ n, acc: r.acc, calls: r.calls })).filter(r => r.acc > 0.0001).sort((a, b) => b.acc - a.acc);
for (const r of rows) {
  console.log(`  ${(r.acc / N_TICKS).toFixed(4).padStart(9)} ms/tick  ×${(r.calls / N_TICKS).toFixed(2).padStart(5)}  ${r.n}`);
}
const P = eng.prof;
console.log(`\n-- 引擎分段 EMA --`);
console.log(`  snap=${P.snap.toFixed(3)} fire=${P.fire.toFixed(3)} buckets=${P.buckets.toFixed(3)} units=${P.units.toFixed(3)} effects=${P.effects.toFixed(3)} low=${P.low.toFixed(3)} | tickMs=${eng.tickMs.toFixed(3)}`);
const UP = eng.uprof;
console.log(`\n-- unitsTick 内部 EMA --`);
console.log(`  pack2=${UP.pack2.toFixed(3)} batch=${UP.batch.toFixed(3)} replay=${UP.replay.toFixed(3)} wb=${UP.wb.toFixed(3)} js=${UP.js.toFixed(3)}`);

// —— 附加诊断：船单位与 bail 来源 ——
const boats = eng.units.filter(u => !u.dead && u.boat);
console.log(`\n[diag] 存活单位 ${eng.units.length}，其中 boat=${boats.length}`);
const boatRaces = new Map();
for (const u of boats) boatRaces.set(u.race, (boatRaces.get(u.race) ?? 0) + 1);
console.log('[diag] boat 种族分布:', [...boatRaces.entries()].map(([r, n]) => `${r}:${n}`).join(' '));
const raceCount = new Map();
for (const u of eng.units) if (!u.dead) raceCount.set(u.race, (raceCount.get(u.race) ?? 0) + 1);
console.log('[diag] 存活种族分布:', [...raceCount.entries()].sort((a,b)=>b[1]-a[1]).slice(0,15).map(([r, n]) => `${r}:${n}`).join(' '));

// —— pack2 内部分段 ——
const PS = wasmMod.WBB.stats;
console.log(`\n-- pack2 内部 EMA --`);
console.log(`  p2grid=${PS.p2grid.toFixed(3)} p2tab=${PS.p2tab.toFixed(3)} p2hot=${PS.p2hot.toFixed(3)} p2meta=${(PS.p2rows - PS.p2hot).toFixed(3)} p2civ=${PS.p2civ.toFixed(3)} p2bld=${PS.p2bld.toFixed(3)} metaHits=${PS.metaHits} metaSkips=${PS.metaSkips} pack2Ms=${PS.pack2Ms.toFixed(3)}`);
