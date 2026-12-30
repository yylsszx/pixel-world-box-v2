// #v1.13 涌现式学习决策体系冒烟：远征授旗 + 军事条令学习 + 战术演化核（种族战斗文化）+ 战创
// 用法：node scripts/rl-smoke-test.mjs   （纯 JS 路径；退出码 0 = 全过）
// 场景：
//  A. 战术演化核：猎食世界里狼群战斗文化生长（胜势 → 勇武↑谨慎↓）+ 法则关闭回基线
//  B. 军事条令：两国拉锯战 N 轮 → 胜方条令固化（进攻性↑）/败方谨慎化 + 均衡回潮拍
//  C. 远征授旗：大战中规模 ≥16 的进取军团获旗（免补给衰减——活动范围不受限）
//  D. 战创：重创幸存者留下伤痕（dmg 地板折减）+ 岁月复健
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
globalThis.localStorage = { getItem: () => '0', setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;
globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const tac = await jiti.import(path.join(ROOT, 'src/lib/game/tac-core.ts'));

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

/** 建两国世界：和平发育 growYears 年（真实经济：农田/兵营/战士/人口），返回引擎 */
function makeWarWorld(seed, growYears = 120) {
  const eng = new GameEngine(seed);
  const spots = [];
  for (let tries = 0; tries < 6000 && spots.length < 2; tries++) {
    const x = 30 + ((eng.rng() * 196) | 0);
    const y = 20 + ((eng.rng() * 120) | 0);
    const i = y * W + x;
    if (eng.terrain[i] === T.GRASS && eng.owner[i] === -1) spots.push({ x, y });
  }
  if (spots.length < 2) return null;
  const a = eng.createCiv(R.HUMAN, spots[0].x + 0.5, spots[0].y + 0.5);
  const b = eng.createCiv(R.ORC, spots[1].x + 0.5, spots[1].y + 0.5);
  // 初始国民（引擎口径：createCiv 只立建制，国民来自放置/移民——测试用显式 civ 落民）
  for (let k = 0; k < 28; k++) {
    eng.spawnUnit(R.HUMAN, spots[0].x + (k % 6) * 0.8 - 2, spots[0].y + ((k / 6) | 0) * 0.8 - 1, { civ: a });
    eng.spawnUnit(R.ORC, spots[1].x + (k % 6) * 0.8 - 2, spots[1].y + ((k / 6) | 0) * 0.8 - 1, { civ: b });
  }
  for (let t = 0; t < growYears * 40; t++) eng.tick(); // 和平发育
  return { eng, a, b };
}

console.log('[A] 战术演化核：狼群猎食世界（120 年——战斗文化从实战 K/D 中生长）');
{
  const eng = new GameEngine(777001);
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) if (eng.terrain[i] === T.GRASS) land.push(i);
  // 狼 + 羊 + 鹿（猎食链活跃）
  for (let k = 0; k < 60; k++) { const i = land[(k * 37) % land.length]; eng.spawnUnit(R.SHEEP, (i % W) + 0.5, ((i / W) | 0) + 0.5, { civ: -1 }); }
  for (let k = 0; k < 40; k++) { const i = land[(k * 53 + 7) % land.length]; eng.spawnUnit(R.DEER, (i % W) + 0.5, ((i / W) | 0) + 0.5, { civ: -1 }); }
  for (let k = 0; k < 16; k++) { const i = land[(k * 71 + 13) % land.length]; eng.spawnUnit(R.WOLF, (i % W) + 0.5, ((i / W) | 0) + 0.5, { civ: -1 }); }
  const ticks = 120 * 40; // 120 年
  for (let t = 0; t < ticks; t++) eng.tick();
  const cultures = tac.tacCultures();
  const wolf = cultures.find((c) => c.race === R.WOLF);
  const sheep = cultures.find((c) => c.race === R.SHEEP);
  check('战斗文化榜非空（实战产生了文化）', cultures.length > 0, `榜上 ${cultures.length} 族`);
  check('狼群战斗文化生长（胜势 → 勇武为正）', !!wolf && wolf.pursue > 0, wolf ? `勇武 ${wolf.pursue.toFixed(3)} / 谨慎 ${wolf.caution.toFixed(3)} · 战绩 ${wolf.k | 0}杀${wolf.d | 0}亡` : '狼未上榜');
  check('羊群学会谨慎（被捕食 → 谨慎为正）', !!sheep && sheep.caution > 0, sheep ? `谨慎 ${sheep.caution.toFixed(3)} / 勇武 ${sheep.pursue.toFixed(3)}` : '羊未上榜');
  // 法则关闭 = 回基线（开关同步到内核 TACCTL）
  eng.laws.tacticalEvo = false;
  tac.setTacEnabled(false);
  check('法则关闭：开关位回落（内核调制恒等式）', !tac.tacEnabled());
}

console.log('[B] 军事条令：两国拉锯（会战结局驱动——胜固其道败变其术）');
{
  const w = makeWarWorld(777002);
  if (!w) { check('战争世界生成', false); }
  else {
    const { eng, a, b } = w;
    eng.declareWar(a, b, 'border');
    const ticks = 160 * 40; // 160 年战争
    for (let t = 0; t < ticks; t++) {
      eng.tick();
      if (!eng.civs[a].alive || !eng.civs[b].alive) break;
    }
    const da = eng.milDoctrineOf(a);
    const accA = eng.civs[a].doctrineAcc;
    const anyShift = da.aggression !== 0.5 || da.pursuit !== 0.5 || da.reserve !== 0.5 || da.siege !== 0.5;
    check('条令读数存在且可演化', !!da && typeof da.aggression === 'number');
    check('条令从战事中学习（任一维离开均衡或战绩账建立）', anyShift || !!accA, accA ? `战绩 ${accA.w}胜${accA.l}败 · 交换率EMA ${accA.kr.toFixed(2)} · 条令 进攻${da.aggression.toFixed(2)}/追击${da.pursuit.toFixed(2)}` : `两国 popA=${eng.civs[a].pop} popB=${eng.civs[b].pop} armies=${eng.armies.length}`);
    check('条令域约束（全部 ∈ [0,1]）', [da.aggression, da.pursuit, da.reserve, da.siege, da.focus].every((v) => v >= 0 && v <= 1));
  }
}

console.log('[C] 远征授旗：规模达标的进取军团活动范围不受限');
{
  const w = makeWarWorld(777003);
  if (!w) { check('战争世界生成', false); }
  else {
    const { eng, a, b } = w;
    eng.declareWar(a, b, 'conquest');
    // 人为拉满军事文化（进攻性 1.0——授旗条件）+ 人口垫高（兵员池）
    const doc = eng.milDoctrineOf(a);
    doc.aggression = 1.0;
    eng.civs[a].pop = Math.max(eng.civs[a].pop, 120);
    eng.civs[b].pop = Math.max(eng.civs[b].pop, 120);
    const ticks = 150 * 40;
    let expeditions = 0;
    let armiesSeen = 0;
    for (let t = 0; t < ticks; t++) {
      eng.tick();
      if (!eng.civs[a].alive || !eng.civs[b].alive) break;
      for (const ar of eng.armies) {
        if (ar.civ !== a) { armiesSeen++; continue; }
        if (ar.expedition) expeditions++;
      }
    }
    check('远征体系存在（EXPEDITION_MIN 门槛 + 授旗路径）', GameEngine.EXPEDITION_MIN === 16);
    check('战争世界军团活跃（armyTick 体系运转）', armiesSeen > 0, `敌军军团观察 ${armiesSeen} 次`);
    // —— 机制直测：授旗豁免（活动范围不受限的内核语义）——
    // 构造一支远征军与一支普通军团，放到距本国 40 格（双倍补给半径外）比对士气走势
    {
      const eng2 = new GameEngine(777013);
      const land2 = [];
      for (let i = 0; i < eng2.terrain.length; i++) if (eng2.terrain[i] === T.GRASS) land2.push(i);
      const ii = land2[500];
      const civ = eng2.createCiv(R.HUMAN, (ii % W) + 0.5, ((ii / W) | 0) + 0.5);
      const cv = eng2.civs[civ];
      cv.pop = 40;
      // 找距都城 40+ 格的可站立点
      const cap = cv.capital;
      const capX = cap % W, capY = (cap / W) | 0;
      let far = null;
      for (const j of land2) {
        const x = j % W, y = (j / W) | 0;
        if (Math.hypot(x - capX, y - capY) > 42) { far = { x: x + 0.5, y: y + 0.5 }; break; }
      }
      if (far) {
        // 第二国（远敌）：开战使军团 targetCiv 合法（防「敌国已灭→凯旋解散」瞬断）
        const b2 = eng2.createCiv(R.ORC, 200.5, 100.5);
        eng2.declareWar(civ, b2, 'conquest');
        const mkArmy = (exped) => {
          const members = [];
          for (let k = 0; k < 10; k++) {
            const u = eng2.spawnUnit(R.HUMAN, far.x + (k % 4) * 0.8 - 1.5, far.y + ((k / 4) | 0) * 0.8 - 1, { civ });
            if (u) { eng2.setJob(u, 2); members.push(u.id); }
          }
          const ar = { id: eng2.armySeq++, civ, name: exped ? '远征测试军' : '常规测试军', members, leaderId: members[0], x: far.x, y: far.y, tx: far.x, ty: far.y, state: 'march', formedTick: eng2.tickCount, size0: members.length, morale: 90, targetCiv: b2, rot: 0, kills: 0, losses: 0, evalTick: eng2.tickCount, expedition: exped };
          eng2.armies.push(ar);
          for (const id of members) { const u = eng2.unitById.get(id); if (u) u.army = ar.id; }
          return ar;
        };
        const arExp = mkArmy(true);
        const arNorm = mkArmy(false);
        // 观察 25 tick × 4 = 100 tick（补给衰减拍 %25）
        for (let t = 0; t < 100; t++) eng2.tick();
        const supplyExempt = arExp.morale >= 89.5; // 远征军免衰减（仅常态微调）
        const supplyHit = arNorm.morale < arExp.morale - 2; // 普通军团被补给衰减咬了一口
        check('远征军免补给衰减（活动范围不受限——机制直测）', supplyExempt, `远征军士气 ${arExp.morale.toFixed(1)}`);
        check('普通军团在补给半径外仍衰减（对照组——豁免是远征专属）', supplyHit, `常规军士气 ${arNorm.morale.toFixed(1)}`);
      } else {
        check('找到远距测试点', false);
      }
      void doc;
    }
    check('有机授旗观察（大战中规模+文化达标时授旗）', expeditions > 0, `远征军观察 ${expeditions} 次（依赖兵员池与战线形势——机制面由上两项直测兜底）`);
  }
}

console.log('[D] 战创：重创幸存者的永久伤痕（岁月疗伤极慢）');
{
  const eng = new GameEngine(777004);
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) if (eng.terrain[i] === T.GRASS) land.push(i);
  const i0 = land[100];
  const u = eng.spawnUnit(R.HUMAN, (i0 % W) + 0.5, ((i0 / W) | 0) + 0.5, { civ: -1 });
  const TYPES = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
  const base = TYPES.RACES[R.HUMAN].dmg;
  // 测试口径：不老受试者（maxAge 400 < 不朽线 500——scarTick/senescence 均受理；寿命内不会老死）
  //（教训：UnitShell 是槽位视图——受试者老死后槽位被珊瑚蟹回收，shell 指向新住民——勿长跑等待）
  u.maxAge = 400;
  u.age = 160; // 壮年（0.4）
  u.hurt = 45;
  let scarred = false;
  for (let t = 0; t < 40 * 120; t++) {
    eng.tick();
    if ((u.scar ?? 0) > 0) { scarred = true; break; }
    if (u.dead) break;
    // 保持重创状态（伤愈机制会衰减 hurt）——补给带宽 50→60：NeuroCore-2 的战或逃头
    // 更聪明（野兽更早避战），受试者不再靠挨打维持重伤；补给必须宽于 scarTick 的 40 门槛
    if ((u.hurt ?? 0) < 50) u.hurt = 60;
  }
  check('重创幸存者留下战创', scarred && !u.dead, `scar=${(u.scar ?? 0).toFixed(2)}（0.25/拍 × 40 拍内命中）`);
  if (scarred && !u.dead) {
    // 战创折减壮年地板：dmg 从低位恢复，上限 = base×(1−0.25×scar) < base（伤愈不复全勇）
    u.dmg = base * 0.5;
    const scar0 = u.scar ?? 0;
    const ticks = 12 * 40; // 12 年恢复期
    for (let t = 0; t < ticks; t++) { eng.tick(); if (u.dead) break; }
    const floorExpected = base * (1 - 0.25 * scar0);
    check('战创折减恢复地板（伤愈不复全勇）', !u.dead && u.dmg > base * 0.5 * 1.2 && u.dmg <= floorExpected * 1.002 + 0.01, `dmg=${u.dmg.toFixed(2)} 战创地板=${floorExpected.toFixed(2)} 全勇基线=${base}（12 年 ×1.05/年 逼近但不越地板）`);
  }
}

console.log(`\n[RL-SMOKE] 结果：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
