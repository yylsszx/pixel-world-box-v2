// ============ 文明皮层 · 特征提取与适应度（features v2：32 维地缘全局视野） ============
// 态→策：把引擎原始状态压成 32 维归一化特征向量（全部落在 [-1.5, 1.5]），
// 以及把两个心跳之间的文明变化压成标量适应度（世代结算的「成绩单」）。
//
// v2 新增 8 维（24→32）：海军实力/空军实力/敌国邻近度/盟友数/通商伙伴/军备等级/
// 敌国海军威胁/稳定度趋势——从「内政体检」升级为「地缘全局」（超级决策网络的输入面）。
//
// 数据源约定：每心跳 ONE 次单位扫描 + ONE 次战争表扫描 + ONE 次国土归属扫描
// （W×H = 40960 格，实测 <0.1ms），绝不逐文明调用 getCivInfo（那是面板口径，
// 内部 O(units) 会被放大成 O(civs×units)）。
import type { GameEngine } from '../engine';
import { RACES, R } from '../types';
import { W } from '../constants';
import { CX_IN } from './nn';

/** 每心跳的文明体检指标（特征与适应度共用的单一事实源） */
export interface CxMetrics {
  id: number;
  alive: boolean;
  pop: number;
  /** 实际持有领土（owner 归属核对后的 tiles 数） */
  tiles: number;
  houses: number;
  gold: number;
  knowledge: number;
  food: number;
  techs: number;
  researchOn: boolean;
  stability: number;
  culture: number;
  militarism: number;
  gov: number;
  infEra: number;
  army: number;
  armed: number;
  atWarCount: number;
  occPush: number;
  occLose: number;
  houseCap: number;
  /** 种族好战底色（特征 23 用） */
  raceAggr: number;
  // —— v2 地缘八维的原始指标 ——
  /** 战舰+航母保有量 */
  navy: number;
  /** 战机+轰炸机保有量 */
  air: number;
  /** 军备工坊等级（0-10） */
  armament: number;
  /** 盟友国数（同一联盟） */
  allies: number;
  /** 通商伙伴数（关系 > 25 的在世国） */
  tradeFriends: number;
  /** 最近敌国首都距离（格；无敌 = 999） */
  foeDist: number;
  /** 敌国海军总规模（威胁参照） */
  foeNavy: number;
  /** 首都 x/y（邻近度算心） */
  capX: number;
  capY: number;
}

/** 世界级上下文（每心跳一份） */
export interface CxWorldCtx {
  yearF: number;
  /** 全球已 claimed 领土占比 0..1 */
  crowding: number;
  /** 存活文明数 */
  aliveCivs: number;
  /** 最强外国常备军（军事威胁参照） */
  maxRivalArmy: number;
}

/** 一次扫描收齐全部指标（引擎外只读，不改任何状态） */
export function collectMetrics(eng: GameEngine): { civs: Map<number, CxMetrics>; ctx: CxWorldCtx } {
  const civs = new Map<number, CxMetrics>();
  for (const c of eng.civs) {
    civs.set(c.id, {
      id: c.id,
      alive: c.alive,
      pop: c.pop,
      tiles: c.tiles.length,
      houses: c.houses,
      gold: Math.max(0, c.gold ?? 0),
      knowledge: Math.max(0, c.knowledge ?? 0),
      food: c.food ?? 60,
      techs: (c.techs ?? []).length,
      researchOn: !!c.research,
      stability: c.stability ?? 50,
      culture: c.culture ?? 0,
      militarism: c.militarism ?? 0,
      gov: c.gov ?? 0,
      infEra: c.infEra ?? 0,
      army: 0,
      armed: 0,
      atWarCount: 0,
      occPush: 0,
      occLose: 0,
      houseCap: Math.max(1, eng.popCapOf(c)),
      raceAggr: RACES[c.race]?.aggr ?? 0.5,
      navy: 0,
      air: 0,
      armament: c.alive ? eng.armamentOf(c) : 0,
      allies: 0,
      tradeFriends: 0,
      foeDist: 999,
      foeNavy: 0,
      capX: c.capital >= 0 ? c.capital % W : -1,
      capY: c.capital >= 0 ? (c.capital / W) | 0 : -1,
    });
  }
  // 单位扫描：常备军（job 2/3）、持械平民、海空军实力
  for (const u of eng.units) {
    if (u.dead || u.civ < 0) continue;
    const m = civs.get(u.civ);
    if (!m) continue;
    if (u.job === 2 || u.job === 3) m.army++;
    if (!u.boat && u.wep) m.armed++;
    if (u.race === R.WARSHIP || u.race === R.CARRIER) m.navy++;
    else if (u.race === R.PLANE || u.race === R.BOMBER) m.air++;
  }
  // 战争表扫描
  let aliveCivs = 0;
  for (const m of civs.values()) if (m.alive) aliveCivs++;
  const foeSet = new Map<number, number[]>();
  for (const w of eng.warData.values()) {
    const a = civs.get(w.a);
    const b = civs.get(w.b);
    if (a) a.atWarCount++;
    if (b) b.atWarCount++;
    let fa = foeSet.get(w.a);
    if (!fa) { fa = []; foeSet.set(w.a, fa); }
    fa.push(w.b);
    let fb = foeSet.get(w.b);
    if (!fb) { fb = []; foeSet.set(w.b, fb); }
    fb.push(w.a);
  }
  // 战线扫描：渗透他国 / 本国被渗透（tiles 以 c.tiles.length 为准）
  let claimed = 0;
  for (let i = 0; i < eng.owner.length; i++) {
    const o = eng.owner[i];
    if (o >= 0) claimed++;
  }
  for (const i of eng.occSet) {
    const oc = eng.occCiv[i];
    const pusher = oc >= 0 ? civs.get(oc) : undefined;
    const defender = eng.owner[i] >= 0 ? civs.get(eng.owner[i]) : undefined;
    if (pusher) pusher.occPush++;
    if (defender && defender.id !== oc) defender.occLose++;
  }
  // 地缘扫描：盟友（联盟同席）/ 通商伙伴 / 敌国邻近度与敌国海军
  const allianceOfCiv = eng.allianceOfCiv.bind(eng);
  for (const m of civs.values()) {
    if (!m.alive) continue;
    const myAl = allianceOfCiv(m.id);
    if (myAl != null) {
      for (const o of civs.values()) {
        if (o.id === m.id || !o.alive) continue;
        if (allianceOfCiv(o.id) === myAl) m.allies++;
      }
    }
    for (const o of civs.values()) {
      if (o.id === m.id || !o.alive) continue;
      const rel = eng.rel.get(`${Math.min(m.id, o.id)}-${Math.max(m.id, o.id)}`) ?? 0;
      if (rel > 25) m.tradeFriends++;
    }
  }
  for (const m of civs.values()) {
    if (!m.alive) continue;
    const foes = foeSet.get(m.id);
    if (!foes) continue;
    for (const fid of foes) {
      const f = civs.get(fid);
      if (!f?.alive) continue;
      m.foeNavy += f.navy;
      if (m.capX >= 0 && f.capX >= 0) {
        const d = Math.hypot(f.capX - m.capX, f.capY - m.capY);
        if (d < m.foeDist) m.foeDist = d;
      }
    }
  }
  // 最强外国军队（威胁参照）
  let maxRivalArmy = 0;
  for (const m of civs.values()) if (m.alive && m.army > maxRivalArmy) maxRivalArmy = m.army;
  return { civs, ctx: { yearF: eng.yearF, crowding: claimed / eng.owner.length, aliveCivs, maxRivalArmy } };
}

const cl = (v: number, lo = -1.5, hi = 1.5) => (v < lo ? lo : v > hi ? hi : v);

/** 指标 → 32 维特征（写入 out 的前 CX_IN 位；返回 out 便于链式） */
export function featuresOf(m: CxMetrics, ctx: CxWorldCtx, prev: CxMetrics | undefined, out: Float32Array, off = 0): Float32Array {
  const a = out;
  const o = off;
  // —— 基础 24 维（v1 全量保留：偏置/人口/粮财/科技/领土/军备/战线/政体/威胁/世界）——
  a[o] = 1; // 偏置位
  a[o + 1] = cl(Math.log2(m.pop + 1) / 8 - 0.5);
  a[o + 2] = cl((m.pop / m.houseCap - 1) * 1.2);
  const dPop = prev ? m.pop - prev.pop : 0;
  a[o + 3] = cl((dPop / (m.pop + 30)) * 5);
  a[o + 4] = Math.tanh(((m.food / (m.pop + 1)) - 1) * 0.8);
  a[o + 5] = Math.tanh((m.gold / (m.pop + 1)) * 0.15 - 0.3);
  a[o + 6] = cl(Math.log2(m.knowledge + 1) / 8 - 0.5);
  a[o + 7] = (Math.min(m.techs, 50) / 50) * 2 - 1;
  a[o + 8] = m.researchOn ? 1 : -1;
  a[o + 9] = cl(Math.log2(m.tiles + 1) / 9 - 0.5);
  a[o + 10] = Math.tanh((m.army / (m.pop + 1)) * 2 - 0.5);
  a[o + 11] = cl((m.armed / (m.pop + 1)) * 2 - 1);
  a[o + 12] = m.atWarCount > 0 ? 1 : -1;
  a[o + 13] = (Math.min(m.atWarCount, 3) / 3) * 2 - 1;
  a[o + 14] = cl((m.occPush - m.occLose) / 20, -1, 1);
  a[o + 15] = cl((m.stability - 50) / 50, -1.2, 1.2);
  a[o + 16] = cl(Math.log2(m.culture + 1) / 7 - 0.5);
  a[o + 17] = cl((m.militarism - 50) / 50, -1.2, 1.2);
  a[o + 18] = (m.gov / 4) * 2 - 1;
  a[o + 19] = cl(Math.log2(m.infEra + 1) / 4 - 0.5);
  a[o + 20] = Math.tanh((ctx.maxRivalArmy - m.army) / (m.army + 20));
  a[o + 21] = cl(Math.log2(ctx.aliveCivs + 1) / 5 - 0.6);
  a[o + 22] = cl(ctx.crowding * 3 - 0.6, -0.6, 1.5);
  a[o + 23] = m.raceAggr * 2 - 1;
  // —— v2 地缘 8 维（超级决策网络新增输入面）——
  a[o + 24] = cl(Math.log2(m.navy + 1) / 2.6 - 0.4); // 海军实力（0→-0.4 / 5 艘→+0.55）
  a[o + 25] = cl(Math.log2(m.air + 1) / 2.6 - 0.4); // 空军实力
  a[o + 26] = Math.tanh((40 - m.foeDist) / 22); // 敌国邻近度（近敌压境 → +）
  a[o + 27] = cl(Math.log2(m.allies + 1) / 2 - 0.5); // 盟友网络
  a[o + 28] = cl(Math.log2(m.tradeFriends + 1) / 2.4 - 0.4); // 通商伙伴
  a[o + 29] = (Math.min(m.armament, 10) / 10) * 2 - 1; // 军备等级
  a[o + 30] = Math.tanh((m.foeNavy - m.navy) / (m.navy + 3)); // 敌国海军威胁差
  const dStab = prev ? m.stability - prev.stability : 0;
  a[o + 31] = cl(dStab / 25, -1, 1); // 稳定度趋势（early warning）
  return a;
}

/**
 * 适应度（两心跳之间的文明变化成绩单；量级 ~[-1.5, +1.5]）：
 *   人口增长为王（+）、领土/科技/财富为辅、战线推进为势、稳定度为底、
 *   饥荒与失地为罚。全部归一化——大小国同台可比（比的是「经营得好不好」）。
 */
export function rewardOf(m: CxMetrics, prev: CxMetrics): number {
  if (!m.alive) return -2; // 灭国：终局罚
  const dPop = m.pop - prev.pop;
  const dTiles = m.tiles - prev.tiles;
  const dTech = m.techs - prev.techs;
  const dGold = m.gold - prev.gold;
  const dOcc = (m.occPush - m.occLose) - (prev.occPush - prev.occLose);
  let r =
    1.2 * (dPop / (m.pop + 30)) * 5 +
    0.8 * (dTiles / (m.tiles + 40)) * 3 +
    0.6 * dTech +
    0.5 * Math.tanh(dGold / (m.gold + 50)) +
    0.4 * (dOcc / (m.tiles + 20)) * 4 +
    0.05 * (m.stability - 50) / 50;
  if (m.food <= 0 && dPop <= 0) r -= 0.4; // 饥荒且无增长
  if (dPop < -m.pop * 0.2) r -= 0.5; // 人口骤降（战损/饥荒）
  return cl(r, -2, 2);
}
