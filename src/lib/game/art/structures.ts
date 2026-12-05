// ============ THB 建筑套件（buildings/kit.ts 移植 + 20 种建筑画家） ============
// 一栋建筑 = CharArt 字符画布上的几何作画（slabRoof 带瓦垄的正坡顶 / gable 山墙 /
// wall 左上受光墙 + 砖石缝 / crenel 雉堞）+ 印模（窗/门/烟囱）→ 字母网格 →
// legend 调色烘焙。1-4 = 屋顶四阶，a-d = 墙体四阶，5-8 = 副材质四阶，
// w/x = 窗玻璃（夜点亮），F/A/B = 王国色/深/浅（绘制时注入）。
// 来源精神与几何规范：thehumanbox (MIT) buildings/kit.ts —— 同光向、同材质语言。

import type { Building } from '../types'
import { BUILD_KINDS } from '../types'
import { C, hexOf, ROOF, WALL, deepen, lighten, css } from './palette'
import { bakeGrid, type Grid, type GridPalette } from './grid'
import { getBuildingSprite } from './apollo/sprite'

// ---------------------------------------------------------------------------
// —— CharArt：字母画布（THB Art 的字符版；set/rect/hline/vline/dots/stamp） ——

export class Art {
  readonly w: number
  readonly h: number
  private rows: string[][]
  /** 旗杆顶（格内坐标对，绘制后处理画飘旗用） */
  readonly poles: number[] = []

  constructor(w: number, h: number) {
    this.w = w
    this.h = h
    this.rows = Array.from({ length: h }, () => Array.from({ length: w }, () => '.'))
  }

  set(x: number, y: number, c: string): this {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.rows[y][x] = c
    return this
  }
  rect(x: number, y: number, w: number, h: number, c: string): this {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c)
    return this
  }
  hline(x: number, y: number, n: number, c: string): this {
    return this.rect(x, y, n, 1, c)
  }
  vline(x: number, y: number, n: number, c: string): this {
    return this.rect(x, y, 1, n, c)
  }
  dots(x: number, y: number, n: number, step: number, c: string): this {
    for (let i = 0; i < n; i += step) this.set(x + i, y, c)
    return this
  }
  /** 印模：字母行阵（WINDOW/DOOR 等）落在 (x, y) */
  stamp(rows: readonly string[], x: number, y: number): this {
    for (let j = 0; j < rows.length; j++) {
      const row = rows[j]
      for (let i = 0; i < row.length; i++) {
        const ch = row[i]
        if (ch === '.' || ch === ' ') continue
        this.set(x + i, y + j, ch)
      }
    }
    return this
  }
  pole(x: number, y: number): this {
    this.poles.push(x, y)
    return this
  }
  grid(): Grid {
    return this.rows.map((r) => r.join(''))
  }
}

// ---------------------------------------------------------------------------
// —— legend：字母 → Apollo 色（ROOF/WALL 材质梯四阶注入 1-4 / a-d） ——

type Ramp = readonly [number, number, number, number]

export function legend(roof: Ramp, wall: Ramp, lit = false, alt: Ramp = ROOF.slate): GridPalette {
  return {
    '1': hexOf(roof[0]), '2': hexOf(roof[1]), '3': hexOf(roof[2]), '4': hexOf(roof[3]),
    a: hexOf(wall[0]), b: hexOf(wall[1]), c: hexOf(wall[2]), d: hexOf(wall[3]),
    '5': hexOf(alt[0]), '6': hexOf(alt[1]), '7': hexOf(alt[2]), '8': hexOf(alt[3]),
    w: lit ? hexOf(C.gold5) : hexOf(C.blue4),
    x: lit ? hexOf(C.gold4) : hexOf(C.blue2),
    k: hexOf(C.gold0),
    e: hexOf(C.gold2), f: hexOf(C.gold1), g: hexOf(C.gold3), G: hexOf(C.tan2),
    s: hexOf(C.grey8), t: hexOf(C.grey7), u: hexOf(C.grey6), v: hexOf(C.grey5),
    z: hexOf(C.grey4), h: hexOf(C.grey9), o: hexOf(C.grey3), O: hexOf(C.grey2),
    y: hexOf(C.gold5), Y: hexOf(C.gold4),
    r: hexOf(C.red3), R: hexOf(C.red4), q: hexOf(C.red2), Q: hexOf(C.red1),
    n: hexOf(C.green2), N: hexOf(C.green3), m: hexOf(C.green1), M: hexOf(C.green4),
    l: hexOf(C.blue4), L: hexOf(C.blue3), j: hexOf(C.blue2), J: hexOf(C.blue1), i: hexOf(C.blue5),
    p: hexOf(C.plum2), P: hexOf(C.plum4),
    T: hexOf(C.tan5), U: hexOf(C.tan4), V: hexOf(C.tan3), H: hexOf(C.tan1), I: hexOf(C.tan0),
  }
}

// ---------------------------------------------------------------------------
// —— 几何件（THB kit.ts 移植；字母版） ——

/** 正坡顶（脊线水平）：脊线受光 + 每 3 行一道瓦垄 + 右端阴影 + 底檐深阶；
 *  hip 把顶上角圆掉（每两行收 1px）。 */
export function slabRoof(a: Art, x: number, y: number, w: number, h: number, hip = 2, courses = true): void {
  for (let j = 0; j < h; j++) {
    const inset = Math.max(0, hip - (j >> 1))
    for (let px = x + inset; px < x + w - inset; px++) {
      let c = '2'
      if (j === 0) c = '1'
      else if (j === h - 1) c = '4'
      else {
        const course = courses && j % 3 === 0
        if (course) c = (px - x + (j / 3) * 2) % 4 === 3 ? '2' : '3'
        if (px >= x + w - inset - 2) c = course ? '4' : '3'
      }
      a.set(px, y + j, c)
    }
  }
}

/** 山墙端双坡：左坡受光、右坡阴影；坡下填墙 + 檐下阴影线。返回墙正式起始行。 */
export function gable(a: Art, cx: number, y: number, half: number, thick = 3, shallow = false, inset = 2): number {
  const bottom = y + (shallow ? Math.ceil(half / 2) : half) + thick - 1
  for (let d = 0; d < half; d++) {
    const top = y + (shallow ? d >> 1 : d)
    for (let t = 0; t < thick; t++) {
      a.set(cx - d, top + t, t === 0 ? '1' : '2')
      a.set(cx + 1 + d, top + t, t === thick - 1 ? '4' : '3')
    }
    if (d >= half - inset) continue
    for (let row = top + thick; row < bottom; row++) {
      const c = row === top + thick ? 'c' : 'a'
      a.set(cx - d, row, c)
      a.set(cx + 1 + d, row, c)
    }
  }
  return bottom
}

/** 前立面墙：受光主面 + 右侧影带 + 檐下阴影 + 底部勒脚；砖石墙补几道灰缝。 */
export function wall(a: Art, x: number, y: number, w: number, h: number, eave = true, blocky = false): void {
  a.rect(x, y, w, h, 'a')
  const side = w >= 14 ? 2 : 1
  a.rect(x + w - side, y, side, h, 'b')
  if (eave) a.hline(x, y, w, 'c')
  a.hline(x, y + h - 1, w, 'c')
  if (blocky && w >= 12 && h >= 9) {
    const bottom = y + h - 1
    a.hline(x + 1, bottom - 2, 2, 'b').hline(x + 4, bottom - 4, 2, 'b').set(x + 2, bottom - 4, 'b')
    a.hline(x + w - side - 3, y + 2, 2, 'b').set(x + w - side - 5, y + 4, 'b')
  }
}

/** 平屋顶 + 女儿墙：顶面受光、内缘阴影。 */
export function flatRoof(a: Art, x: number, y: number, w: number, h: number): void {
  a.rect(x, y, w, h, 'b')
  a.hline(x, y, w, '1')
  a.hline(x, y + h - 1, w, '4')
  a.vline(x + w - 1, y + 1, h - 1, '3')
}

/** 雉堞（城齿：2 宽 1 隙） */
export function crenel(a: Art, x: number, y: number, w: number): void {
  for (let px = x; px < x + w - 1; px += 3) {
    a.set(px, y, '1')
    a.set(px + 1, y, '2')
  }
}

/** 印模库（THB kit.ts WINDOW/DOOR/CHIMNEY 原版字母阵） */
export const WINDOW = {
  framed: ['eeee', 'ewxe', 'exxe', 'cccc'],
  small: ['fff', 'fwx', 'fxx'],
  sash: ['hhhh', 'hwxh', 'hhhh', 'hxxh', 'cccc'],
  shutter: ['6ee6', '6wx6', '6xx6', '6xx6', 'cccc'],
  arch: ['.ee.', 'ewxe', 'exxe', 'exxe'],
  slit: ['o', 'o', 'o'],
  wide: ['wwxxxx', 'wxxxxx', 'xxxxxx'],
  shop: ['eeeeee', 'ewwxxe', 'ewxxxe', 'exxxxe', 'cccccc'],
  round: ['.ee.', 'ewxe', 'exxe', '.ee.'],
} as const

export const DOOR = {
  open: ['ff', 'kk', 'kk', 'kk'],
  plank: ['ffff', 'feef', 'feef', 'feyf', 'feef', 'feef'],
  low: ['fff', 'fef', 'fey', 'fef'],
  arch: ['.ff.', 'feef', 'feef', 'feyf', 'feef', 'feef'],
  panel: ['hhhh', 'hwxh', 'hQQh', 'hQyh', 'hQQh', 'hQQh'],
  double: ['.ffff.', 'feffef', 'feffef', 'feyyef', 'feffef', 'feffef', 'feffef'],
  glass: ['oooo', 'owxo', 'owxo', 'oxxo', 'oxxo'],
} as const

export const CHIMNEY = {
  stone: ['vvv', 'tus', 'tus', 'tus', 'tus'],
  brick: ['QQQ', 'Rrq', 'Rrq', 'Rrq', 'Rrq'],
  pot: ['.o.', 'vvv', 'tus', 'tus', 'tus'],
} as const

/** 山墙端屋脊饰（茅草顶的草耙结） */
function thatchRidge(a: Art, x: number, y: number, w: number): void {
  a.hline(x + 1, y, w - 2, 'e')
  a.set(x, y + 1, 'e')
  a.set(x + w - 1, y + 1, 'e')
}

/** 木板墙横纹（原木屋：每 2 行一道板缝） */
function boards(a: Art, x: number, y: number, w: number, h: number): void {
  for (let j = 2; j < h; j += 2) a.hline(x, y + j, w, 'b')
}

// ---------------------------------------------------------------------------
// —— 建筑画家（每 kind × tier 一函数；Art 原点 = 左上，底行 = 地面） ——

interface Built {
  a: Art
  roof: Ramp
  wallRamp: Ramp
  alt?: Ramp
  flat?: boolean // 平贴地块：无 INK 外轮廓
  litWindows?: boolean
}

const B = BUILD_KINDS

function house(v: number, t: number): Built {
  if (t === 0) {
    // 茅草小屋：木骨泥墙 + 草顶圆肩 + 低矮门
    const a = new Art(14, 14)
    slabRoof(a, 1, 0, 12, 7, 3, false)
    thatchRidge(a, 1, 0, 12)
    wall(a, 2, 7, 10, 7)
    boards(a, 2, 7, 10, 7)
    a.stamp(DOOR.low, 3, 9)
    a.stamp(WINDOW.small, 9, 9)
    a.set(2, 12, 'v'); a.set(11, 12, 'v') // 石基角
    return { a, roof: ROOF.straw, wallRamp: WALL.daub }
  }
  if (t === 1) {
    // 木架农舍：山墙草顶 + 木板墙 + 砖烟囱
    const a = new Art(14, 15)
    gable(a, 6, 0, 6, 3, false, 2)
    thatchRidge(a, 5, 0, 4)
    a.stamp(CHIMNEY.brick, 10, 1)
    wall(a, 2, 8, 10, 7)
    boards(a, 2, 8, 10, 7)
    a.stamp(DOOR.plank, 4, 9)
    a.stamp(WINDOW.small, 9, 9)
    return { a, roof: ROOF.straw, wallRamp: WALL.wood }
  }
  // t2+ 砖石镇屋：石板顶 + 砖墙 + 提窗 + 板门
  const a = new Art(14, 16)
  slabRoof(a, 1, 0, 12, 5, 2)
  a.stamp(CHIMNEY.pot, 9, 1)
  wall(a, 2, 5, 10, 11, true, true)
  a.stamp(WINDOW.framed, 3, 7)
  a.stamp(WINDOW.small, 9, 7)
  a.stamp(DOOR.panel, 5, 10)
  return { a, roof: ROOF.slate, wallRamp: WALL.brick }
}

function capital(v: number, t: number): Built {
  if (t === 0) {
    // 大会堂：草顶长厅 + 王国垂旗
    const a = new Art(16, 21)
    a.vline(8, 0, 3, 't')
    a.set(8, 0, 'y')
    a.pole(8, 0)
    slabRoof(a, 1, 3, 14, 6, 2)
    wall(a, 2, 9, 12, 12)
    boards(a, 2, 9, 12, 12)
    a.stamp(DOOR.double, 5, 15)
    a.stamp(WINDOW.small, 3, 11)
    a.stamp(WINDOW.small, 11, 11)
    a.rect(10, 11, 2, 3, 'F')
    a.set(11, 11, 'A')
    return { a, roof: ROOF.straw, wallRamp: WALL.wood }
  }
  if (t === 1) {
    // 石殿：瓦顶 + 拱窗 + 门廊山花
    const a = new Art(16, 22)
    a.vline(8, 0, 4, 't')
    a.set(8, 0, 'y')
    a.pole(8, 0)
    slabRoof(a, 1, 4, 14, 6, 2)
    wall(a, 2, 10, 12, 12, true, true)
    a.stamp(WINDOW.arch, 3, 12)
    a.stamp(WINDOW.arch, 10, 12)
    a.stamp(DOOR.arch, 6, 16)
    a.rect(3, 10, 10, 1, 'V')
    a.rect(10, 13, 2, 3, 'F')
    a.set(11, 13, 'A')
    return { a, roof: ROOF.tile, wallRamp: WALL.stone }
  }
  // t2 王城主楼：女儿墙雉堞 + 双层箭窗 + 王国大旗
  const a = new Art(18, 23)
  a.vline(9, 0, 4, 't')
  a.set(9, 0, 'y')
  a.pole(9, 0)
  flatRoof(a, 2, 4, 14, 3)
  crenel(a, 2, 3, 14)
  wall(a, 2, 7, 14, 16, true, true)
  a.stamp(WINDOW.slit, 4, 10)
  a.stamp(WINDOW.slit, 13, 10)
  a.stamp(WINDOW.slit, 4, 15)
  a.stamp(WINDOW.slit, 13, 15)
  a.stamp(DOOR.arch, 7, 17)
  a.rect(2, 6, 14, 1, 'z')
  a.rect(14, 9, 2, 4, 'F')
  a.set(15, 9, 'A')
  return { a, roof: ROOF.slate, wallRamp: WALL.darkStone }
}

function tower(v: number, t: number): Built {
  if (t === 0) {
    // 石塔：雉堞 + 箭缝 + 塔旗
    const a = new Art(10, 18)
    a.vline(5, 0, 3, 't')
    a.set(5, 0, 'y')
    a.pole(5, 0)
    crenel(a, 1, 3, 8)
    wall(a, 1, 4, 8, 13, true, true)
    a.stamp(WINDOW.slit, 4, 8)
    a.hline(1, 9, 8, 'c')
    a.hline(0, 17, 10, 'u') // 塔基
    a.set(1, 17, 't'); a.set(8, 17, 't')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  if (t === 1) {
    // 加高双层箭窗
    const a = new Art(10, 21)
    a.vline(5, 0, 3, 't')
    a.set(5, 0, 'y')
    a.pole(5, 0)
    crenel(a, 1, 3, 8)
    wall(a, 1, 4, 8, 16, true, true)
    a.stamp(WINDOW.slit, 4, 7)
    a.stamp(WINDOW.slit, 4, 12)
    a.hline(1, 10, 8, 'c')
    a.hline(0, 20, 10, 'u')
    a.set(1, 20, 't'); a.set(8, 20, 't')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  // 棱堡炮台：中央高塔 + 两翼矮墙雉堞 + 炮眼 + 塔旗（清晰剪影：中塔高于两翼）
  const a = new Art(14, 21)
  a.vline(7, 0, 3, 't')
  a.set(7, 0, 'y')
  a.pole(7, 0)
  crenel(a, 4, 3, 6)
  flatRoof(a, 4, 4, 6, 2)
  wall(a, 4, 6, 6, 10, true, true)
  a.stamp(WINDOW.slit, 6, 9)
  a.stamp(WINDOW.slit, 6, 13)
  // 两翼矮墙（各自带雉堞 + 炮眼）
  crenel(a, 1, 9, 4)
  crenel(a, 9, 9, 4)
  wall(a, 1, 10, 4, 7, true, true)
  wall(a, 9, 10, 4, 7, true, true)
  a.rect(2, 13, 2, 2, 'k')
  a.rect(10, 13, 2, 2, 'k')
  // 塔身与翼墙的接缝 + 基座
  a.hline(1, 10, 12, 'c')
  a.hline(0, 20, 14, 'u')
  a.dots(1, 20, 12, 4, 't')
  return { a, roof: ROOF.slate, wallRamp: WALL.darkStone }
}

function farm(v: number, t: number): Built {
  // 农田（平贴地块）：周界篱笆围合的金色麦田 —— 围合感 = 「田」的可读性来源
  const a = new Art(24, 11)
  // 田畴（金色大色块 + 垄向条纹）
  a.rect(2, 2, 20, 7, 'e')
  for (let j = 3; j < 9; j += 2) a.hline(2, j, 20, 'y')
  a.dots(3, 4, 18, 4, 'Y')
  a.hline(2, 8, 20, 'u')
  // 周界篱笆（四边围合：横杆 + 立柱）
  a.hline(1, 1, 22, 'H')
  a.dots(1, 1, 22, 3, 'G')
  a.hline(1, 9, 22, 'H')
  for (let py = 2; py < 9; py += 2) {
    a.set(1, py, 'H'); a.set(22, py, 'H')
  }
  // 麦垛（金色圆垛）
  a.rect(18, 2, 3, 3, 'Y')
  a.set(19, 1, 'y')
  if (t === 0) {
    // 稻草人（田园趣味件：十字架 + 草帽）
    a.vline(7, 3, 4, 'H')
    a.hline(5, 4, 5, 'H')
    a.set(7, 2, 'y')
  }
  if (t >= 1) {
    // 灌溉水渠（田字蓝渠）
    a.hline(2, 5, 20, 'j')
    a.vline(12, 2, 7, 'j')
    a.set(11, 5, 'i')
  }
  if (t >= 2) {
    // 温室拱棚（半透玻璃 + 棚内绿意）
    a.rect(4, 2, 7, 4, 'i')
    a.hline(4, 2, 7, 'h')
    a.rect(5, 4, 2, 1, 'n')
    a.rect(8, 4, 2, 1, 'n')
  }
  // 平贴收边（自身深色，不用 INK）
  a.hline(1, 10, 22, 'H')
  a.vline(0, 1, 10, 'H')
  a.vline(23, 1, 10, 'H')
  return { a, roof: ROOF.straw, wallRamp: WALL.wood, flat: true }
}

function barracks(v: number, t: number): Built {
  if (t === 0) {
    // 木制兵营：草顶长屋 + 兵器架 + 王国垂旗
    const a = new Art(16, 15)
    slabRoof(a, 1, 0, 14, 6, 2, false)
    thatchRidge(a, 1, 0, 14)
    wall(a, 2, 6, 12, 9)
    boards(a, 2, 6, 12, 9)
    a.stamp(DOOR.low, 4, 9)
    a.stamp(WINDOW.small, 10, 8)
    // 兵器架（矛杆 + 矛尖）
    a.vline(12, 8, 4, 'H')
    a.set(12, 7, 'e')
    a.vline(13, 8, 4, 'H')
    a.set(13, 7, 'e')
    a.rect(3, 9, 2, 3, 'F')
    a.set(4, 9, 'A')
    return { a, roof: ROOF.straw, wallRamp: WALL.wood }
  }
  if (t === 1) {
    // 石制兵营：瓦顶 + 拱门 + 雉堞
    const a = new Art(16, 17)
    crenel(a, 2, 1, 12)
    flatRoof(a, 2, 2, 12, 2)
    wall(a, 2, 4, 12, 13, true, true)
    a.stamp(DOOR.arch, 6, 11)
    a.stamp(WINDOW.slit, 4, 7)
    a.stamp(WINDOW.slit, 11, 7)
    a.rect(3, 12, 2, 3, 'F')
    a.set(4, 12, 'A')
    return { a, roof: ROOF.tile, wallRamp: WALL.stone }
  }
  // 要塞兵营：棱堡窗 + 武库
  const a = new Art(16, 18)
  crenel(a, 2, 1, 12)
  flatRoof(a, 2, 2, 12, 2)
  wall(a, 2, 4, 12, 14, true, true)
  a.stamp(DOOR.double, 5, 11)
  a.stamp(WINDOW.shutter, 3, 7)
  a.stamp(WINDOW.shutter, 11, 7)
  a.rect(2, 3, 12, 1, 'z')
  return { a, roof: ROOF.slate, wallRamp: WALL.darkStone }
}

function castle(v: number, t: number): Built {
  // 城堡：中央主楼（雉堞+箭缝+拱门）+ 两翼角塔 + 王旗
  const a = new Art(20, 24)
  // 主楼
  a.vline(10, 0, 4, 't')
  a.set(10, 0, 'y')
  a.pole(10, 0)
  crenel(a, 6, 4, 8)
  flatRoof(a, 6, 5, 8, 2)
  wall(a, 6, 7, 8, 17, true, true)
  a.stamp(WINDOW.slit, 8, 10)
  a.stamp(WINDOW.slit, 12, 10)
  a.stamp(DOOR.arch, 9, 18)
  // 两翼角塔（矮一层）
  crenel(a, 1, 9, 4)
  crenel(a, 15, 9, 4)
  wall(a, 1, 10, 4, 14, true, true)
  wall(a, 15, 10, 4, 14, true, true)
  a.stamp(WINDOW.slit, 2, 14)
  a.stamp(WINDOW.slit, 17, 14)
  // 城墙腰线 + 基座
  a.hline(1, 12, 18, 'c')
  a.hline(0, 23, 20, 'u')
  a.dots(1, 23, 18, 4, 't')
  if (t >= 2) {
    // 金尖饰（高阶城堡：角塔戴金帽）
    a.set(2, 8, 'y'); a.set(3, 8, 'Y')
    a.set(16, 8, 'y'); a.set(17, 8, 'Y')
    a.set(9, 3, 'y'); a.set(10, 3, 'e'); a.set(11, 3, 'Y')
  }
  return { a, roof: ROOF.slate, wallRamp: WALL.stone }
}

function port(v: number, t: number): Built {
  // 港口：木栈桥（桥桩入水）+ 系柱 + 吊臂 + 系泊小舟 —— 小舟 = 港口的第一可读信号
  const a = new Art(20, t >= 2 ? 16 : 12)
  const deckY = t >= 2 ? 10 : 6
  // 栈桥板（横板 + 板缝）
  a.rect(1, deckY, 14, 3, 'U')
  for (let j = 1; j < 3; j += 2) a.hline(1, deckY + j, 14, 'V')
  a.hline(1, deckY, 14, 'T')
  // 桥桩入水（桩 + 水面暗环）
  a.dots(2, deckY + 3, 12, 4, 'H')
  a.dots(2, deckY + 3, 12, 4, 'I')
  // 系泊小舟（右舷：船壳 + 船舷 + 座板）
  a.hline(14, deckY + 1, 5, 'H')
  a.hline(14, deckY + 2, 5, 'I')
  a.set(15, deckY, 'G')
  a.set(17, deckY, 'G')
  a.vline(14, deckY, 1, 'H')
  a.vline(18, deckY, 2, 'H')
  // 系缆柱
  a.set(3, deckY - 1, 't')
  a.set(9, deckY - 1, 't')
  if (t === 0) {
    // 木吊臂：立柱 + 斜臂 + 吊索 + 货箱
    a.vline(5, deckY - 5, 5, 'H')
    a.set(4, deckY - 4, 'H'); a.set(6, deckY - 3, 'H'); a.set(7, deckY - 2, 'H')
    a.vline(8, deckY - 2, 2, 'O')
    a.rect(10, deckY - 2, 3, 2, 'G')
  } else {
    // 石堤 + 转臂吊（塔柱 + 悬臂 + 吊索货箱）
    a.rect(1, deckY, 4, 3, 't')
    a.hline(1, deckY, 4, 's')
    a.vline(6, deckY - 6, 6, 't')
    a.hline(4, deckY - 6, 7, 't')
    a.vline(9, deckY - 5, 5, 'O')
    a.rect(10, deckY - 2, 3, 2, 'G')
  }
  if (t >= 2) {
    // 仓库：石板顶 + 大门 + 门楣（立于桥尾）
    slabRoof(a, 3, 0, 10, 5, 1)
    wall(a, 4, 5, 8, 5)
    a.rect(6, 5, 4, 5, 'k')
    a.hline(5, 5, 6, 'e')
    a.set(4, 5, 'y'); a.set(11, 5, 'y')
  }
  // 王国尖旗
  a.vline(14, deckY - 4, 4, 'H')
  a.pole(14, deckY - 4)
  return { a, roof: ROOF.wood, wallRamp: WALL.wood }
}

function library(v: number, t: number): Built {
  if (t === 0) {
    // 书院：石板顶 + 砖墙 + 拱窗三连 + 金楣（顶/墙异色拉开对比）
    const a = new Art(14, 15)
    slabRoof(a, 1, 0, 12, 5, 2)
    wall(a, 2, 5, 10, 10, true, true)
    a.stamp(WINDOW.arch, 3, 7)
    a.stamp(WINDOW.arch, 9, 7)
    a.hline(2, 5, 10, 'e')
    a.stamp(DOOR.arch, 6, 9)
    a.set(6, 6, 'y'); a.set(7, 6, 'e'); a.set(8, 6, 'y') // 山花饰
    return { a, roof: ROOF.slate, wallRamp: WALL.brick }
  }
  // 藏书楼：金穹顶（塔座+半球+顶饰）+ 白墙拱窗 + 壁柱
  const a = new Art(16, 18)
  a.set(8, 0, 'y')
  a.vline(8, 1, 1, 'e')
  // 穹顶半球（上窄下宽递进 + 左受光右阴影）
  a.hline(7, 2, 4, 'y')
  a.hline(6, 3, 6, 'e')
  a.rect(6, 3, 6, 1, 'e')
  a.set(6, 3, 'y'); a.set(11, 3, 'Y')
  a.rect(5, 4, 8, 1, 'Y')
  a.set(5, 4, 'e'); a.set(12, 4, 'u')
  // 塔座（鼓座）
  a.rect(5, 5, 8, 2, 's')
  a.vline(12, 5, 2, 't')
  a.hline(5, 6, 8, 't')
  // 主体白墙 + 拱窗 + 板门
  wall(a, 2, 7, 12, 11)
  a.stamp(WINDOW.round, 3, 9)
  a.stamp(WINDOW.round, 10, 9)
  a.stamp(DOOR.panel, 6, 12)
  a.vline(2, 7, 11, 'b')
  a.vline(13, 7, 11, 'b')
  return { a, roof: ROOF.copper, wallRamp: WALL.white }
}

function market(v: number, t: number): Built {
  if (t === 0) {
    // 集市摊位：王国色条纹雨棚 + 货品
    const a = new Art(16, 13)
    // 摊台
    a.rect(2, 8, 12, 3, 'U')
    a.hline(2, 8, 12, 'T')
    a.vline(2, 11, 2, 'H')
    a.vline(13, 11, 2, 'H')
    // 条纹雨棚（F/w 相间 + 齿缘）
    a.rect(1, 3, 14, 4, 'w')
    for (let px = 1; px < 15; px += 4) {
      a.vline(px, 3, 4, 'F')
      a.vline(px + 1, 3, 4, 'F')
    }
    a.hline(1, 3, 14, 'h')
    a.dots(1, 7, 14, 2, 'F')
    // 支杆
    a.vline(2, 7, 1, 'H')
    a.vline(13, 7, 1, 'H')
    // 货品：瓜果 + 布匹
    a.set(4, 7, 'r'); a.set(6, 7, 'y'); a.set(8, 7, 'N')
    a.rect(10, 6, 3, 2, 'F')
    return { a, roof: ROOF.straw, wallRamp: WALL.wood }
  }
  if (t === 1) {
    // 大市：双摊 + 旌旗串 + 篷车
    const a = new Art(18, 14)
    a.rect(1, 8, 7, 3, 'U')
    a.rect(10, 8, 7, 3, 'U')
    a.hline(1, 8, 7, 'T')
    a.hline(10, 8, 7, 'T')
    a.rect(1, 3, 7, 4, 'w')
    for (let px = 1; px < 8; px += 4) a.vline(px, 3, 4, 'F')
    a.rect(10, 3, 7, 4, 'F')
    for (let px = 10; px < 17; px += 4) a.vline(px, 3, 4, 'w')
    a.hline(1, 3, 7, 'h')
    a.hline(10, 3, 7, 'h')
    // 旌旗串（三角旗）
    a.hline(1, 1, 16, 'H')
    a.set(3, 2, 'F'); a.set(7, 2, 'B'); a.set(11, 2, 'F'); a.set(15, 2, 'B')
    // 篷车轮
    a.set(5, 12, 'O'); a.set(13, 12, 'O')
    return { a, roof: ROOF.straw, wallRamp: WALL.wood }
  }
  // 商廊：拱廊 + 亭顶
  const a = new Art(18, 16)
  slabRoof(a, 1, 0, 16, 5, 2)
  wall(a, 2, 5, 14, 11)
  a.stamp(WINDOW.shop, 3, 7)
  a.stamp(WINDOW.shop, 10, 7)
  a.stamp(DOOR.arch, 7, 10)
  a.rect(3, 5, 12, 1, 'e')
  a.vline(2, 5, 11, 'b')
  a.set(8, 0, 'y')
  return { a, roof: ROOF.tile, wallRamp: WALL.plaster }
}

function temple(v: number, t: number): Built {
  if (t === 0) {
    // 神殿：白墙金顶 + 尖塔 + 钟形窗
    const a = new Art(14, 17)
    a.vline(7, 0, 3, 't')
    a.set(7, 0, 'y')
    a.pole(7, 0)
    slabRoof(a, 1, 3, 12, 5, 2)
    wall(a, 2, 8, 10, 9)
    a.stamp(WINDOW.arch, 3, 10)
    a.stamp(WINDOW.arch, 9, 10)
    a.stamp(DOOR.arch, 6, 11)
    a.hline(2, 8, 10, 'e')
    return { a, roof: ROOF.wood, wallRamp: WALL.white }
  }
  if (t === 1) {
    // 神庙：柱廊 + 三角楣
    const a = new Art(16, 19)
    a.vline(8, 0, 3, 't')
    a.set(8, 0, 'y')
    a.pole(8, 0)
    // 三角楣（阶式）
    a.hline(4, 3, 8, 'e')
    a.hline(3, 4, 10, 'Y')
    a.hline(2, 5, 12, 'y')
    a.hline(1, 6, 14, 'Y')
    // 柱廊
    for (const cx of [3, 6, 9, 12]) {
      a.vline(cx, 7, 9, 'h')
      a.vline(cx + 1, 7, 9, 's')
      a.hline(cx - 1, 6, 4, 'h')
    }
    a.rect(3, 7, 11, 9, 'a')
    for (const cx of [3, 6, 9, 12]) {
      a.vline(cx, 7, 9, 'h')
      a.vline(cx + 1, 7, 9, 's')
    }
    a.hline(2, 16, 12, 'c')
    a.stamp(DOOR.double, 6, 10)
    a.hline(1, 17, 14, 'u')
    return { a, roof: ROOF.tile, wallRamp: WALL.white }
  }
  // 大圣殿：金穹顶 + 尖塔
  const a = new Art(16, 21)
  a.set(8, 0, 'y')
  a.rect(7, 1, 3, 1, 'e')
  a.hline(5, 2, 7, 'y')
  a.hline(4, 3, 9, 'Y')
  a.hline(5, 4, 7, 'e')
  a.rect(6, 5, 5, 2, 'Y')
  slabRoof(a, 1, 7, 14, 4, 2)
  wall(a, 2, 11, 12, 10)
  a.stamp(WINDOW.round, 3, 13)
  a.stamp(WINDOW.round, 10, 13)
  a.stamp(DOOR.double, 6, 14)
  a.hline(2, 11, 12, 'e')
  a.vline(2, 11, 10, 'b')
  return { a, roof: ROOF.wood, wallRamp: WALL.white }
}

function wallSeg(v: number, t: number): Built {
  // 城墙段：雉堞 + 箭缝（连排成环）
  const h = t === 0 ? 10 : t === 1 ? 12 : 13
  const a = new Art(10, h)
  crenel(a, 1, 1, 8)
  wall(a, 1, 2, 8, h - 3, true, true)
  a.stamp(WINDOW.slit, 4, Math.floor(h / 2))
  a.hline(0, h - 1, 10, 'u')
  a.dots(1, h - 1, 8, 4, 't')
  if (t >= 2) {
    // 悬挑射孔（hoarding）
    a.hline(1, 3, 8, 'z')
    a.dots(2, 2, 6, 3, 'k')
  }
  return { a, roof: ROOF.stone, wallRamp: WALL.stone }
}

function fishery(v: number, t: number): Built {
  // 渔场：高脚木屋（桩柱入水）+ 晾网 + 鱼桶
  const a = new Art(13, 13)
  slabRoof(a, 2, 0, 9, 5, 2, false)
  thatchRidge(a, 2, 0, 9)
  wall(a, 3, 5, 7, 5)
  boards(a, 3, 5, 7, 5)
  a.stamp(DOOR.low, 5, 7)
  // 桩柱
  a.vline(4, 10, 3, 'H')
  a.vline(8, 10, 3, 'H')
  a.set(3, 12, 'I'); a.set(9, 12, 'I')
  // 晾网（斜挂）
  a.vline(11, 5, 6, 'j')
  a.dots(10, 6, 1, 1, 'j')
  a.set(11, 7, 'J')
  a.set(10, 8, 'j')
  // 鱼桶
  a.set(1, 11, 'e')
  a.set(1, 10, 'g')
  return { a, roof: ROOF.straw, wallRamp: WALL.wood }
}

function ram(v: number, t: number): Built {
  // 冲车：覆木冲棚 + 悬空底盘（车轴+大轮可见）+ 前伸撞木包铁头 —— 底盘间隙 = 车辆感
  const a = new Art(16, 12)
  // 覆棚（木坡顶 + 草捆压脊）
  slabRoof(a, 2, 0, 11, 4, 1, false)
  thatchRidge(a, 2, 0, 11)
  // 冲架侧板
  wall(a, 3, 4, 9, 3)
  boards(a, 3, 4, 9, 3)
  // 底盘（车轴 + 间隙透空）
  a.hline(4, 8, 8, 'z')
  // 撞木（前伸圆木双杆 + 包铁撞头）
  a.hline(0, 5, 10, 'H')
  a.hline(0, 6, 10, 'G')
  a.rect(0, 4, 2, 3, 'O')
  a.set(0, 4, 'z'); a.set(0, 6, 'z')
  // 大轮（辐条轮）
  a.rect(3, 9, 3, 3, 'O'); a.set(4, 10, '.')
  a.rect(10, 9, 3, 3, 'O'); a.set(11, 10, '.')
  // 王国幡
  a.vline(13, 2, 5, 'H')
  a.pole(13, 2)
  return { a, roof: ROOF.wood, wallRamp: WALL.wood }
}

function catapult(v: number, t: number): Built {
  // 投石机：A 字架 + 高扬摇臂 + 配重箱 + 络索 + 石弹（剪影：斜臂高耸）
  const a = new Art(14, 14)
  // A 字架（前视两腿 + 横撑）
  a.vline(4, 7, 6, 'H')
  a.vline(9, 7, 6, 'H')
  a.hline(5, 9, 4, 'H')
  a.hline(4, 13, 6, 'I')
  // 摇臂（左上高扬）+ 臂梢索环
  a.set(5, 6, 'H'); a.set(4, 5, 'H'); a.set(3, 4, 'H'); a.set(2, 3, 'H'); a.set(1, 2, 'H'); a.set(0, 1, 'H')
  a.set(0, 0, 'e')
  a.set(1, 1, 'G')
  // 配重箱（右侧垂坠）
  a.rect(6, 5, 3, 3, 'O')
  a.set(7, 6, 'z')
  a.vline(7, 4, 1, 'H')
  // 络索 + 待发石弹
  a.vline(0, 1, 3, 'O')
  a.set(1, 4, 's')
  // 轮
  a.set(5, 12, 'O')
  a.set(10, 12, 'O')
  // 王国幡
  a.vline(12, 4, 6, 'H')
  a.pole(12, 4)
  return { a, roof: ROOF.wood, wallRamp: WALL.wood }
}

// —— 奇观（2×2 巨构；hpRatio 三阶段施工态） ——

function pyramid(stage: 0 | 1 | 2): Built {
  const a = new Art(44, 27)
  if (stage === 0) {
    // 阶段一：石台地基 + 首层条石已铺半圈 + 采石场（石料成排）+ 单柱脚手架
    a.rect(2, 21, 40, 5, 't')
    a.hline(3, 21, 38, 's')
    a.hline(2, 25, 40, 'v')
    a.dots(4, 23, 36, 4, 'u')
    // 首层条石（左半已砌：两列方石 + 砌缝）
    a.rect(2, 17, 14, 4, 's')
    a.hline(2, 17, 14, 'h')
    for (let sx = 3; sx < 16; sx += 4) a.vline(sx, 18, 3, 't')
    // 采石场（成排方料 + 碎石）
    for (let sx = 22; sx < 38; sx += 5) {
      a.rect(sx, 18, 3, 3, 'u')
      a.set(sx + 1, 17, 't')
    }
    a.set(20, 20, 'v'); a.set(39, 20, 'v')
    // 单柱脚手架 + 吊索
    a.vline(18, 10, 7, 'e')
    a.hline(16, 10, 5, 'e')
    a.vline(17, 11, 6, 'O')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  if (stage === 1) {
    // 阶段二：底部两层落成 + 第三层在砌 + 上部脚手架
    a.rect(2, 21, 40, 5, 's')
    a.hline(3, 21, 38, 'h')
    a.hline(2, 25, 40, 'v')
    a.rect(7, 16, 30, 5, 't')
    a.hline(8, 16, 28, 's')
    a.hline(7, 20, 30, 'v')
    // 第三层半砌（左成右架）
    a.rect(12, 11, 10, 5, 's')
    a.hline(13, 11, 8, 'h')
    a.hline(12, 15, 10, 'v')
    for (const sx of [14, 26]) {
      a.vline(sx, 4, 7, 'e')
    }
    a.hline(14, 4, 13, 'e')
    a.hline(14, 9, 13, 'e')
    a.rect(20, 6, 3, 2, 'u') // 吊装石块
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  // 竣工：四层阶梯金字塔 + 石纹 + 金顶 + 王旗
  const layers = [
    { x: 2, y: 21, w: 40 },
    { x: 7, y: 16, w: 30 },
    { x: 12, y: 11, w: 20 },
    { x: 17, y: 6, w: 10 },
  ]
  for (const l of layers) {
    a.rect(l.x, l.y, l.w, 5, 't')
    a.hline(l.x + 1, l.y, l.w - 2, 's')
    a.hline(l.x, l.y + 4, l.w, 'v')
    // 石缝（两角低调点缀）
    a.dots(l.x + 2, l.y + 2, l.w - 4, 5, 'u')
    // 层角压顶石（左受光右阴影，硬化阶梯轮廓）
    a.set(l.x, l.y, 'h'); a.set(l.x + 1, l.y, 's')
    a.set(l.x + l.w - 1, l.y + 1, 'o')
  }
  a.hline(2, 21, 40, 'h') // 底缘受光
  // 金顶
  a.rect(19, 2, 6, 4, 'y')
  a.rect(20, 1, 4, 1, 'e')
  a.hline(19, 5, 6, 'Y')
  // 王旗
  a.vline(22, 0, 2, 't')
  a.pole(22, 0)
  return { a, roof: ROOF.stone, wallRamp: WALL.stone }
}

function lighthouse(stage: 0 | 1 | 2): Built {
  const a = new Art(14, 30)
  if (stage === 0) {
    // 阶段一：石基座 + 已砌两层塔身石壁 + 双柱脚手架 + 石料堆 —— 「在建」可读
    a.rect(1, 24, 12, 5, 't')
    a.hline(1, 24, 12, 's')
    a.hline(1, 28, 12, 'v')
    a.dots(2, 25, 10, 3, 'u')
    // 已砌塔身（两行石壁 + 砌口暗线）
    a.rect(4, 18, 6, 6, 'h')
    a.vline(9, 18, 6, 's')
    a.hline(4, 20, 6, 's')
    a.hline(4, 23, 6, 'v')
    // 脚手架（两侧双柱 + 双层横撑 + 吊索）
    for (const sx of [2, 11]) {
      a.vline(sx, 12, 12, 'e')
    }
    a.hline(2, 12, 10, 'f')
    a.hline(2, 17, 10, 'e')
    a.vline(7, 13, 5, 'O')
    // 石料堆
    a.rect(5, 21, 2, 2, 'u')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  if (stage === 1) {
    // 阶段二：塔身半高（红白条纹已现）+ 顶部脚手架续建
    a.rect(2, 24, 10, 5, 't')
    a.rect(4, 12, 6, 12, 'h')
    a.vline(9, 12, 12, 's')
    a.hline(4, 17, 6, 'r')
    a.hline(4, 22, 6, 'r')
    // 顶部脚手架（双柱 + 横撑 + 吊装石块）
    a.vline(2, 5, 7, 'e')
    a.vline(11, 5, 7, 'e')
    a.hline(2, 5, 10, 'f')
    a.hline(2, 9, 10, 'e')
    a.vline(7, 6, 6, 'O')
    a.rect(6, 8, 3, 2, 'u')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  // 竣工：石基 + 红白条纹塔 + 灯室 + 顶针
  a.rect(1, 25, 12, 4, 't')
  a.hline(1, 25, 12, 's')
  a.hline(1, 28, 12, 'v')
  // 塔身（收分三段 + 红白条纹）
  a.rect(3, 10, 8, 15, 'h')
  a.vline(10, 10, 15, 's')
  for (const ry of [13, 18, 23]) a.hline(3, ry, 8, 'r')
  a.rect(4, 8, 6, 2, 'h')
  a.vline(9, 8, 2, 's')
  // 灯室（玻璃 + 檐）
  a.rect(4, 4, 6, 4, 'w')
  a.set(5, 5, 'x'); a.set(8, 5, 'x')
  a.hline(3, 3, 8, 't')
  a.hline(3, 8, 8, 'v')
  // 穹顶 + 顶针
  a.hline(5, 2, 4, '5')
  a.set(4, 3, '5'); a.set(9, 3, '6')
  a.vline(6, 0, 2, 't')
  a.set(6, 0, 'y')
  a.pole(6, 0)
  return { a, roof: ROOF.copper, wallRamp: WALL.stone }
}

function cathedral(stage: 0 | 1 | 2): Built {
  const a = new Art(42, 32)
  if (stage === 0) {
    a.rect(3, 26, 36, 5, 't')
    a.hline(3, 26, 36, 's')
    for (const sx of [8, 20, 30]) {
      a.vline(sx, 14, 12, 'e')
      a.vline(sx + 5, 14, 12, 'e')
      a.hline(sx, 14, 6, 'e')
      a.hline(sx, 20, 6, 'e')
    }
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  if (stage === 1) {
    // 阶段二：中殿下段落成（拱窗 + 飞扶壁）+ 上段脚手架续建
    a.rect(3, 26, 36, 5, 't')
    a.hline(3, 26, 36, 's')
    a.rect(12, 18, 18, 8, 'a')
    a.vline(29, 18, 8, 'b')
    a.hline(13, 18, 16, 's')
    a.hline(12, 25, 18, 'c')
    // 已成部分的拱窗 + 扶壁尖
    a.stamp(WINDOW.arch, 16, 20)
    a.stamp(WINDOW.arch, 23, 20)
    a.set(10, 24, 'v'); a.set(11, 23, 'v'); a.set(11, 22, 'v')
    a.set(31, 24, 'v'); a.set(31, 23, 'v'); a.set(30, 22, 'v')
    // 上段脚手架（三柱 + 双层横撑 + 吊装石块）
    for (const sx of [13, 20, 28]) {
      a.vline(sx, 6, 12, 'e')
    }
    a.hline(13, 6, 16, 'f')
    a.hline(13, 11, 16, 'e')
    a.hline(13, 16, 16, 'e')
    a.rect(19, 12, 4, 3, 'u')
    a.vline(21, 7, 5, 'O')
    return { a, roof: ROOF.stone, wallRamp: WALL.stone }
  }
  // 竣工：中殿金顶 + 双塔 + 玫瑰窗 + 飞扶壁
  // 中殿
  slabRoof(a, 12, 12, 18, 7, 2)
  a.rect(13, 19, 16, 12, 'a')
  a.vline(27, 19, 12, 'b')
  a.hline(13, 19, 16, 'c')
  a.hline(13, 30, 16, 'c')
  // 玫瑰窗 + 拱窗
  a.stamp(WINDOW.round, 19, 21)
  a.stamp(WINDOW.arch, 15, 24)
  a.stamp(WINDOW.arch, 24, 24)
  a.stamp(DOOR.double, 18, 25)
  // 双塔（雉堞 + 金尖）
  for (const tx of [3, 31]) {
    crenel(a, tx + 1, 8, 6)
    wall(a, tx + 1, 9, 6, 22, true, true)
    a.stamp(WINDOW.slit, tx + 3, 13)
    a.stamp(WINDOW.slit, tx + 3, 19)
    a.set(tx + 2, 6, 'y'); a.set(tx + 3, 5, 'e'); a.set(tx + 4, 5, 'Y'); a.set(tx + 5, 6, 'Y')
    a.vline(tx + 3, 3, 2, 't')
  }
  a.pole(6, 3)
  a.pole(34, 3)
  // 飞扶壁（拱撑）
  a.set(10, 24, 'v'); a.set(11, 23, 'v'); a.set(11, 22, 'v')
  a.set(30, 24, 'v'); a.set(30, 23, 'v'); a.set(29, 22, 'v')
  // 山顶金十字
  a.vline(20, 8, 4, 'e')
  a.hline(19, 9, 3, 'e')
  // 基座
  a.hline(2, 31, 38, 'u')
  a.dots(3, 31, 36, 5, 't')
  return { a, roof: ROOF.wood, wallRamp: WALL.stone }
}

function mine(v: number, t: number): Built {
  // 矿井：木井架（高 A 形 + 卷扬轮）+ 黑坑口拱 + 轨道矿车 —— 浅木深口拉开对比
  const a = new Art(15, 16)
  // 轨道（枕木点 + 钢轨）
  a.hline(10, 15, 5, 'z')
  a.dots(10, 14, 5, 2, 'O')
  // 矿车（斗 + 轮）
  a.rect(11, 12, 3, 2, 'O')
  a.set(11, 14, 'z'); a.set(13, 14, 'z')
  // 坑口（黑拱 + 木框门楣立柱）
  a.rect(4, 9, 5, 6, 'k')
  a.set(5, 9, '.'); a.set(8, 9, '.')
  a.hline(3, 8, 7, 'T')
  a.vline(3, 9, 6, 'U'); a.vline(9, 9, 6, 'U')
  // 井架（高 A 形 + 顶部卷扬轮 + 斜撑）
  a.vline(5, 1, 7, 'T')
  a.vline(8, 1, 7, 'T')
  a.set(4, 7, 'U'); a.set(9, 7, 'U')
  a.set(6, 4, 'U'); a.set(7, 4, 'U')
  a.rect(5, 0, 3, 1, 't')
  a.set(6, 0, 's')
  a.hline(6, 2, 1, 'O')
  // 吊线（从轮到坑口）
  a.vline(6, 1, 7, 'O')
  // 矿灯
  a.set(2, 10, 'y')
  if (t >= 1) {
    // 碎矿水轮（左：轮辐）
    a.rect(0, 10, 4, 4, 'T')
    a.set(1, 11, 't'); a.set(2, 12, 't')
  }
  if (t >= 2) {
    // 蒸汽井口：铁烟囱 + 管线
    a.vline(13, 5, 6, 'O')
    a.set(13, 4, 'z')
    a.hline(9, 8, 5, 'O')
  }
  return { a, roof: ROOF.wood, wallRamp: WALL.wood }
}

function kelp(v: number, t: number): Built {
  // 海带田（平贴水面）：两行浮球 + 短绳段 + 垂挂海带丛 —— 大面积留空透出海水，
  // 红浮球在水面上自然跳出（拒绝满幅条纹噪点）
  const a = new Art(24, 10)
  // 浮球行（交错两行；球间短绳段）
  for (const bx of [2, 8, 14, 20]) {
    a.set(bx, 2, 'r'); a.set(bx + 1, 2, 'R')
    a.hline(bx + 2, 2, 4, 'j')
    a.vline(bx, 3, 2, 'J') // 短锚缆
  }
  for (const bx of [5, 11, 17]) {
    a.set(bx, 6, 'r'); a.set(bx + 1, 6, 'R')
    a.hline(bx + 2, 6, 4, 'j')
    a.vline(bx, 7, 2, 'J')
  }
  // 垂挂海带丛（深浅绿飘带，挂在浮球缆上）
  for (const kx of [3, 9, 15, 21]) {
    a.vline(kx, 4, 5, 'm')
    a.set(kx + 1, 5, 'n')
    a.set(kx - 1, 6, 'n')
    a.set(kx, 8, 'M')
  }
  for (const kx of [6, 12, 18]) {
    a.vline(kx, 8, 2, 'm')
    a.set(kx + 1, 8, 'n')
  }
  // 水面闪点
  a.set(1, 5, 'i'); a.set(13, 9, 'i'); a.set(22, 4, 'L')
  return { a, roof: ROOF.straw, wallRamp: WALL.wood, flat: true }
}

function rig(v: number, t: number): Built {
  // 石油平台：四根钢腿桩 + 高对比甲板 + 收分井架 + 火炬塔（焰为后处理）
  const a = new Art(17, 22)
  // 甲板（亮面 + 阴影沿，与暗腿拉开对比）
  a.rect(1, 8, 15, 3, 's')
  a.hline(1, 8, 15, 'h')
  a.hline(1, 10, 15, 'v')
  // 栏杆
  a.dots(1, 7, 15, 2, 'o')
  a.hline(1, 6, 15, 'z')
  // 井架（收分塔 + 交叉撑）
  a.vline(6, 0, 6, 'z')
  a.vline(8, 0, 6, 'z')
  a.set(5, 5, 'O'); a.set(9, 5, 'O')
  a.set(4, 7, 'o'); a.set(10, 7, 'o')
  a.hline(6, 2, 3, 'O')
  a.set(7, 1, 'O')
  a.set(7, 4, 'O')
  // 四根钢腿（分离清晰 + 交叉斜撑）
  for (const lx of [2, 6, 11, 14]) {
    a.vline(lx, 11, 9, 'O')
    a.vline(lx + 1, 11, 9, 'z')
  }
  a.set(3, 13, 'z'); a.set(5, 15, 'z'); a.set(7, 13, 'z')
  a.set(10, 15, 'z'); a.set(12, 13, 'z'); a.set(13, 17, 'z')
  // 火炬塔（右上 + 顶部平台）
  a.vline(14, 3, 5, 'O')
  a.set(13, 2, 'z'); a.set(15, 3, 'z')
  // 油罐（甲板左端）+ 管线
  a.rect(2, 11, 3, 3, 't')
  a.set(3, 12, 's')
  a.hline(5, 12, 3, 'o')
  return { a, roof: ROOF.dark, wallRamp: WALL.steel }
}

// ---------------------------------------------------------------------------
// —— 注册表 + 烘焙缓存 + 绘制入口 ——

type Painter = (v: number, t: number) => Built
type StagePainter = (s: 0 | 1 | 2) => Built

const PAINTERS: Record<number, Painter> = {}
PAINTERS[B.HOUSE] = house
PAINTERS[B.CAPITAL] = capital
PAINTERS[B.TOWER] = tower
PAINTERS[B.FARM] = farm
PAINTERS[B.BARRACKS] = barracks
PAINTERS[B.CASTLE] = castle
PAINTERS[B.PORT] = port
PAINTERS[B.LIBRARY] = library
PAINTERS[B.MARKET] = market
PAINTERS[B.TEMPLE] = temple
PAINTERS[B.WALL] = wallSeg
PAINTERS[B.FISHERY] = fishery
PAINTERS[B.RAM] = ram
PAINTERS[B.CATAPULT] = catapult
PAINTERS[B.MINE] = mine
PAINTERS[B.KELP] = kelp
PAINTERS[B.RIG] = rig

const STAGE_PAINTERS: Record<number, StagePainter> = {
  [B.PYRAMID]: pyramid,
  [B.LIGHTHOUSE]: lighthouse,
  [B.CATHEDRAL]: cathedral,
}

interface StructCanvas {
  cv: HTMLCanvasElement
  poles: number[] // 格内坐标对（旗杆顶）
  w: number
  h: number
  flat: boolean
}

const structCache = new Map<string, StructCanvas>()

function civPal(civColor: [number, number, number] | null): { F: string; A: string; B: string } {
  if (!civColor) return { F: hexOf(C.grey6), A: hexOf(C.grey4), B: hexOf(C.grey8) }
  return {
    F: css(civColor),
    A: css(deepen(civColor)),
    B: css(lighten(civColor, 0.24)),
  }
}

function structureOf(
  kind: number, tier: number, variant: number, lit: boolean,
  civColor: [number, number, number] | null, stage?: 0 | 1 | 2,
): StructCanvas | null {
  const civKey = civColor ? `${civColor[0] >> 4},${civColor[1] >> 4},${civColor[2] >> 4}` : 'n'
  const key = `${kind}|${stage ?? tier}|${variant & 3}|${lit ? 1 : 0}|${civKey}`
  let sc = structCache.get(key)
  if (sc) return sc
  const built = stage !== undefined
    ? STAGE_PAINTERS[kind]?.(stage)
    : PAINTERS[kind]?.(variant, tier)
  if (!built) return null
  const pal: GridPalette = { ...legend(built.roof, built.wallRamp, lit, built.alt ?? ROOF.slate), ...civPal(civColor) }
  const cv = bakeGrid(built.a.grid(), pal, !built.flat)
  sc = { cv, poles: built.a.poles.slice(), w: cv.width, h: cv.height, flat: !!built.flat }
  structCache.set(key, sc)
  if (structCache.size > 600) {
    // 简单回收：超限清空（建筑组合有限，重烘成本低）
    const keep = key
    structCache.clear()
    structCache.set(keep, sc)
  }
  return sc
}

/** 超限纪元光环色（与 sprites.ts INF_AURA 同源） */
const INF_AURA = ['#7df9ff', '#c084fc', '#f0abfc', '#fbbf24', '#a3e635', '#34d399', '#60a5fa', '#f87171']

// ─── v1.13 营地帐篷（低阶段聚落的住宅形态：兽皮尖帐 + 国色门帘 + 篝火微光） ───
// art 坐标系：调用方已在 layer B（内部再包 0.25 → 8px/格；底边贴地）。
// 确定性变体：b.i 哈希 → 帐宽（4/5px）/补丁位/门帘开合；夜间门帘透暖光。
function drawCampTent(
  wc: CanvasRenderingContext2D,
  b: Building,
  civColor: [number, number, number] | null,
  night: boolean,
  fc: number,
): void {
  const h = (b.i * 2654435761) >>> 0
  const wide = (h & 3) === 0
  const cx = b.x * 8 + 4
  const base = b.y * 8 + 8
  const w = wide ? 5 : 4
  const ht = wide ? 5 : 6
  wc.save()
  wc.scale(0.25, 0.25)
  try {
    // 帐体（兽皮暖褐——三角帐面两段明暗）
    wc.fillStyle = '#8a6a48'
    wc.beginPath()
    wc.moveTo(cx, base - ht)
    wc.lineTo(cx - (w >> 1), base)
    wc.lineTo(cx + (w >> 1), base)
    wc.closePath()
    wc.fill()
    wc.fillStyle = '#75593c'
    wc.beginPath()
    wc.moveTo(cx, base - ht)
    wc.lineTo(cx + (w >> 1), base)
    wc.lineTo(cx + 1, base)
    wc.closePath()
    wc.fill()
    // 帐尖木杆
    wc.fillStyle = '#4a3626'
    wc.fillRect(cx - 0.5, base - ht - 1.5, 1, 2)
    // 缝线补丁（哈希变体——风尘仆仆的迁徙者居所）
    if ((h >> 3) & 1) {
      wc.fillStyle = '#9c7c58'
      wc.fillRect(cx - 1, base - 2, 1.5, 1.5)
    }
    // 门帘（国色——营地的归属一目了然；夜间透暖光）
    const trim = civColor ? `rgb(${civColor[0]},${civColor[1]},${civColor[2]})` : '#b08a5a'
    wc.fillStyle = night ? (fc % 40 < 20 ? '#ffd98a' : '#e8b45f') : trim
    wc.beginPath()
    wc.moveTo(cx, base - ht + 2.5)
    wc.lineTo(cx - 1.2, base - 0.5)
    wc.lineTo(cx + 1.2, base - 0.5)
    wc.closePath()
    wc.fill()
    // 夜间地光（篝火余温——门帘下的暖晕）
    if (night) {
      wc.fillStyle = 'rgba(255,190,90,0.16)'
      wc.beginPath()
      wc.arc(cx, base - 1, 4, 0, Math.PI * 2)
      wc.fill()
    }
  } finally {
    wc.restore()
  }
}

export interface ArtBuildingOpts {
  tier: number
  hpRatio: number
  fc: number
  night: boolean
  bedN: number
  /** v1.13 营地视觉形态：帐篷（阶段 <2 的聚落——茅舍换兽皮尖帐，营地一眼可辨） */
  tent?: boolean
}

/** art 空间建筑绘制入口（在 layer B 内调用；内部包 0.25 缩放 → 8px/格） */
export function drawArtBuilding(
  wc: CanvasRenderingContext2D,
  b: Building,
  civColor: [number, number, number] | null,
  opts: ArtBuildingOpts,
): void {
  const { tier, hpRatio, fc, night } = opts
  // —— v1.13 营地视觉形态：低阶段（营地/村落）住宅画帐篷（兽皮尖帐 + 国色门帘 + 暖火光）——
  //    坐标系同源（scale 0.25 → 8px/格；底边贴地）；确定性变体（b.i 哈希——帐型/补丁/门帘色）
  if (b.kind === B.HOUSE && opts.tent) {
    drawCampTent(wc, b, civColor, night, fc)
    return
  }
  // —— #96 时代深化：高阶住宅（3 哥特庄园 / 4 公寓楼 / 5 摩天楼）切 Apollo 全库宅邸 ——
  //    坐标系与下方同源（scale 0.25 → 8px/格；居中×底边贴地）；夜窗点亮/冬季雪顶内置。
  if (b.kind === B.HOUSE && tier >= 3) {
    const kind = tier >= 5 ? 'Skyscraper' : tier === 4 ? 'Apartment' : 'Manor'
    const cv = getBuildingSprite(kind, tier >= 5 ? 5 : tier === 4 ? 5 : 5, 5, b.i & 7, night ? 2 : 0, 1, 4)
    if (cv) {
      wc.save()
      wc.scale(0.25, 0.25)
      try {
        const cx = b.x * 8 + 4
        const base = b.y * 8 + 8
        wc.drawImage(cv, cx - (cv.width >> 1), base - cv.height + 4)
      } finally {
        wc.restore()
      }
      return
    }
  }
  const isWonder = STAGE_PAINTERS[b.kind] !== undefined
  const stage: 0 | 1 | 2 = hpRatio < 0.34 ? 0 : hpRatio < 1 ? 1 : 2
  const lit = night && (b.kind !== B.HOUSE || opts.bedN > 0)
  const sc = structureOf(b.kind, tier, b.i, lit, civColor, isWonder ? stage : undefined)
  if (!sc) return
  wc.save()
  wc.scale(0.25, 0.25)
  try {
    const cx = b.x * 8 + 4
    const base = b.y * 8 + 8
    const dx = cx - (sc.w >> 1)
    const dy = base - sc.h
    // 落影（平贴地块无影）
    if (!sc.flat) {
      const sw = Math.min(24, sc.w - 2)
      wc.fillStyle = 'rgba(28,20,12,0.20)'
      wc.fillRect(cx - (sw >> 1), base - 2, sw, 2)
    }
    wc.drawImage(sc.cv, dx, dy)
    // —— 旗（2 帧飘动；王国色） ——
    if (sc.poles.length && civColor) {
      const flap = (fc >> 3) & 1
      wc.fillStyle = '#3a342c'
      for (let p = 0; p < sc.poles.length; p += 2) {
        const px = dx + sc.poles[p]
        const py = dy + sc.poles[p + 1]
        wc.fillStyle = css(civColor)
        wc.fillRect(px + 1, py, 3, 2)
        wc.fillRect(px + 4, py + flap, 2, 2)
      }
    }
    // —— 超限纪元光环（阶位 > 2） ——
    if (tier > 2) {
      const aura = INF_AURA[(tier - 3) % INF_AURA.length]
      const pulse = ((fc >> 4) & 1) === 0
      wc.fillStyle = aura
      wc.fillRect(dx + (sc.w >> 1) - 1, dy - 3 - (pulse ? 1 : 0), 2, 2)
      wc.globalAlpha = pulse ? 0.85 : 0.4
      wc.fillRect(dx + (sc.w >> 1) - 2, dy - 6 - (pulse ? 1 : 0), 4, 1)
      wc.globalAlpha = 1
    }
    // —— 灯塔夜光（竣工态） ——
    if (b.kind === B.LIGHTHOUSE && stage === 2 && night) {
      const flick = ((fc >> 3) & 1) === 1
      wc.fillStyle = flick ? 'rgba(255,232,163,0.30)' : 'rgba(255,217,61,0.20)'
      wc.fillRect(dx + (sc.w >> 1) - 7, dy + 2, 14, 8)
      wc.fillStyle = flick ? 'rgba(255,243,196,0.16)' : 'rgba(255,232,163,0.10)'
      wc.fillRect(dx + (sc.w >> 1) - 11, dy - 2, 22, 14)
    }
    // —— 钻井平台火炬（常燃 + 闪烁） ——
    if (b.kind === B.RIG && hpRatio >= 1) {
      const fx = dx + 14
      const fy = dy + 1
      const flick = (fc >> 2) & 3
      wc.fillStyle = '#de9e41'
      wc.fillRect(fx - 1, fy - 2 - (flick & 1), 2, 2 + (flick & 1))
      wc.fillStyle = '#e8c170'
      wc.fillRect(fx, fy - 4 - (flick >> 1), 1, 2)
      wc.fillStyle = 'rgba(222,158,65,0.18)'
      wc.fillRect(fx - 3, fy - 6, 6, 7)
    }
    // —— 受损冒烟（<60% 轻烟 / <30% 浓烟 + 火点） ——
    if (hpRatio < 0.6 && !sc.flat) {
      const heavy = hpRatio < 0.3
      const flick = ((fc >> 2) + b.i) & 3
      const sx = cx + ((b.i % 3) - 1) * 3
      const sy = dy
      for (let q = 0; q < (heavy ? 3 : 2); q++) {
        const ph = (flick + q) & 3
        wc.fillStyle = heavy ? 'rgba(70,64,58,0.75)' : 'rgba(110,104,96,0.6)'
        wc.fillRect(sx + (ph === 1 ? 2 : ph === 3 ? -2 : 0), sy - q * 4 - (ph >> 1) * 2, 4 - (q > 1 ? 2 : 0), 2)
      }
      if (heavy && fc % 8 < 4) {
        wc.fillStyle = '#ff9b2d'
        wc.fillRect(sx, sy - 10, 2, 2)
      }
      // 焦痕
      wc.fillStyle = 'rgba(20,16,12,0.55)'
      wc.fillRect(cx - 2, base - 3, 2, 3)
      if (heavy) wc.fillRect(cx + 2, base - 2, 2, 2)
    }
  } finally {
    wc.restore()
  }
}

/** QA：已烘焙建筑数 */
export function structureCacheSize(): number {
  return structCache.size
}

// ---------------------------------------------------------------------------
// —— QA：节点侧预览钩子（bun scripts/world-sheet.ts 用；不触 DOM） ——

export interface StructurePreview {
  grid: Grid
  pal: GridPalette
  flat: boolean
  poles: number[]
  name: string
}

export function structurePreview(kind: number, tier: number, variant = 0, stage?: 0 | 1 | 2, civColor: [number, number, number] | null = [207, 87, 60]): StructurePreview | null {
  const built = stage !== undefined
    ? STAGE_PAINTERS[kind]?.(stage)
    : PAINTERS[kind]?.(variant, tier)
  if (!built) return null
  const lit = false
  const pal: GridPalette = { ...legend(built.roof, built.wallRamp, lit, built.alt ?? ROOF.slate), ...civPal(civColor) }
  return {
    grid: built.a.grid(),
    pal,
    flat: !!built.flat,
    poles: built.a.poles.slice(),
    name: `k${kind}_t${tier}${stage !== undefined ? `_s${stage}` : ''}`,
  }
}

/** 全部可预览组合（kind × tier / 奇观 × stage） */
export function structurePreviewList(): { kind: number; tier: number; stage?: 0 | 1 | 2 }[] {
  const out: { kind: number; tier: number; stage?: 0 | 1 | 2 }[] = []
  for (const k of Object.keys(PAINTERS).map(Number).sort((a, b) => a - b)) {
    const tiers = k === B.FARM || k === B.MARKET || k === B.PORT || k === B.BARRACKS || k === B.TOWER || k === B.MINE || k === B.HOUSE || k === B.CAPITAL || k === B.LIBRARY || k === B.TEMPLE || k === B.WALL ? [0, 1, 2] : [0]
    for (const t of tiers) out.push({ kind: k, tier: t })
  }
  for (const k of Object.keys(STAGE_PAINTERS).map(Number).sort((a, b) => a - b)) {
    for (const s of [0, 1, 2] as const) out.push({ kind: k, tier: 0, stage: s })
  }
  return out
}
