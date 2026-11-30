// ============ Apollo 主色板（The Human Box 移植） ============
// 46 色：六条色相梯（每梯 6 阶）+ 一条灰梯（10 阶）—— AdamCYounis 的 Apollo 色板。
// 阶层越暗色相越偏移（绿向蓝、红向梅红）—— 平涂精灵因此读起来像「画的」而非「染的」。
// 精灵以色板下标存色，天然不可能带出色板外的颜色。
// 来源：thehumanbox (MIT) apps/web/src/game/render/pixel-art/palette.ts

export const PALETTE_HEX = [
  '172038', '253a5e', '3c5e8b', '4f8fba', '73bed3', 'a4dddb', // blue 0-5
  '19332d', '25562e', '468232', '75a743', 'a8ca58', 'd0da91', // green 0-5
  '4d2b32', '7a4841', 'ad7757', 'c09473', 'd7b594', 'e7d5b3', // tan 0-5
  '341c27', '602c2c', '884b2b', 'be772b', 'de9e41', 'e8c170', // gold 0-5
  '241527', '411d31', '752438', 'a53030', 'cf573c', 'da863e', // red 0-5
  '1e1d39', '402751', '7a367b', 'a23e8c', 'c65197', 'df84a5', // plum 0-5
  '090a14', '10141f', '151d28', '202e37', '394a50', '577277', // grey 0-5
  '819796', 'a8b5b2', 'c7cfcc', 'ebede9',                       // grey 6-9
] as const

/** `[r, g, b]` per palette index; index 0 = transparent. */
export const PALETTE_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  ...PALETTE_HEX.map(
    (h) => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)] as const,
  ),
]

/** `#rrggbb` for a palette index. */
export const hexOf = (index: number): string => `#${PALETTE_HEX[index - 1]}`

/** Palette indexes by name: each ramp runs from 0 (darkest) upward. */
export const C = {
  blue0: 1, blue1: 2, blue2: 3, blue3: 4, blue4: 5, blue5: 6,
  green0: 7, green1: 8, green2: 9, green3: 10, green4: 11, green5: 12,
  tan0: 13, tan1: 14, tan2: 15, tan3: 16, tan4: 17, tan5: 18,
  gold0: 19, gold1: 20, gold2: 21, gold3: 22, gold4: 23, gold5: 24,
  red0: 25, red1: 26, red2: 27, red3: 28, red4: 29, red5: 30,
  plum0: 31, plum1: 32, plum2: 33, plum3: 34, plum4: 35, plum5: 36,
  grey0: 37, grey1: 38, grey2: 39, grey3: 40, grey4: 41, grey5: 42,
  grey6: 43, grey7: 44, grey8: 45, grey9: 46,
} as const

/** The outline of every drawn sprite: the darkest warm tone, never pure black. */
export const INK = C.gold0
export const INK_HEX = hexOf(INK)

/** 常用快表：css 颜色串（烘焙时免拼接） */
export const CSS: Record<number, string> = {}
for (let i = 1; i <= 46; i++) CSS[i] = hexOf(i)

// ---------------------------------------------------------------------------
// —— 色彩运算（王国染色 / 谱系漂移共用） ——

type Rgb = readonly [number, number, number]

/** 一种材质的四阶：高光 / 受光 / 阴影 / 深影（Apollo 梯段采样或派生）。 */
export type Ramp4 = readonly [number, number, number, number]

/** 把任意 rgb 往 INK 方向压暗三分之一（THB deepen —— 衣料阴影阶的标准做法）。 */
export function deepen(rgb: Rgb): Rgb {
  const ink = PALETTE_RGB[INK]
  return [
    Math.round(rgb[0] + (ink[0] - rgb[0]) / 3),
    Math.round(rgb[1] + (ink[1] - rgb[1]) / 3),
    Math.round(rgb[2] + (ink[2] - rgb[2]) / 3),
  ]
}

/** 把任意 rgb 提亮（向暖白靠拢；t=0 原色, t=1 全白）。 */
export function lighten(rgb: Rgb, t = 0.22): Rgb {
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * t),
    Math.round(rgb[1] + (244 - rgb[1]) * t),
    Math.round(rgb[2] + (228 - rgb[2]) * t),
  ]
}

/** 王国色 → 衣料三阶 ramp（受光/本色/阴影）：THB DYES 的运行时等价物。 */
export function garmentRamp(civColor: Rgb): { cloth: Rgb[]; legs: Rgb[]; accent: Rgb } {
  const cloth = [lighten(civColor, 0.24), civColor, deepen(civColor)]
  // 裤装：同色系压暗降饱和（衣主裤次 —— 王国色在躯干最饱满）
  const legs = [deepen(cloth[2]), deepen(deepen(civColor))]
  // 点缀色：金色（与任意王国色都成立的高光点 —— 徽标/腰带/滚边）
  const accent: Rgb = [232, 193, 112]
  return { cloth, legs, accent }
}

export const css = (c: Rgb): string => `rgb(${c[0]},${c[1]},${c[2]})`

// ---------------------------------------------------------------------------
// —— 建筑材质梯（ROOF/WALL —— THB 同款；本轮建筑不动，先入库存档） ——

export type Ramp = readonly [number, number, number, number]

export const ROOF = {
  tile: [C.red5, C.red4, C.red3, C.red2],
  straw: [C.gold5, C.gold4, C.gold3, C.gold2],
  slate: [C.blue3, C.blue2, C.blue1, C.blue0],
  moss: [C.green4, C.green3, C.green2, C.green1],
  wood: [C.tan2, C.tan1, C.tan0, C.gold0],
  stone: [C.grey7, C.grey6, C.grey5, C.grey4],
  hide: [C.tan4, C.tan3, C.tan2, C.tan1],
  plum: [C.plum3, C.plum2, C.plum1, C.plum0],
  copper: [C.blue5, C.blue4, C.grey5, C.grey4],
  dark: [C.grey5, C.grey4, C.grey3, C.grey2],
  snow: [C.grey9, C.grey9, C.grey8, C.grey7],
} as const satisfies Record<string, Ramp>

export const WALL = {
  plaster: [C.tan5, C.tan4, C.tan4, C.tan3],
  daub: [C.tan5, C.tan4, C.tan3, C.tan2],
  wood: [C.tan3, C.tan2, C.tan1, C.tan0],
  stone: [C.grey8, C.grey7, C.grey6, C.grey5],
  darkStone: [C.grey7, C.grey6, C.grey5, C.grey4],
  brick: [C.red4, C.red3, C.red3, C.red2],
  darkBrick: [C.red3, C.red2, C.red2, C.red1],
  sand: [C.gold5, C.tan4, C.tan3, C.tan2],
  white: [C.grey9, C.grey9, C.grey8, C.grey7],
  concrete: [C.grey8, C.grey7, C.grey6, C.grey5],
  steel: [C.grey7, C.grey6, C.grey5, C.grey4],
  glass: [C.blue5, C.blue4, C.blue3, C.blue2],
  night: [C.grey5, C.grey4, C.grey3, C.grey2],
  ice: [C.grey9, C.blue5, C.blue4, C.blue3],
  turf: [C.green4, C.green3, C.green2, C.green1],
} as const satisfies Record<string, Ramp>
