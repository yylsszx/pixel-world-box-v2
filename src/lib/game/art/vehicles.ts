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
