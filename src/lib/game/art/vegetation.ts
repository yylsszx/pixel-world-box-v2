// ============ THB 植被精灵（vegetation-sprites.ts 整组移植） ============
// 9 种树 + 仙人掌 + 灌木：字母网格 + 专属调色（THB 独立植被色板，与 Apollo 和谐）。
// 冠层为生成式块簇（左上受光），主干手绘 —— 15-18px 宽 × 17px 高的成树，
// 与 16px 人形同舞台。季节物种调度：春（返青+桦）/夏（盛绿密冠）/秋（红金双种群）/
// 冬（秃枝+常绿松）。来源：thehumanbox (MIT) vegetation-sprites.ts。

import { type Grid, type GridPalette } from './grid'
import { bakeGridScaled } from './scale'
import { fbm, hash2 } from '../noise'
import { W } from '../constants'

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

// —— 烘焙缓存（每物种×每尺寸一张） ——
// v0.98：auto=false —— THB 植被网格自带 'k' 手工描边（INK #2b2117），走
// 「完整烘焙→缩放→补缝」通道；旧 auto=true 会在 k 外再扩一圈引擎 INK 环
// （且双色：#241527 叠 #2b2117）= 2px 双描边 —— 树冠密叠时黑边吃掉冠层
// 色阶，正是「森林树下一层糊在一起的东西」的成分之一。
const baked = new Map<string, HTMLCanvasElement>()
function speciesCanvas(name: string, size = 1): HTMLCanvasElement | null {
  const key = size === 1 ? name : `${name}|${size}`
  const hit = baked.get(key)
  if (hit) return hit
  const sp = SPECIES[name]
  if (!sp) return null
  const cv = bakeGridScaled(sp.g, PAL, false, false, size)
  baked.set(key, cv)
  return cv
}

// ===========================================================================
// —— v0.97 自然林相系统（根除「树木排列过于整齐」） ——
//  旧病三源：①每树锚在 tile 正中心 → 完美格点阵；②逐格独立白噪声选种 →
//  物种花斑均匀、不成林相；③密度均匀（1/4 树 + 1/4 灌木 + 一半空地）→
//  没有树团与林窗。根治四件套：
//  · 林相相位 fbm（~9.5 tile 特征尺度）→ 树团/林窗/狐树草原的密度骨架；
//  · 气候通道（temp/moist 场）→ 寒地针叶 / 温带混交 / 干旱狐树 / 湿润密林；
//  · 整数亚格抖动（±3px 横 / ±2px 纵；1 art px = 1 设备 px → 零 AA）；
//  · 尺寸梯度（0.8/0.9/1.0，密林核大树占比高）→ 冠层高度参差。
//  全部输入确定性（seed + 格位哈希 + 只读气候场）→ 同格重绘恒定、读档一致。
// ===========================================================================

/** 森林上下文（render 层每帧构建一次；气候场读档时确定性重算，不入存档） */
export interface ForestCtx {
  seed: number
  temp: Uint8Array
  moist: Uint8Array
}

/** 一棵树的完整落位：物种 + 亚格抖动（整数 art px）+ 尺寸档 */
export interface TreeInstance {
  name: string
  ox: number
  oy: number
  size: number
}

/** 林相相位（0..1）：树团密度骨架 —— fbm 连续域自然成形，特征尺度 ~9.5 tile */
function groveAt(tx: number, ty: number, seed: number): number {
  return fbm(tx / 9.5, ty / 9.5, seed + 4242, 3)
}

/** 森林格 → 树实例（null = 本格不立树，透出林床/落叶）。
 *  物种表 = 季节 × 气候带（boreal / warm / temperate）三维查表；
 *  密度 = 林相相位驱动（密林成团、林窗留空、开地散生狐树）。 */
export function treeAt(tx: number, ty: number, season: number, fctx: ForestCtx): TreeInstance | null {
  const seed = fctx.seed
  const i = ty * W + tx
  const t01 = fctx.temp[i] / 255
  const m01 = fctx.moist[i] / 255
  const boreal = t01 < 0.30
  const warm = t01 > 0.60
  const dry = m01 < 0.38
  const wet = m01 > 0.62

  const grove = groveAt(tx, ty, seed)
  const h1 = hash2(tx, ty, seed + 7777) // 密度掷骰
  const h2 = hash2(tx, ty, seed + 8888) // 物种掷骰
  const h3 = hash2(tx, ty, seed + 1313) // 横向抖动
  const h4 = hash2(tx, ty, seed + 1414) // 纵向抖动 / 尺寸掷骰

  const mk = (name: string, size: number): TreeInstance => ({
    name,
    size,
    ox: Math.floor((h3 - 0.5) * 7), // -3..+3 整数 art px（亚格抖动，零 AA）
    oy: Math.floor((h4 - 0.5) * 5), // -2..+2
  })

  // —— 物种表（季节 × 气候） ——
  let table: string[]
  if (season === 3) {
    // 冬：泰加雷松镶雪 / 温带秃枝+常绿 / 暖冬常绿微雪
    table = boreal
      ? ['pine', 'pineSnow', 'pine', 'pineSnow']
      : warm
        ? ['oak', 'pine', 'oak2', 'pine']
        : ['bare', 'bare', 'pine', 'pineSnow']
  } else if (season === 2) {
    // 秋：针叶金黄 / 温带红金双种群 / 暖地金红缓染
    table = boreal
      ? ['pine', 'autGold', 'pine2', 'autGold']
      : warm
        ? ['autGold', 'oak', 'autRed', 'oak']
        : ['autRed', 'autGold', 'autRed', 'oak2']
  } else if (season === 0) {
    // 春：寒地桦松清冷 / 暖地早绿 / 温带返青三混
    table = boreal
      ? ['birch', 'pine', 'birch', 'pine2']
      : warm
        ? ['oak', 'oak', 'birch', 'oak2']
        : ['oak', 'birch', 'oak2', 'pine']
  } else {
    // 夏（默认）：泰加暗针叶 / 干旱狐树纯橡 / 湿润密暗橡 / 温带三混
    table = boreal
      ? ['pine', 'pine2', 'pine', 'birch']
      : warm && dry
        ? ['oak', 'oak', 'oak', 'oak2']
        : wet
          ? ['oak2', 'oak2', 'oak', 'birch']
          : ['oak', 'oak2', 'birch', 'oak']
  }
  const species = table[(h2 * table.length) | 0]

  // —— 密度门：林相相位 vs 气候阈值 ——
  let thr = 0.34
  if (warm && dry) thr = 0.60 // 干旱：狐树草原，树团稀缺
  else if (wet && !boreal) thr = 0.22 // 湿润：密林满铺

  if (grove < thr) {
    // 开地/林窗：低概率狐树（草原孤树是视觉锚点）+ 稀疏下木
    if (h1 < (warm && dry ? 0.10 : 0.05)) {
      return mk(species, 1) // 狐树满尺寸（株距大 → 不重叠、更有孤树感）
    }
    if (h1 > 0.72 && h1 < (wet ? 0.86 : 0.80)) return mk('shrub', 1)
    return null
  }

  // 树团内：成树概率随相位爬升（0.36 → 0.58）
  // v0.98 密度收敛：旧上限 0.92 = 几乎每格一树，深度排序下前景树冠（2 格宽）
  // 系统性盖切背景树的左上高光区 → 密林核只剩暗部+描边（实测高亮 0%、
  // 暗系 90% 冠，观感「发黑发糊」）。0.58 上限 ≈ 平均 1.7 格/树：冠仍相连
  // 成林、树根可分、高光存活 —— 与林缘散生树（高亮 46%）观感一致。
  const p = Math.min(0.58, 0.36 + (grove - thr) * 0.9)
  if (h1 >= p) {
    // 未成树 → 下木层灌木（只出现在深相位）或空地（林床/落叶可见）
    if (h1 < Math.min(0.97, p + 0.22) && grove > thr + 0.18) return mk('shrub', 1)
    return null
  }

  // 尺寸梯度：深相位（密林核）大树占比高，边缘中小树混杂 → 冠层高度参差
  const dens = grove - thr
  const size = h4 < 0.30 + dens * 0.5 ? 1 : h4 < 0.78 ? 0.9 : 0.8
  return mk(species, size)
}

/** 近树绘制（art 空间：8px/格；调用方已在 layer B，本函数内部包 0.25 缩放）。
 *  锚定：树干基座位 = tile 底行 + 整数抖动；冠层自然越界到邻格上方（y 排序已处理遮挡）。 */
export function drawArtTree(
  wc: CanvasRenderingContext2D,
  tx: number, ty: number,
  fctx: ForestCtx, season: number,
): void {
  const tr = treeAt(tx, ty, season, fctx)
  if (!tr) return
  const cv = speciesCanvas(tr.name, tr.size)
  if (!cv) return
  wc.save()
  wc.scale(0.25, 0.25)
  const cx = tx * 8 + 4 + tr.ox
  const feet = ty * 8 + 8 + tr.oy
  // 落影（THB SHADOW：向右下的扁圆，alpha .30 —— 树「站」在地上；随抖动走）
  wc.fillStyle = 'rgba(28,20,12,0.30)'
  wc.fillRect(cx - 3, feet - 2, 7, 2)
  wc.drawImage(cv, cx - (cv.width >> 1), feet - cv.height)
  wc.restore()
}

/** v1.17.2 近树零变换快路（MINI 档）：精灵已按 art 分辨率烘焙，直接在层 B 坐标按目标尺寸 blit
 *  （÷4），落影同坐标——免逐树 save/scale/restore（Chrome 实测 restore≈2.6µs：300 棵近树 ≈ 1.5ms/帧）。 */
export function drawArtTreeLayerB(
  wc: CanvasRenderingContext2D,
  tx: number, ty: number,
  fctx: ForestCtx, season: number,
): void {
  const tr = treeAt(tx, ty, season, fctx)
  if (!tr) return
  const cv = speciesCanvas(tr.name, tr.size)
  if (!cv) return
  const cx = tx * 8 + 4 + tr.ox
  const feet = ty * 8 + 8 + tr.oy
  wc.fillStyle = TREE_SHADOW_STYLE
  wc.fillRect((cx - 3) / 4, (feet - 2) / 4, 7 / 4, 2 / 4)
  wc.drawImage(cv, (cx - (cv.width >> 1)) / 4, (feet - cv.height) / 4, cv.width / 4, cv.height / 4)
}
const TREE_SHADOW_STYLE = 'rgba(28,20,12,0.30)'

/** 远树批量（FULL/FINE 档）：整批一次 art 变换 + 每树 1 次 blit（免逐树 save/restore）。
 *  调用方已在层 B；不画落影、不参与深度排序（距主体 ≥1.6 tile）。 */
export function drawFarTreesArt(
  wc: CanvasRenderingContext2D,
  tiles: readonly number[],
  fctx: ForestCtx,
  season: number,
): void {
  wc.save()
  wc.scale(0.25, 0.25)
  for (let k = 0; k < tiles.length; k++) {
    const i = tiles[k]
    const tx = i % W
    const ty = (i / W) | 0
    const tr = treeAt(tx, ty, season, fctx)
    if (!tr) continue
    const cv = speciesCanvas(tr.name, tr.size)
    if (!cv) continue
    wc.drawImage(cv, tx * 8 + 4 + tr.ox - (cv.width >> 1), ty * 8 + 8 + tr.oy - cv.height)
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
  return speciesCanvas(name, 1)
}

/** QA：节点侧预览钩子（bun scripts/world-sheet.ts 用；不触 DOM） */
export function treeGridOf(name: string): { g: Grid; pal: GridPalette } | null {
  const sp = SPECIES[name]
  return sp ? { g: sp.g, pal: PAL } : null
}
