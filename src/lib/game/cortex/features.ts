// ============ 文明皮层 · 特征提取与适应度（features） ============
// 态→策：把引擎原始状态压成 24 维归一化特征向量（全部落在 [-1.5, 1.5]），
// 以及把两个心跳之间的文明变化压成标量适应度（世代结算的「成绩单」）。
//
// 数据源约定：每心跳 ONE 次单位扫描 + ONE 次战争表扫描 + 一次国土归属扫描
// （W×H = 40960 格，实测 <0.1ms），绝不逐文明调用 getCivInfo（那是面板口径，
// 内部 O(units) 会被放大成 O(civs×units)）。
import type { GameEngine } from '../engine';
import { RACES } from '../types';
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
    });
  }
  // 单位扫描：常备军（job 2/3）与持械平民
  for (const u of eng.units) {
    if (u.dead || u.civ < 0) continue;
    const m = civs.get(u.civ);
    if (!m) continue;
    if (u.job === 2 || u.job === 3) m.army++;
    if (!u.boat && u.wep) m.armed++;
  }
  // 战争表扫描
  let aliveCivs = 0;
  for (const m of civs.values()) if (m.alive) aliveCivs++;
  for (const w of eng.warData.values()) {
    const a = civs.get(w.a);
    const b = civs.get(w.b);
    if (a) a.atWarCount++;
    if (b) b.atWarCount++;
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
  // 最强外国军队（威胁参照）
  let maxRivalArmy = 0;
  for (const m of civs.values()) if (m.alive && m.army > maxRivalArmy) maxRivalArmy = m.army;
  return { civs, ctx: { yearF: eng.yearF, crowding: claimed / eng.owner.length, aliveCivs, maxRivalArmy } };
}

const cl = (v: number, lo = -1.5, hi = 1.5) => (v < lo ? lo : v > hi ? hi : v);

/** 指标 → 24 维特征（写入 out 的前 CX_IN 位；返回 out 便于链式） */
export function featuresOf(m: CxMetrics, ctx: CxWorldCtx, prev: CxMetrics | undefined, out: Float32Array, off = 0): Float32Array {
  const a = out;
  const o = off;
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
