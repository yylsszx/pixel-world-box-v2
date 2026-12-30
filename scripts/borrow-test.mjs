// # v1.15 借鉴轮验收：真实地球模板 + 商品市场（供需/价格/套利/缺货）+ 阶层满意度与军兴政变 + 存档往返
// 用法：node scripts/borrow-test.mjs   （纯 JS 路径；退出码 0 = 全过）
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
globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T, CIV_STAGE_KINGDOM, BUILD_KINDS } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { generateWorld } = await jiti.import(path.join(ROOT, 'src/lib/game/worldgen.ts'));
const { priceOf, arbitrageOf } = await jiti.import(path.join(ROOT, 'src/lib/game/market.ts'));

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { console.error(`  ✗ FAIL: ${msg}`); failures++; }
}
function runTicks(eng, n) { for (let k = 0; k < n; k++) eng.tick(); }
function findLand(eng, want = T.GRASS) {
  for (let i = 0; i < eng.terrain.length; i++) {
    if (eng.terrain[i] === want) {
      const x = i % W, y = (i / W) | 0;
      if (x > 10 && x < 246 && y > 10 && y < 150) return { x, y, i };
    }
  }
  return null;
}

// ================= 场景 A：真实地球模板 =================
console.log('[A] 真实地球世界模板');
{
  const g1 = generateWorld(20261229, { earth: true });
  const g2 = generateWorld(20261229, { earth: true });
  let same = true;
  for (let i = 0; i < g1.terrain.length; i++) if (g1.terrain[i] !== g2.terrain[i]) { same = false; break; }
  assert(same, '同 seed 地球逐位一致（读档重算零漂移）');
  const at = (lon, lat) => g1.terrain[Math.floor((90 - lat) / 180 * 160) * W + Math.floor((lon + 180) / 360 * 256)];
  assert(at(-100, 40) >= T.SAND, `北美洲中部为陆地（terrain=${at(-100, 40)}）`);
  assert(at(15, 24) === T.SAND, `撒哈拉为沙地（terrain=${at(15, 24)}）`);
  assert(at(-60, -4) === T.FOREST, `亚马逊为雨林（terrain=${at(-60, -4)}）`);
  assert(at(-70, -28) === T.MOUNTAIN, `安第斯山脊（terrain=${at(-70, -28)}）`);
  assert(at(0, -78) === T.SNOW, `南极大陆为雪原（terrain=${at(0, -78)}）`);
  assert(at(-30, 25) <= T.WATER, `大西洋中部为海（terrain=${at(-30, 25)}）`);
  assert(at(16, 35) <= T.WATER, `地中海为海（terrain=${at(16, 35)}）`);
  let land = 0;
  for (const t of g1.terrain) if (t >= T.SAND) land++;
  const ratio = land / g1.terrain.length;
  assert(ratio > 0.18 && ratio < 0.4, `陆地占比 ${Math.round(ratio * 100)}%（地球常纲 ~29%）`);
  assert(g1.spawnAnimals.length > 300, `地球开局野生生物投放（${g1.spawnAnimals.length} 只）`);
  // 引擎接线：engine.generate(earth params) → genParams 记忆 + serialize 携带 tpl
  const eng = new GameEngine(20261229);
  eng.generate(20261229, { earth: true });
  assert(eng.genParams?.earth === true, 'engine.generate 记录模板参数 genParams');
  const save = eng.serialize('manual');
  assert(save.tpl?.earth === true, '存档携带 tpl（earth: true）');
  const eng2 = new GameEngine(1);
  eng2.applySave(save);
  assert(eng2.genParams?.earth === true, '读档恢复 genParams（气候场按地球参数重导）');
  let sameClimate = true;
  for (let i = 0; i < eng.tempMap.length; i++) if (eng.tempMap[i] !== eng2.tempMap[i]) { sameClimate = false; break; }
  assert(sameClimate, '读档后气候场与生成时逐位一致（模板气候不再回退）');
}

// ================= 场景 B：商品市场 =================
console.log('[B] 商品市场：供需/价格/缺货/世界价');
{
  // 纯函数
  const p1 = priceOf(10, 10, 1.0);
  const p2 = priceOf(2, 20, 1.0);
  const p3 = priceOf(0.4, 5, 2.2);
  assert(Math.abs(p1 - 1.0) < 0.05, `供需平衡 ≈ 基准价（${p1.toFixed(2)}）`);
  assert(p2 > p1, `供不应求价格上扬（${p2.toFixed(2)} > 1.0）`);
  assert(p3 > 2.2 * 2.5, `供给断绝高价（${p3.toFixed(2)} > 2.5×基准）`);
  const arb = arbitrageOf([1.0, 2.2, 1.5, 1.0], [1.0, 4.4, 1.5, 1.0], 6);
  assert(arb && arb[0] === 1 && arb[1] === Math.round(6 * 2.2), `套利选中铁（利润 ${arb?.[1]}）`);
  assert(arbitrageOf([1, 2, 3, 4], [1, 2, 3, 4], 6) === null, '无价差不套利');

  // 引擎接线：建国 → marketTick 结算
  const eng = new GameEngine(20261229);
  eng.generate(20261229);
  const spot = findLand(eng);
  const cid = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5);
  for (let k = 0; k < 12; k++) eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 4), spot.y + 0.5 + ((k / 4) | 0), { civ: cid, silent: true });
  const c0 = eng.civs[cid];
  c0.food = 0; // 掐断建国粮车——零供给场景（围城/焦土后的赤地)
  c0.pop = 12; // 单位已 12 人在编（civsTick 未跑——测试直填）
  c0.tiles = [];
  eng.rebuildCivBuildCounts();
  // 模拟「产业尽毁」的赤地聚落：清空自动建国的农场与市集（缺货试验田）
  const cts0 = eng.civBuildCounts.get(cid) ?? [];
  cts0[BUILD_KINDS.FARM] = 0;
  cts0[BUILD_KINDS.MARKET] = 0;
  cts0[BUILD_KINDS.FISHERY] = 0;
  cts0[BUILD_KINDS.MINE] = 0;
  eng.civBuildCounts.set(cid, cts0);
  eng.marketTick();
  const c = eng.civs[cid];
  assert(Array.isArray(c.market) && c.market.length === 4, 'marketTick 懒初始化四商品价格');
  assert(Array.isArray(c.goods) && c.goods.every((v) => v >= 0), '商品库存入账');
  assert(c.strata === undefined || Array.isArray(c.strata), '阶层字段类型健全');
  // 需求存在（人口在）→ 粮价 > 基准（供给不足的年轻聚落）
  assert((c.demand?.[0] ?? 0) > 0, `粮需求 > 0（${c.demand?.[0]?.toFixed(1)}）`);
  // 无农田无森林 → 木/粮供给趋零 → 缺货
  const hasShort = (c.shortage ?? []).some(Boolean);
  assert(hasShort, `无产业聚落触发缺货（shortage=${JSON.stringify(c.shortage)}）`);
  assert((c.stability ?? 70) < 70, `缺货侵蚀稳定度（${c.stability}）`);
  const hasMarketEvent = eng.worldEvents.some((e) => e.kind === 'market');
  assert(hasMarketEvent, '「料告缺」编年史警讯（market 事件）');
  assert(eng.priceHist.length === 1, '世界价史开始采样');
  assert(Array.isArray(eng.worldPrice) && eng.worldPrice.length === 4, '世界价四商品就位');

  // 产业注入后再结算：价随供升降（粮仓仍清零——价格由产业单独决定）
  const cts = eng.civBuildCounts.get(cid) ?? [];
  const priceBefore = c.market[0];
  cts[BUILD_KINDS.FARM] = 3;
  eng.civBuildCounts.set(cid, cts);
  c.food = 0;
  eng.marketTick();
  assert(c.market[0] < priceBefore, `农田投产后粮价回落（${priceBefore.toFixed(1)} → ${c.market[0].toFixed(1)}）`);
  assert(!(c.shortage ?? [])[0], `粮荒解除（木荒仍在——领土被剥离的赤地，符合设定：${JSON.stringify(c.shortage)}）`);
}

// ================= 场景 C：商队套利入账 =================
console.log('[C] 商队套利：价差 → 利润入国库，伙伴得货');
{
  const eng = new GameEngine(20261229);
  eng.generate(20261229);
  const spot = findLand(eng);
  const a = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5);
  const b = eng.createCiv(R.ELF, spot.x + 4.5, spot.y + 4.5);
  for (const id of [a, b]) {
    eng.spawnUnit(R.HUMAN, spot.x + 0.5, spot.y + 0.5, { civ: id, silent: true, job: 5 });
  }
  eng.rebuildCivBuildCounts();
  eng.marketTick();
  // 人为构造价差：A 有大量铁矿供给，B 无铁 → B 的铁价高企
  const ca = eng.civs[a], cb = eng.civs[b];
  ca.market = [1.0, 1.0, 1.5, 1.0]; // A 铁贱
  cb.market = [1.0, 4.4, 1.5, 1.0]; // B 铁贵
  const goldA = ca.gold ?? 0;
  const goodsB = (cb.goods ?? [0, 0, 0, 0])[1];
  // 构造一个抵达 A 国商队（caravan = B → 在 A 抵达：home=A 获利）
  const u = eng.units.find((x) => x.civ === a);
  if (u) {
    u.caravan = b;
    eng.caravanArrive(u);
    const profit = Math.round(6 * (4.4 - 1.0));
    console.log(`  （基线金 + 套利金合计：${(ca.gold ?? 0) - goldA}，其中套利 ${profit}）`);
    assert((ca.gold ?? 0) - goldA >= profit + 4, `A 国库含套利利润 ≥ ${profit}（实得 ${(ca.gold ?? 0) - goldA}）`);
    assert((cb.goods ?? [0, 0, 0, 0])[1] > goodsB, `B 铁库存入账（${goodsB} → ${(cb.goods ?? [0, 0, 0, 0])[1]}）`);
    assert(eng.lastTradeAt.has(`${a}-${b}`) || eng.lastTradeAt.has(`${b}-${a}`), '商路活动账记账（图层可见）');
  } else {
    assert(false, '测试商队单位构造失败');
  }
}

// ================= 场景 D：阶层满意度与军兴政变 =================
console.log('[D] 阶层满意度与军兴政变');
{
  const eng = new GameEngine(20261229);
  eng.generate(20261229);
  const spot = findLand(eng);
  const cid = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5);
  for (let k = 0; k < 50; k++) eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 7), spot.y + 0.5 + ((k / 7) | 0), { civ: cid, silent: true });
  const warrior = eng.spawnUnit(R.HUMAN, spot.x + 0.5, spot.y + 0.5, { civ: cid, silent: true, job: 2 });
  const king = eng.spawnUnit(R.HUMAN, spot.x + 1.5, spot.y + 1.5, { civ: cid, silent: true });
  const c = eng.civs[cid];
  c.kingId = king.id;
  c.kingName = king.name;
  c.pop = 60;
  c.stage = CIV_STAGE_KINGDOM;
  c.militarism = 60;
  c.stability = 15;
  c.coupCdTick = -9999;
  eng.rebuildCivBuildCounts();
  // 人为构造交战（政变条件之一）：与邻国宣战 —— 直接占用 warKey 表
  const other = eng.createCiv(R.ORC, spot.x + 20.5, spot.y + 0.5);
  eng.declareWar(cid, other, 'rebel', { force: true });
  const atWar = eng.civAtWar(cid);
  assert(atWar, '测试场景宣战成立（政变前置条件）');
  // 军心崩坏（阶层快照直接置 10）→ strataTick 结算 → 政变应触发（rng 0.22 → 连跑多轮必中）
  c.strata = [50, 50, 50, 10];
  c.gold = 0; // 清军饷干扰（金丰则军心自复）
  eng.tickCount = 600; // 与真实节奏同量级的年岁
  let coupFired = false;
  let kingChanged = false;
  const kingIdBefore = c.kingId;
  for (let k = 0; k < 30 && !coupFired; k++) {
    eng.strataTick();
    coupFired = eng.worldEvents.some((e) => e.kind === 'coup');
    kingChanged = c.kingId !== kingIdBefore;
  }
  assert(coupFired, `军兴政变触发（军心 10 × 稳定 15 × 战时 × 军国主义 60）`);
  assert(kingChanged, `王冠易主（kingId ${kingIdBefore} → ${c.kingId}，新王「${c.kingName}」）`);
  assert((c.militarism ?? 0) >= 70, `军国主义气候强化（${c.militarism}）`);
  assert((c.stability ?? 0) >= 40, `铁腕重稳（稳定 ${c.stability}）`);
  assert((c.coupCdTick ?? 0) > 0, '政变防抖账（coupCdTick）');
  // 阶层结算常规路径：strata 字段维持并回中漂移
  assert(Array.isArray(c.strata) && c.strata.length === 4, '阶层满意度四表在账');
}

// ================= 场景 E：新字段存档往返 + 旧档兼容 =================
console.log('[E] 存档往返与旧档兼容');
{
  const eng = new GameEngine(20261229);
  eng.generate(20261229, { earth: true });
  const spot = findLand(eng);
  const cid = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5);
  for (let k = 0; k < 8; k++) eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 3), spot.y + 0.5 + ((k / 3) | 0), { civ: cid, silent: true });
  runTicks(eng, 300); // 300 tick：marketTick(120/240) + strataTick(150/300) 都跑过
  const c = eng.civs[cid];
  assert(Array.isArray(c.market) && Array.isArray(c.strata) && Array.isArray(c.goods), '300 tick 后市场/阶层字段全就位');
  const save1 = eng.serialize('manual');
  const eng2 = new GameEngine(1);
  eng2.applySave(save1);
  const c2 = eng2.civs[cid];
  assert(JSON.stringify(c2.market) === JSON.stringify(c.market), 'market 字段往返保真');
  assert(JSON.stringify(c2.strata) === JSON.stringify(c.strata), 'strata 字段往返保真');
  assert(JSON.stringify(c2.goods) === JSON.stringify(c.goods), 'goods 字段往返保真');
  const save2 = eng2.serialize('manual');
  assert(JSON.stringify(save1.civs[cid].market) === JSON.stringify(save2.civs[cid].market), '幂等：再存档字段一致');
  // 旧档（无新字段）读档不炸：手工剥除新字段
  const oldStyle = JSON.parse(JSON.stringify(save1));
  for (const cOld of oldStyle.civs) {
    delete cOld.market; delete cOld.strata; delete cOld.goods; delete cOld.supply;
    delete cOld.demand; delete cOld.shortage; delete cOld.coupCdTick;
  }
  const eng3 = new GameEngine(2);
  eng3.applySave(oldStyle);
  assert(eng3.civs[cid].market === undefined, '旧档剥离新字段读档不炸（undefined = 懒初始化）');
  runTicks(eng3, 130); // 真实节奏：civsTick(5) 重建建筑计数 → marketTick(120) 自然驱动
  assert(Array.isArray(eng3.civs[cid].market), '旧档读档后 marketTick 自愈重建（tick 驱动）');
  assert(eng3.genParams?.earth === true, '旧档保留 tpl（worldgen 参数不受 civ 字段剥离影响）');
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
