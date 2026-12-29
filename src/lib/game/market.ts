// ============ 商品市场经济层（借鉴 zhongnaoji 众脑纪的市场/物价/供需体系） ============
// 四商品（粮/铁/木/货）：每国按产业禀赋产出供给、按人口军备产生需求——
// 本国价 vs 世界价的价格差驱动商队套利（低买高卖），缺货触发 Chronicle 警讯与稳定压力。
// 全部纯函数（引擎侧由 marketTick 每 120 tick 驱动；读档字段缺失走缺省重算，零迁移）。
import { T } from './types';

/** 商品定义：名称 / 基准价 / 一句话描述（经济面板与 Chronicle 用） */
export const GOODS = ['粮', '铁', '木', '货'] as const;
export const GOOD_BASE = [1.0, 2.2, 1.5, 1.0];
export const GOOD_DESC = [
  '五谷杂粮——人口的根本，饥荒的解药',
  '铁料军械——军队的骨头，战争的命脉',
  '木材砖石——营造的骨架，扩张的原料',
  '百货手工——市井的繁华，文明的体面',
];
export const GOOD_N = GOODS.length;

/** 供需 → 价格：需求越超过供给价越高（弹性 0.45 温和收敛；供需皆平平基准价）
 *  供给 = 0 时价格触顶（战时铁荒/围城粮荒的世界市况） */
export function priceOf(supply: number, demand: number, base: number): number {
  const s = Math.max(0.5, supply);
  const d = Math.max(0.5, demand);
  const ratio = d / s;
  const p = base * Math.pow(ratio, 0.45);
  return Math.max(base * 0.5, Math.min(base * 3.2, p));
}

/** 商队套利：在两市场间挑选价差最大的商品（确定性选择，不吃 rng 流——parity 与
 *  既有黄金账目测试零扰动）。返回 [商品索引, 净利] 或 null（无套利空间） */
export function arbitrageOf(homePrice: number[] | undefined, awayPrice: number[] | undefined, volume: number): [number, number] | null {
  if (!homePrice || !awayPrice) return null;
  let best = -1;
  let bestSpread = 0.3; // 最低价差门槛（免得为碎价差跑商）
  for (let g = 0; g < GOOD_N; g++) {
    const spread = (awayPrice[g] ?? GOOD_BASE[g]) - (homePrice[g] ?? GOOD_BASE[g]);
    if (spread > bestSpread) { bestSpread = spread; best = g; }
  }
  if (best < 0) return null;
  const profit = Math.round(volume * bestSpread);
  return profit > 0 ? [best, profit] : null;
}

/** 供给计算的领土资源底账：森林出木、山地丘陵出铁苗（逐格清点——王国领土数百格，
 *  每 120 tick 一次的 O(领土) 清点可忽略） */
export function territorySupply(tiles: number[] | undefined, terrain: Uint8Array<ArrayBuffer>): { wood: number; iron: number } {
  let wood = 0;
  let iron = 0;
  if (tiles) {
    for (const i of tiles) {
      const t = terrain[i];
      if (t === T.FOREST) wood += 0.45;
      else if (t === T.MOUNTAIN) iron += 0.35;
      else if (t === T.HILL) iron += 0.15;
    }
  }
  return { wood: Math.round(wood * 10) / 10, iron: Math.round(iron * 10) / 10 };
}
