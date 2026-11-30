// ============ 像素网格引擎（THB「Drawn, not generated」的运行时底座） ============
// 一张精灵 = 一组字符网格 + 一张字母→颜色表。整像素、无曲线、无抗锯齿、无缩放。
// 'k' 约定为 INK 描边；'.' 为透明。每个字母在具体精灵的调色表里映射到 Apollo 色板。
// 来源规范：thehumanbox (MIT) fauna-layout.ts / vegetation-sprites.ts

import { INK_HEX } from './palette'

export type Grid = readonly string[]

/** 字母 → css 颜色。约定：'k' 恒为 INK 描边（表里缺省时自动补）。 */
export type GridPalette = Record<string, string>

export function gridWidth(g: Grid): number {
  return g.reduce((m, r) => Math.max(m, r.length), 0)
}
export function gridHeight(g: Grid): number {
  return g.length
}

/** 网格直接绘制到目标 ctx（游程合并 —— 每行同色段一次 fillRect）。
 *  autoOutline = true 时（默认）：剪影外圈自动补 1px INK 描边 —— 与 THB 人形画家同规，
 *  手绘网格只需填材质色，描边交给引擎（零手写描边错误）。 */
export function paintGrid(ctx: CanvasRenderingContext2D, g: Grid, pal: GridPalette, x0: number, y0: number, autoOutline = true): void {
  const ink = pal.k ?? INK_HEX
  const h = g.length
  const w = gridWidth(g)
  const solid = (x: number, y: number) => y >= 0 && y < h && x >= 0 && x < w && g[y][x] !== '.' && g[y][x] !== ' '
  // 1) 填充（游程合并）
  for (let y = 0; y < h; y++) {
    const row = g[y]
    let x = 0
    while (x < row.length) {
      const ch = row[x]
      if (ch === '.' || ch === ' ') { x++; continue }
      let run = 1
      while (x + run < row.length && row[x + run] === ch) run++
      ctx.fillStyle = pal[ch] ?? ink
      ctx.fillRect(x0 + x, y0 + y, run, 1)
      x += run
    }
  }
  // 2) 自动描边：实体像素的空心四邻（描边优先落在实体自己的像素位上：实体边缘像素若未被
  //    显式画为 'k' 则保持材质色；环带画在空位上 —— 与 THB 人形 outline 生成同构）
  if (autoOutline) {
    ctx.fillStyle = ink
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (solid(x, y)) continue
        if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) {
          ctx.fillRect(x0 + x, y0 + y, 1, 1)
        }
      }
    }
  }
}

/** 网格 → 紧凑 offscreen 画布（含自动描边；烘焙一次，blit 多次）。
 *  auto = false：平贴地块（农田/海带田等）—— 属于大地而非立于其上的物，
 *  不加 INK 外轮廓（THB finishGround 同规：以自身深色收边）。 */
export function bakeGrid(g: Grid, pal: GridPalette, auto = true): HTMLCanvasElement {
  const w = gridWidth(g)
  const h = gridHeight(g)
  const cv = document.createElement('canvas')
  cv.width = Math.max(1, w)
  cv.height = Math.max(1, h)
  const ctx = cv.getContext('2d')!
  paintGrid(ctx, g, pal, 0, 0, auto)
  return cv
}

/** 网格 → 像素数组（node 侧离屏校验 / 测试用：[x, y, css] 列表）。 */
export function gridPixels(g: Grid, pal: GridPalette): { x: number; y: number; c: string }[] {
  const out: { x: number; y: number; c: string }[] = []
  const ink = pal.k ?? INK_HEX
  for (let y = 0; y < g.length; y++) {
    const row = g[y]
    for (let x = 0; x < row.length; x++) {
      const ch = row[x]
      if (ch === '.' || ch === ' ') continue
      out.push({ x, y, c: ch === 'k' ? ink : (pal[ch] ?? ink) })
    }
  }
  return out
}

/** 描边校验：外轮廓必须闭合（每个实体像素的空心邻居或是描边或是越界——美术 QA 用）。
 *  返回漏描的坐标列表（空 = 通过）。脚底一行豁免（站在地上不封口，THB 同规）。 */
export function outlineGaps(g: Grid, footRow = -1): { x: number; y: number }[] {
  const h = g.length
  const w = gridWidth(g)
  const solid = (x: number, y: number) => y >= 0 && y < h && x >= 0 && x < w && g[y][x] !== '.' && g[y][x] !== ' '
  const isOutline = (x: number, y: number) => solid(x, y) && g[y][x] === 'k'
  const gaps: { x: number; y: number }[] = []
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solid(x, y)) continue
      // 空点：若四邻中有实体（非脚底豁免行），它必须是描边
      const touches = solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)
      if (!touches) continue
      if (y === h - 1 + footRow) continue
      if (isOutline(x, y)) continue
      gaps.push({ x, y })
    }
  }
  return gaps
}
