// #v1.4 联合作战实弹验证：航母防空伞（st4 支援阵位 + 联队 CAP）+ 驰援会战 + 战舰炮火支援回归
// 场景：近岸会战（A×B）+ A 国第二军团行军中 + A 国航母/战舰近岸 + B 国轰炸机临空
// 断言：carrierSt4 / umbrellaStation（≤14 格驻阵）/ capOrbit（联队锋线上空盘旋）/ capIntercept（敌机遭拦截）
//      reinforceSeen（第二军团改道驰援）/ reinforceJoin（抵达加入会战）/ warshipSt4（v1.3.2 回归）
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
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const WBB = wasmMod.WBB;
{
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}

const eng = new GameEngine(424242);
const W = 256, H = (eng.terrain.length / 256) | 0; // 世界尺寸（eng.bw/bh 是桶网格 64×40，非世界维度！）
const isWater = (t) => t === T.WATER || t === T.DEEP || t === T.ICE;

// —— 确定性地形：中央刻一块草地战场 + 西侧近岸水域（免受种子地形扰动：山体口袋/断路）——
const BX = 120, BY = 80; // 基准：战场走廊中心
for (let y = BY - 10; y <= BY + 10; y++) {
  for (let x = BX - 20; x <= BX + 40; x++) eng.terrain[y * W + x] = T.GRASS; // 走廊（含 A/B 军与驰援军全程路面）
}
for (let y = BY - 10; y <= BY - 5; y++) {
  for (let x = BX + 8; x <= BX + 14; x++) eng.terrain[y * W + x] = T.WATER; // 近岸水域（会战 14 格内）
}
const spot = { x: BX + 20, y: BY, water: { x: BX + 11, y: BY - 7 } }; // A 都（战场东段）；水湾在会战 11 格内
console.error(`[jointwar] 阵位: 陆(${spot.x},${spot.y}) 水(${spot.water.x},${spot.water.y})`);

const civA = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5);
const civB = eng.createCiv(R.ORC, spot.x + 9.5, spot.y + 0.5);
// 兵员：A 主战军 14 战士 + A 驰援军 10 战士（13 格外）+ B 主战军 26 战士 + B 平民 15（保国祚）
const mk = (civ, x, y, n) => { const arr = []; for (let k = 0; k < n; k++) { const u = eng.spawnUnit(civ === civA ? R.HUMAN : R.ORC, x + (k % 5) * 0.8, y + ((k / 5) | 0) * 0.8, { civ }); if (u) { eng.setJob(u, 2); arr.push(u); } } return arr; };
mk(civA, spot.x, spot.y, 14);
mk(civB, spot.x + 9, spot.y, 26); // B 兵力加厚（会战要活到驰援抵达）
for (let k = 0; k < 15; k++) eng.spawnUnit(R.ORC, spot.x + 9 + (k % 5) * 0.8, spot.y + 3 + ((k / 5) | 0) * 0.8, { civ: civB }); // B 平民（保国祚不死——灭国会终止战争）
eng.declareWar(civA, civB, 'annex', { force: true, quiet: true });
// 军团编成（两国均在战中：满足 tryFormArmy 前置）
eng.tickCount = 500; // 跳过各类开局节流窗口
let a1 = null, b1 = null, a2 = null;
for (let k = 0; k < 6 && (!a1 || !b1); k++) {
  if (!a1) a1 = eng.tryFormArmy(eng.civs[civA], civB);
  if (!b1) b1 = eng.tryFormArmy(eng.civs[civB], civA);
  if (!a1 || !b1) eng.tick();
}
for (let k = 0; k < 40 && !a2; k++) {
  if (k === 0) mk(civA, spot.x - 13, spot.y + 2, 10); // a1/b1 编成后再投放驰援兵员（13 格：出合击 11 格圈、入驰援 30 格圈）
  eng.civs[civA].armyCd = 0; // 清编军冷却（场景直驱）
  a2 = eng.tryFormArmy(eng.civs[civA], civB);
  if (!a2) eng.tick();
}
if (!a1 || !b1 || !a2) {
  const civ = eng.civs[civA];
  const freeSoldiers = eng.units.filter((u) => !u.dead && u.civ === civA && u.army == null && (u.job ?? 0) === 2).length;
  console.error(`[jointwar] 军团编成失败 a1=${!!a1} b1=${!!b1} a2=${!!a2}：A 军团数=${eng.armies.filter((x) => x.civ === civA).length} 自由战士=${freeSoldiers} armyCd=${civ.armyCd} pop=${civ.pop}`);
  process.exit(2);
}
console.error(`[jointwar] 军团: ${a1.name}(${a1.members.length}) × ${b1.name}(${b1.members.length})；驰援军 ${a2.name}(${a2.members.length}) @(${a2.x.toFixed(1)},${a2.y.toFixed(1)})`);

// ============ 相位二：驰援会战直驱验证（直调 armyMarch，绕开全引擎 tick 的战争解体混沌） ============
const seen2 = { reinforceSeen: false, reinforceJoin: false };
// a1×b1 钉成会战态；a2 行军态且原任务背向战场（向西）——驰援逻辑应改道压向 b1 并在近距接战
a1.state = 'battle'; a1.clashWith = b1.id; a1.battleSince = eng.tickCount;
b1.state = 'battle'; b1.clashWith = a1.id; b1.battleSince = eng.tickCount;
a2.state = 'march'; a2.x = b1.x - 20; a2.y = b1.y; a2.tx = b1.x - 45; a2.ty = b1.y; // 原任务向西远离
for (let step = 0; step < 900; step++) {
  eng.tickCount++; // 直驱时钟（驰援块 %10 窗口依赖 tickCount）
  eng.armyMarch(a2, eng.civs[civA]);
  if (a2.reinforceId != null) seen2.reinforceSeen = true;
  if (a2.state === 'battle' && a2.clashWith != null) { seen2.reinforceJoin = true; break; }
}
console.error(`[jointwar] 驰援直驱: reinforceSeen=${seen2.reinforceSeen} reinforceJoin=${seen2.reinforceJoin}（a2 终态 ${a2.state} @(${a2.x.toFixed(0)},${a2.y.toFixed(0)})）`);

// ============ 相位一：航母防空伞 + 战舰炮火支援回归（全引擎 tick 实弹） ============
eng.declareClash(a1, b1, eng.civs[civA]);
// 舰队：航母 + 战舰（近岸水域直放——绕过生产链，行为验证用）
const carrier = eng.spawnUnit(R.CARRIER, spot.water.x + 0.5, spot.water.y + 0.5, { civ: civA, silent: true });
const warship = eng.spawnUnit(R.WARSHIP, spot.water.x + 3.5, spot.water.y + 2.5, { civ: civA, silent: true });
// B 国临空威胁：轰炸机带弹压向 A 军团（防空伞拦截对象）
const bomber = eng.spawnUnit(R.BOMBER, a1.x + 20, a1.y - 6, { civ: civB, silent: true });
if (bomber) { bomber.ammo = 3; bomber.tx = a1.x; bomber.ty = a1.y; }
if (!carrier || !warship || !bomber) { console.error('[jointwar] 舰队/轰炸机放置失败'); process.exit(2); }
console.error(`[jointwar] 航母#${carrier.id} 战舰#${warship.id} 轰炸机#${bomber.id}；会战 @(${a1.x.toFixed(1)},${a1.y.toFixed(1)})`);

// —— 驱动 900 tick：航母防空伞 + 战舰炮火支援回归（全引擎 tick 实弹）——
const seen = { carrierSt4: false, umbrellaStation: false, capOrbit: false, capIntercept: false, warshipSt4: false };
const BUDGET = 900;
const A1_ID = a1.id, B1_ID = b1.id, A2_ID = a2.id;
const live = () => ({
  a1: eng.armies.find((x) => x.id === A1_ID) ?? a1,
  b1: eng.armies.find((x) => x.id === B1_ID) ?? b1,
  a2: eng.armies.find((x) => x.id === A2_ID) ?? a2,
});
const stabilize = () => {
  // 场景维稳（行为验证目的，非战局验证）：战争续期 + 士气钉高 + 会战续接 + 溃退复活
  //（活引用：解散后的军团对象是僵尸，必须从 armies 重查）
  const { a1, b1, a2 } = live();
  if (!eng.atWar(civA, civB)) eng.declareWar(civA, civB, 'annex', { force: true, quiet: true });
  for (const a of [a1, b1, a2]) {
    if (!a || a.members.length < 4 || a.state !== 'retreat') continue;
    a.state = 'march';
    a.tactical = false;
    a.morale = Math.max(a.morale, 70);
  }
  const a1Live = eng.armies.some((x) => x.id === A1_ID);
  const b1Live = eng.armies.some((x) => x.id === B1_ID);
  if (a1Live && b1Live && a1.members.length >= 4 && b1.members.length >= 4) {
    a1.morale = Math.max(a1.morale, 90);
    b1.morale = Math.max(b1.morale, 90);
    if (a1.state !== 'battle' || b1.state !== 'battle') eng.declareClash(a1, b1, eng.civs[civA]);
  }
  if (a2 && eng.armies.some((x) => x.id === A2_ID)) a2.morale = Math.max(a2.morale, 85);
};
for (let t = 0; t < BUDGET; t++) {
  stabilize();
  eng.tick();
  const { a1, a2 } = live();
  // 航母防空伞
  if ((carrier.shipState ?? 0) === 4) {
    seen.carrierSt4 = true;
    if (Math.hypot(carrier.x - a1.x, carrier.y - a1.y) <= 14.5) seen.umbrellaStation = true;
  }
  if ((warship.shipState ?? 0) === 4) seen.warshipSt4 = true;
  // 联队 CAP：母舰载机在军团上空盘旋（≤12 格）
  for (const p of eng.units) {
    if (p.dead || p.race !== R.PLANE || p.homeCarrier !== carrier.id) continue;
    if (Math.hypot(p.x - a1.x, p.y - a1.y) < 12) seen.capOrbit = true;
    if (p.shipTargetId === bomber.id || bomber.dead) seen.capIntercept = true;
  }
  // 驰援会战（相位二已验——此处仅留轨迹）
  if (t % 200 === 199) { const { b1 } = live(); console.error(`[trace t=${t}] a1=${a1?.state}(${a1?.members.length}) b1=${b1?.state}(${b1?.members.length}) war=${eng.atWar(civA, civB)} 航母st=${carrier.shipState}`); }
}
// —— 结算 ——
const fin = live();
const rows = [...Object.entries(seen), ...Object.entries(seen2)];
const pass = rows.every(([, v]) => v);
for (const [k, v] of rows) console.error(`  ${v ? '✓' : '✗'} ${k}`);
console.error(`[jointwar] 载具终态: 航母 st=${carrier.shipState} 距军团=${Math.hypot(carrier.x - fin.a1.x, carrier.y - fin.a1.y).toFixed(1)} 格；轰炸机 ${bomber.dead ? '已被击落' : '存活'}；驰援军 ${fin.a2.state}${fin.a2.reinforceId != null ? '(驰援中)' : ''}`);
console.error(`[jointwar] ${pass ? 'PASS——联合作战三通道全部实况触发' : 'FAIL——存在未触发通道'}`);
process.exit(pass ? 0 : 1);
