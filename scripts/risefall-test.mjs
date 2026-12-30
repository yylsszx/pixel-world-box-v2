// #v1.12 兴衰起伏无头验收：局部退化全链 + 健康零误伤 + 废墟生命周期 + 个体盛衰 + 旧档/法则兼容
// 用法：node scripts/risefall-test.mjs   （纯 JS 路径；退出码 0 = 全过）
// 场景：
//   A. 健康村落 60 年零退化（防误伤断言：无废墟/无外流/无收缩/无降阶/无解体）
//   B. 衰退链全通：饥荒+动荡压垮村落 → 外流/荒废/收缩 → 凋敝降阶 → 解体还荒（幸存者转游群 + collapse 事件 + 领土尽释）
//   C. 废墟生命周期：化墟 → 坍灭归土 → 收复清墟（claimTile 自动清平）
//   D. 个体盛衰曲线：老年衰退 / 幼年柔弱 / 壮年恢复
//   E. 旧档兼容：无 stage 字段的旧王国在 riseFall 下不降阶（零回归口径）
//   F. 法则关闭：同样饥荒压力下零退化（回到只进不退的恒进世界）
import { createJiti } from 'jiti';
import path from 'node:path';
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
const { R, T, BUILD_KINDS, CIV_STAGE_KINGDOM } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { console.error(`  ✗ FAIL: ${msg}`); failures++; }
}
function runTicks(eng, n) {
  for (let k = 0; k < n; k++) eng.tick();
}
/** 找一块远离边缘的连续草地（建村用） */
function findMeadow(eng, cx0 = 120, cy0 = 64) {
  for (let r = 0; r < 90; r++) {
    for (let dy = -r; dy <= r; dy += Math.max(1, r)) {
      for (let dx = -r; dx <= r; dx += Math.max(1, r)) {
        const x = cx0 + dx, y = cy0 + dy;
        if (x < 10 || y < 10 || x > 246 || y > 150) continue;
        let ok = true;
        for (let ny = -3; ny <= 3 && ok; ny++) {
          for (let nx = -3; nx <= 3 && ok; nx++) {
            const i = (y + ny) * W + (x + nx);
            if (eng.terrain[i] !== T.GRASS || eng.building[i] > 0 || eng.owner[i] !== -1) ok = false;
          }
        }
        if (ok) return { x, y };
      }
    }
  }
  return null;
}
/** 起一座测试聚落：stage 阶段建村 + n 名国民 + houses 座住宅 + 存粮 */
function seedSettlement(eng, spot, stage, n, houses, food = 300) {
  const id = eng.createCiv(R.HUMAN, spot.x + 0.5, spot.y + 0.5, stage);
  const civ = eng.civs[id];
  civ.stability = 75;
  civ.food = food;
  civ.gold = 60;
  // 国民：直接挂籍（与移民潮同码路径 m.civ = id / civ.pop++）
  for (let k = 0; k < n; k++) {
    const u = eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 4) - 1.5, spot.y + 0.5 + ((k / 4) | 0) - 1, { silent: true });
    u.civ = id;
    u.age = 12; // 壮年（避开幼年柔弱对战斗/移动的干扰）
    civ.pop++;
  }
  // 住宅：中心周边密排
  let built = 0;
  for (let dy = -3; dy <= 3 && built < houses; dy++) {
    for (let dx = -3; dx <= 3 && built < houses; dx++) {
      const i = (spot.y + dy) * W + (spot.x + dx);
      if (eng.terrain[i] === T.GRASS && eng.building[i] === 0 && eng.owner[i] === id) {
        eng.buildBuilding(i, BUILD_KINDS.HOUSE, id);
        built++;
      }
    }
  }
  return { id, civ, built };
}
function ruinCount(eng) {
  let n = 0;
  for (const b of eng.buildings) if (b.kind === BUILD_KINDS.RUIN) n++;
  return n;
}
function wanderersOf(eng, race) {
  let n = 0;
  for (const u of eng.units) if (!u.dead && u.civ < 0 && u.race === race) n++;
  return n;
}

// ================= 场景 A：健康村落 60 年零退化 =================
console.log('[A] 健康村落 60 年零退化（防误伤：衰退通道对健康聚落必须静默）');
{
  const eng = new GameEngine(20261205);
  const spot = findMeadow(eng);
  const { civ, built } = seedSettlement(eng, spot, 1, 14, 4, 400);
  assert(built >= 3, `村落落户（住宅 ${built} 座）`);
  const pop0 = civ.pop, tiles0 = civ.tiles.length, houses0 = civ.houses;
  runTicks(eng, 2400); // 60 年
  assert(civ.alive, '60 年后村落健在');
  assert(ruinCount(eng) === 0, `零建筑荒废（ruinUntil=${eng.ruinUntil.size}）`);
  assert(civ.houses >= houses0 - 1, `住宅无侵蚀（${houses0} → ${civ.houses}）`);
  assert(civ.stage >= 1, `无降阶（stage=${civ.stage}——健康村落只升不降）`);
  assert(!eng.worldEvents.some((e) => e.kind === 'decline'), '零 decline 事件');
  assert(!eng.worldEvents.some((e) => e.kind === 'collapse'), '零 collapse 事件');
  assert(civ.pop >= pop0 - 2, `无异常人口流失（${pop0} → ${civ.pop}；死亡属自然更替）`);
  assert(civ.tiles.length >= tiles0 - 2, `无异常版图收缩（${tiles0} → ${civ.tiles.length}）`);
}

// ================= 场景 B：衰退链全通（外流 → 荒废 → 收缩 → 降阶 → 解体） =================
console.log('[B] 衰退链全通：饥荒+动荡压垮村落，直至解体还荒');
{
  const eng = new GameEngine(777001);
  const spot = findMeadow(eng, 60, 40);
  const { civ } = seedSettlement(eng, spot, 1, 10, 5, 100);
  let sawExodus = false; // 出走者/散场幸存者转游群（civ=-1 同族文明生物）
  let sawRuin = false;
  let sawShrink = false;
  let sawDemote = false;
  let tilesPeak = civ.tiles.length;
  let civWanderers = 0; // 文明种族游群峰值（无主人口：外流与散场的幸存者都在此）
  for (let round = 0; round < 130; round++) {
    // 持续施压：深度饥荒 + 民心动荡（衰退压力注入——机制链的输入侧）
    if (civ.alive) { civ.food = -240; civ.stability = 5; }
    runTicks(eng, 40); // 1 年一轮
    if (!civ.alive) break;
    if (ruinCount(eng) > 0) sawRuin = true;
    if (civ.tiles.length < tilesPeak) sawShrink = true;
    if (civ.stage < 1) sawDemote = true;
    tilesPeak = Math.max(tilesPeak, civ.tiles.length);
    civWanderers = Math.max(civWanderers, wanderersOf(eng, R.HUMAN));
    if (civ.pop <= 0 && civ.houses <= 0) break;
  }
  sawExodus = civWanderers > 0;
  assert(sawExodus, `人口外流：出走者/散场幸存者转荒野游群（游群峰值 ${civWanderers}）`);
  assert(sawRuin, `建筑荒废：废墟出现（当前 ${ruinCount(eng)} 座 / 倒计时表 ${eng.ruinUntil.size}）`);
  assert(sawShrink, `版图收缩：领土峰值 ${tilesPeak} → ${civ.alive ? civ.tiles.length : 0}`);
  assert(sawDemote, `凋敝降阶：村落凋敝（stage 终值 ${civ.stage}）`);
  assert(!civ.alive, '聚落解体：alive=false');
  assert(eng.worldEvents.some((e) => e.kind === 'collapse'), 'collapse 事件已播报');
  // 领土尽释：原 tiles 全归无主
  let ownedLeft = 0;
  for (let i = 0; i < eng.owner.length; i++) if (eng.owner[i] === civ.id) ownedLeft++;
  assert(ownedLeft === 0, `领土尽释（残留主权格 ${ownedLeft}）`);
  assert(ruinCount(eng) > 0, `断壁残垣留给荒野（废墟 ${ruinCount(eng)} 座）`);
}

// ================= 场景 C：废墟生命周期（坍灭归土 + 收复清墟） =================
console.log('[C] 废墟生命周期：化墟 → 坍灭 → 收复清墟');
{
  const eng = new GameEngine(777002);
  const spot = findMeadow(eng, 180, 100);
  const i = spot.y * W + spot.x;
  eng.buildBuilding(i, BUILD_KINDS.HOUSE, 0); // 无主直建（测试脚手架）
  const okRuin = eng.becomeRuin(i);
  assert(okRuin, 'becomeRuin 化墟成功');
  assert(eng.building[i] === BUILD_KINDS.RUIN && eng.ruinUntil.has(i), '废墟登记（kind=21 + 坍灭倒计时）');
  assert(eng.civs[0] == null || eng.civs[0].houses >= 0, '化墟不误伤（civs[0] 计数无异常）');
  // ① 坍灭：直接把倒计时拨到当下 → 下一巡检归土
  eng.ruinUntil.set(i, eng.tickCount - 1);
  runTicks(eng, 130); // 跨过一个 120 tick 巡检相位
  assert(eng.building[i] === 0 && !eng.ruinUntil.has(i), '寿尽坍灭：格位归土（building=0，倒计时除名）');
  // ② 收复清墟：再造一座废墟 → 由他国 claimTile 收复
  eng.buildBuilding(i, BUILD_KINDS.HOUSE, 0);
  eng.becomeRuin(i);
  const spot2 = findMeadow(eng, 60, 120);
  const id2 = eng.createCiv(R.ELF, spot2.x + 0.5, spot2.y + 0.5, 4);
  eng.claimTile(i, id2);
  assert(eng.owner[i] === id2 && eng.building[i] === 0 && !eng.ruinUntil.has(i), '收复清墟：主权落定 + 残迹清平');
}

// ================= 场景 D：个体盛衰曲线 =================
console.log('[D] 个体盛衰：幼年柔弱 / 壮年恢复 / 老年衰退');
{
  const eng = new GameEngine(777003);
  const spot = findMeadow(eng, 100, 90);
  const mk = (ageFrac) => {
    const u = eng.spawnUnit(R.HUMAN, spot.x + 0.5, spot.y + 0.5, { silent: true });
    u.age = u.maxAge * ageFrac;
    return u;
  };
  const elder = mk(0.9), child = mk(0.05), prime = mk(0.4);
  const elderId = elder.id; // 快照 id（防死亡后对象槽位复用导致引用漂移到新生物）
  const elderD0 = elder.dmg, childD0 = child.dmg;
  prime.dmg = 2; prime.speed = 0.02; // 壮年受创：低于种族基线
  const byId = () => eng.units.find((x) => !x.dead && x.id === elderId) ?? null; // 槽位复用防护：按快照 id 实时追踪
  runTicks(eng, 41); // 一年（相位 20 的 senescenceTick 至少跑一次）
  assert(elder.dmg < elderD0, `老年衰退：dmg ${elderD0.toFixed(2)} → ${elder.dmg.toFixed(2)}`);
  assert(elder.speed < 0.09, `老年迟缓：speed → ${elder.speed.toFixed(4)}`);
  assert(child.dmg < childD0, `幼年柔弱：dmg ${childD0.toFixed(2)} → ${child.dmg.toFixed(2)}`);
  assert(prime.dmg > 2 && prime.dmg <= 8.4, `壮年恢复：dmg 2 → ${prime.dmg.toFixed(2)}（向种族基线 8 回升）`);
  assert(prime.speed > 0.02 && prime.speed <= 0.091, `壮年复健：speed 0.02 → ${prime.speed.toFixed(4)}`);
  // 衰退不可逆但有地板（物种半力 4.0）：追踪到寿终——活着则 dmg ≥ 地板，死了也证明衰老走到了头
  let elderDmgMin = Infinity;
  let elderDied = false;
  for (let k = 0; k < 40 * 31; k++) {
    eng.tick();
    const e = byId();
    if (!e) { elderDied = true; break; }
    elderDmgMin = Math.min(elderDmgMin, e.dmg);
  }
  assert(elderDied || elderDmgMin >= 3.99, `衰退有地板（存活期最低 dmg ${elderDmgMin === Infinity ? '—' : elderDmgMin.toFixed(2)} ≥ 4.0——物种半力；寿终正寝则衰老走完一生）`);
}

// ================= 场景 E：旧档兼容（无 stage 旧王国不降阶） =================
console.log('[E] 旧档兼容：无 stage 字段的旧王国在 riseFall 下不降阶');
{
  const eng = new GameEngine(777004);
  const spot = findMeadow(eng, 140, 50);
  const { civ } = seedSettlement(eng, spot, CIV_STAGE_KINGDOM, 10, 3, 100);
  delete civ.stage; // 旧档口径：无 stage 字段
  civ.power = 5; // 实力崩塌
  for (let round = 0; round < 30 && civ.alive; round++) {
    civ.food = -240; civ.stability = 5; civ.power = 5;
    runTicks(eng, 40);
  }
  assert(civ.stage === undefined, '旧王国 stage 保持 undefined（未被降阶）');
  assert(eng.stageOf(civ) === CIV_STAGE_KINGDOM, 'stageOf 仍按王国解释（存续期间政体叙事不倒退）');
  assert(!eng.worldEvents.some((e) => e.kind === 'decline' && e.text.includes('王冠蒙尘')), '无「王冠蒙尘」降阶播报');
}

// ================= 场景 F：法则关闭 = 回到只进不退 =================
console.log('[F] 法则关闭：同样饥荒压力下零退化（恒进世界回归口径）');
{
  const eng = new GameEngine(777005);
  eng.laws.riseFall = false;
  const spot = findMeadow(eng, 90, 110);
  const { civ } = seedSettlement(eng, spot, 2, 12, 5, 100);
  const houses0 = civ.houses;
  for (let round = 0; round < 60 && civ.alive; round++) {
    civ.food = -240; civ.stability = 5;
    runTicks(eng, 40);
  }
  assert(ruinCount(eng) === 0, '零建筑荒废');
  assert(civ.stage === 2, `无降阶（stage=${civ.stage}）`);
  assert(!eng.worldEvents.some((e) => e.kind === 'decline'), '零 decline 事件');
  assert(!civ.languishTick, '无衰竭观察');
}

console.log(failures === 0 ? '\n全绿：兴衰起伏六场景全过' : `\n${failures} 项断言失败`);
process.exit(failures === 0 ? 0 : 1);
