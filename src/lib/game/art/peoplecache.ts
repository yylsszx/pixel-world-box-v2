// ============ 人形光栅缓存（32×32 槽位图集 + LRU） ============
// 人形状态空间巨大（种族×性别×年龄×外观×时代×朝向×帧×王国色×状态位），
// 不预烘焙、按需渲染进 3072² 图集（96×96 = 9216 槽），LRU 复用槽位。
// 命中 = 1 次 drawImage；未命中 = 烘焙一次（~40 rect，一次性成本）。

import { paintPerson, type PersonSpec } from './people'
import { PERSON_CELL } from './people'

const ATLAS_SIDE = 3072
const COLS = ATLAS_SIDE / PERSON_CELL // 96
const SLOTS = COLS * COLS // 9216

let atlas: HTMLCanvasElement | null = null
let actx: CanvasRenderingContext2D | null = null

/** key → 槽位；Map 迭代序即 LRU 序（命中时 delete+set 刷新） */
const cache = new Map<string, number>()
let nextSlot = 0
const slotKey: (string | null)[] = new Array(SLOTS).fill(null)

// QA：图集访问钩子（渲染层调试用）
export function atlasCanvas(): HTMLCanvasElement | null {
  ensureAtlas()
  return atlas
}

/** QA 统计（window.__pwbArt 暴露） */
export const artStats = { hits: 0, misses: 0, evictions: 0, paints: 0 }

function ensureAtlas(): boolean {
  if (actx) return true
  if (typeof document === 'undefined') return false
  atlas = document.createElement('canvas')
  atlas.width = ATLAS_SIDE
  atlas.height = ATLAS_SIDE
  actx = atlas.getContext('2d')!
  return true
}

function clothKey(c: PersonSpec['cloth']): string {
  if (!c) return 'n'
  return `${c[0] >> 3},${c[1] >> 3},${c[2] >> 3}`
}

export function personCacheKey(s: PersonSpec): string {
  return [
    s.race, s.sex, s.stage, s.appearance, s.era, s.facing, s.frame,
    clothKey(s.cloth), s.hurt ? 1 : 0, s.infected ? 1 : 0, s.tatter ?? 0, s.riding ? 1 : 0,
  ].join('|')
}

/** 取（或烘焙）一个精灵单元；返回图集内槽位坐标。SSR / 无 DOM 环境返回 null。 */
export function personSlot(s: PersonSpec): { sx: number; sy: number } | null {
  if (!ensureAtlas()) return null
  const key = personCacheKey(s)
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    artStats.hits++
    return { sx: (hit % COLS) * PERSON_CELL, sy: Math.floor(hit / COLS) * PERSON_CELL }
  }
  artStats.misses++
  // 槽位分配：先用空闲环，满了走 LRU 驱逐
  let slot: number
  if (nextSlot < SLOTS) {
    slot = nextSlot++
  } else {
    const oldest = cache.keys().next().value as string | undefined
    if (oldest === undefined) return null
    slot = cache.get(oldest)!
    cache.delete(oldest)
    slotKey[slot] = null
    artStats.evictions++
  }
  actx!.clearRect((slot % COLS) * PERSON_CELL, Math.floor(slot / COLS) * PERSON_CELL, PERSON_CELL, PERSON_CELL)
  paintPerson(actx!, (slot % COLS) * PERSON_CELL, Math.floor(slot / COLS) * PERSON_CELL, s)
  artStats.paints++
  cache.set(key, slot)
  slotKey[slot] = key
  return { sx: (slot % COLS) * PERSON_CELL, sy: Math.floor(slot / COLS) * PERSON_CELL }
}

/** blit 一个精灵单元到目标 ctx（dx/dy 为 32×32 单元格左上角，可为浮点）。 */
export function blitPerson(ctx: CanvasRenderingContext2D, s: PersonSpec, dx: number, dy: number): boolean {
  const slot = personSlot(s)
  if (!slot) return false
  ctx.drawImage(atlas!, slot.sx, slot.sy, PERSON_CELL, PERSON_CELL, dx, dy, PERSON_CELL, PERSON_CELL)
  return true
}

/** v1.17.1 性能：按目标尺寸直接 blit（目标 ctx 坐标系 = 调用方给定；尺寸缩放折进 drawImage 目标矩形，
 *  免 save/translate/scale/restore 四次状态变更——Chrome 实测 restore≈2.6µs、setTransform≈2µs，是渲染帧最贵的画布调用） */
export function blitPersonScaled(ctx: CanvasRenderingContext2D, s: PersonSpec, dx: number, dy: number, size: number): boolean {
  const slot = personSlot(s)
  if (!slot) return false
  ctx.drawImage(atlas!, slot.sx, slot.sy, PERSON_CELL, PERSON_CELL, dx, dy, size, size)
  return true
}

/** 诊断：当前缓存规模 */
export function personCacheSize(): number {
  return cache.size
}
