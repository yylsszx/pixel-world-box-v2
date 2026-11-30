// ============ 世界美术预览表（bun scripts/world-sheet.ts） ============
// 三张表：①树/植被物种 + 尺度对比（人 vs 动物缩放后）②建筑全组合 ③动物缩放核验
// 无浏览器、无 canvas：自研 Raster + PNG 编码器 + NN 缩放/补缝（与 scale.ts 同算法）。

import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

class Raster {
  w: number; h: number; buf: Uint8ClampedArray
  fillStyle = ''
  constructor(w: number, h: number) {
    this.w = w; this.h = h
    this.buf = new Uint8ClampedArray(w * h * 4)
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const [r, g, b] = parseColor(this.fillStyle)
    for (let yy = Math.max(0, x === (x | 0) ? y | 0 : Math.floor(y)); yy < Math.min(this.h, y + h); yy++) {
      for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(this.w, x + w); xx++) {
        const i = (yy * this.w + xx) * 4
        this.buf[i] = r; this.buf[i + 1] = g; this.buf[i + 2] = b; this.buf[i + 3] = 255
      }
    }
  }
  toPNG(): Buffer { return encodePNG(this.w, this.h, this.buf) }
}
function parseColor(s: string): [number, number, number] {
  if (s[0] === '#') return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)]
  const m = s.match(/(\d+)[, ]+(\d+)[, ]+(\d+)/)!
  return [+m[1], +m[2], +m[3]]
}
function crc32(buf: Buffer): number {
  let c: number
  const table: number[] = []
  for (let n = 0; n < 256; n++) {
    c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  let crc = 0xffffffff
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, crcBuf])
}
function encodePNG(w: number, h: number, rgba: Uint8ClampedArray): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const o = y * (w * 3 + 1) + 1 + x * 3
      raw[o] = rgba[i]; raw[o + 1] = rgba[i + 1]; raw[o + 2] = rgba[i + 2]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function paintGridR(r: Raster, g: readonly string[], pal: Record<string, string>, x0: number, y0: number, autoOutline = false) {
  const solid = (x: number, y: number) => y >= 0 && y < g.length && x >= 0 && x < g[y].length && g[y][x] !== '.' && g[y][x] !== ' '
  for (let y = 0; y < g.length; y++) {
    const row = g[y]
    for (let x = 0; x < row.length; x++) {
      const ch = row[x]
      if (ch === '.' || ch === ' ') continue
      r.fillStyle = ch === 'k' ? (pal.k ?? '#241527') : (pal[ch] ?? '#ff00ff')
      r.fillRect(x0 + x, y0 + y, 1, 1)
    }
  }
  if (autoOutline) {
    r.fillStyle = pal.k ?? '#241527'
    for (let y = 0; y < g.length; y++)
      for (let x = 0; x < g[y].length; x++) {
        if (solid(x, y)) continue
        if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) r.fillRect(x0 + x, y0 + y, 1, 1)
      }
  }
}

/** NN 缩放 —— f<1 等轴时走特征感知抽线（与 scale.ts thinScale 同算法） */
function nnScaleRaster(src: Raster, f: number): Raster {
  const w = Math.max(1, Math.round(src.w * f))
  const h = Math.max(1, Math.round(src.h * f))
  if (f < 1) {
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < src.w && y < src.h && src.buf[(y * src.w + x) * 4 + 3] > 8
    const colBad = new Array<number>(src.w).fill(0)
    const colCnt = new Array<number>(src.w).fill(0)
    const rowBad = new Array<number>(src.h).fill(0)
    const rowCnt = new Array<number>(src.h).fill(0)
    for (let y = 0; y < src.h; y++)
      for (let x = 0; x < src.w; x++) {
        if (!solid(x, y)) continue
        colCnt[x]++; rowCnt[y]++
        if (!solid(x - 1, y) && !solid(x + 1, y)) colBad[x]++
        if (!solid(x, y - 1) && !solid(x, y + 1)) rowBad[y]++
      }
    let torsoMax = 0, maxCnt = -1, bottomRow = 0
    for (let y = 0; y < src.h; y++) {
      if (rowCnt[y] > maxCnt) { maxCnt = rowCnt[y]; torsoMax = y }
      if (rowCnt[y] > 0) bottomRow = y
    }
    const colScores = colBad.map((b, x) => b * 1000 + colCnt[x])
    const rowScores = rowBad.map((b, y) => b * 1000 + rowCnt[y] + (y > torsoMax ? 30 : 0) + (y === bottomRow ? 1e6 : 0))
    const pickBy = (scores: number[], n: number) => {
      const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b])
      return new Set(idx.slice(0, n))
    }
    const dropCols = pickBy(colScores, src.w - w)
    const dropRows = pickBy(rowScores, src.h - h)
    const out = new Raster(w, h)
    let oy = 0
    for (let y = 0; y < src.h; y++) {
      if (dropRows.has(y)) continue
      let ox = 0
      for (let x = 0; x < src.w; x++) {
        if (dropCols.has(x)) continue
        const si = (y * src.w + x) * 4
        const di = (oy * w + ox) * 4
        out.buf[di] = src.buf[si]; out.buf[di + 1] = src.buf[si + 1]; out.buf[di + 2] = src.buf[si + 2]; out.buf[di + 3] = src.buf[si + 3]
        ox++
      }
      oy++
    }
    return out
  }
  const out = new Raster(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.w - 1, Math.floor(x / f))
      const sy = Math.min(src.h - 1, Math.floor(y / f))
      const i = (sy * src.w + sx) * 4
      if (src.buf[i + 3] === 0) continue
      const o = (y * w + x) * 4
      out.buf[o] = src.buf[i]; out.buf[o + 1] = src.buf[i + 1]; out.buf[o + 2] = src.buf[i + 2]; out.buf[o + 3] = 255
    }
  return out
}

/** 描边 pass（与 scale.ts outlinePass 同算法：空心四邻补 INK） */
function outlinePassR(r: Raster) {
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < r.w && y < r.h && r.buf[(y * r.w + x) * 4 + 3] > 8
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) {
      if (solid(x, y)) continue
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) {
        const o = (y * r.w + x) * 4
        r.buf[o] = 0x24; r.buf[o + 1] = 0x15; r.buf[o + 2] = 0x27; r.buf[o + 3] = 255
      }
    }
}

/** 补缝（与 scale.ts gapFillPass 同算法） */
function gapFill(r: Raster) {
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < r.w && y < r.h && r.buf[(y * r.w + x) * 4 + 3] > 8
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) {
      if (solid(x, y)) continue
      if ((solid(x - 1, y) && solid(x + 1, y)) || (solid(x, y - 1) && solid(x, y + 1))) {
        const o = (y * r.w + x) * 4
        r.buf[o] = 0x24; r.buf[o + 1] = 0x15; r.buf[o + 2] = 0x27; r.buf[o + 3] = 255
      }
    }
}

// ============ 模块加载 ============
import { TREE_SPECIES, treeGridOf } from '../src/lib/game/art/vegetation'
import { structurePreview, structurePreviewList } from '../src/lib/game/art/structures'
import { paintPerson, PERSON_CELL, type PersonSpec } from '../src/lib/game/art/people'
import {
  DEER, DEER_PAL, WOLF, WOLF_PAL, BEAR, BEAR_PAL, BOAR, BOAR_PAL, HORSE_STAND, HORSE_PAL,
  SHEEP, SHEEP_PAL, PIG, PIG_PAL, FOX, FOX_PAL, CAMEL, CAMEL_PAL,
} from '../src/lib/game/art/fauna'

interface Entry { name: string; draw: (r: Raster, x: number, y: number, box: number) => void }

function renderSheet(items: Entry[], cols: number, box: number, scale: number, out: string, ground = false) {
  const rows = Math.ceil(items.length / cols)
  const W = cols * box
  const H = rows * box
  const r = new Raster(W, H)
  for (let y = 0; y < H; y += 4)
    for (let x = 0; x < W; x += 4) {
      r.fillStyle = ((x / 4 + y / 4) & 1) === 0 ? '#46413a' : '#3b372f'
      r.fillRect(x, y, 4, 4)
    }
  if (ground) {
    for (let i = 0; i < items.length; i++) {
      const x = (i % cols) * box
      const y = Math.floor(i / cols) * box
      r.fillStyle = '#6a8344'
      r.fillRect(x, y + box - 3, box, 3)
      r.fillStyle = '#4f6838'
      r.fillRect(x, y + box - 1, box, 1)
    }
  }
  items.forEach((e, i) => {
    const x = (i % cols) * box
    const y = Math.floor(i / cols) * box
    e.draw(r, x, y, box)
  })
  const big = new Raster(W * scale, H * scale)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      if (r.buf[i + 3] === 0) continue
      big.fillStyle = `rgb(${r.buf[i]},${r.buf[i + 1]},${r.buf[i + 2]})`
      big.fillRect(x * scale, y * scale, scale, scale)
    }
  writeFileSync(out, big.toPNG())
  console.log(`wrote ${out} (${W * scale}x${H * scale}) — ${items.length} cells`)
  items.forEach((e, i) => console.log(`  [r${Math.floor(i / cols)} c${i % cols}] ${e.name}`))
}

// —— ① 树物种表（含尺度参照：成人与鹿/熊同框） ——
const treeEntries: Entry[] = []
for (const name of TREE_SPECIES) {
  const t = treeGridOf(name)
  if (!t) continue
  treeEntries.push({
    name,
    draw: (r, x, y, box) => {
      const w = Math.max(...t.g.map((s) => s.length))
      // 树影
      r.fillStyle = 'rgba(28,20,12,0.55)'
      r.fillRect(x + (box >> 1) - 3, y + box - 4, 7, 2)
      paintGridR(r, t.g, t.pal, x + ((box - w) >> 1), y + box - 3 - t.g.length, false)
    },
  })
}

// —— ② 尺度对比表：人（×1.125 预期 18px）vs 动物（缩放后） ——
function scaledAnimalEntry(name: string, g: readonly string[], pal: Record<string, string>, auto: boolean, f: number): Entry {
  return {
    name: `${name}@${f}`,
    draw: (r, x, y, box) => {
      const w = Math.max(...g.map((s) => s.length))
      // 与 scale.ts 完全同路径：auto 精灵先只画材质（不描边）
      const sub = new Raster(w, g.length)
      paintGridR(sub, g, pal, 0, 0, auto ? false : true)
      let cv = sub
      if (f !== 1) {
        cv = nnScaleRaster(sub, f)
        if (auto) outlinePassR(cv)
        else gapFill(cv)
      }
      r.fillStyle = 'rgba(28,20,12,0.5)'
      r.fillRect(x + (box >> 1) - 3, y + box - 4, 7, 2)
      for (let yy = 0; yy < cv.h; yy++)
        for (let xx = 0; xx < cv.w; xx++) {
          const i = (yy * cv.w + xx) * 4
          if (cv.buf[i + 3] === 0) continue
          r.fillStyle = `rgb(${cv.buf[i]},${cv.buf[i + 1]},${cv.buf[i + 2]})`
          r.fillRect(x + ((box - cv.w) >> 1) + xx, y + box - 3 - cv.h + yy, 1, 1)
        }
    },
  }
}

function personEntry(name: string, spec: PersonSpec, k: number): Entry {
  return {
    name,
    draw: (r, x, y, box) => {
      const sub = new Raster(PERSON_CELL, PERSON_CELL)
      paintPerson(sub as unknown as CanvasRenderingContext2D, 0, 0, spec)
      // 以 k 缩放（模拟 PERSON_BASE_SCALE；NN）
      const w = Math.round(PERSON_CELL * k)
      const cv = nnScaleRaster(sub, k)
      r.fillStyle = 'rgba(28,20,12,0.5)'
      r.fillRect(x + (box >> 1) - 4, y + box - 4, 9, 2)
      for (let yy = 0; yy < cv.h; yy++)
        for (let xx = 0; xx < cv.w; xx++) {
          const i = (yy * cv.w + xx) * 4
          if (cv.buf[i + 3] === 0) continue
          r.fillStyle = `rgb(${cv.buf[i]},${cv.buf[i + 1]},${cv.buf[i + 2]})`
          r.fillRect(x + ((box - w) >> 1) + xx, y + box - 3 - cv.h + yy + Math.round((cv.h - PERSON_CELL * k) * 0), 1, 1)
        }
    },
  }
}

const scaleEntries: Entry[] = [
  personEntry('person_x1.125', { race: 'human', sex: 'male', stage: 'adult', appearance: 0, era: 1, facing: 0, frame: 0, cloth: [210, 100, 90] }, 1.125),
  personEntry('person_x1(giant参照)', { race: 'human', sex: 'female', stage: 'adult', appearance: 1, era: 1, facing: 0, frame: 0, cloth: [90, 130, 210] }, 1),
  scaledAnimalEntry('deer', DEER[0], DEER_PAL, false, 0.82),
  scaledAnimalEntry('wolf', WOLF[0], WOLF_PAL, false, 0.8),
  scaledAnimalEntry('bear', BEAR[0], BEAR_PAL, true, 0.78),
  scaledAnimalEntry('boar', BOAR[0], BOAR_PAL, true, 0.82),
  scaledAnimalEntry('horse', HORSE_STAND, HORSE_PAL, true, 0.85),
  scaledAnimalEntry('sheep', SHEEP[0], SHEEP_PAL, true, 0.85),
  scaledAnimalEntry('pig', PIG[0], PIG_PAL, true, 0.85),
  scaledAnimalEntry('fox', FOX[0], FOX_PAL, true, 0.85),
  scaledAnimalEntry('camel', CAMEL[0], CAMEL_PAL, true, 0.85),
]

// —— ③ 建筑全组合表 ——
const buildingEntries: Entry[] = []
for (const { kind, tier, stage } of structurePreviewList()) {
  const p = structurePreview(kind, tier, 0, stage)
  if (!p) continue
  buildingEntries.push({
    name: p.name,
    draw: (r, x, y, box) => {
      const w = Math.max(...p.grid.map((s) => s.length))
      const h = p.grid.length
      const ox = x + ((box - w) >> 1)
      const oy = y + box - 3 - h
      if (!p.flat) {
        r.fillStyle = 'rgba(28,20,12,0.5)'
        const sw = Math.min(24, w - 2)
        r.fillRect(ox + ((w - sw) >> 1), y + box - 5, sw, 2)
      }
      paintGridR(r, p.grid, p.pal, ox, oy, !p.flat)
      // 旗（模拟后处理）
      for (let q = 0; q < p.poles.length; q += 2) {
        const px = ox + p.poles[q]
        const py = oy + p.poles[q + 1]
        r.fillStyle = '#cf573c'
        r.fillRect(px + 1, py, 3, 2)
        r.fillRect(px + 4, py + 1, 2, 2)
      }
    },
  })
}

const OUT = '/home/z/my-project/download'
renderSheet(treeEntries, 6, 44, 3, `${OUT}/v096-树物种表.png`, true)
renderSheet(scaleEntries, 6, 44, 3, `${OUT}/v096-尺度对比表.png`, true)

// —— 分组特写（每图同类建筑，VLM 验证无歧义） ——
const BUILD_NAMES: Record<number, string> = {
  1: '住宅', 2: '王都', 3: '箭塔', 4: '农田', 5: '兵营', 6: '城堡', 7: '港口', 8: '图书馆',
  9: '集市', 10: '神殿', 11: '城墙', 12: '渔场', 13: '冲车', 14: '投石机', 15: '大金字塔',
  16: '大灯塔', 17: '大教堂', 18: '矿井', 19: '海带田', 20: '石油平台',
}
function buildEntry(kind: number, tier: number, stage?: 0 | 1 | 2): Entry | null {
  const p = structurePreview(kind, tier, 0, stage)
  if (!p) return null
  return {
    name: `${BUILD_NAMES[kind] ?? kind}${stage !== undefined ? `阶段${stage + 1}` : tier > 0 ? `阶${tier + 1}` : '阶1'}`,
    draw: (r, x, y, box) => {
      const w = Math.max(...p.grid.map((s) => s.length))
      const h = p.grid.length
      const ox = x + ((box - w) >> 1)
      const oy = y + box - 3 - h
      if (!p.flat) {
        r.fillStyle = 'rgba(28,20,12,0.5)'
        const sw = Math.min(24, w - 2)
        r.fillRect(ox + ((w - sw) >> 1), y + box - 5, sw, 2)
      }
      paintGridR(r, p.grid, p.pal, ox, oy, !p.flat)
      for (let q = 0; q < p.poles.length; q += 2) {
        const px = ox + p.poles[q]
        const py = oy + p.poles[q + 1]
        r.fillStyle = '#cf573c'
        r.fillRect(px + 1, py, 3, 2)
        r.fillRect(px + 4, py + 1, 2, 2)
      }
    },
  }
}
const GROUPS: { file: string; title: string; items: [number, number, (0 | 1 | 2)?][] }[] = [
  { file: 'g1-民军', title: '住宅三阶+王都三阶+兵营三阶', items: [[1, 0], [1, 1], [1, 2], [2, 0], [2, 1], [2, 2], [5, 0], [5, 1], [5, 2]] },
  { file: 'g2-城防', title: '箭塔三阶+城墙三阶+城堡', items: [[3, 0], [3, 1], [3, 2], [11, 0], [11, 1], [11, 2], [6, 0]] },
  { file: 'g3-农渔', title: '农田三阶+海带田+渔场', items: [[4, 0], [4, 1], [4, 2], [19, 0], [12, 0]] },
  { file: 'g4-商海', title: '港口三阶+集市三阶', items: [[7, 0], [7, 1], [7, 2], [9, 0], [9, 1], [9, 2]] },
  { file: 'g5-文教', title: '图书馆两阶+神殿三阶', items: [[8, 0], [8, 1], [10, 0], [10, 1], [10, 2]] },
  { file: 'g6-工战', title: '矿井三阶+石油平台+冲车+投石机', items: [[18, 0], [18, 1], [18, 2], [20, 0], [13, 0], [14, 0]] },
  { file: 'g7-奇观', title: '金字塔三阶段+灯塔三阶段+大教堂三阶段', items: [[15, 0, 0], [15, 0, 1], [15, 0, 2], [16, 0, 0], [16, 0, 1], [16, 0, 2], [17, 0, 0], [17, 0, 1], [17, 0, 2]] },
]
for (const g of GROUPS) {
  const items: Entry[] = []
  for (const [k, t, s] of g.items) {
    const e = buildEntry(k, t, s)
    if (e) items.push(e)
  }
  renderSheet(items, Math.min(3, items.length), 56, 4, `/tmp/${g.file}.png`, true)
  console.log(`  ↑ ${g.title}`)
}
void BUILD_NAMES
