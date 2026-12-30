// ============ 单位绘制统一入口（art 空间：1 art px = 1/8 tile = 1 设备px） ============
// 调用约定：render 层已在 layer B（2px/tile）内；本模块入口内部包一层 scale(0.25)
// 得到 8px/tile 的 art 空间 —— 与 THB 完全同密度（人 16px 高、鹿 12×12……）。
// 分发：person 家族（12 种族人形画家）→ fauna/monsters/vehicles（网格烘焙图集）
// 涌现物种（vis 基因组）→ 网格直绘 + 特征覆盖。

import type { GameEngine } from '../engine'
import type { Unit } from '../types'
import { R, RACES, T } from '../types'
import { W } from '../constants'
import { paintPerson, resolveAgeStage, pseudoSex, pseudoAppearance, type PersonSpec, type PersonRaceKey, PERSON_CELL, FEET_ROW, personHeightOf } from './people'
import { blitPerson, blitPersonScaled } from './peoplecache'
import { bakeGrid, gridWidth, gridHeight, paintGrid, type Grid, type GridPalette } from './grid'
import { bakeGridScaled } from './scale'
import {
  SHARED_PAL, RABBIT, RABBIT_PAL, DEER, DEER_PAL, BOAR, BOAR_PAL, BIRD, BIRD_PAL, GOLDBIRD, GOLDBIRD_PAL,
  WOLF, WOLF_PAL, SNOWWOLF_PAL, DOG, DOG_PAL, FISH, FISH_PAL,
  SHEEP, SHEEP_PAL, BEAR, BEAR_PAL, PENGUIN, PENGUIN_PAL, CAMEL, CAMEL_PAL,
  SCORPION, SCORPION_PAL, SNAKE, SNAKE_PAL,
  HORSE_STAND, HORSE_WALK_A, HORSE_WALK_B, HORSE_PAL, HORSE_GREY, HORSE_BLACK, HORSE_WHITE,
  CHICKEN, CHICKEN_PAL, PIG, PIG_PAL, FOX, FOX_PAL, CRAB, CRAB_PAL, TURTLE, TURTLE_PAL,
  SHARK, SHARK_PAL, EAGLE_A, EAGLE_B, EAGLE_PAL,
} from './fauna'
import {
  APOLLO_FAUNA_PAL, COW, CAT, DUCK, CROCODILE, MONKEY, GOAT, ELEPHANT, LION, ZEBRA,
  POLAR_BEAR, KANGAROO, OWL, BEE, FROG, WHALE, ALIEN, UFO,
} from './apollo-fauna'
import {
  DRAGON_A, DRAGON_B, DRAGON_PAL, DEMON_A, DEMON_B, DEMON_PAL, ANGEL_A, ANGEL_B, ANGEL_PAL,
  PHOENIX_A, PHOENIX_B, PHOENIX_PAL, ENT_A, ENT_B, ENT_PAL, LICH_A, LICH_B, LICH_PAL,
  TROLL_A, TROLL_B, TROLL_PAL, OGRE_A, OGRE_B, OGRE_PAL, KRAKEN_A, KRAKEN_B, KRAKEN_PAL,
  SANDWORM_A, SANDWORM_B, SANDWORM_PAL, BASILISK_A, BASILISK_B, BASILISK_PAL, HYDRA_A, HYDRA_B, HYDRA_PAL,
} from './monsters'
import {
  CANOE_A, CANOE_B, CANOE_PAL, SAILBOAT_A, SAILBOAT_B, SAILBOAT_PAL, STEAMER_A, STEAMER_B, STEAMER_PAL,
  CARAVAN_A, CARAVAN_B, CARAVAN_PAL, PLANE_A, PLANE_B, PLANE_PAL,
  WARSHIP_A, WARSHIP_B, WARSHIP_PAL, CARRIER_A, CARRIER_B, CARRIER_PAL,
  BOMBER_A, BOMBER_B, BOMBER_PAL,
} from './vehicles'
import {
  paintHelmetArt, paintShieldArt, paintArmorArt, paintCapeArt, paintWeaponArt, paintStandardArmsArt,
  paintJobBadgeArt, paintKingCrownArt, paintBootsArt, type Anchor,
} from './overlays'

// ---------------------------------------------------------------------------
// —— 精灵注册表 ——

interface SpriteDef {
  frames: Grid[]
  pal: GridPalette
  /** 绘制时是否启用自动 INK 描边（THB 原版手工描边 = false） */
  auto: boolean
  /** THB 原版朝左（右朝向网格为 false） */
  facesRight: boolean
  /** 步态频率（帧计数右移位数；0 = 静态） */
  hop: number
  /** 大小重平衡：烘焙缩放系数（动物整体调小一档；1 = 原尺寸） */
  size?: number
}

const D = (frames: Grid[], pal: GridPalette, opts?: Partial<SpriteDef>): SpriteDef => ({
  frames, pal, auto: true, facesRight: true, hop: 3, size: 1, ...opts,
})

// —— 大小重平衡（v0.98 收敛）：人形基准 18px；小动物（网格 ≤9 行）原尺寸直烘
// （0.9 倍抽线丢 1-2 行 = 丢 15-30% 材质信息，得不偿失）；中大型轻缩 0.85-0.9
// 只抽 1 行。描边走「完整烘焙→整体缩放→补缝」（scale.ts v0.98）—— 粗细随
// 精灵等比，不再全宽重描 → 根除「描边太重、看着糊」。 ——
export const SPRITES: Record<string, SpriteDef> = {
  sheep: D(SHEEP, SHEEP_PAL, { size: 0.9 }),
  wolf: D(WOLF, WOLF_PAL, { auto: false }),
  snowwolf: D(WOLF, SNOWWOLF_PAL, { auto: false }),
  bear: D(BEAR, BEAR_PAL, { size: 0.9 }),
  deer: D(DEER, DEER_PAL, { auto: false, facesRight: false, size: 0.9 }),
  penguin: D(PENGUIN, PENGUIN_PAL, { size: 0.9 }),
  camel: D(CAMEL, CAMEL_PAL, { size: 0.85 }),
  scorpion: D(SCORPION, SCORPION_PAL, { hop: 2 }),
  snake: D(SNAKE, SNAKE_PAL, { hop: 4 }),
  chicken: D(CHICKEN, CHICKEN_PAL, { hop: 2 }),
  pig: D(PIG, PIG_PAL, { size: 0.9 }),
  rabbit: D(RABBIT, RABBIT_PAL, { hop: 2 }),
  fox: D(FOX, FOX_PAL, { size: 0.9 }),
  crab: D(CRAB, CRAB_PAL, { hop: 2 }),
  turtle: D(TURTLE, TURTLE_PAL, { hop: 4 }),
  fish: D(FISH, FISH_PAL, { hop: 2 }),
  shark: D(SHARK, SHARK_PAL, { hop: 4 }),
  horse: D([HORSE_STAND, HORSE_WALK_A, HORSE_STAND, HORSE_WALK_B], HORSE_PAL, { hop: 2, size: 0.85 }),
  eagle: D([EAGLE_A, EAGLE_B], EAGLE_PAL, { hop: 2, size: 0.9 }),
  // —— Apollo 动物全库（THB pixel-fauna 1:1：INK 手工描边原样保留 auto=false，网格朝右）——
  cow: D(COW, APOLLO_FAUNA_PAL, { auto: false }),
  cat: D(CAT, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  duck: D(DUCK, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  crocodile: D(CROCODILE, APOLLO_FAUNA_PAL, { auto: false, hop: 4 }),
  monkey: D(MONKEY, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  goat: D(GOAT, APOLLO_FAUNA_PAL, { auto: false }),
  elephant: D(ELEPHANT, APOLLO_FAUNA_PAL, { auto: false }),
  lion: D(LION, APOLLO_FAUNA_PAL, { auto: false }),
  zebra: D(ZEBRA, APOLLO_FAUNA_PAL, { auto: false }),
  polar_bear: D(POLAR_BEAR, APOLLO_FAUNA_PAL, { auto: false }),
  kangaroo: D(KANGAROO, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  owl: D(OWL, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  bee: D(BEE, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  frog: D(FROG, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  whale: D(WHALE, APOLLO_FAUNA_PAL, { auto: false, hop: 4 }),
  alien: D(ALIEN, APOLLO_FAUNA_PAL, { auto: false, hop: 2 }),
  ufo: D(UFO, APOLLO_FAUNA_PAL, { auto: false, hop: 3 }),
  bird: D(BIRD, BIRD_PAL),
  goldbird: D(GOLDBIRD, GOLDBIRD_PAL),
  dragon: D([DRAGON_A, DRAGON_B], DRAGON_PAL, { hop: 4 }),
  demon: D([DEMON_A, DEMON_B], DEMON_PAL, { hop: 3 }),
  angel: D([ANGEL_A, ANGEL_B], ANGEL_PAL, { hop: 3 }),
  phoenix: D([PHOENIX_A, PHOENIX_B], PHOENIX_PAL, { hop: 2 }),
  ent: D([ENT_A, ENT_B], ENT_PAL, { hop: 4 }),
  lich: D([LICH_A, LICH_B], LICH_PAL, { hop: 4 }),
  troll: D([TROLL_A, TROLL_B], TROLL_PAL, { hop: 3 }),
  ogre: D([OGRE_A, OGRE_B], OGRE_PAL, { hop: 3 }),
  kraken: D([KRAKEN_A, KRAKEN_B], KRAKEN_PAL, { hop: 3 }),
  sandworm: D([SANDWORM_A, SANDWORM_B], SANDWORM_PAL, { hop: 3 }),
  basilisk: D([BASILISK_A, BASILISK_B], BASILISK_PAL, { hop: 3 }),
  hydra: D([HYDRA_A, HYDRA_B], HYDRA_PAL, { hop: 3 }),
}

/** 人形家族 race id → 画家种族键 */
export const PERSON_RACE: Record<number, PersonRaceKey> = {
  [R.HUMAN]: 'human', [R.ELF]: 'elf', [R.DWARF]: 'dwarf', [R.ORC]: 'orc',
  [R.BANDIT]: 'bandit', [R.ZOMBIE]: 'zombie', [R.LIZARD]: 'lizard', [R.GOBLIN]: 'goblin',
  [R.MAGE]: 'mage', [R.SKELETON]: 'skeleton', [R.WHITEWALKER]: 'whitewalker', [R.VAMPIRE]: 'vampire',
}

/** 该单位是否走 art 新管线。
 *  v0.97 修复：SPRITES 注册表（44 种动物/怪物）正式放行 —— v0.95 起
 *  门卫只认人形系，动物精灵全画好了却被挡在旧平涂路径外（「动物没有真实替换」病根）。 */
export function isArtUnit(def: { sprite: string } | undefined, u?: Unit): boolean {
  if (!def) return false
  if (u && (u.boat || (u.caravan ?? 0) > 0)) return true
  if (def.sprite === 'person') return true
  if (def.sprite === 'plane') return true
  if (def.sprite === 'warship' || def.sprite === 'carrier' || def.sprite === 'bomber') return true
  if (PERSON_RACE_LOOKUP.has(def.sprite)) return true
  return SPRITES[def.sprite] !== undefined
}
const PERSON_RACE_LOOKUP = new Set(['mage', 'skeleton', 'whitewalker', 'vampire'])

// ---------------------------------------------------------------------------
// —— 网格烘焙缓存（sprite|frame|flip|hurt → canvas） ——

const bakeCache = new Map<string, HTMLCanvasElement>()

function hurtPal(pal: GridPalette): GridPalette {
  const out: GridPalette = { ...pal }
  for (const k of Object.keys(out)) {
    const c = out[k]
    const m = c.match(/#([0-9a-f]{6})/i)
    if (!m) continue
    const r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16)
    out[k] = `rgb(${Math.round(r * 0.4 + 150)},${Math.round(g * 0.3)},${Math.round(b * 0.3)})`
  }
  return out
}

function bakedSprite(key: string, g: Grid, pal: GridPalette, auto: boolean, flip: boolean, hurt: boolean, size = 1): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const ck = `${key}|${flip ? 1 : 0}|${hurt ? 1 : 0}|${Math.round(size * 100)}`
  let cv = bakeCache.get(ck)
  if (!cv) {
    if (size !== 1) {
      // 缩放烘焙：材质缩放 + 重描边/补缝（scale.ts —— 描边永远闭合）
      cv = bakeGridScaled(g, hurt ? hurtPal(pal) : pal, auto, flip, size)
    } else {
      const w = gridWidth(g), h = gridHeight(g)
      cv = document.createElement('canvas')
      cv.width = w; cv.height = h
      const c = cv.getContext('2d')!
      if (flip) {
        c.save()
        c.translate(w, 0)
        c.scale(-1, 1)
        paintGrid(c, g, hurt ? hurtPal(pal) : pal, 0, 0, auto)
        c.restore()
      } else {
        paintGrid(c, g, hurt ? hurtPal(pal) : pal, 0, 0, auto)
      }
    }
    bakeCache.set(ck, cv)
  }
  return cv
}

// ---------------------------------------------------------------------------
// —— 帧驱动 ——

function movingOf(u: Unit): boolean {
  return u.lx !== undefined && (u.lx !== u.x || u.ly !== u.y)
}

function frameOf(u: Unit, def: SpriteDef, fc: number): number {
  if (!movingOf(u) || def.frames.length === 1 || def.hop === 0) return 0
  const n = def.frames.length
  const ph = (fc >> def.hop) % n
  return ph
}

// ---------------------------------------------------------------------------
// —— 主入口 ——

export interface ArtCtx {
  engine: GameEngine
  tier: number // 0=DOT 1=MINI 2=FULL 3=FINE（LOD 常量沿用 render 层）
}

/** art 空间绘制入口（在 layer B 内调用；内部自动包 0.25 缩放） */
export function drawArtUnit(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, tier: number, armLv: number): void {
  const fc = engine.frameCount
  wc.save()
  wc.scale(0.25, 0.25)
  try {
    if (u.boat) { drawVehicle(engine, u, wc, fc); wc.restore(); return }
    if ((u.caravan ?? 0) > 0) { drawCaravanArt(engine, u, wc, fc); wc.restore(); return }
    const sprite = def.sprite
    if (sprite === 'person' || PERSON_RACE_LOOKUP.has(sprite)) {
      drawArtPerson(engine, u, def, wc, tier, armLv, fc)
    } else if (sprite === 'plane') {
      drawPlaneArt(engine, u, wc, fc)
    } else if (sprite === 'warship' || sprite === 'carrier') {
      drawShipArt(engine, u, wc, fc, sprite === 'carrier')
    } else if (sprite === 'bomber') {
      drawBomberArt(engine, u, wc, fc)
    } else {
      drawGridUnit(engine, u, def, wc, fc)
    }
  } finally {
    wc.restore()
  }
}

// ---------------------------------------------------------------------------
// —— 人形 ——

function clothingEraOf(engine: GameEngine, civId: number): 0 | 1 | 2 | 3 | 4 {
  if (civId < 0) return 1
  const civ = engine.civs[civId]
  if (!civ || !civ.alive) return 0
  const t = civ.techs ?? []
  if (t.includes('plasma') || t.includes('orbital') || t.includes('robotics') || t.includes('antimatter')) return 4
  if (t.includes('flight') || t.includes('gunpowder') || t.includes('assembly')) return 3
  if (t.includes('steam') || t.includes('machinery')) return 2
  if (t.includes('writing') || t.includes('bronze') || t.includes('iron') || t.includes('steel')) return 1
  return 0
}

export function drawArtPerson(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, tier: number, armLv: number, fc: number): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  const cloth = civ && civ.alive ? (civ.color as [number, number, number]) : null
  const raceKey = PERSON_RACE[u.race] ?? 'human'
  const moving = movingOf(u)

  // —— 大小重平衡：人形基准 ×1.125（16→18px，锚定脚底）+ 巨躯/侏儒叠加 ——
  const traitK = u.trait === 'giant' ? 1.45 : u.trait === 'tiny' ? 0.72 : 1
  const k = PERSON_BASE_SCALE * traitK

  // 睡姿横置（同基准缩放）
  if (u.sleep) {
    wc.save()
    if (k !== 1) {
      wc.translate(artX, artFeet)
      wc.scale(k, k)
      wc.translate(-artX, -artFeet)
    }
    drawSleepArt(wc, u, raceKey, cloth, artX, artFeet, fc)
    wc.restore()
    return
  }

  // 骑兵
  if (u.mount) {
    drawMountedArt(engine, u, wc, tier, armLv, fc, raceKey, cloth, moving)
    return
  }

  const spec: PersonSpec = {
    race: raceKey,
    sex: pseudoSex(u.id),
    stage: resolveAgeStage(u.age, u.maxAge),
    appearance: pseudoAppearance(u.id),
    era: clothingEraOf(engine, u.civ),
    facing: u.flip ? 1 : 0,
    frame: moving ? ((fc >> 3) & 3) as 0 | 1 | 2 | 3 : 0,
    cloth,
    hurt: u.hurt > 0,
    infected: !!u.infected,
    tatter: u.id % 3,
  }

  // —— 形变包装：基准放大 + 巨躯/侏儒 + 受击挤压（全部锚定脚底） ——
  const hu = u.hurt
  let squash = 0
  if (hu > 14 && traitK === 1) squash = Math.min(1, (hu - 14) / 10)

  wc.save()
  if (k !== 1) {
    wc.translate(artX, artFeet)
    wc.scale(k, k)
    wc.translate(-artX, -artFeet)
  }
  if (squash > 0) {
    wc.translate(artX, artFeet)
    wc.scale(1 + 0.22 * squash, 1 - 0.26 * squash)
    wc.translate(-artX, -artFeet)
  }

  const dx = artX - 16
  const dy = artFeet - FEET_ROW

  // 披风（身后先画）
  const a: Anchor = { fy: artFeet, height: personHeightOf(raceKey, spec.stage), dir: u.flip ? -1 : 1, cx: artX }
  if (tier >= 2) paintCapeArt(wc, u, a, moving, fc)

  // 本体 blit（缓存 miss 时烘焙）—— 失败回落直绘
  if (!blitPerson(wc, spec, dx, dy)) {
    paintPerson(wc, dx, dy, spec)
  }

  // 装备覆盖层（FULL/FINE 档；MINI 只保留王冠）
  if (tier >= 2) {
    const hatLift = paintHelmetArt(wc, u, a, fc)
    paintArmorArt(wc, u, a, fc)
    paintShieldArt(wc, u, a)
    paintBootsArt(wc, u, a)
    if (u.wep) paintWeaponArt(wc, u, a, fc)
    else paintStandardArmsArt(wc, a, armLv, (u.atk ?? 0) > 0)
    if (u.job) paintJobBadgeArt(wc, u.job, a, hatLift)
  }
  if (u.king) paintKingCrownArt(wc, a)

  wc.restore()
}

/** v1.17.1 性能：MINI 档人形零变换快路 —— 直接在层 B 坐标系（4px/格）按目标尺寸 blit，
 *  不做 save/scale/translate/restore（与 drawArtPerson 的 MINI 分支像素等价：同一图集单元、
 *  同一锚点缩放 k=PERSON_BASE_SCALE、同一帧/朝向/配色）。只覆盖常态（醒着/步行/无坐骑/无受击挤压/
 *  非巨躯侏儒/非国王——王冠走完整路径）；缓存未命中返回 false 交回完整路径。 */
export function drawArtPersonMiniFast(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, fc: number): boolean {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  const cloth = civ && civ.alive ? (civ.color as [number, number, number]) : null
  const moving = movingOf(u)
  const spec: PersonSpec = {
    race: PERSON_RACE[u.race] ?? 'human',
    sex: pseudoSex(u.id),
    stage: resolveAgeStage(u.age, u.maxAge),
    appearance: pseudoAppearance(u.id),
    era: clothingEraOf(engine, u.civ),
    facing: u.flip ? 1 : 0,
    frame: moving ? ((fc >> 3) & 3) as 0 | 1 | 2 | 3 : 0,
    cloth,
    hurt: u.hurt > 0,
    infected: !!u.infected,
    tatter: u.id % 3,
  }
  const k = PERSON_BASE_SCALE
  // 与 drawArtPerson 同一几何：单元左上 (artX-16, artFeet-FEET_ROW) 以 (artX, artFeet) 为锚缩放 k → 再折到层 B（÷4）
  const dx = artX - 16
  const dy = artFeet - FEET_ROW
  const size = (PERSON_CELL * k) / 4
  return blitPersonScaled(wc, spec, (artX + (dx - artX) * k) / 4, (artFeet + (dy - artFeet) * k) / 4, size)
}

// —— 大小重平衡常数（v0.96）——
/** 人形基准缩放：16px → 18px（人比动物略大一号，仍保 THB 舞台比例） */
export const PERSON_BASE_SCALE = 1.125
/** 马体缩放（骑兵学：马背约在原第 8 行 → 缩后第 7 行） */
const HORSE_SIZE = 0.85

// ---------------------------------------------------------------------------
// —— 睡姿 ——

function drawSleepArt(wc: CanvasRenderingContext2D, u: Unit, raceKey: PersonRaceKey, cloth: [number, number, number] | null, artX: number, artFeet: number, fc: number): void {
  const dir = u.flip ? -1 : 1
  const y = artFeet - 1
  const ink = '#241527'
  const skin = raceKey === 'skeleton' ? '#c7cfcc' : raceKey === 'whitewalker' ? '#a4b8c4' : raceKey === 'orc' ? '#5d7444' : raceKey === 'lizard' || raceKey === 'goblin' ? '#689068' : raceKey === 'zombie' ? '#88947a' : '#d5a477'
  const hair = raceKey === 'elf' ? '#e2dcb2' : raceKey === 'dwarf' ? '#c75c2c' : raceKey === 'skeleton' ? '' : '#553a28'
  const blanket = cloth ? `rgb(${cloth[0]},${cloth[1]},${cloth[2]})` : '#8a7660'
  const r = (x: number, yy: number, w: number, h: number, c: string) => { wc.fillStyle = c; wc.fillRect(x, yy, w, h) }
  // 长影
  r(artX - 7, y + 1, 14, 2, 'rgba(12,9,6,0.18)')
  // 毯子（横置躯体）
  r(artX - 6, y - 3, 9, 4, blanket)
  r(artX - 6, y - 3, 9, 1, ink)
  r(artX - 6, y - 3, 1, 4, ink)
  r(artX - 6, y, 9, 1, ink)
  r(artX + 2, y - 3, 1, 4, ink)
  // 头（毯外枕侧）
  r(artX + 3 * dir, y - 4, 4, 3, skin)
  r(artX + 3 * dir, y - 4, 4, 1, hair || skin)
  r(artX + 3 * dir, y - 4, 1, 3, ink)
  r(artX + 3 * dir + 3, y - 4, 1, 3, ink)
  r(artX + 3 * dir, y - 2, 4, 1, ink)
  // 闭眼线
  r(artX + 3 * dir + (dir > 0 ? 1 : 2), y - 3, 2, 1, ink)
  // 种族特征点：兽人獠牙 / 精灵耳
  if (raceKey === 'orc') r(artX + 3 * dir + (dir > 0 ? 3 : 0), y - 2, 1, 1, '#eceee4')
  if (raceKey === 'elf') r(artX + 3 * dir - dir, y - 4, 1, 2, skin)
  if (raceKey === 'dwarf') r(artX + 3 * dir, y - 2, 4, 1, hair)
  // zZ 气泡（三点上浮）
  const zp = (fc >> 3) & 3
  wc.fillStyle = 'rgba(232,238,255,0.85)'
  r(artX + 4 * dir + 1, y - 6 - zp, 1, 1, 'rgba(232,238,255,0.85)')
  r(artX + 4 * dir + 3, y - 5 - zp, 1, 1, 'rgba(232,238,255,0.85)')
  r(artX + 4 * dir + 5, y - 6 - zp, 1, 1, 'rgba(232,238,255,0.85)')
}

// ---------------------------------------------------------------------------
// —— 骑兵（马 + 骑手） ——

function drawMountedArt(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, tier: number, armLv: number, fc: number, raceKey: PersonRaceKey, cloth: [number, number, number] | null, moving: boolean): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  const kingdom = civ && civ.alive ? civ.color : null

  // 马体（毛色按 id 哈希四变体；尺寸重平衡后 ~13px 长）
  const variant = u.id % 4
  const pal = variant === 1 ? HORSE_GREY : variant === 2 ? HORSE_BLACK : variant === 3 ? HORSE_WHITE : HORSE_PAL
  const frames = [HORSE_STAND, HORSE_WALK_A, HORSE_STAND, HORSE_WALK_B]
  const g = moving ? frames[(fc >> 2) % 4] : HORSE_STAND
  const mirror = !!u.flip
  const cv = bakedSprite(`horse${variant}`, g, pal, true, mirror, u.hurt > 0, HORSE_SIZE)
  if (!cv) return
  const w = cv.width, h = cv.height
  const bob = moving && ((fc >> 2) & 1) === 1 ? 1 : 0
  const dx = artX - (w >> 1)
  const dy = artFeet - h + 1 - bob
  wc.drawImage(cv, dx, dy)

  // 鞍毯（王国色）—— 跟随马背行（缩放后 ≈ 第 7 行）
  const backY = dy + Math.round(8 * HORSE_SIZE)
  if (kingdom) {
    wc.fillStyle = `rgb(${kingdom[0]},${kingdom[1]},${kingdom[2]})`
    wc.fillRect(artX - 2, backY, 4, 2)
  }

  // 骑手（无腿骑姿，坐于马背）
  const spec: PersonSpec = {
    race: raceKey,
    sex: pseudoSex(u.id),
    stage: 'teen',
    appearance: pseudoAppearance(u.id),
    era: clothingEraOf(engine, u.civ),
    facing: u.flip ? 1 : 0,
    frame: moving ? ((fc >> 2) & 3) as 0 | 1 | 2 | 3 : 0,
    cloth,
    hurt: u.hurt > 0,
    riding: true,
  }
  const riderFeet = backY // 骑手脚线 = 马背（缩放后）
  // 骑手（无腿骑姿，坐于马背；基准放大锚定马背）
  wc.save()
  wc.translate(artX, riderFeet)
  wc.scale(PERSON_BASE_SCALE, PERSON_BASE_SCALE)
  wc.translate(-artX, -riderFeet)
  blitPerson(wc, spec, artX - 16, riderFeet - FEET_ROW)
  // 靴腿（骑姿侧伸）
  wc.fillStyle = '#4d2b32'
  wc.fillRect(artX - 2, riderFeet - 2, 2, 2)
  wc.fillRect(artX + 1, riderFeet - 2, 2, 2)

  // 骑手装备
  const a: Anchor = { fy: riderFeet, height: 14, dir: u.flip ? -1 : 1, cx: artX }
  if (tier >= 2) {
    const hatLift = paintHelmetArt(wc, u, a, fc)
    paintArmorArt(wc, u, a, fc)
    paintShieldArt(wc, u, a)
    if (u.wep) paintWeaponArt(wc, u, a, fc)
    else paintStandardArmsArt(wc, a, armLv, (u.atk ?? 0) > 0)
    if (u.job) paintJobBadgeArt(wc, u.job, a, hatLift + 2)
  }
  if (u.king) paintKingCrownArt(wc, a)
  wc.restore()
}

// ---------------------------------------------------------------------------
// —— 网格单位（动物/怪物） ——

function drawGridUnit(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, fc: number): void {
  const sd = SPRITES[def.sprite]
  if (!sd) return
  // —— 水生门控（与旧管线同口径：鱼/龟/鲨/海怪离水不画，蟹放宽到沙滩） ——
  const sp = def.sprite
  if (sp === 'fish' || sp === 'turtle' || sp === 'shark' || sp === 'kraken') {
    const t = engine.terrain[(u.y | 0) * W + (u.x | 0)]
    if (t !== T.WATER && t !== T.DEEP) return
  } else if (sp === 'crab') {
    const t = engine.terrain[(u.y | 0) * W + (u.x | 0)]
    if (t !== T.WATER && t !== T.DEEP && t !== T.SAND) return
  }
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const vis = def.vis
  const g = sd.frames[frameOf(u, sd, fc)] ?? sd.frames[0]

  // —— 体量系数：幼年渐长 + 巨躯/侏儒特质，折进烘焙尺寸（像素安全通道） ——
  //  量化到 0.05 步长控制烘焙缓存键数；幼兽小头身（小鹿/狼崽肉眼可辨）。
  let k = 1
  if (u.trait === 'giant') k = 1.45
  else if (u.trait === 'tiny') k = 0.72
  if (!def.flying && !def.aquatic && def.maxAge > 0 && u.age < def.maxAge * 0.14) {
    k *= 0.78 + (u.age / (def.maxAge * 0.14)) * 0.22
  }
  const size = Math.max(0.45, Math.round((sd.size ?? 1) * k * 20) / 20)

  // 涌现物种：直绘 + vis 漂移色 + 特征覆盖（稀有，免烘焙；缩放走变换）
  if (vis) {
    const pal = visPal(sd.pal, vis.hue, vis.lum)
    const mirror = (!!u.flip) === sd.facesRight
    if (size !== 1) {
      wc.save()
      wc.translate(artX, artFeet)
      wc.scale(size, size)
      wc.translate(-artX, -artFeet)
    }
    drawGridMirrored(wc, g, pal, sd.auto, mirror, artX, artFeet)
    if (size !== 1) wc.restore()
    drawVisFeatures(wc, u, vis, artX, artFeet, fc, def.sprite, size)
    return
  }
  const mirror = (!!u.flip) === sd.facesRight
  const cv = bakedSprite(def.sprite + '#' + sd.frames.indexOf(g), g, sd.pal, sd.auto, mirror, u.hurt > 0, size)
  if (!cv) return
  const w = cv.width, h = cv.height
  // 飞行/水生：悬停 bob；陆生：步态 bob
  const isFly = def.flying
  const bob = isFly ? Math.sin(fc / 9 + u.id) * 1.2 : (movingOf(u) && sd.frames.length > 1 ? ((fc >> sd.hop) & 1) : 0)
  const dx = artX - (w >> 1)
  const dy = artFeet - h + 1 - bob
  wc.drawImage(cv, dx, dy)
}

function drawGridMirrored(wc: CanvasRenderingContext2D, g: Grid, pal: GridPalette, auto: boolean, mirror: boolean, artX: number, artFeet: number): void {
  const w = gridWidth(g), h = gridHeight(g)
  wc.save()
  if (mirror) {
    wc.translate(artX + (w >> 1) + (w >> 1), 0)
    wc.scale(-1, 1)
    paintGrid(wc, g, pal, artX - (w >> 1), artFeet - h + 1, auto)
  } else {
    paintGrid(wc, g, pal, artX - (w >> 1), artFeet - h + 1, auto)
  }
  wc.restore()
}

/** vis 色相/明度漂移调色 */
function visPal(pal: GridPalette, hue: number, lum: number): GridPalette {
  const out: GridPalette = {}
  for (const k of Object.keys(pal)) {
    const c = pal[k]
    const m = c.match(/#([0-9a-f]{6})/i)
    if (!m) { out[k] = c; continue }
    let r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16)
    // HSL 色相旋转
    const [hh, ss, ll] = rgb2hsl(r, g, b)
    const h2 = (hh + hue / 360 + 1) % 1
    const l2 = Math.max(0.08, Math.min(0.94, ll * lum))
    ;[r, g, b] = hsl2rgb(h2, ss, l2)
    out[k] = `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`
  }
  return out
}
function rgb2hsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
  const l = (mx + mn) / 2
  if (mx === mn) return [0, 0, l]
  const d = mx - mn
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
  let h = 0
  if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (mx === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h, s, l]
}
function hsl2rgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255]
}

/** 涌现特征覆盖：角/棘/鬃/尾/冠/荧光瞳（跟在网格 blit 之后；size 跟随体型） */
function drawVisFeatures(wc: CanvasRenderingContext2D, u: Unit, vis: NonNullable<(typeof RACES)[number]['vis']>, artX: number, artFeet: number, fc: number, sprite: string, size = 1): void {
  const ink = '#241527'
  const dir = u.flip ? -1 : 1
  const r = (x: number, y: number, w: number, h: number, c: string) => { wc.fillStyle = c; wc.fillRect(x, y, w, h) }
  const topY = artFeet - Math.round(12 * size)
  // 头角
  if (vis.horns >= 1) {
    r(artX - 2, topY - 1, 1, 2, '#e8dcc8'); r(artX - 2, topY - 1, 1, 1, ink)
    if (vis.horns >= 2) { r(artX + 2, topY - 1, 1, 2, '#e8dcc8'); r(artX + 2, topY - 1, 1, 1, ink) }
  }
  // 头冠
  if (vis.crest) r(artX - 2, topY - 1, 5, 1, '#cf573c')
  // 荧光瞳
  if (vis.glow) r(artX + dir * 2, topY + 2, 1, 1, ((fc >> 3) & 1) === 1 ? '#a4dddb' : '#73bed3')
  // 背棘
  if (vis.spikes) { r(artX - dir * 3, topY + 5, 1, 3, '#3a342c'); r(artX - dir * 3, topY + 5, 1, 1, ink) }
  // 鬃毛
  if (vis.mane) r(artX - dir * 2, topY + 1, 2, 4, '#553a28')
  // 尾
  if (vis.tail >= 1) {
    const wag = ((fc >> 3) & 1) === 1 ? -1 : 0
    r(artX - dir * 4, topY + 7, 2, 1, '#ad7757')
    if (vis.tail >= 2) r(artX - dir * 6, topY + 7 + wag, 2, 1, '#ad7757')
  }
  void sprite
}

// ---------------------------------------------------------------------------
// —— 载具 ——

function drawVehicle(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, fc: number): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  const tier = civ && civ.alive ? engine.navalTierOf(civ) : 0
  const frames = tier >= 2 ? [STEAMER_A, STEAMER_B] : tier === 1 ? [SAILBOAT_A, SAILBOAT_B] : [CANOE_A, CANOE_B]
  const pal = tier >= 2 ? STEAMER_PAL : tier === 1 ? SAILBOAT_PAL : CANOE_PAL
  const key = tier >= 2 ? 'steamer' : tier === 1 ? 'sailboat' : 'canoe'
  const g = frames[(fc >> 3) & 1]
  const mirror = !!u.flip
  const cv = bakedSprite(key, g, pal, true, mirror, false)
  if (!cv) return
  const bob = Math.sin(fc / 11 + u.id) * 1
  wc.drawImage(cv, artX - (cv.width >> 1), artFeet - cv.height + 2 - bob)
  // 王国艏旗
  if (civ && civ.alive) {
    wc.fillStyle = civ.colorHex
    wc.fillRect(artX + (mirror ? -7 : 5), artFeet - cv.height - 1 - bob, 2, 2)
  }
}

function drawCaravanArt(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, fc: number): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  const g = ((fc >> 3) & 1) === 0 ? CARAVAN_A : CARAVAN_B
  const mirror = !!u.flip
  const cv = bakedSprite('caravan', g, CARAVAN_PAL, true, mirror, false)
  if (!cv) return
  wc.drawImage(cv, artX - (cv.width >> 1), artFeet - cv.height + 1)
  // 王国尖旗
  if (civ && civ.alive) {
    wc.fillStyle = civ.colorHex
    const fx = artX + (mirror ? -9 : 7)
    wc.fillRect(fx, artFeet - cv.height - 2, 1, 4)
    wc.fillRect(fx + (mirror ? -1 : 0), artFeet - cv.height - 2, 2, 2)
  }
}

function drawPlaneArt(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, fc: number): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  // 飞行：悬停高空（离地 14 art px）
  const artY = ry * 8 - 10
  const g = ((fc >> 2) & 1) === 0 ? PLANE_A : PLANE_B
  const mirror = !!u.flip
  const cv = bakedSprite('plane', g, PLANE_PAL, true, mirror, false)
  if (!cv) return
  const bob = Math.sin(fc / 13 + u.id) * 1.2
  wc.drawImage(cv, artX - (cv.width >> 1), artY - bob)
  // 地面投影
  wc.fillStyle = 'rgba(12,9,6,0.16)'
  wc.fillRect(artX - 3, ry * 8 + 6, 6, 2)
  // 王国圆徽
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  if (civ && civ.alive) {
    wc.fillStyle = civ.colorHex
    wc.fillRect(artX - (mirror ? -3 : 3), artY - bob + 3, 2, 2)
  }
}

// —— 战舰/航母（v1.3 空海军：钢灰舰体在海面起伏，炮口烟与舰艏浪随帧而动） ——
function drawShipArt(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, fc: number, carrier: boolean): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const key = carrier ? 'carrier' : 'warship'
  const frames = carrier ? [CARRIER_A, CARRIER_B] : [WARSHIP_A, WARSHIP_B]
  const pal = carrier ? CARRIER_PAL : WARSHIP_PAL
  const g = frames[(fc >> 3) & 1]
  const mirror = !!u.flip
  const cv = bakedSprite(key, g, pal, true, mirror, false)
  if (!cv) return
  const bob = Math.sin(fc / 10 + u.id) * 1.2
  wc.drawImage(cv, artX - (cv.width >> 1), artFeet - cv.height + 2 - bob)
  // 舰艏浪花（航行中才起浪）
  if (u.lx !== undefined && (u.lx !== u.x || u.ly !== u.y)) {
    wc.fillStyle = 'rgba(235,242,246,0.75)'
    const wx = artX + (mirror ? (cv.width >> 1) - 1 : -(cv.width >> 1) + 1)
    wc.fillRect(wx, artFeet - 1 - bob, 2, 1)
    wc.fillRect(wx + (mirror ? 2 : -2), artFeet - bob, 1, 1)
  }
  // 舰艏旗（王国色）
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  if (civ && civ.alive) {
    wc.fillStyle = civ.colorHex
    wc.fillRect(artX + (mirror ? -9 : 7), artFeet - cv.height - 2 - bob, 2, 3)
  }
  // 主炮炮口焰（shellCd 刚回落时的一瞬）
  if ((u.shellCd ?? 0) > 18) {
    wc.fillStyle = '#ffd93d'
    wc.fillRect(artX - 1, artFeet - cv.height + 2 - bob, 2, 2)
  }
}

// —— 轰炸机（v1.3：比重战斗机大一圈的双引擎重机，飞得更高） ——
function drawBomberArt(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, fc: number): void {
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artY = ry * 8 - 14
  const g = ((fc >> 2) & 1) === 0 ? BOMBER_A : BOMBER_B
  const mirror = !!u.flip
  const cv = bakedSprite('bomber', g, BOMBER_PAL, true, mirror, false)
  if (!cv) return
  const bob = Math.sin(fc / 15 + u.id) * 1.4
  wc.drawImage(cv, artX - (cv.width >> 1), artY - bob)
  // 地面投影（高空的暗影）
  wc.fillStyle = 'rgba(12,9,6,0.14)'
  wc.fillRect(artX - 4, ry * 8 + 6, 8, 2)
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null
  if (civ && civ.alive) {
    wc.fillStyle = civ.colorHex
    wc.fillRect(artX - (mirror ? -3 : 3), artY - bob + 4, 2, 2)
  }
}

// ---------------------------------------------------------------------------
// —— 阴影（art 空间统一版；render 层在深度排序前调用） ——

export function drawArtShadow(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, sun: { sx: number; sy: number; len: number } | null): void {
  if (def.aquatic || def.flying || u.boat || (u.caravan ?? 0) > 0) return
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 8
  wc.save()
  wc.scale(0.25, 0.25)
  const w = def.sprite === 'dragon' ? 18 : SPRITES[def.sprite] ? 9 : u.trait === 'giant' ? 10 : 8
  if (sun && sun.len > 0) {
    // 方向阴影：随太阳方位偏移（晨昏拉长）—— 与建筑阴影同一根光轴
    const sox = Math.round(sun.sx * sun.len * 3)
    const soy = Math.round(sun.sy * sun.len * 2)
    wc.fillStyle = `rgba(12,9,6,${(0.15 + 0.09 * (1 - Math.min(1, sun.len / 2))).toFixed(3)})`
    wc.fillRect(artX - (w >> 1) + 1 + sox, artFeet + soy, w - 2, 1)
    wc.fillRect(artX - (w >> 1) + sox, artFeet + 1 + soy, w, 1)
    if (sun.len > 1.7) wc.fillRect(artX - (w >> 1) - 1 + sox * 2, artFeet + 1 + soy * 2, w - 2, 1)
  } else {
    wc.fillStyle = 'rgba(12,9,6,0.22)'
    wc.fillRect(artX - (w >> 1) + 1, artFeet, w - 2, 1)
    wc.fillRect(artX - (w >> 1), artFeet + 1, w, 1)
  }
  wc.restore()
}

/** v1.17.1 性能：MINI 档网格单位（动物/怪物）零变换快路 —— 与 drawGridUnit 同一精灵/同一帧/同一尺寸烘焙/
 *  同一 bob，仅把绘制折到层 B 坐标（÷4）按目标尺寸 blit（免 save/scale/restore）。
 *  涌现物种（vis 直绘）与无精灵种族返回 false 交回完整路径。 */
export function drawGridUnitMiniFast(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, fc: number): boolean {
  const sd = SPRITES[def.sprite]
  if (!sd) return false
  const sp = def.sprite
  if (sp === 'fish' || sp === 'turtle' || sp === 'shark' || sp === 'kraken') {
    const t = engine.terrain[(u.y | 0) * W + (u.x | 0)]
    if (t !== T.WATER && t !== T.DEEP) return true
  } else if (sp === 'crab') {
    const t = engine.terrain[(u.y | 0) * W + (u.x | 0)]
    if (t !== T.WATER && t !== T.DEEP && t !== T.SAND) return true
  }
  if (def.vis) return false
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 7
  const g = sd.frames[frameOf(u, sd, fc)] ?? sd.frames[0]
  let k = 1
  if (u.trait === 'giant') k = 1.45
  else if (u.trait === 'tiny') k = 0.72
  if (!def.flying && !def.aquatic && def.maxAge > 0 && u.age < def.maxAge * 0.14) {
    k *= 0.78 + (u.age / (def.maxAge * 0.14)) * 0.22
  }
  const size = Math.max(0.45, Math.round((sd.size ?? 1) * k * 20) / 20)
  const mirror = (!!u.flip) === sd.facesRight
  const cv = bakedSprite(def.sprite + '#' + sd.frames.indexOf(g), g, sd.pal, sd.auto, mirror, u.hurt > 0, size)
  if (!cv) return false
  const w = cv.width, h = cv.height
  const isFly = def.flying
  const bob = isFly ? Math.sin(fc / 9 + u.id) * 1.2 : (movingOf(u) && sd.frames.length > 1 ? ((fc >> sd.hop) & 1) : 0)
  const dx = artX - (w >> 1)
  const dy = artFeet - h + 1 - bob
  wc.drawImage(cv, dx / 4, dy / 4, w / 4, h / 4)
  return true
}

/** v1.17.1 性能：阴影矩形收集（与 drawArtShadow 同一几何，输出层 B 坐标 ÷4）——
 *  渲染层把全帧阴影合成一次路径填充（免逐单位 save/scale/restore + 逐单位 fillStyle 字符串）。
 *  返回 true = 已处理（含水生/飞行/船/商队的「无阴影」语义）；调用方据此跳过旧路径 */
export function collectArtShadowRects(u: Unit, def: (typeof RACES)[number], sun: { sx: number; sy: number; len: number } | null, out: number[]): boolean {
  if (def.aquatic || def.flying || u.boat || (u.caravan ?? 0) > 0) return true
  const rx = u.rx ?? u.x
  const ry = u.ry ?? u.y
  const artX = rx * 8
  const artFeet = ry * 8 + 8
  const w = def.sprite === 'dragon' ? 18 : SPRITES[def.sprite] ? 9 : u.trait === 'giant' ? 10 : 8
  if (sun && sun.len > 0) {
    const sox = Math.round(sun.sx * sun.len * 3)
    const soy = Math.round(sun.sy * sun.len * 2)
    out.push((artX - (w >> 1) + 1 + sox) / 4, (artFeet + soy) / 4, (w - 2) / 4, 0.25)
    out.push((artX - (w >> 1) + sox) / 4, (artFeet + 1 + soy) / 4, w / 4, 0.25)
    if (sun.len > 1.7) out.push((artX - (w >> 1) - 1 + sox * 2) / 4, (artFeet + 1 + soy * 2) / 4, (w - 2) / 4, 0.25)
  } else {
    out.push((artX - (w >> 1) + 1) / 4, artFeet / 4, (w - 2) / 4, 0.25)
    out.push((artX - (w >> 1)) / 4, (artFeet + 1) / 4, w / 4, 0.25)
  }
  return true
}

/** QA：烘焙统计 */
export function artBakeStats(): { baked: number } {
  return { baked: bakeCache.size }
}
