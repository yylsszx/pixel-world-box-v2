// ============ 人形精灵画家（The Human Box 生成器移植 + pwb 种族扩展） ============
// 32×32 单元格、脚底在第 25 行、成人 16px 高 —— 与 THB people.png 完全同规。
// 移植自 thehumanbox (MIT) apps/web/scripts/gen_people_sprites.mjs 的 drawCell；
// 扩展：七文明种族 + 强盗/僵尸/法师/骷髅、王国衣色 ramp、骑姿、染疫、受击。
// 规范（THB ART_NOTES）：
//   行 = (sex*5+stage)*6+appearance；列 = era*8 + facing*4 + frame
//   头 5 宽圆脸双墨眼、肩 7 宽（躯干 5 + 双臂各悬 1 列）、双腿 2 宽中隔 1
//   光源恒左上；INK 暖描边围合剪影（脚底不封）；frame2 身体下沉 1px
//   走路抬脚：frame1 抬左脚摆右臂，frame3 抬右脚摆左臂

import { INK_HEX, garmentRamp, css, lighten, deepen } from './palette'

type Rgb = readonly [number, number, number]

export const PERSON_CELL = 32
export const FEET_ROW = 25
export const PERSON_HEIGHT = { infant: 6, child: 10, teen: 14, adult: 16, elder: 14 } as const
export const PERSON_HAND_ROW = { infant: 3, child: 6, teen: 9, adult: 10, elder: 9 } as const

/** 各年龄段的身体栅格（自画像顶向下数） */
const PLAN: Record<string, { face: number; eye: number; chin: number; shoulder: number; hand: number; legs: number; foot: number }> = {
  adult: { face: 2, eye: 4, chin: 5, shoulder: 6, hand: 10, legs: 11, foot: 15 },
  teen: { face: 2, eye: 4, chin: 5, shoulder: 6, hand: 9, legs: 10, foot: 13 },
  elder: { face: 2, eye: 4, chin: 5, shoulder: 6, hand: 9, legs: 10, foot: 13 },
  child: { face: 2, eye: 3, chin: 4, shoulder: 5, hand: 6, legs: 7, foot: 9 },
  goblin: { face: 2, eye: 3, chin: 4, shoulder: 5, hand: 7, legs: 8, foot: 11 },
  infant: { face: 2, eye: 3, chin: 4, shoulder: 5, hand: 3, legs: 5, foot: 5 },
}

export type PersonRaceKey =
  | 'human' | 'elf' | 'dwarf' | 'orc' | 'lizard' | 'goblin'
  | 'bandit' | 'zombie' | 'mage' | 'skeleton' | 'whitewalker' | 'vampire'

export type AgeStage = keyof typeof PERSON_HEIGHT
export type Sex = 'male' | 'female'

export interface PersonSpec {
  race: PersonRaceKey
  sex: Sex
  stage: AgeStage
  /** 0-5：肤色×发型外观变体（同屏不克隆） */
  appearance: number
  /** 服装时代 0 兽皮 / 1 袍服 / 2 大衣 / 3 制服 / 4 航天服 */
  era: 0 | 1 | 2 | 3 | 4
  /** 0 朝右 / 1 朝左（两侧独立着色，禁止镜像） */
  facing: 0 | 1
  /** 0-3 四帧行走 */
  frame: 0 | 1 | 2 | 3
  /** 王国衣色（null = 无王国落魄色） */
  cloth: Rgb | null
  hurt?: boolean
  /** 骑姿：省略双腿（由坐骑画家补鞍腿） */
  riding?: boolean
  /** 僵尸破衣变体 0-2 */
  tatter?: number
  /** 染疫绿偏 */
  infected?: boolean
}

// ---------------------------------------------------------------------------
// —— 种族色板（肤 / 发） ——

const SKIN_HUMAN: Rgb[][] = [
  [[213, 164, 119], [183, 125, 86], [129, 81, 59]],
  [[169, 119, 82], [130, 85, 56], [89, 59, 44]],
  [[237, 198, 160], [212, 160, 120], [162, 112, 80]],
  [[196, 139, 96], [158, 103, 69], [112, 71, 50]],
  [[145, 99, 68], [112, 73, 47], [80, 53, 40]],
  [[224, 179, 139], [189, 140, 101], [141, 96, 68]],
]
const SKIN_ELF: Rgb[][] = [
  [[241, 220, 190], [219, 190, 152], [172, 138, 102]],
  [[233, 205, 168], [206, 172, 130], [158, 124, 88]],
  [[226, 196, 162], [198, 164, 124], [151, 116, 84]],
  [[238, 214, 182], [213, 182, 144], [165, 130, 96]],
  [[230, 200, 165], [202, 168, 128], [155, 119, 86]],
  [[243, 226, 200], [222, 196, 160], [175, 142, 106]],
]
const SKIN_DWARF: Rgb[][] = [
  [[224, 172, 124], [194, 141, 94], [141, 94, 60]],
  [[205, 155, 110], [175, 124, 82], [124, 82, 52]],
  [[233, 185, 140], [203, 152, 106], [148, 102, 66]],
  [[214, 163, 117], [183, 132, 88], [131, 88, 55]],
  [[196, 146, 102], [166, 118, 76], [117, 78, 48]],
  [[228, 178, 132], [197, 146, 99], [144, 97, 62]],
]
const SKIN_ORC: Rgb[][] = [
  [[124, 148, 76], [93, 117, 58], [62, 83, 40]],
  [[112, 138, 68], [82, 108, 52], [55, 74, 36]],
  [[134, 156, 84], [102, 126, 66], [69, 89, 46]],
  [[106, 132, 64], [77, 102, 49], [51, 70, 34]],
  [[120, 146, 74], [89, 114, 56], [59, 79, 39]],
  [[128, 152, 80], [97, 122, 62], [65, 86, 44]],
]
const SKIN_LIZARD: Rgb[][] = [
  [[136, 168, 108], [104, 136, 80], [70, 98, 54]],
  [[126, 158, 100], [96, 127, 74], [63, 91, 49]],
  [[146, 176, 116], [113, 145, 87], [77, 105, 58]],
  [[120, 152, 96], [90, 121, 70], [59, 87, 47]],
  [[132, 164, 106], [101, 133, 77], [67, 95, 52]],
  [[140, 172, 112], [108, 141, 84], [73, 102, 57]],
]
const SKIN_GOBLIN: Rgb[][] = [
  [[186, 202, 96], [152, 170, 66], [108, 124, 44]],
  [[176, 194, 88], [143, 161, 60], [100, 116, 40]],
  [[194, 209, 104], [159, 176, 72], [114, 130, 48]],
  [[170, 188, 84], [137, 155, 58], [95, 111, 38]],
  [[182, 199, 92], [148, 166, 63], [105, 121, 42]],
  [[190, 205, 100], [155, 172, 69], [111, 127, 46]],
]
const SKIN_ZOMBIE: Rgb[][] = [
  [[168, 180, 152], [136, 150, 118], [98, 112, 84]],
  [[158, 172, 144], [127, 142, 110], [90, 104, 78]],
  [[176, 187, 160], [144, 158, 126], [105, 119, 91]],
]
const SKIN_BONE: Rgb[][] = [
  [[235, 237, 233], [199, 207, 204], [129, 151, 150]],
]
const SKIN_WHITEWALKER: Rgb[][] = [
  [[205, 224, 230], [164, 190, 200], [114, 143, 156]],
  [[196, 217, 224], [152, 180, 192], [103, 133, 147]],
  [[212, 229, 234], [174, 198, 208], [122, 150, 163]],
]
const SKIN_VAMPIRE: Rgb[][] = [
  [[228, 220, 226], [196, 183, 194], [148, 134, 148]],
  [[220, 210, 218], [186, 172, 182], [138, 124, 138]],
  [[233, 226, 231], [203, 191, 200], [154, 140, 154]],
]

const HAIR_HUMAN: Rgb[][] = [
  [[122, 84, 56], [85, 58, 40]],
  [[85, 70, 61], [47, 38, 32]],
  [[192, 106, 62], [147, 74, 43]],
  [[168, 116, 68], [122, 82, 50]],
  [[75, 58, 48], [45, 35, 29]],
  [[226, 196, 124], [191, 155, 85]],
]
const HAIR_ELF: Rgb[][] = [
  [[240, 226, 178], [206, 186, 128]],
  [[226, 214, 240], [190, 176, 214]],
  [[233, 220, 190], [198, 182, 142]],
  [[244, 236, 214], [210, 198, 168]],
  [[230, 210, 160], [196, 172, 118]],
  [[238, 232, 220], [204, 194, 176]],
]
const HAIR_DWARF: Rgb[][] = [
  [[199, 92, 44], [156, 66, 30]],
  [[148, 100, 58], [108, 70, 38]],
  [[90, 62, 44], [58, 39, 27]],
  [[178, 120, 60], [134, 86, 40]],
  [[164, 84, 40], [122, 58, 26]],
  [[112, 78, 52], [76, 51, 32]],
]
const HAIR_ORC: Rgb[][] = [
  [[62, 54, 42], [38, 32, 24]],
  [[86, 72, 52], [56, 46, 32]],
  [[50, 44, 36], [30, 26, 20]],
  [[74, 64, 46], [48, 40, 28]],
  [[94, 78, 54], [62, 50, 34]],
  [[42, 38, 30], [26, 22, 18]],
]
const HAIR_LIZARD: Rgb[][] = [
  [[62, 92, 44], [42, 66, 30]],
  [[74, 104, 52], [50, 76, 36]],
  [[56, 84, 40], [38, 60, 28]],
]
const HAIR_GOBLIN: Rgb[][] = [
  [[70, 60, 40], [44, 37, 24]],
  [[96, 82, 50], [64, 53, 32]],
  [[58, 52, 38], [36, 31, 22]],
]
const HAIR_ZOMBIE: Rgb[][] = [
  [[92, 88, 74], [62, 59, 49]],
  [[74, 70, 62], [48, 45, 40]],
  [[100, 92, 76], [68, 62, 51]],
]
const HAIR_MAGE: Rgb[][] = [
  [[236, 232, 220], [206, 200, 186]],
  [[228, 225, 214], [196, 192, 178]],
  [[240, 238, 230], [212, 208, 196]],
]

const GREY_HAIR: Rgb[][] = [
  [[228, 225, 214], [181, 177, 165]],
  [[207, 201, 187], [156, 149, 139]],
]

function raceSkin(race: PersonRaceKey, app: number): Rgb[] {
  const t = (t: Rgb[][]) => t[app % t.length]
  switch (race) {
    case 'human': case 'bandit': return t(SKIN_HUMAN)
    case 'elf': return t(SKIN_ELF)
    case 'dwarf': return t(SKIN_DWARF)
    case 'orc': return t(SKIN_ORC)
    case 'lizard': return t(SKIN_LIZARD)
    case 'goblin': return t(SKIN_GOBLIN)
    case 'zombie': return t(SKIN_ZOMBIE)
    case 'mage': return t(SKIN_HUMAN)
    case 'skeleton': return t(SKIN_BONE)
    case 'whitewalker': return t(SKIN_WHITEWALKER)
    case 'vampire': return t(SKIN_VAMPIRE)
  }
}
function raceHair(race: PersonRaceKey, app: number, stage: AgeStage): Rgb[] {
  const t = (tb: Rgb[][]) => tb[app % tb.length]
  if (stage === 'elder') return GREY_HAIR[app % 2]
  switch (race) {
    case 'human': case 'bandit': return t(HAIR_HUMAN)
    case 'elf': return t(HAIR_ELF)
    case 'dwarf': return t(HAIR_DWARF)
    case 'orc': return t(HAIR_ORC)
    case 'lizard': return t(HAIR_LIZARD)
    case 'goblin': return t(HAIR_GOBLIN)
    case 'zombie': return t(HAIR_ZOMBIE)
    case 'mage': return t(HAIR_MAGE)
    case 'skeleton': return t(HAIR_HUMAN)
    case 'whitewalker': return t(HAIR_ZOMBIE)
    case 'vampire': return [[26, 22, 24], [16, 13, 14]]
  }
}

/** 哥布林专属矮栅格；其余按 THB 标准梯 */
function planOf(race: PersonRaceKey, stage: AgeStage) {
  if (race === 'goblin' && stage === 'adult') return PLAN.goblin
  if (race === 'dwarf' && stage === 'adult') return PLAN.teen // 矮人宽而不高
  if (race === 'skeleton' || race === 'zombie' || race === 'bandit' || race === 'mage') {
    if (stage === 'adult') return PLAN.adult
  }
  return PLAN[stage]
}
export function personHeightOf(race: PersonRaceKey, stage: AgeStage): number {
  if (race === 'goblin' && stage === 'adult') return 12
  if (race === 'dwarf' && stage === 'adult') return 14
  return PERSON_HEIGHT[stage]
}

/** 服装时代名 */
const ERA_NAMES = ['hide', 'robe', 'coat', 'uniform', 'spacesuit'] as const

// ---------------------------------------------------------------------------
// —— 服装（THB garment 移植；dye → 王国 ramp 替换） ——

interface Outfit {
  chest: (x: number, r: number, waist: boolean) => string
  arm: (side: number, r: number) => string
  hem: number
  skirt: (x: number, r: number) => string
  leg: (x: number, r: number, fromFoot: number) => string
  shoe: string
  cap?: [string, string] | null
}

const FUR = '#f1e7cf'
const SHOE = '#3b3630'
const SHIRT = '#eceee4'

/** 兽皮时代的皮草 ramp（外观驱动） */
const HIDES: Rgb[][] = [
  [[220, 214, 200], [181, 173, 157], [134, 126, 112]],
  [[239, 226, 196], [214, 195, 156], [168, 149, 111]],
  [[207, 128, 90], [171, 98, 63], [124, 71, 45]],
  [[188, 171, 144], [153, 138, 114], [112, 100, 82]],
  [[236, 232, 220], [198, 192, 177], [148, 141, 128]],
  [[168, 126, 90], [134, 99, 63], [95, 70, 45]],
]

function garment(spec: PersonSpec, skin: Rgb[]): Outfit {
  const { era, appearance, sex, stage } = spec
  const female = sex === 'female'
  const small = stage === 'child' || stage === 'infant'
  const gr = garmentRamp(spec.cloth ?? [138, 118, 92])
  const cloth = gr.cloth.map(css)
  const legsC = gr.legs.map(css)
  const accent = css(gr.accent)
  const kingdom = spec.cloth != null
  const dir = spec.facing ? -1 : 1
  const dress = female && !small && appearance % 2 === 0
  const sleeve = (side: number, r: number): string =>
    r === 0 ? (side < 0 ? cloth[0] : cloth[1]) : side < 0 ? cloth[2] : css(deepen(gr.cloth[2]))

  if (era === 0) {
    // 兽皮：皮草斜披 + 毛领 + 王国色串珠（王国身份在饰物上）
    const hide = HIDES[appearance % HIDES.length]
    const wrap = HIDES[(appearance + 3) % HIDES.length]
    const h = hide.map(css), w = wrap.map(css)
    const bead = kingdom ? accent : '#2f8079'
    return {
      chest: (x, r, waist) => {
        if (r === 0) return x < 0 ? FUR : x === 0 ? h[0] : h[1]
        if (waist) return (x + r) % 2 ? h[2] : h[1]
        if (r === 1 && x === 0 && !small) return bead
        return x < 0 ? h[0] : h[1]
      },
      arm: (side, r) => (r === 0 ? (side < 0 ? FUR : h[1]) : side < 0 ? css(skin[0]) : css(skin[1])),
      hem: female && !small ? 1 : 0,
      skirt: (x) => ((x & 1) === 0 ? h[2] : x < 0 ? h[0] : h[1]),
      leg: (x, _r, fromFoot) => (fromFoot === 1 ? w[2] : x < 0 ? w[0] : w[1]),
      shoe: w[2],
    }
  }
  if (era === 1) {
    // 袍服：王国染布束腰（王国身份全面接管衣色）
    const robe = (female || appearance % 3 === 1) && !small
    return {
      chest: (x, r, waist) => (waist ? accent : r === 0 && x === 0 ? cloth[2] : x < 0 ? cloth[0] : x > 0 ? cloth[2] : cloth[1]),
      arm: sleeve,
      hem: robe ? 3 : 0,
      skirt: (x, r) => (x < 0 ? cloth[0] : x > 0 ? cloth[2] : r > 0 ? cloth[2] : cloth[1]),
      leg: (x) => (x < 0 ? legsC[0] : legsC[1]),
      shoe: '#8a6f55',
    }
  }
  if (era === 2) {
    // 大衣：白衬衫 + 王国大衣 + 尾摆
    return {
      chest: (x, r, _w) => (x === 0 ? (r === 0 ? accent : SHIRT) : x < 0 ? cloth[0] : cloth[2]),
      arm: sleeve,
      hem: dress ? 3 : small ? 0 : 1,
      skirt: dress
        ? (x, r) => (x < 0 ? cloth[0] : x > 0 ? cloth[2] : r > 0 ? cloth[2] : cloth[1])
        : (x) => (x === 0 ? SHOE : x < 0 ? cloth[0] : cloth[2]),
      leg: (x) => (x < 0 ? legsC[0] : legsC[1]),
      shoe: SHOE,
      cap: !female && appearance % 3 === 0 ? ['#577277', '#394a50'] : null,
    }
  }
  if (era === 3) {
    // 制服：王国西服 + 领带
    const suit = appearance % 2 === 0
    return {
      chest: suit
        ? (x, r, waist) => (x === 0 ? (r === 0 ? SHIRT : waist ? cloth[2] : accent) : waist ? cloth[2] : x < 0 ? cloth[0] : cloth[1])
        : (x, r, waist) => (waist ? accent : r === 0 ? (x === 0 ? SHIRT : x < 0 ? cloth[0] : cloth[1]) : x < 0 ? cloth[0] : cloth[1]),
      arm: sleeve,
      hem: dress ? 2 : 0,
      skirt: (x, r) => (x < 0 ? cloth[0] : x > 0 ? cloth[2] : r > 0 ? cloth[2] : cloth[1]),
      leg: suit ? (x) => (x < 0 ? cloth[1] : cloth[2]) : (x) => (x < 0 ? legsC[0] : legsC[1]),
      shoe: SHOE,
    }
  }
  // 航天服：白胴 + 王国条纹 + 头盔护目
  const cream = ['#f4ecd6', '#ddd2b4', '#b5aa8c'].map((c) => `#${c}`)
  return {
    chest: (x, r, waist) => {
      if (r === 0) return x < 0 ? cream[0] : cream[1]
      if (waist) return x === 0 ? accent : cream[2]
      return x === 0 ? accent : x < 0 ? cream[0] : cream[1]
    },
    arm: (side, r) => (r === 1 ? accent : side < 0 ? cream[1] : cream[2]),
    hem: 0,
    skirt: (x, r) => (x < 0 ? cream[0] : x > 0 ? cream[2] : r > 0 ? cream[2] : cream[1]),
    leg: (x, _r, fromFoot) => (fromFoot === 1 ? accent : x < 0 ? cream[0] : cream[1]),
    shoe: '#577277',
  }
}

// ---------------------------------------------------------------------------
// —— 主画家 ——

/** 画一个 32×32 人形单元格（feet 落在 y0+25，中心 x0+16）。返回实际使用的颜色集（调试用）。 */
export function paintPerson(ctx: CanvasRenderingContext2D, x0: number, y0: number, spec: PersonSpec): void {
  const pixels = new Map<number, string>()
  const put = (x: number, y: number, color: string) => pixels.set(y * PERSON_CELL + x, color)

  const { race, sex, stage, appearance, facing, frame } = spec
  const height = personHeightOf(race, stage)
  const plan = planOf(race, stage)
  const top = FEET_ROW - height
  const dir = facing ? -1 : 1
  const female = sex === 'female'
  const skin = raceSkin(race, appearance)
  const hair = raceHair(race, appearance, stage)
  // 染疫绿偏：肤色调向病绿（发色不染 —— 疫病中种族仍可辨）
  const skinC = spec.infected && race !== 'skeleton'
    ? (['#9fb98a', '#7f9a6c', '#5c7350'] as string[])
    : skin.map(css)
  const hairC = hair.map(css)

  if (stage === 'infant') {
    paintInfant(put, top, frame, dir, skinC, hairC, spec)
  } else {
    const bob = frame === 2 ? 1 : 0
    const lean = stage === 'elder' || race === 'zombie' ? dir : 0
    const at = (x: number, r: number, color: string) => put(16 + x, top + r, color)
    const body = (x: number, r: number, color: string) => at(x, r + bob, color)
    const head = (x: number, r: number, color: string) => body(x + lean, r, color)
    const outfit = garment(spec, skin)

    // —— 头：5 宽圆脸，左受光；顶/颏行 3 宽 ——
    for (let r = 1; r <= plan.chin; r++) {
      const half = r === 1 || r === plan.chin ? 1 : 2
      for (let x = -half; x <= half; x++) head(x, r, x < 0 ? skinC[0] : x === 0 ? skinC[1] : skinC[2])
    }
    if (race === 'skeleton') {
      // 骷髅：墨色眼窝 2 宽 + 鼻点 + 颌线
      head(-1, plan.eye, INK_HEX); head(0, plan.eye, INK_HEX)
      head(1, plan.eye, INK_HEX); head(2, plan.eye, INK_HEX)
      head(0, plan.chin, INK_HEX)
      head(-1, plan.chin, skinC[1]); head(1, plan.chin, skinC[1])
      head(0, plan.face, INK_HEX)
    } else if (race === 'lizard') {
      // 蜥蜴人：金瞳 + 吻部前伸（带鼻孔）+ 锯齿头冠
      head(-1, plan.eye, '#e8c170'); head(1, plan.eye, '#e8c170')
      head(-1, plan.eye + 0, INK_HEX)
      head(dir * 3, plan.face, skinC[0])
      head(dir * 3, plan.face + 1, skinC[1])
      head(dir * 4, plan.face + 1, skinC[2])
      head(dir * 4, plan.face, INK_HEX) // 鼻孔
      head(0, 0, '#2c421e'); head(-1, 1, '#2c421e'); head(1, 1, '#385424')
      head(-2, 0, '#385424'); head(2, 0, '#385424')
    } else {
      head(-1, plan.eye, INK_HEX)
      head(1, plan.eye, INK_HEX)
    }

    // —— 种族特征件（先于发型/兜帽，可被覆盖） ——
    if (race === 'elf') {
      // 精灵尖耳：突出轮廓外的后掠尖耳（±4 列，自动描边包裹）
      head(-3, plan.face, skinC[0])
      head(-4, plan.face - 1, skinC[0])
      head(-4, plan.face, skinC[0])
      head(3, plan.face, skinC[2])
      head(4, plan.face - 1, skinC[2])
      head(4, plan.face, skinC[2])
    }
    if (race === 'goblin') {
      // 哥布林横向大耳
      head(-3, plan.face, skinC[0])
      head(-4, plan.face, skinC[0])
      head(3, plan.face, skinC[2])
      head(4, plan.face, skinC[2])
    }
    if (race === 'orc') {
      // 兽人獠牙：颏行两枚骨白
      head(-1, plan.chin, '#eceee4')
      head(1, plan.chin, '#eceee4')
      // 重眉：眼上一行墨影
      head(-1, plan.eye - 1, INK_HEX)
      head(1, plan.eye - 1, INK_HEX)
    }
    if (race === 'whitewalker') {
      // 白行者：冰蓝瞳 + 头顶冰晶棘
      head(-1, plan.eye, '#a4dddb')
      head(1, plan.eye, '#a4dddb')
      head(-1, 0, '#a4dddb')
      head(0, 0, '#ebede9')
      head(1, 0, '#a4dddb')
    }
    if (race === 'vampire') {
      // 吸血鬼：猩红细瞳 + 高领风衣领
      head(-1, plan.eye, '#a53030')
      head(1, plan.eye, '#a53030')
      body(-2, plan.shoulder, '#411d31')
      body(2, plan.shoulder, '#411d31')
      body(-2, plan.shoulder + 1, '#411d31')
      body(2, plan.shoulder + 1, '#411d31')
    }

    // —— 发型 / 兜帽 / 法师帽 / 头盔 ——
    if (race === 'bandit') {
      // 强盗兜帽：高拱顶 + 宽额沿 + 双侧垂颊 + 脑后披布（一眼认出的深色兜帽）
      const hood = ['#57493a', '#3d332a']
      head(0, 0, hood[0])
      for (const x of [-1, 0, 1]) head(x, 1, x < 0 ? hood[0] : hood[1])
      for (const x of [-2, -1, 0, 1, 2]) head(x, plan.face, x < 0 ? hood[0] : hood[1])
      head(dir * 3, plan.face, hood[1]) // 帽尖前垂
      for (let r = plan.face + 1; r <= plan.chin; r++) { head(-2, r, hood[0]); head(2, r, hood[1]) }
      head(-dir * 3, plan.chin, hood[1]) // 脑后披布
      head(-dir * 3, plan.chin + 1, hood[0])
    } else if (race === 'mage') {
      // 法师尖帽：宽檐 + 高锥顶（4 行）+ 星点
      const hat = ['#5d3f9e', '#46307a']
      for (const x of [-2, -1, 0, 1, 2]) head(x, plan.face, x < 0 ? hat[0] : hat[1])
      for (const x of [-1, 0, 1]) head(x, 1, x < 0 ? hat[0] : hat[1])
      head(0, 0, hat[1])
      head(dir, 0, hat[0])
      head(dir * 2, -1, hat[1])
      head(dir * 3, -2, hat[1])
    } else if (race === 'skeleton') {
      // 骷髅无发
    } else if (race === 'lizard') {
      // 蜥蜴无发（头冠已画）
    } else {
      paintHair(head, plan, hairC, sex, appearance, stage, dir, race)
    }
    if (outfit.cap && stage !== 'child' && race !== 'skeleton') {
      for (const x of [-1, 0, 1]) head(x, 1, x < 0 ? outfit.cap[0] : outfit.cap[1])
      for (const x of [-2, -1, 0, 1, 2]) head(x, plan.face, x < 0 ? outfit.cap[0] : outfit.cap[1])
      head(dir * 3, plan.face, outfit.cap[1])
    }

    // —— 躯干 + 手臂 ——
    const swing = (side: number) => (frame === 1 && side > 0) || (frame === 3 && side < 0)
    const lowest = plan.legs - 1
    for (let r = plan.shoulder; r <= lowest; r++) {
      for (const x of [-2, -1, 0, 1, 2]) body(x, r, outfit.chest(x, r - plan.shoulder, r === lowest))
      if (spec.riding) continue
      for (const side of [-1, 1]) {
        const hand = plan.hand - (swing(side) ? 1 : 0)
        if (r > hand || r === plan.shoulder) continue
        const x = side * 3
        if (r === hand) body(x, r, side < 0 ? skinC[0] : skinC[1])
        else body(x, r, outfit.arm(side, r - plan.shoulder))
      }
    }
    // 骷髅肋骨：躯干隔行阴影
    if (race === 'skeleton') {
      for (let r = plan.shoulder + 1; r <= lowest; r += 2) {
        for (const x of [-1, 0, 1]) body(x, r, skinC[2])
      }
    }
    // 僵尸前伸臂（双臂平举 —— 行尸招牌）
    if (race === 'zombie' && !spec.riding) {
      const ar = plan.shoulder + 1
      for (const side of [-1, 1]) {
        body(side * 3, ar, side < 0 ? skinC[0] : skinC[1])
        body(side * 4, ar, side < 0 ? skinC[0] : skinC[2])
      }
    }
    // 矮人须：颏行垂到肩下（盖躯干上两行，眼行不掩）
    if (race === 'dwarf' && stage !== 'child') {
      const bc = hairC
      for (let r = plan.chin; r <= plan.shoulder + 2; r++) {
        const half = r === plan.chin ? 1 : 2
        for (let x = -half; x <= half; x++) body(x, r, x < 0 ? bc[0] : bc[1])
      }
      body(0, plan.shoulder + 3, bc[1])
    }
    // 蜥蜴尾：臀后粗尾（2px 起 tapering 下摆）
    if (race === 'lizard' && !spec.riding) {
      const tr = plan.legs
      at(-dir * 3, tr, skinC[2])
      at(-dir * 3, tr + 1, skinC[2])
      at(-dir * 4, tr, skinC[1])
      at(-dir * 4, tr + 1, skinC[2])
      at(-dir * 5, tr + 1, skinC[2])
    }

    // —— 腿 ——
    if (!spec.riding) {
      const footRow = plan.foot
      const legTop = plan.legs + bob
      const hem = outfit.hem ? Math.min(outfit.hem, footRow - legTop - 1) : 0
      for (let r = legTop; r < legTop + hem; r++)
        for (let x = -2; x <= 2; x++) at(x, r, outfit.skirt(x, r - legTop))
      const legW = stage === 'child' || race === 'goblin' ? 1 : hem ? 1 : 2
      for (const side of [-1, 1]) {
        const lift = (frame === 1 && side < 0) || (frame === 3 && side > 0) ? 1 : 0
        const foot = footRow - lift
        for (let r = legTop + hem; r < foot; r++)
          for (let w = 0; w < legW; w++) {
            const x = side * (1 + w)
            at(x, r, outfit.leg(x, r - legTop, footRow - r))
          }
        for (let w = 0; w < legW; w++) at(side * (1 + w), foot, outfit.shoe)
        if (side === dir) at(side * (1 + legW), foot, outfit.shoe)
      }
      if (stage === 'elder' && spec.era !== 4 && race !== 'skeleton') {
        for (let r = plan.shoulder + 1; r <= footRow; r++) at(dir * 5, r, '#6e4c30')
      }
    }
  }

  // —— 僵尸破衣：确定性蚀洞（tatter 变体） ——
  if (race === 'zombie') {
    const tv = spec.tatter ?? 0
    const holes: [number, number][] = [
      [-2, 7], [1, 9], [2, 6],
      [-1, 8], [2, 10], [-2, 12],
      [0, 7], [-2, 10], [1, 12],
    ]
    for (let i = 0; i < 3; i++) {
      const [hx, hy] = holes[(tv * 3 + i) % holes.length]
      pixels.delete((FEET_ROW - height + hy) * PERSON_CELL + (16 + hx))
    }
  }

  // —— INK 描边：剪影外圈（脚底不封口；头顶发髻之上不封） ——
  const outline = new Map<number, string>()
  for (const key of pixels.keys()) {
    const x = key % PERSON_CELL
    const y = Math.floor(key / PERSON_CELL)
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const k = (y + dy) * PERSON_CELL + x + dx
      if (y + dy < FEET_ROW && y + dy >= top - 2 && !pixels.has(k)) outline.set(k, INK_HEX)
    }
  }

  // —— 受击红闪：全部颜色向红压 ——
  let red = false
  if (spec.hurt) { red = true }

  // —— 光栅化：游程合并 fillRect ——
  const colored = new Map([...outline, ...pixels])
  flushPixels(ctx, colored, x0, y0, red)
}

function flushPixels(ctx: CanvasRenderingContext2D, colored: Map<number, string>, x0: number, y0: number, red: boolean): void {
  for (let y = 0; y < PERSON_CELL; y++) {
    for (let x = 0; x < PERSON_CELL;) {
      const color = colored.get(y * PERSON_CELL + x)
      if (!color) { x++; continue }
      let w = 1
      while (x + w < PERSON_CELL && colored.get(y * PERSON_CELL + x + w) === color) w++
      ctx.fillStyle = red ? redOf(color) : color
      ctx.fillRect(x0 + x, y0 + y, w, 1)
      x += w
    }
  }
}

const _redCache = new Map<string, string>()
function redOf(color: string): string {
  let c = _redCache.get(color)
  if (!c) {
    const n = color.startsWith('#') ? hexToRgb(color) : parseRgb(color)
    c = `rgb(${Math.round(n[0] * 0.45 + 150)},${Math.round(n[1] * 0.35)},${Math.round(n[2] * 0.35)})`
    _redCache.set(color, c)
  }
  return c
}
function hexToRgb(h: string): Rgb {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}
function parseRgb(s: string): Rgb {
  const m = s.match(/(\d+)[, ]+(\d+)[, ]+(\d+)/)!
  return [+m[1], +m[2], +m[3]]
}

// ---------------------------------------------------------------------------
// —— 发型（THB drawHair 移植 + 种族取向） ——

type PutFn = (x: number, r: number, color: string) => void

function paintHair(head: PutFn, plan: { face: number; eye: number; chin: number }, hair: string[], sex: Sex, appearance: number, stage: AgeStage, dir: number, race: PersonRaceKey): void {
  const [lit, mid] = hair
  const back = -dir
  const crown = () => {
    for (const x of [-1, 0, 1]) head(x, 1, x < 0 ? lit : mid)
    for (const x of [-2, -1, 0, 1, 2]) head(x, plan.face, x < 0 ? lit : mid)
  }
  if (stage === 'elder' && appearance % 3 === 2) {
    head(-2, plan.face, lit); head(2, plan.face, mid)
    head(-2, plan.face + 1, lit); head(2, plan.face + 1, mid)
    return
  }
  crown()
  if (stage === 'child') {
    if (sex === 'female') head(back * 3, plan.face + 1, mid)
    return
  }
  const sides = (rows: number) => {
    for (let r = plan.face + 1; r < plan.face + 1 + rows; r++) {
      head(-2, r, lit)
      head(2, r, mid)
    }
  }
  if (race === 'elf') {
    // 精灵：长发垂背（外观 0）/ 高马尾（其余）
    if (appearance % 3 === 0) {
      sides(plan.chin - plan.face - 1)
      head(back * 3, plan.eye, mid)
      head(back * 3, plan.chin, mid)
      head(back * 3, plan.chin + 1, mid)
    } else {
      sides(1)
      head(back * 3, plan.face + 1, mid)
      head(back * 3, plan.face, mid)
    }
    return
  }
  if (race === 'orc') {
    // 兽人：莫西干冠（外观偶数）/ 寸头
    if (appearance % 2 === 0) {
      head(0, 0, mid)
      head(0, 1, lit)
    }
    return
  }
  if (race === 'goblin') {
    // 哥布林：尖顶鬓角
    sides(1)
    head(-3, plan.face, lit)
    head(3, plan.face, mid)
    return
  }
  if (sex === 'male') {
    switch (appearance % 6) {
      case 2: break // 寸头
      case 3:
        sides(1)
        head(back * 3, plan.face + 1, mid)
        break
      case 5:
        sides(1)
        head(-2, plan.eye, lit); head(2, plan.eye, mid)
        for (const x of [-1, 0, 1]) head(x, plan.chin, x < 0 ? lit : mid)
        break
      default:
        sides(1)
    }
    return
  }
  const down = plan.chin - plan.face - 1
  switch (appearance % 6) {
    case 0: sides(down); break // 齐耳短发
    case 1:
      sides(1)
      head(back * 3, plan.face + 1, mid)
      head(back * 3, plan.eye, mid)
      head(back * 3, plan.chin, mid)
      break
    case 2:
      sides(1)
      head(0, 0, mid); head(back, 0, mid)
      break
    case 4:
      sides(down)
      head(back * 3, plan.eye, mid)
      head(back * 3, plan.chin, mid)
      head(back * 3, plan.chin + 1, mid)
      break
    default:
      sides(1)
  }
}

// ---------------------------------------------------------------------------
// —— 婴儿（THB drawInfant 移植） ——

function paintInfant(put: (x: number, y: number, c: string) => void, top: number, frame: number, dir: number, skin: string[], hair: string[], spec: PersonSpec): void {
  const at = (x: number, r: number, c: string) => put(16 + x, top + r, c)
  const gr = garmentRamp(spec.cloth ?? [138, 118, 92])
  const wrap = spec.era === 0
    ? [FUR, '#998a72']
    : spec.era === 4
      ? ['#f4ecd6', css(gr.accent)]
      : [css(gr.cloth[0]), css(gr.cloth[1])]
  at(-1, 1, skin[0]); at(0, 1, hair[1]); at(1, 1, skin[2])
  if (spec.appearance % 2) at(-1, 1, hair[0])
  at(-1, 2, INK_HEX); at(0, 2, skin[1]); at(1, 2, INK_HEX)
  for (const x of [-1, 0, 1]) {
    at(x, 3, x < 0 ? wrap[0] : x > 0 ? wrap[1] : wrap[0])
    at(x, 4, x === 0 ? wrap[1] : x < 0 ? wrap[0] : wrap[1])
  }
  at(-2, frame === 1 || frame === 2 ? 2 : 3, skin[0])
  at(2, frame === 2 || frame === 3 ? 2 : 3, skin[1])
  at(-1, 5, frame === 1 ? wrap[0] : skin[0])
  at(1, 5, frame === 3 ? wrap[1] : skin[1])
  if (frame === 0) at(dir * 2, 5, skin[2])
}

// ---------------------------------------------------------------------------
// —— 工具：年龄阶段 / 伪性别 / 伪外观（pwb Unit → THB 视觉参数） ——

export function resolveAgeStage(age: number, maxAge: number): AgeStage {
  if (!Number.isFinite(age) || !Number.isFinite(maxAge) || maxAge <= 0) return 'adult'
  const f = Math.max(0, age) / maxAge
  if (f < 0.09) return 'infant'
  if (f < 0.22) return 'child'
  if (f < 0.34) return 'teen'
  if (f < 0.76) return 'adult'
  return 'elder'
}

export function pseudoSex(id: number): Sex {
  return ((id * 2654435761 >>> 0) & 1) === 0 ? 'male' : 'female'
}

export function pseudoAppearance(id: number): number {
  return (Math.imul(id ^ 0x9e3779b9, 2654435761) >>> 0) % 6
}
