#!/usr/bin/env node
// #104 仪器：SoA 全列对账（parity 调试的逐列显微镜）
// 用法：NT=<ticks> node scripts/diag-soa-colcheck.mjs <wasm:1|0>
// 输出：全部单位字段（70 列含 gear/gene/gIds）+ wild 排序比较 + 地形/火/路/建筑/辐射哈希 + USEP/URAD 列 vs JS 谓词对账
// 方法论：双进程各跑 → python 对比 rows/wild/terr —— 免疫「官方门哈希未覆盖列」的盲区（#104 四根因定位主力）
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

const N_TICKS = Number(process.env.NT ?? 1);
const tickHashes = [];
for (let t = 0; t < N_TICKS; t++) eng.tick();

const FIELDS = ['id','x','y','tx','ty','hp','cd','age','food','breath','hurt','detour','chill','atk','fleeT','panic','stk','sxk','syk','sleep','stasis','haste','grab','boat','boatTTL','job','trait','fam','fgn','army','kills','dead','infected','flip','parity','name','beachT','lx','ly','maxHp','dmg','speed','maxAge','civ','race','wep','arm','hlm','shd','bts','rng','amu','gene','gIds','gVal','caravan','kbCd','mount','goHome','goHomeAt','_ufl','fleeT','king','rebirths','gen'];
const rows = [];
for (const u of eng.units) {
  const r = [];
  for (const f of FIELDS) r.push(u[f]);
  rows.push(r);
}
function ghash(arr) { let h = 5381; for (let i = 0; i < arr.length; i++) h = ((h * 33) ^ arr[i]) >>> 0; return h.toString(16); }
// v1.7.0 诊断：USEP/URAD 列 vs JS 谓词对账
const US = await jiti.import('@/lib/wasm/unit-store');
const sepProbe = [];
for (let i = 0; i < eng.units.length; i++) {
  const u = eng.units[i];
  const def = (await jiti.import('@/lib/game/types.ts')).RACES[u.race];
  const pred = (def && !def.flying && !def.aquatic && !u.dead && !u.boat && (u.caravan ?? 0) <= 0 && (u.grab ?? 0) <= 0 && (u.thrT ?? 0) <= 0 && !u.sleep && u.army == null) ? 1 : 0;
  const colSep = US.USEP[i];
  const colRad = US.URAD[i];
  const giant = u.trait === 'giant';
  const predRad = giant ? 0.62 : (u.maxHp !== undefined && u.maxHp >= 300 ? 0.62 : -1);
  if (colSep !== pred || (predRad !== -1 && colRad !== predRad)) {
    sepProbe.push({ i, id: u.id, race: u.race, colSep, pred, colRad, predRad, dead: u.dead, boat: u.boat ?? null, caravan: u.caravan ?? null, grab: u.grab ?? null, thrT: u.thrT ?? null, sleep: u.sleep ?? null, army: u.army ?? null, sleepCol: US.USLEEP[i], deadCol: US.UDEAD[i] });
  }
}
console.log(JSON.stringify({ rngA: eng.rngA, n: eng.units.length, f: FIELDS, rows, wild: [...eng.wildCount.entries()], terr: ghash(eng.terrain), fire: ghash(eng.fire), road: ghash(eng.road), bldk: ghash(eng.building), rad: ghash(eng.radiate), sepProbe }));
