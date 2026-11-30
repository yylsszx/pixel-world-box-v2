// ============ 美术预览表（bun scripts/art-sheet.ts） ============
// 把 art/ 下全部网格与人形单元格渲染成 4× 放大 PNG 拼图 —— 无浏览器、无 canvas 依赖。
// 用法：bun scripts/art-sheet.ts [out.png]

import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

// —— 最小光栅 ctx（只支持不透明 hex/rgb fillRect —— 美术模块的全部用法） ——
class Raster {
  w: number; h: number; buf: Uint8ClampedArray
  fillStyle = ''
  constructor(w: number, h: number) {
    this.w = w; this.h = h
    this.buf = new Uint8ClampedArray(w * h * 4)
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const [r, g, b] = parseColor(this.fillStyle)
    for (let yy = Math.max(0, y | 0); yy < Math.min(this.h, y + h); yy++) {
      for (let xx = Math.max(0, x | 0); xx < Math.min(this.w, x + w); xx++) {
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

// —— 最小 PNG 编码器 ——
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
  ihdr[8] = 8; ihdr[9] = 2 // 8bit truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// —— 网格绘制（与运行时 grid.ts 同逻辑的独立实现） ——
function paintGrid(r: Raster, g: readonly string[], pal: Record<string, string>, x0: number, y0: number, autoOutline = false) {
  const solid = (x: number, y: number) => y >= 0 && y < g.length && x >= 0 && x < g[y].length && g[y][x] !== '.' && g[y][x] !== ' '
  for (let y = 0; y < g.length; y++) {
    const row = g[y]
    for (let x = 0; x < row.length; x++) {
      const ch = row[x]
      if (ch === '.' || ch === ' ') continue
      r.fillStyle = ch === 'k' ? (pal.k ?? '#241527') : (pal[ch] ?? '#241527')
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

// ============ 加载美术模块 ============
import {
  RABBIT, RABBIT_PAL, DEER, DEER_PAL, BOAR, BOAR_PAL, BIRD, BIRD_PAL, GOLDBIRD, GOLDBIRD_PAL,
  WOLF, WOLF_PAL, SNOWWOLF_PAL, DOG, DOG_PAL, FISH, FISH_PAL,
  SHEEP, SHEEP_PAL, BEAR, BEAR_PAL, PENGUIN, PENGUIN_PAL, CAMEL, CAMEL_PAL,
  SCORPION, SCORPION_PAL, SNAKE, SNAKE_PAL,
  HORSE_STAND, HORSE_WALK_A, HORSE_WALK_B, HORSE_PAL, HORSE_GREY, HORSE_BLACK, HORSE_WHITE,
  CHICKEN, CHICKEN_PAL, PIG, PIG_PAL, FOX, FOX_PAL, CRAB, CRAB_PAL, TURTLE, TURTLE_PAL,
  SHARK, SHARK_PAL, EAGLE_A, EAGLE_B, EAGLE_PAL,
} from '../src/lib/game/art/fauna'
import { paintPerson, PERSON_CELL, type PersonSpec } from '../src/lib/game/art/people'

// ============ 拼图 ============
const SCALE = 4
const BOX = 40 // 每格逻辑宽（网格居中）
interface Entry { name: string; draw: (r: Raster, x: number, y: number) => void }

const gridEntry = (name: string, g: readonly string[], pal: Record<string, string>, autoOutline = true): Entry => ({
  name,
  draw: (r, x, y) => {
    const w = Math.max(...g.map((s) => s.length))
    paintGrid(r, g, pal, x + ((BOX - w) >> 1), y + ((BOX - g.length) >> 1), autoOutline)
  },
})

const entries: Entry[] = [
  gridEntry('rabbit', RABBIT[0], RABBIT_PAL),
  gridEntry('deer', DEER[0], DEER_PAL, false),
  gridEntry('boar', BOAR[0], BOAR_PAL),
  gridEntry('bird', BIRD[0], BIRD_PAL),
  gridEntry('goldbird', GOLDBIRD[0], GOLDBIRD_PAL),
  gridEntry('wolf', WOLF[0], WOLF_PAL, false),
  gridEntry('snowwolf', WOLF[0], SNOWWOLF_PAL, false),
  gridEntry('dog', DOG[0], DOG_PAL, false),
  gridEntry('fish', FISH[0], FISH_PAL),
  gridEntry('sheep', SHEEP[0], SHEEP_PAL),
  gridEntry('bear', BEAR[0], BEAR_PAL),
  gridEntry('penguin', PENGUIN[0], PENGUIN_PAL),
  gridEntry('camel', CAMEL[0], CAMEL_PAL),
  gridEntry('scorpion', SCORPION[0], SCORPION_PAL),
  gridEntry('snake', SNAKE[0], SNAKE_PAL),
  gridEntry('horse_stand', HORSE_STAND, HORSE_PAL),
  gridEntry('horse_walkA', HORSE_WALK_A, HORSE_PAL),
  gridEntry('horse_walkB', HORSE_WALK_B, HORSE_PAL),
  gridEntry('horse_grey', HORSE_STAND, HORSE_GREY),
  gridEntry('horse_black', HORSE_STAND, HORSE_BLACK),
  gridEntry('horse_white', HORSE_STAND, HORSE_WHITE),
  gridEntry('chicken', CHICKEN[0], CHICKEN_PAL),
  gridEntry('pig', PIG[0], PIG_PAL),
  gridEntry('fox', FOX[0], FOX_PAL),
  gridEntry('crab', CRAB[0], CRAB_PAL),
  gridEntry('turtle', TURTLE[0], TURTLE_PAL),
  gridEntry('shark', SHARK[0], SHARK_PAL),
  gridEntry('eagle_A', EAGLE_A, EAGLE_PAL),
  gridEntry('eagle_B', EAGLE_B, EAGLE_PAL),
]

// 人形样本：种族 × 时代 × 走姿
const personEntries: { name: string; spec: PersonSpec }[] = []
const races: PersonSpec['race'][] = ['human', 'elf', 'dwarf', 'orc', 'lizard', 'goblin', 'bandit', 'zombie', 'mage', 'skeleton']
for (const race of races) {
  personEntries.push({ name: `${race}_hide_f0`, spec: { race, sex: 'male', stage: 'adult', appearance: 0, era: 0, facing: 0, frame: 0, cloth: [210, 100, 90] } })
  personEntries.push({ name: `${race}_robe_f1`, spec: { race, sex: 'female', stage: 'adult', appearance: 1, era: 1, facing: 0, frame: 1, cloth: [90, 130, 210] } })
  personEntries.push({ name: `${race}_uniform_f2`, spec: { race, sex: 'male', stage: 'adult', appearance: 2, era: 3, facing: 0, frame: 2, cloth: [90, 170, 90] } })
}
personEntries.push({ name: 'human_child', spec: { race: 'human', sex: 'female', stage: 'child', appearance: 3, era: 1, facing: 0, frame: 0, cloth: [200, 160, 60] } })
personEntries.push({ name: 'human_teen', spec: { race: 'human', sex: 'male', stage: 'teen', appearance: 4, era: 1, facing: 0, frame: 0, cloth: [200, 160, 60] } })
personEntries.push({ name: 'human_elder', spec: { race: 'human', sex: 'male', stage: 'elder', appearance: 5, era: 1, facing: 0, frame: 0, cloth: [200, 160, 60] } })
personEntries.push({ name: 'human_infant', spec: { race: 'human', sex: 'female', stage: 'infant', appearance: 0, era: 1, facing: 0, frame: 0, cloth: [200, 160, 60] } })
personEntries.push({ name: 'human_walk_f0123', spec: { race: 'human', sex: 'male', stage: 'adult', appearance: 0, era: 1, facing: 0, frame: 0, cloth: [210, 100, 90] } })

// ============ 渲染 ============
function renderSheet(items: Entry[], cols: number, out: string) {
  const rows = Math.ceil(items.length / cols)
  const W = cols * BOX
  const H = rows * BOX
  const r = new Raster(W, H)
  // 棋盘底（透明度参照）
  for (let y = 0; y < H; y += 4)
    for (let x = 0; x < W; x += 4) {
      r.fillStyle = ((x / 4 + y / 4) & 1) === 0 ? '#3a3a3a' : '#2e2e2e'
      r.fillRect(x, y, 4, 4)
    }
  items.forEach((e, i) => {
    const x = (i % cols) * BOX
    const y = Math.floor(i / cols) * BOX
    e.draw(r, x, y)
  })
  // 4× 放大输出
  const big = new Raster(W * SCALE, H * SCALE)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      if (r.buf[i + 3] === 0) continue
      big.fillStyle = `rgb(${r.buf[i]},${r.buf[i + 1]},${r.buf[i + 2]})`
      big.fillRect(x * SCALE, y * SCALE, SCALE, SCALE)
    }
  writeFileSync(out, big.toPNG())
  console.log(`wrote ${out} (${W * SCALE}x${H * SCALE}); ${items.length} cells; legend:`)
  items.forEach((e, i) => console.log(`  [${Math.floor(i / cols)},${i % cols}] ${e.name}`))
}

// 动物表
renderSheet(entries, 6, process.argv[2] ?? '/tmp/art-fauna.png')

// 人形表
const personDraw = (spec: PersonSpec, frame?: 0 | 1 | 2 | 3): Entry => ({
  name: '',
  draw: (r, x, y) => {
    const sub = new Raster(PERSON_CELL, PERSON_CELL)
    paintPerson(sub as unknown as CanvasRenderingContext2D, 0, 0, frame !== undefined ? { ...spec, frame } : spec)
    // 贴入
    for (let yy = 0; yy < PERSON_CELL; yy++)
      for (let xx = 0; xx < PERSON_CELL; xx++) {
        const i = (yy * PERSON_CELL + xx) * 4
        if (sub.buf[i + 3] === 0) continue
        r.fillStyle = `rgb(${sub.buf[i]},${sub.buf[i + 1]},${sub.buf[i + 2]})`
        r.fillRect(x + xx + ((BOX - PERSON_CELL) >> 1), y + yy + (BOX - PERSON_CELL), 1, 1)
      }
  },
})
const personItems: Entry[] = personEntries.map((p) => {
  const e = personDraw(p.spec)
  return { name: p.name, draw: e.draw }
})
// 走姿四帧横排
for (let f = 0 as 0 | 1 | 2 | 3; f < 4; f++) {
  const e = personDraw(personEntries[0].spec, f as 0 | 1 | 2 | 3)
  personItems.push({ name: `walk_frame${f}`, draw: e.draw })
}
renderSheet(personItems, 6, '/tmp/art-people.png')
