// ============ 精灵缩放烘焙（大小重平衡专用） ============
// 目标：动物整体调小一档，同时保住 THB 像素纯度（整像素、描边闭合）。
// v0.98 管线重写（根除「描边太重」）：旧「材质→缩放→重描边」在缩小后的位图上
// 重建**全宽 1px 外扩环** —— 材质被抽线变碎而描边恒 1px 不随缩 → 精灵越小
// 黑边占比越高（0.78 倍的熊黑边 ~35%），观感「描边重、发糊」；且树网格自带
// 'k' 手工描边再叠一圈引擎环 = 2px 双描边（双色）。
// 新管线（单一通道，auto/手工一律）：
//   **完整烘焙（材质+描边一次到位）→ 特征感知抽线整体缩放 → 补缝 pass**
//   —— 描边与材质同层同缩：粗细随精灵等比变细，不再相对加粗；描边闭合由
//   补缝 pass 把守（被抽行切开的单像素窗洞回填 INK，不外加轮廓）。
// 来源精神：thehumanbox (MIT) art.ts outline() —— 空心四邻补 INK。

import { paintGrid, type Grid, type GridPalette } from './grid'
import { INK_HEX } from './palette'

/** 特征感知抽线缩放（f<1）：
 *  朴素最邻近缩放每隔 1/f 行/列固定丢 1 线 —— 1px 细腿/耳朵正好被整列抽掉。
 *  改为「冗余度评分丢线」：某列的实体像素若左右邻列同行也是实体（水平冗余），
 *  抽掉它无损；含孤立竖线（腿/耳/尾）的列 badness 高 → 永不入选。行同理。
 *  保留线 1:1 映射 —— 零重采样、零糊化，细肢完整。 */
function thinScale(src: HTMLCanvasElement, f: number): HTMLCanvasElement {
  const sw = src.width, sh = src.height
  const dw = Math.max(1, Math.round(sw * f))
  const dh = Math.max(1, Math.round(sh * f))
  const sc = src.getContext('2d')!
  const img = sc.getImageData(0, 0, sw, sh)
  const d = img.data
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < sw && y < sh && d[(y * sw + x) * 4 + 3] > 8

  // 列/行评分：badness（孤立像素数）×1000 + 总数 —— 分低者先丢。
  // 行保护规则：①最底非空行（脚底线）永不丢 —— 丢它=整个精灵悬浮；
  // ②躯干最密行以下的行区（腿区）加权保护 —— 短腿动物（熊/猪/狐）的腿行常是
  // 低密度行，朴素抽行专砸腿区，导致四肢融化贴地。
  const colBad = new Array<number>(sw).fill(0)
  const colCnt = new Array<number>(sw).fill(0)
  const rowBad = new Array<number>(sh).fill(0)
  const rowCnt = new Array<number>(sh).fill(0)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (!solid(x, y)) continue
      colCnt[x]++; rowCnt[y]++
      if (!solid(x - 1, y) && !solid(x + 1, y)) colBad[x]++
      if (!solid(x, y - 1) && !solid(x, y + 1)) rowBad[y]++
    }
  }
  let torsoMax = 0, maxCnt = -1, bottomRow = 0
  for (let y = 0; y < sh; y++) {
    if (rowCnt[y] > maxCnt) { maxCnt = rowCnt[y]; torsoMax = y }
    if (rowCnt[y] > 0) bottomRow = y
  }
  const rowScore = (y: number) => rowBad[y] * 1000 + rowCnt[y] + (y > torsoMax ? 30 : 0) + (y === bottomRow ? 1e6 : 0)
  const pickBy = (scores: number[], n: number): Set<number> => {
    const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b])
    return new Set(idx.slice(0, n))
  }
  const colScores = colBad.map((b, x) => b * 1000 + colCnt[x])
  const rowScores = rowBad.map((b, y) => rowScore(y))
  const dropCols = pickBy(colScores, sw - dw)
  const dropRows = pickBy(rowScores, sh - dh)

  const cv = document.createElement('canvas')
  cv.width = dw
  cv.height = dh
  const c2 = cv.getContext('2d')!
  const out = c2.createImageData(dw, dh)
  let oy = 0
  for (let y = 0; y < sh; y++) {
    if (dropRows.has(y)) continue
    let ox = 0
    for (let x = 0; x < sw; x++) {
      if (dropCols.has(x)) continue
      const si = (y * sw + x) * 4
      const di = (oy * dw + ox) * 4
      out.data[di] = d[si]; out.data[di + 1] = d[si + 1]; out.data[di + 2] = d[si + 2]; out.data[di + 3] = d[si + 3]
      ox++
    }
    oy++
  }
  c2.putImageData(out, 0, 0)
  return cv
}

/** 缩放安全的最邻近下采样（smoothing=false；fx/fy ∈ (0,1] 或 >1 均可；f<1 走特征感知抽线） */
function nnScale(src: HTMLCanvasElement, fx: number, fy: number): HTMLCanvasElement {
  const w = Math.max(1, Math.round(src.width * fx))
  const h = Math.max(1, Math.round(src.height * fy))
  if (fx < 1 && fy < 1 && fx === fy) return thinScale(src, fx)
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  const c = cv.getContext('2d')!
  c.imageSmoothingEnabled = false
  c.drawImage(src, 0, 0, src.width, src.height, 0, 0, w, h)
  return cv
}

/** 补缝 pass：透明像素若左右皆实心或上下皆实心 → INK（修复被丢行切断的描边，
 *  不外加轮廓 —— 描边粗细保持网格原生厚度，只保证闭合）。 */
function gapFillPass(cv: HTMLCanvasElement): void {
  const c = cv.getContext('2d')!
  const { width: w, height: h } = cv
  const img = c.getImageData(0, 0, w, h)
  const d = img.data
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 8
  const add: number[] = []
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solid(x, y)) continue
      if ((solid(x - 1, y) && solid(x + 1, y)) || (solid(x, y - 1) && solid(x, y + 1))) add.push((y * w + x) * 4)
    }
  }
  const [r, g, b] = [0x24, 0x15, 0x27]
  for (const o of add) { d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255 }
  c.putImageData(img, 0, 0)
}

/** 缩放烘焙（v0.98 单通道）：完整烘焙（材质+描边同层）→ 整体特征感知抽线缩放
 *  → 补缝 pass。描边粗细随精灵等比缩放 —— 根除「缩小后重描全宽边」的黑边加粗
 *  与「网格 k + 引擎环」的树双描边。auto=true 走 paintGrid 自动 1px INK；
 *  auto=false 保留网格手工描边原样。 */
export function bakeGridScaled(g: Grid, pal: GridPalette, auto: boolean, flip: boolean, f: number): HTMLCanvasElement {
  // 1) 原尺寸完整位图（材质 + 描边一次到位）
  const base = document.createElement('canvas')
  base.width = Math.max(1, gridWidthOf(g))
  base.height = Math.max(1, gridHeightOf(g))
  const bc = base.getContext('2d')!
  if (flip) {
    bc.save()
    bc.translate(base.width, 0)
    bc.scale(-1, 1)
    paintGrid(bc, g, pal, 0, 0, auto)
    bc.restore()
  } else {
    paintGrid(bc, g, pal, 0, 0, auto)
  }
  // 2) f === 1：位图即成品（描边已在网格/自动描边层闭合，零后处理）
  if (f === 1) return base
  // 3) 特征感知抽线整体缩放（描边与材质同缩 → 粗细等比、相对占比不变）
  const cv = nnScale(base, f, f)
  // 4) 补缝：被抽行/列切断的描边单像素窗洞回填 INK（闭合保证，不外加轮廓）
  gapFillPass(cv)
  return cv
}

function gridWidthOf(g: Grid): number {
  return g.reduce((m, r) => Math.max(m, r.length), 0)
}
function gridHeightOf(g: Grid): number {
  return g.length
}

/** INK 十六进制（供外模块复用） */
export const SCALE_INK = INK_HEX
