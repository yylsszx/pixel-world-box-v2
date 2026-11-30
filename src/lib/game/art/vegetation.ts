// ============ THB 植被精灵（vegetation-sprites.ts 整组移植） ============
// 9 种树 + 仙人掌 + 灌木：字母网格 + 专属调色（THB 独立植被色板，与 Apollo 和谐）。
// 冠层为生成式块簇（左上受光），主干手绘 —— 15-18px 宽 × 17px 高的成树，
// 与 16px 人形同舞台。季节物种调度：春（返青+桦）/夏（盛绿密冠）/秋（红金双种群）/
// 冬（秃枝+常绿松）。来源：thehumanbox (MIT) vegetation-sprites.ts。

import { bakeGrid, type Grid, type GridPalette } from './grid'

// —— THB 植被色板（art-palette.ts 取色，字面量移植） ——
const PAL: GridPalette = {
  k: '#2b2117', // INK
  H: '#92a454', // LEAF_HIGHLIGHT
  L: '#6a8344', // FOREST.light
  M: '#4f6838', // FOREST.mid
  D: '#3d5230', // FOREST.dark
  X: '#2a3a24', // LEAF_DEEP
  '1': '#608058', '2': '#466446', '3': '#324c38', '4': '#22362a', // PINE
  '5': '#aab260', '6': '#8c984e', '7': '#6c7c3e', '8': '#4e5e30', // BIRCH
  a: '#de8c54', r: '#c4683e', R: '#a84a2c', q: '#76301e', Q: '#542218', // AUTUMN_RED
  e: '#eccb6e', y: '#d6ae4e', Y: '#b88a36', u: '#8a6024', U: '#62421c', // AUTUMN_GOLD
  g: '#8f9c55', G: '#6b7f3f', // GRASS light/lush
  w: '#eceee4', // SNOW.lit（桦干）
  m: '#3c352e', // BIRCH_MARK
  t: '#8e6642', T: '#6e4d30', b: '#4e3622', // BARK lit/mid/shade
}

// —— 网格（THB 原版字节级移植；行宽对齐由 rows 校验器把守） ——

/** 阔绿橡树 15×17 */
const OAK: Grid = [
  '.....kkkkk.....',
  '....kHHLLLkkk..',
  '..kkHHLLLMMMDk.',
  '.kHLLMLLMDDDHLk',
  'kHHHHLMMDHHHLLk',
  'kHHHLLMDLHLLLMk',
  'kHLLLDHHHMMLMMk',
  'kLLLDHHHLLLMMMk',
  'kLLMHHLLLMMMMDk',
  'kMMMHLLLMMMDDDk',
  'kMMDLLLMMMDDDDk',
  'kXXDDMMMMDDDDXk',
  '.kkXXMXXXXXXXk.',
  '...kkXbbbkkkk..',
  '.....ktTbk.....',
  '....kttTbbk....',
  '.....kkkkk.....',
]

/** 密暗橡树 18×17 */
const OAK_DENSE: Grid = [
  '......kkkkkkkk....',
  '...kkkHLLMHHHLkk..',
  '..kHHLLLMHHLLLLMk.',
  '.kHHLLLMLLMLLLMMk.',
  '.kLMMMMDHHHMDMMMDk',
  'kHHHHLDHHHLLLMDDDk',
  '.kHHLLHHLLLLDDHDDk',
  '.kLLLMHMMLMMHHLLk.',
  '.kLLMDMHHDDDHLLLMk',
  'kLLMMHHHLLMHLLMMMk',
  '.kMMMHLLLMMDLMMMDk',
  '.kXMDLLLMMMDMMMDXk',
  '..kXXLXMXXXDXXXXk.',
  '...kkkkXbbbXkkkk..',
  '.......ktTbk......',
  '......kttTbbk.....',
  '.......kkkkk......',
]

/** 常绿松 11×17 */
const PINE: Grid = [
  '.....k.....',
  '....k1k....',
  '....k1k....',
  '...k234k...',
  '...k134k...',
  '..k12344k..',
  '..k22344k..',
  '..k12344k..',
  '..k12344k..',
  '.k2223444k.',
  'k233344444k',
  '.k1223444k.',
  'k222234444k',
  'k233344444k',
  '.kkkTbkkkk.',
  '...kTbk....',
  '....kk.....',
]

/** 暗针叶松 11×16 */
const PINE_BOREAL: Grid = [
  '....kk.....',
  '...k13k....',
  '...k13k....',
  '..k3444k...',
  '..k134k....',
  '..k1334k...',
  '.k334444k..',
  '..k12344k..',
  '.k123344k..',
  '.k223344k..',
  'k1223444k..',
  'k12233444k.',
  'k333344444k',
  '.kkkTbkkkk.',
  '...kTbk....',
  '....kk.....',
]

/** 白桦 13×17 */
const BIRCH: Grid = [
  '.....kkk.....',
  '....k566k....',
  '...k56667kk..',
  '..k67778885k.',
  '.k5566855566k',
  'k55666556667k',
  'k56678676677k',
  '.k678556877k.',
  '.k7756667788k',
  '.k7866777888k',
  '.k8867778888k',
  '..k67wm8888k.',
  '...kkwwkkkk..',
  '....kwmk.....',
  '....kwmk.....',
  '....kwwk.....',
  '.....kk......',
]

/** 秋红橡 15×17 */
const AUTUMN_RED: Grid = [
  '.....kkkkk.....',
  '....kaarrrkkk..',
  '..kkaarrrRRRqk.',
  '.karrRrrRqqqark',
  'kaaaarRRqaaarrk',
  'kaaarrRqrarrrRk',
  'karrrqaaaRRrRRk',
  'krrrqaaarrrRRRk',
  'krrRaarrrRRRRqk',
  'kRRRarrrRRRqqqk',
  'kRRqrrrRRRqqqqk',
  'kQQqqRRRRqqqqQk',
  '.kkQQRQQQQQQQk.',
  '...kkQbbbkkkk..',
  '.....ktTbk.....',
  '....kttTbbk....',
  '.....kkkkk.....',
]

/** 秋金橡 15×17 */
const AUTUMN_GOLD: Grid = [
  '.....kkkkk.....',
  '....keeyyykkk..',
  '..kkeeyyyYYYuk.',
  '.keyyYyyYuuueyk',
  'keeeeyYYueeeyyk',
  'keeeyyYuyeyyyYk',
  'keyyyueeeYYyYYk',
  'kyyyueeeyyyYYYk',
  'kyyYeeyyyYYYYuk',
  'kYYYeyyyYYYuuuk',
  'kYYuyyyYYYuuuuk',
  'kUUuuYYYYuuuuUk',
  '.kkUUYUUUUUUUk.',
  '...kkUbbbkkkk..',
  '.....ktTbk.....',
  '....kttTbbk....',
  '.....kkkkk.....',
]

/** 冬季秃树 12×14 */
const BARE: Grid = [
  '..kk....kk..',
  '.ktk...ktk..',
  '.ktk..ktbk..',
  '..ktk.ktk...',
  '..ktkkTbk...',
  '...ktTbk.kk.',
  '.kkktTbkktk.',
  'ktTktTbktbk.',
  '.kkkktTbkk..',
  '....ktTbk...',
  '....ktTbk...',
  '....ktTbk...',
  '...kktTbkk..',
  '...kkkkkkk..',
]

/** 荒漠仙人掌 8×10 */
export const CACTUS: Grid = [
  '...kk...',
  '.kkkLk..',
  'kgkgDk..',
  'kgkLDkkk',
  'kgLLDkLk',
  '.kkkLLDk',
  '..kgLDDk',
  '..kgLDk.',
  '..kgLDk.',
  '..kkkkk.',
]

/** 低矮灌木 7×6 */
export const SHRUB: Grid = [
  '...kk..',
  '.kkHHk.',
  'kHLMMMk',
  'kLMDXXk',
  'kDXXXXk',
  '.kkkkk.',
]

/** 冬季积雪松（松 + 枝头雪线：'w' 落在冠层上沿）11×17 */
const PINE_SNOW: Grid = [
  '.....w.....',
  '....kwk....',
  '....k1k....',
  '...k2wk....',
  '...k1wk....',
  '..kw234k...',
  '..kww34k...',
  '..k1234wk..',
  '..k1234wk..',
  '.k2w2344k..',
  'k23w34444k.',
  '.k122w44k..',
  'k2222w444k.',
  'k2333w444k.',
  '.kkkTbkkkk.',
  '...kTbk....',
  '....kk.....',
]

type Species = { g: Grid; key: string }

const SPECIES: Record<string, Species> = {
  oak: { g: OAK, key: 'oak' },
  oak2: { g: OAK_DENSE, key: 'oak2' },
  pine: { g: PINE, key: 'pine' },
  pine2: { g: PINE_BOREAL, key: 'pine2' },
  birch: { g: BIRCH, key: 'birch' },
  autRed: { g: AUTUMN_RED, key: 'autRed' },
  autGold: { g: AUTUMN_GOLD, key: 'autGold' },
  bare: { g: BARE, key: 'bare' },
  pineSnow: { g: PINE_SNOW, key: 'pineSnow' },
  cactus: { g: CACTUS, key: 'cactus' },
  shrub: { g: SHRUB, key: 'shrub' },
}

// —— 烘焙缓存（每物种一张，THB 原版手工描边 = 不走自动描边） ——
const baked = new Map<string, HTMLCanvasElement>()

function speciesCanvas(name: string): HTMLCanvasElement | null {
  let cv = baked.get(name)
  if (cv) return cv
  const sp = SPECIES[name]
  if (!sp) return null
  cv = bakeGrid(sp.g, PAL)
  baked.set(name, cv)
  return cv
}

/** 森林格 → 物种（季节 × 确定性哈希混合；含疏伐：THB 尺度的树冠 ~2 格宽，
 *  逐格满铺会糊成一片 —— ~25% 成树 + ~25% 下木层灌木 + 一半留空透出林床。
 *  variant 是平滑空间噪声（成片同值 → 树墙/空地聚集），必须与格位哈希白噪化 ——
 *  疏伐与物种选型都逐格独立、局部均匀，且同格重绘结果恒定。
 *  返回 null = 本格不立树（远处低档仍以色块满铺，森林轮廓不受影响）） */
export function treeSpeciesOf(variant: number, season: number, tx = 0, ty = 0): string | null {
  const h = (variant ^ Math.imul(tx, 37) ^ Math.imul(ty, 61)) & 7
  if (h === 2 || h === 3) return 'shrub' // 下木层
  if (h >= 4) return null // 疏伐留空（林床/落叶可见）
  const v = ((variant >>> 3) ^ Math.imul(tx + 1, 53) ^ Math.imul(ty + 1, 29)) % 6
  if (season === 3) {
    // 冬：秃枝落叶林 + 常绿松 + 积雪松
    return ['bare', 'pine', 'bare', 'pineSnow', 'bare', 'pine'][v]
  }
  if (season === 2) {
    // 秋：红/金双种群 + 松
    return ['autRed', 'autGold', 'pine', 'autRed', 'autGold', 'autRed'][v]
  }
  if (season === 0) {
    // 春：返青橡 + 桦 + 松
    return ['oak', 'birch', 'oak2', 'pine', 'birch', 'oak'][v]
  }
  // 夏（默认）：阔叶/针叶/白桦交替 —— 色相对比拉开（中距降采样下的可读性来源）
  return ['oak', 'pine', 'birch', 'oak2', 'pine2', 'birch'][v]
}

/** 近树绘制（art 空间：8px/格；调用方已在 layer B，本函数内部包 0.25 缩放）。
 *  锚定：树干基座位 tile 底行；冠层自然越界到邻格上方（y 排序已处理遮挡）。 */
export function drawArtTree(
  wc: CanvasRenderingContext2D,
  tx: number, ty: number,
  variant: number, season: number,
): void {
  const name = treeSpeciesOf(variant, season, tx, ty)
  if (!name) return
  const cv = speciesCanvas(name)
  if (!cv) return
  wc.save()
  wc.scale(0.25, 0.25)
  // 落影（THB SHADOW：向右下的扁圆，alpha .32 —— 树「站」在地上）
  wc.fillStyle = 'rgba(28,20,12,0.30)'
  wc.fillRect(tx * 8 + 1, ty * 8 + 6, 7, 2)
  wc.drawImage(cv, tx * 8 + 4 - (cv.width >> 1), ty * 8 + 8 - cv.height)
  wc.restore()
}

/** 远树批量（FULL/FINE 档）：整批一次 art 变换 + 每树 1 次 blit（免逐树 save/restore）。
 *  调用方已在层 B；不画落影、不参与深度排序（距主体 ≥1.6 tile）。 */
export function drawFarTreesArt(
  wc: CanvasRenderingContext2D,
  tiles: readonly number[],
  variants: ArrayLike<number>,
  season: number,
): void {
  wc.save()
  wc.scale(0.25, 0.25)
  for (let k = 0; k < tiles.length; k++) {
    const i = tiles[k]
    const tx = i % 256
    const ty = (i / 256) | 0
    const name = treeSpeciesOf(variants[i], season, tx, ty)
    if (!name) continue
    const cv = speciesCanvas(name)
    if (!cv) continue
    wc.drawImage(cv, tx * 8 + 4 - (cv.width >> 1), ty * 8 + 8 - cv.height)
  }
  wc.restore()
}

/** 仙人掌/灌木静态道具（propsCanvas 用：调用方需自备 8px/格坐标变换） */
export function drawGroundFlora(wc: CanvasRenderingContext2D, tx: number, ty: number, kind: 'cactus' | 'shrub'): void {
  const cv = speciesCanvas(kind)
  if (!cv) return
  const cx = tx * 8 + 4
  const feet = ty * 8 + 8
  wc.fillStyle = 'rgba(28,20,12,0.24)'
  wc.fillRect(cx - 2, feet - 2, 5, 2)
  wc.drawImage(cv, cx - (cv.width >> 1), feet - cv.height)
}

/** QA：全部物种名（预览表用） */
export const TREE_SPECIES = Object.keys(SPECIES)
export function treeCanvasOf(name: string): HTMLCanvasElement | null {
  return speciesCanvas(name)
}

/** QA：节点侧预览钩子（bun scripts/world-sheet.ts 用；不触 DOM） */
export function treeGridOf(name: string): { g: Grid; pal: GridPalette } | null {
  const sp = SPECIES[name]
  return sp ? { g: sp.g, pal: PAL } : null
}
