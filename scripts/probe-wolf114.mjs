// 探针：复算单位 114（狼）tick0 的 9 桶敌扫描——对照 js/wasm 实际追击目标
// 复算规则：候选集 = 出生位 3×3 桶（tick 起点分桶）；位置 = 已更新单位用 post-update 位、未更新用出生位
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve('/home/z/my-project/repos/pixel-world-box-v2');
const noop = () => {};
const makeCtx = () => {
  const ctx = { canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop, setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => '0', setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;
globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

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

// —— parity/id 关系探针 ——
{
  const p0 = eng.units.filter(x => x.parity === 0).slice(0, 8).map(x => x.id);
  const p1 = eng.units.filter(x => x.parity === 1).slice(0, 8).map(x => x.id);
  console.log('parity=0 前8 id:', p0.join(','), '| parity=1 前8 id:', p1.join(','), '| unitSeq:', eng.unitSeq, '| units:', eng.units.length);
}

// —— tick 前快照：全部单位出生位 ——
const spawn = new Map(eng.units.map((u) => [u.id, { x: u.x, y: u.y, race: u.race, civ: u.civ, parity: u.parity, dead: !!u.dead }]));
console.log('单位总数（tick0 起点）:', eng.units.length, ' 狼114 在场:', spawn.has(114));

const wolf = eng.units.find((u) => u.id === (process.env.TARGET ? +process.env.TARGET : 114));
if (process.env.TERR) { for (let y = +process.env.TERR.split(",")[1]; y <= +process.env.TERR.split(",")[3]; y++) { let row = ""; for (let x = +process.env.TERR.split(",")[0]; x <= +process.env.TERR.split(",")[2]; x++) row += eng.terrain[y * W + x] + " "; console.log("y=" + y, row); } }
const BW = eng.bw, BH = eng.bh;
const cx = Math.min(BW - 1, Math.max(0, (wolf.x / 4) | 0));
const cy = Math.min(BH - 1, Math.max(0, (wolf.y / 4) | 0));
console.log('狼114 出生位:', wolf.x, wolf.y, '桶:', cx, cy, 'parity:', wolf.parity);

// 候选：出生位落在 3×3 桶内的所有单位（tick 起点分桶 = rebuildBuckets / pack2 同口径）
const cand = [];
for (const [id, s] of spawn) {
  const bcx = Math.min(BW - 1, Math.max(0, (s.x / 4) | 0));
  const bcy = Math.min(BH - 1, Math.max(0, (s.y / 4) | 0));
  if (Math.abs(bcx - cx) <= 1 && Math.abs(bcy - cy) <= 1) cand.push([id, s]);
}
console.log('候选数:', cand.length);
// 狼的敌意判定（与 isEnemyFast 同判据）：捕食者×草食 = 敌
const isHerb = (r) => [6, 10, 11, 12, 33, 34, 35, 37].includes(r);
// 距离用「扫描时位置」：slot < 狼的 slot（已更新）→ 未知（用出生位近似）；否则出生位
// 狼 slot = 113；parity=0 的单位且 slot<113 已更新
const rank = [];
for (const [id, s] of cand) {
  if (id === 114 || s.dead) continue;
  const enemy = (s.race !== 7 && isHerb(s.race)) || (s.civ >= 0);
  if (!enemy) continue;
  const dx = s.x - wolf.x, dy = s.y - wolf.y;
  const d2 = dx * dx + dy * dy;
  if (d2 < 49) rank.push([id, s.race, s.x, s.y, d2, s.parity]);
}
rank.sort((a, b) => a[4] - b[4]);
console.log('视野内敌（按出生位距离）:');
for (const r of rank.slice(0, 8)) console.log('  id', r[0], 'race', r[1], 'pos', r[2].toFixed(3), r[3].toFixed(3), 'd²', r[4].toFixed(3), 'parity', r[5]);
// ===== findWaterNear 对拍（鱼 474 案例） =====
if (process.env.FWN) {
  const [fx, fy, fr] = process.env.FWN.split(',').map(Number);
  const r1 = eng.findWaterNear(fx, fy, fr);
  console.log('engine.findWaterNear(' + fx + ',' + fy + ',' + fr + ') =', r1 ? `(${r1.x}, ${r1.y})` : 'null');
  // 打印周边地形（±3）
  const cx0 = Math.floor(fx), cy0 = Math.floor(fy);
  for (let y = cy0 - 3; y <= cy0 + 3; y++) {
    let row = '';
    for (let x = cx0 - 3; x <= cx0 + 3; x++) {
      const t = eng.terrain[y * W + x];
      row += (t === 0 || t === 1) ? '≈' : (t === 2 ? '.' : '#');
    }
    console.log('  y=' + y, row);
  }
}

