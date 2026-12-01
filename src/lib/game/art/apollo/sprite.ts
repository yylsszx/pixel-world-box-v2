// ============ Apollo 建筑烘焙缓存（THB building-painters/sprite.ts 移植） ============
// 一栋建筑 = pixel-art 几何作画（drawBuildingArt）→ 雪顶/风化磨损 pass →
// 站在脚印底边、水平居中、底右平涂落影 → 缓存 canvas（LRU 2400）。
// 缓存键：kind|footprint|variant|night|cond|tier|state|snow|land|roof。
// 来源：thehumanbox (MIT) building-painters/{kit,sprite,shadow}.ts + building-draw/colors.ts

import type { Art } from './art'
import { drawArt } from './blit'
import { DRAWN, FLAT, drawBuildingArt } from './buildings/index'
import type { Look } from './buildings/kit'
import { snowOn, wornOn } from './buildings/wear'
import { ROOF } from './palette'
import type { RoofName } from './palette'

/** 精灵烘焙格：脚印像素 + 四周留白（屋顶出挑/塔身上挑/落影下探）。 */
export const PAD = 8
export const PAD_TOP = 26
export const PAD_BOT = 4

/** 平涂落影色（THB art-palette SHADOW）。 */
const SHADOW_RGB = 'rgba(28,20,12,0.32)'

/** 雪只落在「屋形」建筑顶上（THB colors.ts HOUSE_LIKE）。 */
const HOUSE_LIKE = new Set([
  'Hut', 'House', 'Longhouse', 'Manor', 'TownHouse', 'School', 'University', 'Library',
  'Market', 'Forge', 'Mill', 'Bakery', 'Inn', 'Bank', 'Workshop', 'Granary', 'Barracks',
  'Hospital', 'Windmill', 'Watermill', 'Tavern', 'Brewery', 'Theatre', 'Museum', 'Hotel',
  'Courthouse', 'CityHall', 'TrainStation', 'PoliceStation', 'FireStation', 'Factory',
  'SawMill', 'Tannery', 'Warehouse', 'Garage', 'Barn', 'Stable', 'Ranch', 'Vineyard',
  'Greenhouse', 'Datacenter', 'ResearchLab', 'Studio', 'OfficeTower', 'AiCore', 'Cryolab',
  'NanoFab', 'Megastructure', 'Temple', 'Mosque', 'Synagogue', 'Cathedral',
])
const isHouseLike = (kind: string) => HOUSE_LIKE.has(kind)

/** 落影行（THB shadow.ts）：建筑底边右下的平涂影，越高越长。 */
function shadowRows(bx0: number, bx1: number, groundY: number, height: number, room: number) {
  const reach = Math.min(room, 6, Math.max(2, Math.round(height * 0.22)))
  const depth = Math.min(PAD_BOT, Math.max(1, Math.round(reach / 2)))
  const lift = Math.min(5, Math.max(2, Math.round(height * 0.1)))
  const rows: { y: number; x0: number; x1: number }[] = []
  for (let i = 0; i < lift + depth; i++) {
    const t = i / (lift + depth - 1)
    const x1 = bx1 + 1 + Math.round(reach * t)
    const x0 = i < lift ? bx0 + 1 : bx0 + 1 + Math.round((reach * (i - lift + 1)) / depth)
    rows.push({ y: groundY - lift + i, x0, x1 })
  }
  return rows
}

/** 没有画作的 kind 兜底画成普通 House（THB UNKNOWN_KIND）。 */
const UNKNOWN_KIND = 'House'

const spriteCache = new Map<string, HTMLCanvasElement>()
const SPRITE_CACHE_LIMIT = 2400

/** 纯网格作画（无 canvas —— 测试/表单渲染可直接看像素）。 */
export function buildingArt(
  kind: string,
  fw: number,
  fh: number,
  variant: number,
  night: number,
  condBucket: number,
  tier = 0,
  state = '',
  snow = false,
  land = '',
  roofTint = '',
): Art | null {
  const drawn = kind in DRAWN ? kind : UNKNOWN_KIND
  const look: Look = {
    kind: drawn, fw, fh, variant, night, tier, state, land,
    roof: roofTint in ROOF ? (roofTint as RoofName) : undefined,
  }
  let art = drawBuildingArt(look)
  if (!art) return null
  if (snow && isHouseLike(kind)) art = snowOn(art)
  if (condBucket === 0) art = wornOn(art, variant)
  return art
}

/** 烘焙成品（含落影、缓存）：画布 = 精灵站在脚印底边居中。 */
export function getBuildingSprite(
  kind: string,
  fw: number,
  fh: number,
  variant: number,
  night: number,
  condBucket: number,
  tier = 0,
  state = '',
  snow = false,
  land = '',
  roofTint = '',
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const snowy = snow && isHouseLike(kind)
  const key = `${kind}|${fw}x${fh}|v${variant}|n${night}|c${condBucket}|t${tier}|s${state}|w${snowy ? 1 : 0}|l${land}|r${roofTint}`
  const hit = spriteCache.get(key)
  if (hit) return hit

  const art = buildingArt(kind, fw, fh, variant, night, condBucket, tier, state, snowy, land, roofTint)
  if (!art) return null
  const w = fw * 8
  const canvas = document.createElement('canvas')
  canvas.width = w + PAD * 2
  canvas.height = fh * 8 + PAD_TOP + PAD_BOT
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = false

  const ox = PAD + Math.round((w - art.w) / 2)
  const groundY = canvas.height - PAD_BOT
  const oy = groundY - art.h
  if (!FLAT.has(kind) && art.h > 6) {
    ctx.fillStyle = SHADOW_RGB
    const right = ox + art.w - 1
    for (const row of shadowRows(ox, right, groundY, art.h, Math.min(PAD, canvas.width - 1 - right)))
      ctx.fillRect(row.x0, row.y, row.x1 - row.x0, 1)
  }
  drawArt(ctx, art, ox, oy)
  if (spriteCache.size > SPRITE_CACHE_LIMIT) {
    let drop = SPRITE_CACHE_LIMIT >> 3
    for (const old of spriteCache.keys()) {
      spriteCache.delete(old)
      if (--drop <= 0) break
    }
  }
  spriteCache.set(key, canvas)
  return canvas
}

/** 缓存规模（性能面板）。 */
export function apolloCacheSize(): number {
  return spriteCache.size
}
