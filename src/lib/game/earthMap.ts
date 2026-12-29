// ============ 真实地球世界模板（借鉴 zhongnaoji 众脑纪的「真实地球」世界身份） ============
// 用经纬度地理基元（大陆椭圆 + 海盆刻蚀 + 山系折线 + 沙漠/雨林/沼泽涂装）在 256×160 格上
// 栅格化出可辨认的地球：七大洲轮廓 + 主要岛屿 + 真实山系（安第斯/落基/喜马拉雅/乌拉尔…）
// + 纬度气候带（赤道雨林 / 副热带荒漠带 / 温带草原 / 针叶林带 / 极地雪原）。
// 全部纯函数（仅 seed 扰动海岸细节与山麓散布）—— 同 seed 逐位一致，读档重算零漂移。
import { T } from './types';
import { W, H } from './constants';
import { fbm } from './noise';

/** 椭圆陆地基元：[中心经度, 中心纬度, 经度半径, 纬度半径] */
type Blob = [number, number, number, number];
/** 山系折线：经纬度顶点串（沿线描绘山脊，两侧山麓） */
type Range = [number, number][];

// ---------- 大陆与大陆级板块（椭圆并集） ----------
const LAND: Blob[] = [
  // —— 北美洲 ——
  [-152, 64, 8, 5],        // 阿拉斯加
  [-125, 62, 12, 8],       // 加拿大西北
  [-95, 60, 15, 8],        // 加拿大中部（哈德逊湾稍后刻蚀）
  [-100, 39, 14, 7],       // 美国本土
  [-75, 50, 8, 6],         // 加拿大东南 / 五大湖 - 拉布拉多
  [-103, 24, 6, 6],        // 墨西哥高原
  [-96, 17, 3.5, 3.5],     // 墨西哥南部
  [-92, 15, 3, 2.5],       // 中美洲（危地马拉段）
  [-85, 12, 3, 2.5],       // 中美洲（尼加拉瓜段）
  [-42, 72, 13, 9],        // 格陵兰
  // —— 南美洲 ——
  [-62, -5, 16, 12],       // 北部（哥伦比亚-委内瑞拉-圭亚那）
  [-50, -10, 8, 10],       // 巴西东部隆起
  [-66, -28, 7, 12],       // 南锥（阿根廷-智利）
  [-70, -45, 4, 8],        // 巴塔哥尼亚尖
  // —— 非洲 ——
  [12, 20, 24, 12],        // 北非（撒哈拉台地）
  [-10, 12, 12, 9],        // 西非凸出
  [38, 8, 8, 8],           // 东非高原（含埃塞俄比亚）
  [20, -12, 12, 14],       // 中南非高原
  [25, -28, 8, 7],         // 南部（卡拉哈里-开普）
  // —— 欧洲 ——
  [-4, 40, 5, 4],          // 伊比利亚
  [8, 47, 8, 6],           // 法兰西-中欧
  [30, 50, 12, 7],         // 东欧平原（乌克兰-伏尔加）
  [15, 63, 6, 8],          // 斯堪的纳维亚
  [26, 62, 6, 5],          // 芬兰-卡累利阿
  [25, 42, 8, 5],          // 巴尔干
  [14, 42, 2.5, 5],        // 亚平宁（意大利靴）
  [-2, 54, 3, 5],          // 不列颠
  [-8, 53.5, 2, 2.5],      // 爱尔兰
  // —— 亚洲 ——
  [46, 28, 11, 8],          // 中东（伊朗高原-美索不达米亚）
  [47, 22, 7, 6],          // 阿拉伯半岛
  [42, 39, 8, 4],          // 安纳托利亚-高加索
  [78, 21, 8, 9],          // 印度次大陆
  [102, 15, 7, 8],         // 中南半岛
  [108, 33, 13, 9],        // 中国东部
  [88, 34, 8, 7],          // 青藏高原（西藏-青海-羌塘）
  [99, 26, 6, 5],          // 中南半岛北部（缅甸-云南-老挝）
  [68, 48, 12, 8],         // 哈萨克-中亚草原
  [95, 62, 30, 12],        // 西伯利亚
  [140, 58, 15, 10],       // 远东（阿穆尔-外东北）
  [160, 55, 6, 7],         // 堪察加
  [139, 37, 2.5, 6],       // 日本本州
  [133, 33.5, 2, 3],       // 日本九州-四国
  [127, 37.5, 2, 3],       // 朝鲜半岛
  [-18, 65, 4, 3],         // 冰岛
  [-55, 48, 3, 3],         // 纽芬兰
  [18, 78, 5, 3],          // 斯瓦尔巴
  // —— 大洋洲与主要岛屿 ——
  [134, -25, 18, 11],      // 澳大利亚
  [147, -42, 3, 2],        // 塔斯马尼亚
  [172, -42, 2.5, 5],      // 新西兰北岛
  [168, -45, 2, 3.5],      // 新西兰南岛
  [47, -19, 3, 7],         // 马达加斯加
  [101, -1, 5, 3.5],       // 苏门答腊
  [110, -7, 6, 1.8],       // 爪哇
  [114, 0.5, 5, 4],        // 加里曼丹
  [121, -2, 2.5, 3],       // 苏拉威西
  [142, -5, 7, 4],         // 新几内亚
  [122, 12, 3, 6],         // 菲律宾
  [80.5, 7.5, 1.5, 2],     // 斯里兰卡
  [-79, 21.5, 5, 1.5],     // 古巴
  [-71, 19, 3, 2],         // 海地-伊斯帕尼奥拉
  [121, 23.5, 1.5, 2],     // 台湾
];

// ---------- 海盆与内海刻蚀（在陆地之后蚀出水面） ----------
const CARVE: Blob[] = [
  [-85, 59, 5.5, 5],       // 哈德逊湾
  [15, 34.5, 16, 3.5],     // 地中海东部
  [2, 38, 7, 3],            // 地中海西部
  [34, 43, 5, 3],           // 黑海
  [50.5, 42, 3.5, 3],       // 里海
  [52, 27.5, 4, 2.5],       // 波斯湾
  [36.5, 23, 2.5, 1.2],     // 红海北段
  [38, 19, 2.5, 1.2],       // 红海中段
  [40.5, 15, 2, 1.2],       // 红海南段
  [19.5, 58.5, 4, 2.8],     // 波罗的海
  [-90, 25, 6, 4],          // 墨西哥湾
  [-84, 45.5, 4, 2],        // 五大湖
  [89, 12, 6, 7],           // 孟加拉湾
  [133, 39, 4, 3.5],        // 日本海
  [128, 40, 2, 2],          // 黄海北部
  [55, 8, 3, 4],            // 阿拉伯海近岸（保印度西海岸缺口）
];

// ---------- 山系（折线描脊；两侧自动山麓丘陵） ----------
const RANGES: Range[] = [
  [[-80, 2], [-77, -10], [-70, -25], [-68, -40], [-70, -52]],              // 安第斯
  [[-118, 33], [-110, 40], [-112, 50], [-118, 60]],                          // 落基山
  [[-84, 34], [-80, 38], [-74, 44]],                                         // 阿巴拉契亚
  [[-8, 32], [0, 34], [8, 34]],                                              // 阿特拉斯
  [[6, 45], [11, 46], [14, 46]],                                             // 阿尔卑斯
  [[20, 48], [26, 47]],                                                      // 喀尔巴阡
  [[40, 42], [47, 42]],                                                      // 高加索
  [[46, 33], [52, 36]],                                                      // 扎格罗斯
  [[58, 52], [60, 62], [64, 68]],                                            // 乌拉尔
  [[85, 49], [92, 50]],                                                      // 阿尔泰
  [[74, 35], [82, 29], [88, 28], [94, 29]],                                  // 喜马拉雅
  [[72, 42], [80, 43], [88, 43]],                                            // 天山
  [[128, 65], [140, 66]],                                                    // 维尔霍扬斯克
  [[146, -38], [150, -33], [153, -28]],                                       // 大分水岭
  [[28, -31], [25, -30]],                                                    // 德拉肯斯
  [[8, 61], [12, 66], [18, 69]],                                             // 斯堪的纳维亚山脉
  [[137, -5], [145, -6]],                                                    // 新几内亚高地
  [[168, -44], [171, -42]],                                                  // 新西兰南阿尔卑斯
];

// ---------- 荒漠涂装（在草地之上重绘沙地） ----------
const DESERT: Blob[] = [
  [10, 23, 22, 9],    // 撒哈拉
  [48, 23, 7, 6],     // 阿拉伯沙漠
  [105, 43, 9, 4],    // 戈壁
  [83, 39, 5, 2.5],   // 塔克拉玛干
  [72, 26, 3.5, 3],   // 塔尔
  [21, -24, 5, 4],    // 卡拉哈里
  [131, -25, 11, 6],  // 澳洲内陆
  [-70, -23, 2, 4],   // 阿塔卡马
  [-116, 38, 5, 3],   // 美国西南（内华达-亚利桑那）
  [60, 40, 5, 3],     // 卡拉库姆
];

// ---------- 热带雨林涂装（重绘森林） ----------
const RAINFOREST: Blob[] = [
  [-62, -5, 14, 7],   // 亚马逊
  [22, 0, 9, 6],      // 刚果
  [100, 0, 8, 5],     // 巽他群岛-马来
  [-85, 12, 3, 2.5],  // 中美洲
  [0, 7, 6, 2.5],     // 几内亚湾雨林
];

// ---------- 沼泽涂装 ----------
const SWAMP: Blob[] = [
  [-57, -17, 3, 2],   // 潘塔纳尔
  [-81, 26, 2, 1.5],  // 大沼泽地
  [90, 23, 3, 2],     // 恒河三角洲
  [31, 4, 4, 2.5],    // 苏丹草原湿地（尼罗沼泽）
];

// ---------- 纬度气候带（真实地球的大尺度环流简化） ----------
/** 荒漠带（副热带高压下沉带 ±20-33°）：撒哈拉/阿拉伯/澳洲……的纬度学根源 */
const inDesertLat = (lat: number): boolean => {
  const a = Math.abs(lat);
  return (a >= 19 && a <= 33) || (a >= 19 && a <= 33);
};

const inEllipse = (lon: number, lat: number, b: Blob, wob: number): boolean => {
  const dx = (lon - b[0]) / b[2];
  const dy = (lat - b[1]) / b[3];
  return dx * dx + dy * dy <= 1 + wob;
};

/** 折线段的地理距离近似（等距圆柱投影下经度 × cos(平均纬) 校正） */
const segDist = (lon: number, lat: number, x1: number, y1: number, x2: number, y2: number): number => {
  const cosL = Math.cos((((y1 + y2) / 2) * Math.PI) / 180);
  // 顶点在 ±180 附近的经度环绕处理（白令海峡两岸互不粘连）
  const wrap = (a: number): number => (a > 90 ? a - 360 : a < -90 ? a + 360 : a);
  const ax = wrap(x1) * cosL, bx = wrap(x2) * cosL, px = wrap(lon) * cosL, py = lat;
  const vx = bx - ax, vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? ((px - ax) * vx + (py - y1) * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = px - (ax + t * vx), dy = py - (y1 + t * vy);
  return Math.hypot(dx, dy);
};

export interface EarthResult {
  terrain: Uint8Array<ArrayBuffer>;
  temp: Uint8Array<ArrayBuffer>;
  moist: Uint8Array<ArrayBuffer>;
}

/** 栅格化真实地球（256×160）。纯函数：同 seed 逐位一致。 */
export function generateEarth(seed: number): EarthResult {
  const terrain = new Uint8Array(W * H);
  const temp = new Uint8Array(W * H);
  const moist = new Uint8Array(W * H);
  // 海岸摆动预算：每格 ±0.18 的椭圆膨胀/收缩噪声（碎出真实海岸线的犬牙交错而不毁大陆轮廓）
  const wobAt = (x: number, y: number): number => (fbm(x / 7 + 3, y / 7 + 8, seed + 41, 2) - 0.5) * 0.36;

  const lonOf = (x: number): number => (x / W) * 360 - 180;
  const latOf = (y: number): number => 90 - (y / H) * 180;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const lon = lonOf(x);
      const lat = latOf(y);
      const wob = wobAt(x, y);

      // 1) 陆地并集判定（南极大陆按纬度带整体成陆）
      let land = false;
      if (lat < -66 || (lat < -63 && lon > -75 && lon < -25)) land = true; // 南极大陆 + 南极半岛
      for (const b of LAND) {
        if (inEllipse(lon, lat, b, wob)) { land = true; break; }
      }
      // 2) 海盆刻蚀（陆地后置减法）
      if (land) {
        for (const c of CARVE) {
          if (inEllipse(lon, lat, c, -wob * 0.7)) { land = false; break; }
        }
      }

      let t: number;
      if (!land) {
        t = T.DEEP;
      } else {
        // 3) 陆地默认草地，随后按涂装层级覆盖
        t = T.GRASS;
        // 极地雪被：南极全境（含半岛）；格陵兰主体（西经 58-18 的高纬陆地带 = 格陵兰 + 巴芬岛群）；
        // 北纬 72+ 其余极岛带以噪声斑驳落雪（埃尔斯米尔/斯瓦尔巴的碎雪原）
        if (lat < -63 || (lat > 62 && lon > -58 && lon < -18)) {
          t = T.SNOW;
        } else if (lat > 72 && fbm(x / 5 + 11, y / 5 + 4, seed + 91, 2) > 0.42) {
          t = T.SNOW;
        }
        // 荒漠带：副热带 + 涂装椭圆（纬度带是「学的根源」，涂装是「形的边界」）
        if (t === T.GRASS) {
          let desert = false;
          for (const d of DESERT) {
            if (inEllipse(lon, lat, d, wob * 0.5)) { desert = true; break; }
          }
          if (desert || (inDesertLat(lat) && fbm(x / 9 + 21, y / 9 + 13, seed + 17, 3) > 0.62)) t = T.SAND;
        }
        // 雨林涂装 + 赤道带
        if (t === T.GRASS || t === T.SAND) {
          let rain = false;
          for (const rf of RAINFOREST) {
            if (inEllipse(lon, lat, rf, wob * 0.5)) { rain = true; break; }
          }
          if (rain) t = T.FOREST;
          else if (t === T.GRASS && Math.abs(lat) < 10 && fbm(x / 8 + 31, y / 8 + 7, seed + 55, 2) > 0.42) t = T.FOREST;
        }
        // 针叶林带（北纬 50-66 的林海）
        if (t === T.GRASS && lat > 50 && lat < 66 && fbm(x / 10 + 5, y / 10 + 9, seed + 71, 3) > 0.40) t = T.FOREST;
        // 沼泽涂装
        if (t === T.GRASS) {
          for (const s of SWAMP) {
            if (inEllipse(lon, lat, s, wob * 0.4)) { t = T.SWAMP; break; }
          }
        }
        // 4) 山系：折线脊线 → 山地，脊侧 1.5° 内 → 丘陵
        let bestDist = Infinity;
        for (const rg of RANGES) {
          for (let k = 0; k < rg.length - 1; k++) {
            const dd = segDist(lon, lat, rg[k][0], rg[k][1], rg[k + 1][0], rg[k + 1][1]);
            if (dd < bestDist) bestDist = dd;
          }
        }
        if (bestDist < 1.1) t = T.MOUNTAIN;
        else if (bestDist < 2.6) t = t === T.SNOW ? T.SNOW : T.HILL;
        // 山麓散丘（山系之外的零星丘陵 —— fbm 门）
        if (t === T.GRASS && fbm(x / 13 + 17, y / 13 + 3, seed + 33, 2) > 0.66) t = T.HILL;
      }
      terrain[i] = t;

      // 5) 气候场（供温度/湿度覆盖层与生态读数：纬度基线 + 海拔修正 + 噪声）
      const elev = t === T.MOUNTAIN ? 0.16 : t === T.HILL ? 0.05 : 0;
      const tempF = Math.max(0, Math.min(1, 1 - Math.abs(lat) / 95 - elev + (fbm(x / 40 + 2, y / 40 + 6, seed + 555, 3) - 0.5) * 0.12));
      const a = Math.abs(lat);
      // 湿度：赤道 0.9 / 副热带 0.28 / 温带 0.62 / 亚极地 0.5（伊尼里效应的全球环流简化）
      const moistBase = a < 12 ? 0.88 : a < 33 ? 0.28 : a < 60 ? 0.62 : 0.5;
      const moistF = Math.min(1, Math.max(0, moistBase + (fbm(x / 30 + 8, y / 30 + 3, seed + 321, 3) - 0.5) * 0.3));
      temp[i] = Math.max(0, Math.min(255, Math.round((tempF + 0.08) * 165)));
      moist[i] = Math.max(0, Math.min(255, Math.round(moistF * 255)));
    }
  }

  // 6) 浅海圈层：陆地 2 格内的深海降为浅滩（大陆架观感 + 海岸泡沫带）
  const landMask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (terrain[i] >= T.SAND) landMask[i] = 1;
  const dilate = (src: Uint8Array<ArrayBuffer>, r: number): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (src[y * W + x]) { out[y * W + x] = 1; continue; }
        let hit = 0;
        for (let dy = -r; dy <= r && !hit; dy++) {
          for (let dx = -r; dx <= r && !hit; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            if (src[yy * W + xx]) hit = 1;
          }
        }
        out[y * W + x] = hit;
      }
    }
    return out;
  };
  const shelf = dilate(landMask, 2);
  for (let i = 0; i < W * H; i++) {
    if (terrain[i] === T.DEEP && shelf[i]) terrain[i] = T.WATER;
  }

  return { terrain, temp, moist };
}
