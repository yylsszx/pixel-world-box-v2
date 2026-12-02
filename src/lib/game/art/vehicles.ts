// ============ 载具与物品（船/商队/巡逻机/地面物品） ============
// 填充网格 + 自动 INK 描边；右朝向；多帧。

import type { Grid, GridPalette } from './grid'
import { SHARED_PAL } from './fauna'

// —— 独木舟（tier 0：桨 + 乘员舱） ——
export const CANOE_A: Grid = [
  '......lll.......',
  '.....lllll..t...',
  '....lllllll.t...',
  '..tlllllllllt...',
  '...ttttttttt....',
]
export const CANOE_B: Grid = [
  '......lll.......',
  '.....lllll..t...',
  '....lllllll..t..',
  '..tlllllllll.t..',
  '...ttttttttt....',
]
export const CANOE_PAL: GridPalette = { ...SHARED_PAL, l: '#ad7757', t: '#7a4841' }

// —— 帆船（tier 1：船体 + 桅 + 帆 + 艏旗） ——
export const SAILBOAT_A: Grid = [
  '.......w........',
  '......www.......',
  '.....wwwww......',
  '.....wwwww......',
  '.....wwwww......',
  '.....wwwww...y..',
  '..llllwwwwwllll.',
  '.lllllllllllllll',
  '..tttttttttttt..',
]
export const SAILBOAT_B: Grid = [
  '........w.......',
  '.......www......',
  '......wwwww.....',
  '......wwwww.....',
  '......wwwww.....',
  '.....wwwww....y.',
  '..llllwwwwwllll.',
  '.lllllllllllllll',
  '..tttttttttttt..',
]
export const SAILBOAT_PAL: GridPalette = { ...SHARED_PAL, w: '#ebede9', l: '#ad7757', t: '#4d2b32', y: '#e8c170' }

// —— 轮船（tier 2：钢壳 + 烟囱 + 烟） ——
export const STEAMER_A: Grid = [
  '.......mm.......',
  '.......mm...w...',
  '.......mm..w....',
  '......mmmm......',
  '.w...mmmmmm...w.',
  'ww..mmmmmmmm..ww',
  '.bbbmmmmmmmmbbb.',
  '..bbbbbbbbbbbb..',
  '...tttttttttt...',
]
export const STEAMER_B: Grid = [
  '.......mm.......',
  '.......mm....w..',
  '.......mm.w.....',
  '......mmmm......',
  '.w...mmmmmm.w...',
  'ww..mmmmmmmm.ww.',
  '.bbbmmmmmmmmbbb.',
  '..bbbbbbbbbbbb..',
  '...tttttttttt...',
]
export const STEAMER_PAL: GridPalette = { ...SHARED_PAL, m: '#819796', b: '#577277', t: '#4d2b32', w: '#c7cfcc' }

// —— 商队马车（马 + 双轮货车 + 王国旗） ——
export const CARAVAN_A: Grid = [
  '...........y..y.',
  '...........llll.',
  '..........tlll..',
  '.y..........lll.',
  '.yy...ggggg.ll..',
  '.yygggggggggll..',
  '...gg.gg...gg...',
  '...gg.gg...gg...',
  '...hh.hh...hh...',
]
export const CARAVAN_B: Grid = [
  '...........y..y.',
  '...........llll.',
  '..........tlll..',
  '.y..........lll.',
  '.yy...ggggg.ll..',
  '.yygggggggggll..',
  '....gg..gg.gg...',
  '....gg..gg.gg...',
  '....hh..hh.hh...',
]
export const CARAVAN_PAL: GridPalette = { ...SHARED_PAL, l: '#ad7757', t: '#7a4841', g: '#c09473', y: '#e8c170', h: '#4d2b32' }

// —— 双翼巡逻机（螺旋桨 2 帧） ——
export const PLANE_A: Grid = [
  '..........w.....',
  '.....bbbbbbbbb..',
  '..y..bbbbbbbbb..',
  '..yy.bbbbbbbb...',
  '.....bbb.w.bb...',
  '......bbbbbb....',
  '.......bbbb.....',
  '........bb......',
]
export const PLANE_B: Grid = [
  '.w..............',
  '.....bbbbbbbbb..',
  '..y..bbbbbbbbb..',
  '..yy.bbbbbbbb...',
  '.....bbb.w.bb...',
  '......bbbbbb....',
  '.......bbbb.....',
  '........bb......',
]
export const PLANE_PAL: GridPalette = { ...SHARED_PAL, b: '#c09473', w: '#ebede9', y: '#e8c170' }

// —— 战舰（v1.3：钢灰舰体 + 前后双炮塔 + 桅杆雷达 + 舰艏旗；2 帧 = 炮口烟/浪涌） ——
export const WARSHIP_A: Grid = [
  '.........m............',
  '.........m............',
  '....k....mm....k......',
  '...kkk..mmmm..kkk.....',
  '.gggggggggggggggggggg.',
  'gggggggggggggggggggggg',
  '.bbbbbbbbbbbbbbbbbbbb.',
  '..tttttttttttttttttt..',
]
export const WARSHIP_B: Grid = [
  '......w..m............',
  '.........m............',
  '....k....mm....k......',
  '...kkk..mmmm..kkk.....',
  '.gggggggggggggggggggg.',
  'gggggggggggggggggggggg',
  '.bbbbbbbbbbbbbbbbbbbb.',
  '..tttttttttttttttttt..',
]
export const WARSHIP_PAL: GridPalette = { ...SHARED_PAL, m: '#9aa8b0', g: '#6e7f87', b: '#4a5a63', t: '#33404a', k: '#2f3a42', w: '#c7cfcc' }

// —— 航空母舰（v1.3：宽平甲板 + 舰岛 + 甲板中线；2 帧 = 甲板灯闪） ——
export const CARRIER_A: Grid = [
  '...................ii.',
  '...ssssssyyyysssssssi.',
  '.sssssssssssssssssssi.',
  'ggggggggggggggggggggg.',
  '.bbbbbbbbbbbbbbbbbbb..',
  '..ttttttttttttttttt...',
]
export const CARRIER_B: Grid = [
  '...................ii.',
  '...ssssssyyyysssssssi.',
  '.sssssssssssssssssssi.',
  'ggggggggggggggggggggg.',
  '.bbbbbbbbbbbbbbbbbbb..',
  '..ttttttttttttttttt...',
]
export const CARRIER_PAL: GridPalette = { ...SHARED_PAL, s: '#7c8a92', i: '#9aa8b0', g: '#5d6f78', b: '#46565f', t: '#313e47', y: '#e8c170' }

// —— 轰炸机（v1.3：双引擎重型机；比战斗机大一号；2 帧 = 螺旋桨位错） ——
export const BOMBER_A: Grid = [
  '.............ww.....',
  '......gggggggggggg..',
  '..y..gnggg.w.ggng...',
  '..yy.gnnggggggnng...',
  '......gggggggggg....',
  '.......ggggggg......',
  '........gggg........',
]
export const BOMBER_B: Grid = [
  '.ww..................',
  '......gggggggggggg..',
  '..y..gnggg.w.ggng...',
  '..yy.gnnggggggnng...',
  '......gggggggggg....',
  '.......ggggggg......',
  '........gggg........',
]
export const BOMBER_PAL: GridPalette = { ...SHARED_PAL, g: '#7d8a6e', n: '#5a6650', w: '#ebede9', y: '#e8c170' }
