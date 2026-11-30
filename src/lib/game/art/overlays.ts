// ============ 装备覆盖层（16px THB 身形上的七槽装备 + 职业徽标 + 王冠） ============
// 全部锚定 art 空间（1 art px = 1/8 tile），光源左上，INK 描边。
// 锚点行（自脚底向上数，成人 height=16）：发顶 -15 / 脸 -14 / 眼 -12 / 颏 -11 /
// 肩 -10 / 手 -6 / 腿 -5 / 脚 -1。儿童/哥布林等矮身形按 plan 行换算。

import type { Unit } from '../types'
import { INK_HEX } from './palette'

export interface Anchor {
  /** 脚底 art y */
  fy: number
  /** 身形高度（成人 16 / 哥布林 12 / 老者 14 / 儿童 10 …） */
  height: number
  /** 面朝：1 右 / -1 左 */
  dir: number
  /** 身体中心 art x */
  cx: number
}

/** plan 行号（自画像顶）→ art y */
export function rowY(a: Anchor, r: number): number {
  return a.fy - a.height + r
}

const STEEL = ['#c7cfcc', '#819796', '#577277'] // grey7 / grey6 / grey4 系
const STEEL_L = '#ebede9'
const GOLD = ['#e8c170', '#de9e41', '#be772b'] // gold5/4/3
const WOOD = ['#d7b594', '#ad7757', '#7a4841'] // tan4/3/1
const LEATHER = ['#c09473', '#ad7757', '#7a4841']
const BONE = '#ebede9'

/** 头盔：压发而绘（脸行起）。返回盔顶行（徽标抬升用）。 */
export function paintHelmetArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor, fc: number): number {
  const k = u.hlm
  if (!k) return 0
  const hairTop = rowY(a, 1)
  const face = rowY(a, 2)
  const eye = rowY(a, 4)
  const cx = a.cx
  const d = a.dir
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  switch (k) {
    case 'leather_cap': { // 皮帽：拱顶 + 前伸檐
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 3, hairTop, 1, 2); ink(cx + 3, hairTop, 1, 2)
      rect(cx - 2, hairTop, 5, 2, LEATHER[0])
      rect(cx - 2, hairTop + 1, 2, 1, LEATHER[1])
      rect(cx + d * 3, face, 2, 1, LEATHER[2])
      ink(cx + d * 3, face, 2, 1)
      return 1
    }
    case 'archer_cap': { // 猎手帽：绿拱 + 后翎
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 3, hairTop, 1, 2); ink(cx + 3, hairTop, 1, 2)
      rect(cx - 2, hairTop, 5, 2, '#75a743')
      rect(cx - 2, hairTop + 1, 2, 1, '#468232')
      rect(cx - d * 4, hairTop, 1, 2, '#a53030')
      ink(cx - d * 4, hairTop, 1, 2)
      return 1
    }
    case 'iron_helm': { // 铁盔：钢拱 + 后颊护
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 3, hairTop, 1, 3); ink(cx + 3, hairTop, 1, 3)
      rect(cx - 2, hairTop, 5, 3, STEEL[0])
      rect(cx - 2, hairTop + 1, 2, 2, STEEL[1])
      rect(cx - d * 3, eye, 1, 2, STEEL[2])
      ink(cx - d * 3, eye, 1, 2)
      return 1
    }
    case 'horned_helm': { // 兽角盔：钢拱 + 双角外张
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 3, hairTop, 1, 2); ink(cx + 3, hairTop, 1, 2)
      rect(cx - 2, hairTop, 5, 2, STEEL[0])
      rect(cx - 2, hairTop + 1, 2, 1, STEEL[1])
      for (const s of [-1, 1]) {
        ink(cx + s * 4, hairTop - 2, 2, 1); ink(cx + s * 5, hairTop - 1, 1, 1)
        rect(cx + s * 4, hairTop - 2, 1, 1, BONE)
        rect(cx + s * 5, hairTop - 1, 1, 1, '#c7cfcc')
      }
      return 2
    }
    case 'wizard_hat': { // 法师尖帽：7 宽檐 + 前倾锥 + 星闪
      ink(cx - 4, face, 9, 1)
      rect(cx - 3, face, 7, 1, '#7a367b')
      rect(cx - 3, face, 3, 1, '#a23e8c')
      ink(cx - 2, hairTop, 5, 1)
      rect(cx - 1, hairTop, 3, 1, '#7a367b')
      ink(cx + d, hairTop - 1, 2, 1)
      rect(cx + d, hairTop - 1, 1, 1, '#a23e8c')
      ink(cx + d * 2, hairTop - 2, 1, 1)
      rect(cx + d * 2, hairTop - 2, 1, 1, '#7a367b')
      if (((fc >> 3) & 1) === 1) { rect(cx + d * 2, hairTop - 3, 1, 1, '#a4dddb') }
      return 3
    }
    case 'knight_helm': { // 骑士全盔：钢面 + 目缝 + 盔缨
      ink(cx - 3, hairTop - 2, 7, 1)
      ink(cx - 3, hairTop - 1, 1, 5); ink(cx + 3, hairTop - 1, 1, 5)
      rect(cx - 2, hairTop - 1, 5, 5, STEEL_L)
      rect(cx - 2, hairTop + 1, 2, 3, STEEL[0])
      rect(cx + d, eye, 3, 1, INK_HEX) // 目缝
      rect(cx - d * 4, hairTop - 1, 1, 3, '#a53030') // 盔缨
      ink(cx - d * 4, hairTop - 1, 1, 3)
      return 2
    }
    case 'warlock_hood': { // 术士兜帽：罩顶 + 幽瞳
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 4, hairTop, 1, 4); ink(cx + 4, hairTop, 1, 4)
      rect(cx - 3, hairTop, 7, 4, '#402751')
      rect(cx - 3, hairTop + 1, 3, 3, '#1e1d39')
      rect(cx + d, eye, 1, 1, ((fc >> 2) & 1) === 1 ? '#c65197' : '#7a367b')
      return 1
    }
    case 'viking_helm': { // 维京战盔：钢顶 + 鼻梁 + 双翼
      ink(cx - 3, hairTop - 1, 7, 1)
      ink(cx - 3, hairTop, 1, 2); ink(cx + 3, hairTop, 1, 2)
      rect(cx - 2, hairTop, 5, 2, STEEL[0])
      rect(cx - 2, hairTop + 1, 2, 1, STEEL[1])
      rect(cx + d * 2, face, 1, 3, STEEL[1]) // 鼻梁
      ink(cx + d * 2, face, 1, 3)
      for (const s of [-1, 1]) {
        ink(cx + s * 4, hairTop - 1, 1, 2)
        rect(cx + s * 4, hairTop - 1, 1, 2, '#c7cfcc')
      }
      return 2
    }
    case 'gold_crown': { // 金环冠
      ink(cx - 3, hairTop - 1, 7, 1)
      rect(cx - 2, hairTop, 5, 1, GOLD[0])
      rect(cx - 2, hairTop, 2, 1, GOLD[1])
      rect(cx - 2, hairTop - 1, 1, 1, GOLD[0]); rect(cx, hairTop - 1, 1, 1, GOLD[0]); rect(cx + 2, hairTop - 1, 1, 1, GOLD[0])
      return 1
    }
    case 'crown_kings': { // 王者高冠：金带 + 三尖 + 珠
      ink(cx - 3, hairTop - 3, 7, 3)
      rect(cx - 2, hairTop, 5, 2, GOLD[1])
      rect(cx - 2, hairTop, 2, 1, GOLD[0])
      for (const x of [-2, 0, 2]) rect(cx + x, hairTop - 2, 1, 2, GOLD[0])
      rect(cx, hairTop - 3, 1, 1, '#a53030')
      return 3
    }
    case 'skull_mask': { // 骷髅面甲
      ink(cx - 3, face - 1, 7, 4)
      rect(cx - 2, face, 5, 3, BONE)
      rect(cx - 2, face + 1, 2, 2, '#a8b5b2')
      rect(cx - 1, eye, 1, 1, INK_HEX); rect(cx + 1, eye, 1, 1, INK_HEX)
      rect(cx, eye + 1, 1, 1, INK_HEX)
      return 1
    }
    case 'dragon_skull': { // 龙骨盔
      ink(cx - 3, hairTop - 2, 7, 3)
      rect(cx - 2, hairTop - 1, 5, 2, '#c7cfcc')
      rect(cx - 2, hairTop, 2, 1, '#819796')
      for (const s of [-1, 1]) {
        ink(cx + s * 4, hairTop - 2, 1, 2)
        rect(cx + s * 4, hairTop - 2, 1, 2, BONE)
      }
      rect(cx + d * 3, face, 1, 1, '#819796')
      return 2
    }
    default:
      return 0
  }
}

/** 盾牌：副手侧（背后手），接敌举盾前移。 */
export function paintShieldArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor): void {
  if (!u.shd) return
  const brace = (u.atk ?? 0) > 0
  const shoulder = rowY(a, 6)
  const sx = brace ? a.cx + a.dir * 2 : a.cx - a.dir * 4
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  switch (u.shd) {
    case 'round_shield':
      ink(sx, shoulder, 3, 5)
      rect(sx + 1, shoulder + 1, 2, 3, WOOD[0])
      rect(sx + 1, shoulder + 1, 1, 3, WOOD[1])
      rect(sx + 1, shoulder + 2, 1, 1, STEEL[0])
      break
    case 'wood_shield':
      ink(sx, shoulder, 3, 6)
      rect(sx + 1, shoulder + 1, 2, 4, WOOD[1])
      rect(sx + 1, shoulder + 1, 1, 4, WOOD[0])
      rect(sx + 1, shoulder + 2, 2, 1, WOOD[2])
      break
    case 'kite_shield':
      ink(sx, shoulder, 3, 6)
      rect(sx + 1, shoulder + 1, 2, 4, '#4f8fba')
      rect(sx + 1, shoulder + 1, 1, 4, '#73bed3')
      rect(sx + 1, shoulder + 1, 1, 1, GOLD[0])
      break
    case 'spiked_shield':
      ink(sx, shoulder, 3, 5)
      rect(sx + 1, shoulder + 1, 2, 3, WOOD[1])
      ink(sx + (brace ? 3 : -1), shoulder + 1, 1, 1)
      rect(sx + (brace ? 3 : -1), shoulder + 1, 1, 1, '#ebede9')
      break
    case 'iron_shield':
      ink(sx, shoulder, 3, 5)
      rect(sx + 1, shoulder + 1, 2, 3, STEEL[0])
      rect(sx + 1, shoulder + 1, 1, 3, STEEL_L)
      rect(sx + 1, shoulder + 1, 2, 1, STEEL[1])
      break
    case 'tower_shield':
      ink(sx, shoulder - 1, 3, 8)
      rect(sx + 1, shoulder, 2, 6, WOOD[0])
      rect(sx + 1, shoulder, 1, 6, WOOD[1])
      rect(sx + 1, shoulder + 2, 2, 1, STEEL[1])
      rect(sx + 1, shoulder + 4, 2, 1, STEEL[1])
      break
    default:
      ink(sx, shoulder, 3, 5)
      rect(sx + 1, shoulder + 1, 2, 3, WOOD[0])
  }
}

/** 胸甲片：躯干中段覆甲（17 形制各有底色与细节）。 */
export function paintArmorArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor, fc: number): void {
  const look = u.arm ? ARMOR_ART[u.arm] : undefined
  if (!look) return
  const shoulder = rowY(a, 6)
  const cx = a.cx
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  ink(cx - 3, shoulder + 1, 7, 4)
  rect(cx - 2, shoulder + 2, 5, 3, look.base)
  rect(cx - 2, shoulder + 2, 2, 3, look.lit)
  if (look.det) rect(cx + a.dir * 1, shoulder + 2, 1, 1, look.det)
  if (look.glow && ((fc >> 3) & 1) === 1) rect(cx - a.dir * 2, shoulder + 3, 1, 1, look.det ?? '#a4dddb')
}

const ARMOR_ART: Record<string, { base: string; lit: string; det?: string; glow?: boolean }> = {
  armor1: { base: '#ad7757', lit: '#d7b594' },
  armor2: { base: '#819796', lit: '#c7cfcc' },
  cloth_robe: { base: '#c09473', lit: '#d7b594', det: '#7a4841' },
  studded_leather: { base: '#ad7757', lit: '#c09473', det: '#4d2b32' },
  chain_mail: { base: '#577277', lit: '#819796', det: '#394a50' },
  iron_plate: { base: '#819796', lit: '#c7cfcc', det: '#577277' },
  gold_armor: { base: '#de9e41', lit: '#e8c170', det: '#fff3c4', glow: true },
  dragon_scale: { base: '#468232', lit: '#75a743', det: '#25562e' },
  mithril_mail: { base: '#a4dddb', lit: '#ebede9', det: '#73bed3', glow: true },
  shadow_cloak: { base: '#241527', lit: '#402751' },
  berserker_hide: { base: '#884b2b', lit: '#d7b594', det: '#e8c170' },
  elf_robe: { base: '#75a743', lit: '#a8ca58', det: '#e8c170' },
  bone_armor: { base: '#c7cfcc', lit: '#ebede9', det: '#819796' },
  obsidian_shell: { base: '#241527', lit: '#402751', det: '#a23e8c', glow: true },
  holy_vestment: { base: '#d0da91', lit: '#ebede9', det: '#e8c170' },
  emperor_robe: { base: '#7a367b', lit: '#a23e8c', det: '#e8c170' },
  energy_shield: { base: '#253a5e', lit: '#3c5e8b', det: '#a4dddb', glow: true },
}

/** 披风：身后垂披（先于身体 blit 绘制）。 */
export function paintCapeArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor, moving: boolean, fc: number): void {
  if (u.arm !== 'shadow_cloak' && u.arm !== 'emperor_robe') return
  const royal = u.arm === 'emperor_robe'
  const shoulder = rowY(a, 6)
  const bx = a.cx - a.dir * 4
  const flutter = moving && ((fc >> 3) & 1) === 1 ? 1 : 0
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  ink(bx - 1, shoulder, 3, a.height - 7)
  rect(bx, shoulder, 1, a.height - 8, royal ? '#7a367b' : '#241527')
  rect(bx, shoulder, 1, 3, royal ? '#a23e8c' : '#402751')
  rect(bx - a.dir, shoulder + 4 + flutter, 1, 2, royal ? '#7a367b' : '#241527')
  if (royal) rect(bx - a.dir, shoulder + 5 + flutter, 1, 1, '#e8c170')
}

/** 武器：主手侧。attack 时举击。 */
export function paintWeaponArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor, fc: number): void {
  const handY = rowY(a, 10)
  const wx = a.cx + a.dir * 3
  const atk = (u.atk ?? 0) > 0
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  const wep = u.wep
  if (!wep) return
  if (wep === 'musket' || wep === 'rifle' || wep === 'laser_rifle') {
    const fut = wep === 'laser_rifle'
    const gy = atk ? handY - 2 : handY
    ink(a.cx + a.dir * 1, gy, 7, 1)
    rect(a.cx + a.dir * 1, gy, 6, 1, fut ? '#253a5e' : wep === 'rifle' ? '#394a50' : '#4d2b32')
    rect(a.cx + a.dir * 1, gy, 1, 1, WOOD[1])
    if (fut) rect(a.cx + a.dir * 4, gy, 2, 1, ((fc >> 3) & 1) === 1 ? '#a4dddb' : '#4f8fba')
    if (atk) {
      rect(a.cx + a.dir * 8, gy, 1, 1, fut ? '#a4dddb' : '#fff3c4')
      if (fut) rect(a.cx + a.dir * 9, gy, 1, 1, '#73bed3')
    }
    return
  }
  switch (wep) {
    case 'bow':
      ink(a.cx + a.dir * 4, handY - 3, 1, 7)
      rect(a.cx + a.dir * 4, handY - 2, 1, 5, '#ad7757')
      rect(a.cx + a.dir * 5, handY - 3, 1, 2, '#ad7757')
      rect(a.cx + a.dir * 5, handY + 2, 1, 2, '#ad7757')
      rect(a.cx + a.dir * 3, handY - 2, 1, 5, '#e7d5b3')
      if (atk) rect(a.cx + a.dir * 6, handY, 1, 1, '#e7d5b3')
      break
    case 'staff':
      ink(a.cx + a.dir * 4, handY - 5, 1, 8)
      rect(a.cx + a.dir * 4, handY - 4, 1, 7, WOOD[1])
      ink(a.cx + a.dir * 4, handY - 7, 1, 2)
      rect(a.cx + a.dir * 4, handY - 7, 1, 1, ((fc >> 3) & 1) === 1 ? '#a4dddb' : '#4f8fba')
      break
    case 'axe':
      ink(a.cx + a.dir * 4, handY - 3, 1, 6)
      rect(a.cx + a.dir * 4, handY - 2, 1, 5, WOOD[1])
      ink(a.cx + a.dir * 5, handY - 3, 2, 3)
      rect(a.cx + a.dir * 5, handY - 2, 2, 2, STEEL_L)
      rect(a.cx + a.dir * 5, handY - 2, 1, 2, STEEL[0])
      break
    case 'wood_club':
      ink(a.cx + a.dir * 4, handY - 2, 2, 5)
      rect(a.cx + a.dir * 4, handY - 1, 1, 4, WOOD[1])
      rect(a.cx + a.dir * 4, handY - 2, 2, 2, WOOD[0])
      break
    default: { // 剑系
      const len = wep === 'sword3' ? 7 : wep === 'sword2' ? 6 : 5
      const tip = atk ? handY - len - 2 : handY - len + 1
      ink(a.cx + a.dir * 4, tip - 1, 1, len + 2)
      rect(a.cx + a.dir * 4, tip, 1, len, wep === 'sword3' ? '#e8c170' : wep === 'sword2' ? '#c7cfcc' : '#819796')
      rect(a.cx + a.dir * 4, tip, 1, 2, wep === 'sword3' ? '#fff3c4' : '#ebede9')
      rect(a.cx + a.dir * 4, handY + 1, 1, 1, GOLD[0]) // 护手
      break
    }
  }
}

/** 制式军械（无拾取武器时按文明军备等级佩发）。 */
export function paintStandardArmsArt(ctx: CanvasRenderingContext2D, a: Anchor, armLv: number, atk: boolean): void {
  if (armLv <= 0) return
  const handY = rowY(a, 10)
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  const wx = a.cx + a.dir * 4
  if (armLv >= 5) { // 火器
    const gy = atk ? handY - 2 : handY
    ink(a.cx + a.dir * 1, gy, 7, 1)
    rect(a.cx + a.dir * 1, gy, 6, 1, armLv >= 6 ? '#253a5e' : '#394a50')
    if (atk) rect(a.cx + a.dir * 8, gy, 1, 1, '#fff3c4')
    return
  }
  const len = Math.min(6, 3 + armLv)
  ink(wx, handY - len, 1, len + 1)
  rect(wx, handY - len + 1, 1, len, armLv >= 3 ? '#c7cfcc' : '#819796')
  rect(wx, handY, 1, 1, GOLD[0])
}

/** 职业徽标：头顶 3×3 信物（INK 描边）。 */
export function paintJobBadgeArt(ctx: CanvasRenderingContext2D, job: number, a: Anchor, lift: number): void {
  if (job <= 0) return
  const topY = a.fy - a.height - 2 - lift
  const cx = a.cx
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  const ink = (x: number, y: number, w: number, h: number) => rect(x, y, w, h, INK_HEX)
  ink(cx - 2, topY, 5, 3)
  switch (job) {
    case 1: // 农民：麦穗
      rect(cx - 1, topY + 1, 3, 1, '#e8c170')
      rect(cx, topY + 1, 1, 1, '#d0da91')
      rect(cx - 1, topY + 2, 1, 1, '#75a743')
      break
    case 2: // 战士：小剑
      rect(cx, topY, 1, 2, '#c7cfcc')
      rect(cx - 1, topY + 2, 3, 1, '#e8c170')
      break
    case 3: // 弓手：箭
      rect(cx - 1, topY + 1, 3, 1, '#ad7757')
      rect(cx + 1, topY, 1, 1, '#c7cfcc')
      rect(cx + 2, topY + 1, 1, 1, '#a53030')
      break
    case 4: // 建筑师：锤
      rect(cx - 1, topY, 3, 2, '#819796')
      rect(cx, topY + 2, 1, 1, '#7a4841')
      break
    case 5: // 商人：金币
      rect(cx - 1, topY + 1, 3, 2, '#e8c170')
      rect(cx - 1, topY + 1, 1, 2, '#fff3c4')
      break
    case 6: // 矿工：镐
      rect(cx - 1, topY, 3, 1, '#819796')
      rect(cx, topY + 1, 1, 2, '#7a4841')
      break
    case 7: // 贵族：羽饰
      rect(cx - 1, topY + 1, 1, 2, '#a23e8c')
      rect(cx, topY, 1, 2, '#c65197')
      break
    default:
      rect(cx - 1, topY + 1, 3, 1, '#a8b5b2')
  }
}

/** 国王金冠（非装备槽 —— u.king 标记时绘于发顶，与头盔互斥时让位）。 */
export function paintKingCrownArt(ctx: CanvasRenderingContext2D, a: Anchor): void {
  const hairTop = rowY(a, 1)
  const cx = a.cx
  const rect = (x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h) }
  rect(cx - 2, hairTop - 2, 1, 1, '#e8c170')
  rect(cx, hairTop - 2, 1, 1, '#e8c170')
  rect(cx + 2, hairTop - 2, 1, 1, '#e8c170')
  rect(cx - 2, hairTop - 1, 5, 1, '#e8c170')
  rect(cx - 2, hairTop - 1, 2, 1, '#fff3c4')
}

/** 靴子：脚行着色。 */
export function paintBootsArt(ctx: CanvasRenderingContext2D, u: Unit, a: Anchor): void {
  if (!u.bts) return
  const foot = rowY(a, 15)
  const c = BOOTS_ART[u.bts] ?? '#4d2b32'
  ctx.fillStyle = c
  ctx.fillRect(a.cx - 2, foot, 2, 1)
  ctx.fillRect(a.cx + 1, foot, 2, 1)
}
const BOOTS_ART: Record<string, string> = {
  leather_boots: '#7a4841',
  iron_boots: '#819796',
  swift_boots: '#75a743',
  golden_sandals: '#e8c170',
  voidwalkers: '#402751',
  dragonhide_boots: '#468232',
}
