// ============ 真实地球世界模板（Natural Earth 10m 全分辨率烘焙基片） ============
// 借鉴 zhongnaoji 众脑纪的「真实地球」世界身份 —— 众脑纪的地图数据源：
//   海岸、湖泊、河流来自 Natural Earth（公有领域）；高程取 NASA 地球影像。
// 本模板同源同款：ne_10m_land（七大洲+大岛）+ ne_10m_minor_islands（2795 座小岛，
// 一座不缺）+ ne_10m_lakes（1355 个湖泊）+ NASA 地形高程图（分位阈值栅格化出
// 安第斯/落基/喜马拉雅/青藏/高加索/阿尔卑斯…的真实山脊）。
// 离线烘焙为静态 RLE 基片（earthData.ts，见 scripts/earth-bake.py），
// 运行时纯函数解码：同一颗真实地球逐位一致 —— 任何 seed、任何读档、零漂移。
// 温度/湿度气候场仍按纬度基线 + 海拔修正 + seed 噪声生成（仅覆盖层读数有种子味，
// 地形永不漂移）。
import { T } from './types';
import { W, H } from './constants';
import { fbm } from './noise';
import { EARTH_TERRAIN_RLE_B64 } from './earthData';

export interface EarthResult {
  terrain: Uint8Array<ArrayBuffer>;
  temp: Uint8Array<ArrayBuffer>;
  moist: Uint8Array<ArrayBuffer>;
}

/** 基片解码缓存（模块级单例 —— 纯数据，无 seed 依赖：真实地球只有一颗） */
let cachedBaseplate: Uint8Array<ArrayBuffer> | null = null;

function decodeEarthBaseplate(): Uint8Array<ArrayBuffer> {
  if (cachedBaseplate) return cachedBaseplate;
  const bin = atob(EARTH_TERRAIN_RLE_B64);
  const out = new Uint8Array(W * H);
  let p = 0;
  let i = 0;
  while (i < bin.length) {
    const run = bin.charCodeAt(i);
    const val = bin.charCodeAt(i + 1);
    out.fill(val, p, p + run);
    p += run;
    i += 2;
  }
  if (p !== W * H) throw new Error(`earth baseplate RLE length mismatch: ${p} != ${W * H}`);
  cachedBaseplate = out;
  return out;
}

/** 真实地球（256×160）：解码烘焙基片 + 纬度/海拔气候场。纯函数、逐位稳定。 */
export function generateEarth(_seed: number): EarthResult {
  const terrain = decodeEarthBaseplate().slice();
  const temp = new Uint8Array(W * H);
  const moist = new Uint8Array(W * H);
  const seed = _seed;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const t = terrain[i] as number;
      const lat = 90 - (y / H) * 180;
      const x2 = x;
      // 气候场（覆盖层与生态读数）：纬度基线 + 海拔修正 + 轻噪声（同 v1.15 公式）
      const elev = t === T.MOUNTAIN ? 0.16 : t === T.HILL ? 0.05 : 0;
      const tempF = Math.max(0, Math.min(1, 1 - Math.abs(lat) / 95 - elev + (fbm(x2 / 40 + 2, y / 40 + 6, seed + 555, 3) - 0.5) * 0.12));
      const a = Math.abs(lat);
      // 湿度：赤道 0.9 / 副热带 0.28 / 温带 0.62 / 亚极地 0.5（全球环流简化）
      const moistBase = a < 12 ? 0.88 : a < 33 ? 0.28 : a < 60 ? 0.62 : 0.5;
      const moistF = Math.min(1, Math.max(0, moistBase + (fbm(x2 / 30 + 8, y / 30 + 3, seed + 321, 3) - 0.5) * 0.3));
      temp[i] = Math.max(0, Math.min(255, Math.round((tempF + 0.08) * 165)));
      moist[i] = Math.max(0, Math.min(255, Math.round(moistF * 255)));
    }
  }

  return { terrain, temp, moist };
}
