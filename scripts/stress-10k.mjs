// #v1.16.2 万单位压力测试台（无头）：验收「10000 单位同时存在而不卡顿」
// 用法：node scripts/stress-10k.mjs [units=10000] [ticks=600] [wasm=1|0]
// 输出：tick 耗时分布（p50/p95/p99/max）、方法级热点、批内核接管比例、三档 LOD 的渲染调用计数（代理指标）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
/** 计数版屏幕 ctx：统计每帧各绘制原语调用数（渲染成本的代理指标——无头环境无真光栅） */
const makeCountingCtx = () => {
  const counts = { fillRect: 0, drawImage: 0, save: 0, restore: 0, setTransform: 0, beginPath: 0, fill: 0, arc: 0 };
  const base = makeRecordingCtx();
  return new Proxy(base, {
    get: (t, k) => {
      if (k === 'counts') return counts;
      if (k in counts) return (...a) => { counts[k]++; };
      return t[k];
    },
    set: () => true,
  });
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
const { R, T, RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const RACES_IS_CIV = []; for (const k of Object.keys(RACES)) RACES_IS_CIV[+k] = !!RACES[+k]?.isCiv;
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const { render } = await jiti.import(path.join(ROOT, 'src/lib/game/render.ts'));

const N_UNITS = parseInt(process.argv[2] ?? '10000', 10);
const N_TICKS = parseInt(process.argv[3] ?? '600', 10);
const USE_WASM = (process.argv[4] ?? '1') !== '0';
if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  console.log(`[boot] WBB ready=${wasmMod.WBB.ready} failed=${wasmMod.WBB.failed} version=${wasmMod.WBB.active() ? 'ok' : 'n/a'}`);
}

const timers = new Map();
function instrument(obj, name, label) {
  const key = label ?? name;
  const orig = obj[name];
  if (typeof orig !== 'function') return;
  const rec = { acc: 0, calls: 0, max: 0 };
  timers.set(key, rec);
  obj[name] = function (...a) {
    const t = performance.now();
    const r = orig.apply(this, a);
    const d = performance.now() - t;
    rec.acc += d; rec.calls++; if (d > rec.max) rec.max = d;
    return r;
  };
}
// WBB 内核段细剖析（pack2/batch/replay/postBatchSync/physicsTick/kbTick）
const wbbTimers = new Map();
for (const n of ['pack2', 'batch', 'replayActions', 'postBatchSync', 'physicsTick', 'kbTick', 'packTables']) {
  const orig = wasmMod.WBB[n];
  if (typeof orig !== 'function') continue;
  const rec = { acc: 0, calls: 0, max: 0 };
  wbbTimers.set(n, rec);
  wasmMod.WBB[n] = function (...a) { const t = performance.now(); const r = orig.apply(this, a); const d = performance.now() - t; rec.acc += d; rec.calls++; if (d > rec.max) rec.max = d; return r; };
}
const eng = new GameEngine(424299);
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
for (const n of ['atmTick', 'stormTick', 'hydroTick', 'seasonCheck', 'tectonicTick', 'geologyTick']) instrument(Object.getPrototypeOf(eng.nature), n, 'nature.' + n);
for (const n of ['oceanTick', 'tempTick', 'glacierTick', 'hydroTick', 'coastTick', 'biomeTick']) instrument(Object.getPrototypeOf(eng.worldsim), n, 'worldsim.' + n);

const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
console.log(`[world] ${W}×${H} seed=424299 land=${land.length}/${eng.terrain.length}`);

const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
const N_CIVS = 12;
for (let c = 0; c < N_CIVS; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv(civRaces[c % civRaces.length], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
// 文明单位：60% 平民 / 25% 战士 / 15% 弓手（战时人口结构的典型剖面）
let spawned = 0, civN = 0, wildN = 0;
const wildRaces = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.BOAR, R.CHICKEN, R.COW, R.HORSE, R.PIG];
for (let k = 0; k < N_UNITS; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  let u;
  if (k % 10 < 7) {
    const civ = civIds[k % civIds.length];
    u = eng.spawnUnit(eng.civs[civ].race, x, y, { civ, job: k % 10 === 0 ? 2 : k % 10 === 1 ? 3 : 0 });
    if (u) civN++;
  } else {
    u = eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
    if (u) wildN++;
  }
  if (u) { u.age = 12 + rng() * 20; spawned++; }
}
console.log(`[spawn] ${spawned} 单位（文明 ${civN} / 野生 ${wildN}；${eng.civs.filter((c) => c && c.alive).length} 王国）`);

// 稳态供给了：压力测试考察的是「万单位同存的模拟/渲染成本」，不是饥荒动力学——
// 每 tick 前把国库粮草与野生饱食回满（在计时区间之外），否则新建 12 国无田无仓会立即饿殍遍野，
// 收尸/纪事/命名开销会把剖析带偏（真实世界人口随粮仓渐进增长，不会出现这种死亡潮）。
const sustain = () => {
  for (const c of eng.civs) if (c && c.alive) c.food = 9999;
  for (const u of eng.units) if (!u.dead && !RACES_IS_CIV[u.race]) u.food = 120;
};
for (let i = 0; i < 200; i++) { sustain(); eng.tick(); }
for (const r of timers.values()) { r.acc = 0; r.calls = 0; r.max = 0; }
for (const r of wbbTimers.values()) { r.acc = 0; r.calls = 0; r.max = 0; }
const tickMs = [];
const spikes = [];
const tAll0 = performance.now();
for (let i = 0; i < N_TICKS; i++) {
  sustain();
  const n0 = eng.units.length;
  const t0 = performance.now();
  eng.tick();
  const dt = performance.now() - t0;
  tickMs.push(dt);
  if (dt > 25) spikes.push(`${eng.tickCount}(${dt.toFixed(0)}ms${n0 - eng.units.length > 5 ? ',死' + (n0 - eng.units.length) : ''})`);
}
const tAll = performance.now() - tAll0;
tickMs.sort((a, b) => a - b);
const pct = (p) => tickMs[Math.min(tickMs.length - 1, Math.floor(tickMs.length * p))];
const alive = eng.units.length;
console.log(`\n===== 压测：${spawned} 单位(活 ${alive}) × ${N_TICKS} tick =====`);
console.log(`总 ${tAll.toFixed(0)}ms | 均 ${(tAll / N_TICKS).toFixed(3)}ms | p50 ${pct(0.5).toFixed(3)} | p95 ${pct(0.95).toFixed(3)} | p99 ${pct(0.99).toFixed(3)} | max ${tickMs[tickMs.length - 1].toFixed(3)}`);
console.log(`预算参照：TICK_MS=66 → 15 tps；每 tick ≤ 6.6ms 时模拟占 CPU <100%·单核，≤3.3ms 为 2× 余量`);
console.log(`WASM 批 active=${wasmMod.WBB.active()} | bailKinds=${JSON.stringify(eng.bailKinds)}`);
if (spikes.length) console.log(`尖峰 tick(>25ms)：${spikes.slice(0, 14).join(' ')}${spikes.length > 14 ? ' …' : ''}`);
console.log(`\n-- 方法级（ms/tick 均值 / 单次最大 ms，降序）--`);
const rows = [...timers.entries()].map(([n, r]) => ({ n, acc: r.acc, calls: r.calls, max: r.max })).filter((r) => r.acc > 0.0001).sort((a, b) => b.acc - a.acc);
for (const r of rows.slice(0, 28)) {
  console.log(`  ${(r.acc / N_TICKS).toFixed(4).padStart(9)} ms/tick  max ${(r.max).toFixed(2).padStart(7)}  ×${(r.calls / N_TICKS).toFixed(2).padStart(5)}  ${r.n}`);
}
const P = eng.prof;
console.log(`\n-- 引擎分段 EMA --`);
console.log(`  snap=${P.snap.toFixed(3)} fire=${P.fire.toFixed(3)} buckets=${P.buckets.toFixed(3)} units=${P.units.toFixed(3)} effects=${P.effects.toFixed(3)} low=${P.low.toFixed(3)} | tickMs=${eng.tickMs.toFixed(3)}`);
console.log(`-- WBB 内核段（400 tick 均值）--`);
for (const [n, r] of [...wbbTimers.entries()].sort((a, b) => b[1].acc - a[1].acc)) console.log(`  ${(r.acc / N_TICKS).toFixed(4).padStart(9)} ms/tick  max ${r.max.toFixed(2).padStart(7)}  ×${(r.calls / N_TICKS).toFixed(2).padStart(5)}  ${n}`);
const UP = eng.uprof;
console.log(`-- unitsTick 内部 EMA --`);
console.log(`  pack2=${UP.pack2.toFixed(3)} batch=${UP.batch.toFixed(3)} replay=${UP.replay.toFixed(3)} wb=${UP.wb.toFixed(3)} js=${UP.js.toFixed(3)}`);

// —— 渲染调用计数（三档 LOD；无头代理指标）——
console.log(`\n-- 渲染原语调用计数 / 帧（视口 1024×640）--`);
for (const [zoom, name] of [[1.0, 'DOT(全图)'], [3.0, 'MINI'], [6.0, 'FULL']]) {
  const ctx = makeCountingCtx();
  eng.cam.zoom = zoom;
  eng.cam.x = W / 2; eng.cam.y = H / 2;
  const t0 = performance.now();
  render(eng, ctx, 1024, 640);
  const ms = performance.now() - t0;
  const c = ctx.counts;
  console.log(`  zoom=${zoom} ${name.padEnd(10)} js逻辑 ${ms.toFixed(2)}ms | fillRect=${c.fillRect} drawImage=${c.drawImage} save=${c.save} restore=${c.restore} setTransform=${c.setTransform} beginPath=${c.beginPath}`);
}
const raceCount = new Map();
for (const u of eng.units) if (!u.dead) raceCount.set(u.race, (raceCount.get(u.race) ?? 0) + 1);
console.log(`\n[diag] 存活种族分布（前 12）: ${[...raceCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([r, n]) => `${r}:${n}`).join(' ')}`);
