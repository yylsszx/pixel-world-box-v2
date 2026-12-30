// # v1.9.0 水生搁浅通道定向 parity 探针：鲨/鱼/龟/蟹水生世界 × WASM/JS 双路径
// 用法：node scripts/diag-beach-parity.mjs <wasm:1|0>  → 输出状态快照 JSON（双进程跑，外层 diff）
// 覆盖官方门未及的分支：鲨群猎游（preyList 构建 + 稳定序排序 + 抽签 1 掷）、粘性目标
//（UIDMAP 查找 + ≤40 格 + 水中 + 非文明）、游走采样（far 门 + 8 候选双掷）、窒息终局（mark_dead）。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USE_WASM = process.argv[2] === '1';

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
const { unitSnapshot } = await jiti.import(path.join(ROOT, 'src/lib/game/unit-shell.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}
console.error(`[beach-parity] wasm=${USE_WASM} WBB.active=${wasmMod.WBB.active()}`);

const eng = new GameEngine(777333);
// 水生定向世界：找大水体，鱼群 + 鲨群 + 龟蟹（猎物层 + 捕食者 + 滩栖物种）
const waterCells = [];
for (let i = 0; i < eng.terrain.length; i++) if (eng.terrain[i] === T.DEEP || eng.terrain[i] === T.WATER) waterCells.push(i);
const rng = (() => { let s = 8888; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
let spawned = 0;
for (let k = 0; k < 260 && waterCells.length > 0; k++) {
  const i = waterCells[(rng() * waterCells.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  const roll = rng();
  // 鱼群 55% / 鲨 15% / 龟 10% / 蟹 10%（滩）/ 鳄 5% / 人（落水猎物候选）5%
  const race = roll < 0.55 ? R.FISH : roll < 0.70 ? R.SHARK : roll < 0.80 ? (R.TURTLE ?? 44) : roll < 0.90 ? (R.CRAB ?? 43) : roll < 0.95 ? (R.CROCODILE ?? 47) : R.HUMAN;
  if (eng.spawnUnit(race, x, y, { civ: -1 })) spawned++;
}
console.error(`[beach-parity] 水生世界 spawn=${spawned}（鱼/鲨/龟/蟹/鳄/人）`);

const N_TICKS = Number(process.env.PWB_TICKS ?? 600);
// v1.9.0 残留分歧解剖：u1310 位移差的相位归属（units 相 vs physics 相）
const HOOK_ID = Number(process.env.PWB_HOOK_ID ?? 0);
if (HOOK_ID > 0) {
  const nearDump = (tag) => {
    const u0 = eng.units.find((q) => q.id === HOOK_ID);
    if (!u0) { console.error(`[hook ${tag}] u${HOOK_ID} GONE`); return; }
    const near = eng.units.filter((q) => q !== u0 && !q.dead && Math.abs(q.x - u0.x) < 3 && Math.abs(q.y - u0.y) < 3)
      .map((q) => `${q.id}/${q.race}/sep=${q.race >= 0 ? '?' : '?'}@${q.x.toFixed(4)},${q.y.toFixed(4)}`);
    console.error(`[hook ${tag}] u${HOOK_ID}@${u0.x.toFixed(9)},${u0.y.toFixed(9)} near=[${near.join(' | ')}]`);
  };
  const origUnitsTick = eng.unitsTick.bind(eng);
  eng.unitsTick = () => { origUnitsTick(); nearDump('post-units'); };
  const origPhys = eng.physicsTick.bind(eng);
  eng.physicsTick = () => { nearDump('pre-phys'); origPhys(); nearDump('post-phys'); };
}
const DUMP_TICK = Number(process.env.PWB_DUMP_TICK ?? -1);
const tickHashes = [];
for (let t = 0; t < N_TICKS; t++) {
  eng.tick();
  {
    let sx = 0, sy = 0;
    for (const u of eng.units) { sx = (sx + Math.round(u.x * 1024)) | 0; sy = (sy + Math.round(u.y * 1024)) | 0; }
    tickHashes.push(`${eng.units.length}:${sx}:${sy}:${eng.rngA}`);
  }
  const WATCH = (process.env.PWB_WATCH ?? '').split(',').filter(Boolean).map(Number);
  if (WATCH.length > 0) {
    const byId = new Map(eng.units.map((u) => [u.id, u]));
    for (const wid of WATCH) {
      const u = byId.get(wid);
      if (!u) { console.error(`t${t} u${wid} GONE`); continue; }
      console.error(`t${t} u${wid} ` + JSON.stringify(unitSnapshot(u)));
      if (wid === WATCH[0]) console.error(`t${t} bail=${JSON.stringify(eng.bailKinds)} packs=${wasmMod.WBB.stats.packs} batches=?`);
    }
  }
  if (t === DUMP_TICK) {
    // 逐单位全量转储（id 序）——双进程 diff 定位首裂单位
    const dump = [...eng.units].sort((a, b) => a.id - b.id).map((u) => `${u.id},${u.race},${u.x.toFixed(9)},${u.y.toFixed(9)},${u.hp},${u.dead ? 1 : 0},${u.civ},${(u.food ?? 0).toFixed(6)},${u.job ?? -1},${(u.tx ?? 0).toFixed(6)},${(u.ty ?? 0).toFixed(6)},${(u.hurt ?? 0).toFixed(6)},${(u.cd ?? 0).toFixed(6)},${(u.panic ?? 0).toFixed(6)}`);
    console.error('DUMP\n' + dump.join('\n'));
  if (t === DUMP_TICK) console.error('TICKS\n' + tickHashes.join('\n'));
  }
}

const hash = (arr) => {
  const v = arr instanceof Uint8Array ? arr : new Uint8Array(new TextEncoder().encode(String(arr)));
  return crypto.createHash('sha1').update(v).digest('hex').slice(0, 16);
};
const unitsSnap = [...eng.units].sort((a, b) => a.id - b.id).map((u) => [
  u.id, u.race, Math.round(u.x * 1e9), Math.round(u.y * 1e9), Math.round((u.hp ?? 0) * 1e6),
  u.dead ? 1 : 0, u.civ, Math.round((u.food ?? 0) * 1e6), Math.round((u.beachT ?? 0) * 1e6),
  u.beachTargetId ?? -1, Math.round((u.beachTx ?? -9) * 1e6), Math.round((u.beachTy ?? -9) * 1e6),
]);
const snap = {
  tickCount: eng.tickCount,
  rngA: eng.rngA,
  units: unitsSnap,
  terrainHash: hash(eng.terrain),
  counts: { units: eng.units.length, fish: unitsSnap.filter((u) => u[1] === R.FISH).length, shark: unitsSnap.filter((u) => u[1] === R.SHARK).length },
};
console.log(JSON.stringify(snap));
process.exit(0);
