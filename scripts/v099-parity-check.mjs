// #v0.99 跨路径位等测试：WASM 内核路径（A1 船预通道 + A2 大气内核 + A3 物理内核）vs 纯 JS 兜底路径
// 用法：node scripts/v099-parity-check.mjs <wasm:1|0>  → 输出状态快照 JSON（双进程跑，外层 diff）
// 位等口径：单位全字段（id 序）/ 地形/建筑哈希 / 大气四场 f32 位级 / rngA / 计数器
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // v1.3：绝对路径 → 仓库相对（Phase 0）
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
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}
const wasmOn = wasmMod.WBB.active();
console.error(`[parity] wasm=${USE_WASM} WBB.active=${wasmOn}（预期一致：${USE_WASM === wasmOn ? 'OK' : 'MISMATCH!'}）`);

const eng = new GameEngine(992211);

// —— 固定布阵：4 王国 + 220 单位（文明+野生混合 + 若干密集群验证软分离） ——
const rng = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
const civIds = [];
for (let c = 0; c < 4; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
for (let k = 0; k < 220; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
  else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 });
}
// 密集群（软分离压力位）：30 只羊堆 5×5
{
  const i = land[(rng() * land.length) | 0];
  const bx = (i % W) + 2, by = ((i / W) | 0) + 2;
  for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 });
}

const N_TICKS = parseInt(process.env.PARITY_TICKS ?? '800', 10);
const tickHashes = [];
// v1.8.0 死亡门完备性断言：每 tick 后核对不变量「实际待收尸死行数 == 双侧计数之和」
// （死行可在收尸后同 tick 内合法产生——低频系统在 unitsTick 之后杀单位，下拍收尸；
//   计数与实测不符 = 死亡写点漏过收口面 → 门控漏收尸）
const USTORE_MOD = await jiti.import(path.join(ROOT, 'src/lib/wasm/unit-store.ts'));
const RDCHK = USTORE_MOD.UDEAD;
let gateAssertFails = 0;
for (let t = 0; t < N_TICKS; t++) {
  eng.tick();
  // 逐 tick 轻量指纹：单位数 + 位置和 + hp 和 + rngA（找首分歧 tick 用）
  let sx = 0, sy = 0, sh = 0;
  for (const u of eng.units) { sx = (sx + u.x) | 0; sy = (sy + u.y) | 0; sh = (sh + (u.hp | 0)) | 0; }
  tickHashes.push(`${eng.units.length}:${sx}:${sy}:${sh}:${eng.rngA}`);
  // 死亡门不变量（列直读实测 vs 双侧计数）
  let actual = 0;
  for (let i = 0; i < eng.units.length; i++) if (RDCHK[i] !== 0) actual++;
  const pend = USTORE_MOD.getDeadPending() + wasmMod.WBB.kernelDeadPending();
  if (actual !== pend) {
    gateAssertFails++;
    console.error(`[death-gate] FAIL t=${t}：实际死行 ${actual} ≠ 计数 ${pend}（死亡写点漏过收口面）`);
  }
}

// —— 快照 ——
const hash = (arr) => {
  const v = arr instanceof Uint8Array ? arr : new Uint8Array(new TextEncoder().encode(String(arr)));
  return crypto.createHash('sha1').update(v).digest('hex').slice(0, 16);
};
const unitsSnap = [...eng.units].sort((a, b) => a.id - b.id).map((u) => [
  u.id, u.race, Math.round(u.x * 1e9), Math.round(u.y * 1e9), Math.round((u.hp ?? 0) * 1e6),
  Math.round((u.age ?? 0) * 1e9), u.dead ? 1 : 0, u.civ, u.job ?? -1, Math.round((u.food ?? 0) * 1e6),
  u.trait ?? 0, u.fam ?? -1, u.parity,
]);
const nat = eng.nature;
const snap = {
  deathGateFails: gateAssertFails, // v1.8.0 死亡门完备性（0 = 通过；>0 即计数漂移）
  tickCount: eng.tickCount,
  rngA: eng.rngA,
  units: unitsSnap,
  terrainHash: hash(eng.terrain),
  moistHash: hash(nat.moist), ashHash: hash(nat.ashF), rainHash: hash(nat.rainCell), floodHash: hash(nat.floodAcc),
  ashGlobal: Math.round(nat.ash * 1e12),
  pSystems: nat.pSystems.map((p) => [Math.round(p.x * 1e6), Math.round(p.y * 1e6), p.kind, Math.round(p.str * 1e9), p.ttl]),
  civs: eng.civs.filter(Boolean).map((c) => [c.id, c.pop, c.houses, Math.round(c.gold * 1e6), c.alive ? 1 : 0, c.tiles.length]),
  firesOut: eng.firesOut, repairsDone: eng.repairsDone,
  buildings: eng.buildings.length,
  bHpHash: hash([...eng.bHp.values()].map((v) => v * 1e3).join(',')),
  wild: [...eng.wildCount.entries()].sort((a, b) => a[0] - b[0]).map(([r, n]) => [r, n]),
  tickHashes,
};
console.log(JSON.stringify(snap));
