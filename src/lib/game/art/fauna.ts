// ============ 动物网格（THB 8 种原版移植 + pwb 扩充新画） ============
// THB 移植（rabbit/deer/boar/bird/goldbird/wolf/dog/fish）：字节级保留原网格与手工 INK
//   描边（autoOutline=false 渲染）—— 这就是「从 thehumanbox 提取」的本体。
// 新画（sheep/bear/penguin/camel/scorpion/snake/horse/chicken/pig/fox/crab/turtle/shark/eagle）：
//   只画材质填充，INK 描边由 grid 引擎自动生成（与人形画家同规）。
// 字母约定（全局共享调色 + 每种动物自己的 l/m/n 三阶皮毛）：
//   l=受光 m=中调 n=阴影 w=白 s=浅沙 d=深棕 t=鬃/尾 e=眼 h=蹄 y=金 r=红橙 g=绿 b=蓝灰 p=粉

import type { Grid, GridPalette } from './grid'

// ---------------------------------------------------------------------------
// —— 全局共享字母色（新画精灵公共部分） ——
export const SHARED_PAL: GridPalette = {
  w: '#ebede9', s: '#d7b594', d: '#4d2b32', e: '#10141f', h: '#4d2b32',
  y: '#e8c170', r: '#cf573c', o: '#da863e', g: '#75a743', b: '#577277', p: '#df84a5',
}


// ---------------------------------------------------------------------------
// —— THB 原版（thehumanbox fauna-layout.ts，MIT；手工描边完整保留） ——

export const RABBIT: Grid[] = [
  [
    '..l.l...',
    '..l.l...',
    '..lll...',
    '..lle...',
    '.Sllll..',
    '.Slllll.',
    '.wSSSS..',
    '..SS.S..',
  ],
]
export const RABBIT_PAL: GridPalette = { ...SHARED_PAL, l: '#d7b594', S: '#c09473', w: '#ebede9', e: '#10141f' }

export const DEER: Grid[] = [
  [
    'kk..kk......',
    '.kkkk.......',
    '..kdk.......',
    '.kdddkk.....',
    'kkddddk.....',
    '..kddtkkkkk.',
    '..kddttttTk.',
    '...kttTTTTkw',
    '...kTTTTTbk.',
    '...kTk..kbk.',
    '...kTk..kbk.',
    '...kkk..kkk.',
  ],
]
export const DEER_PAL: GridPalette = { k: '#241527', d: '#ad7757', t: '#c09473', T: '#ad7757', b: '#7a4841', w: '#ebede9' }
export const DEER_FACES_RIGHT = false

export const BOAR: Grid[] = [
  [
    '..ddddddddd....',
    '.dlllllllll..w.',
    '.dlllllllllel..',
    '.dllllllllllnn.',
    '.mmlllllllmnnn.',
    '.mmmmmmmmmmm...',
    '..nnn...nnn....',
    '..nnn...nnn....',
    '..hhh...hhh....',
  ],
]
export const BOAR_PAL: GridPalette = { ...SHARED_PAL, l: '#ad7757', m: '#7a4841', n: '#4d2b32', d: '#4d2b32', w: '#ebede9', e: '#10141f' }

export const BIRD: Grid[] = [
  [
    '..ttt..',
    '.ttey..',
    '.wtttt.',
    '..tTt..',
    '..n.n..',
  ],
]
export const BIRD_PAL: GridPalette = { ...SHARED_PAL, t: '#ad7757', T: '#7a4841', w: '#c7cfcc', y: '#e8c170', e: '#10141f', n: '#7a4841' }

export const GOLDBIRD: Grid[] = [
  [
    '..yyy..',
    '.yyer..',
    '.wyyyy.',
    '..yYy..',
    '..n.n..',
  ],
]
export const GOLDBIRD_PAL: GridPalette = { ...SHARED_PAL, y: '#e8c170', Y: '#de9e41', w: '#c7cfcc', r: '#cf573c', e: '#10141f', n: '#7a4841' }

export const WOLF: Grid[] = [
  [
    '........k.k.',
    '.......klkkk',
    'k......klkmk',
    'lk.kkkkklllk',
    '.kllllllmmmk',
    '.kllmmmmmnnk',
    '..kmmnnnnnk.',
    '..knk...knk.',
    '..kkk...kkk.',
  ],
]
export const WOLF_PAL: GridPalette = { k: '#241527', l: '#a8b5b2', m: '#819796', n: '#577277' }
export const SNOWWOLF_PAL: GridPalette = { k: '#241527', l: '#ebede9', m: '#a8b5b2', n: '#577277' }

export const DOG: Grid[] = [
  [
    '......kkk.',
    'kk...kdddk',
    'kdk..kddkk',
    '.kdddkcck.',
    '.kddaaaaTk',
    '..kaTTTTk.',
    '..kak..kTk',
    '..kkk..kkk',
  ],
]
export const DOG_PAL: GridPalette = { k: '#241527', d: '#c09473', a: '#ad7757', T: '#7a4841', c: '#a53030' }

export const FISH: Grid[] = [
  [
    '....ll...',
    '.l...lll.',
    '.lllllll.',
    '.l..llle.',
    '....mm...',
  ],
]
export const FISH_PAL: GridPalette = { ...SHARED_PAL, l: '#73bed3', m: '#4f8fba' }

// ---------------------------------------------------------------------------
// —— pwb 新画（填充网格，自动 INK 描边；全部右朝向） ——

/** 绵羊：白云绒毛 + 深色脸（剪影铁律：白身子黑脸一眼可辨） */
export const SHEEP: Grid[] = [
  [
    '............fff.',
    '.........ffeff..',
    '.llllllll.ffff..',
    '.lllllllllffff..',
    '.llllllllllll...',
    '.llllllllllll...',
    '.llllllllllll...',
    '.mmmmmmmmmmmm...',
    '..nn.nn..nn.nn..',
    '..nn.nn..nn.nn..',
    '..hh.hh..hh.hh..',
  ],
]
export const SHEEP_PAL: GridPalette = { ...SHARED_PAL, l: '#ebede9', m: '#c7cfcc', n: '#4d2b32', f: '#4d2b32' }

/** 熊：宽厚身躯 + 双圆耳 + 浅吻深鼻 */
export const BEAR: Grid[] = [
  [
    '...ll......ll...',
    '..llllllllllll..',
    '..llelllllllll..',
    '..llllllllllss..',
    '.llllllllllssn..',
    '.lllllllllllll..',
    '.lllllllllllll..',
    '.mmmmmmmmmmmmm..',
    '..nnn....nnn....',
    '..nnn....nnn....',
    '..hhh....hhh....',
  ],
]
export const BEAR_PAL: GridPalette = { ...SHARED_PAL, l: '#ad7757', m: '#7a4841', n: '#4d2b32' }

/** 企鹅：正视图 —— 黑背白肚 + 橙喙橙脚 */
export const PENGUIN: Grid[] = [
  [
    '...nnnn...',
    '..nnnnnn..',
    '..nennne..',
    '..nnrrnn..',
    '..nnnnnn..',
    '.nnwwwwnn.',
    '.nnwwwwnn.',
    '.nnwwwwnn.',
    '..nnwwnn..',
    '...nnnn...',
    '...rr.rr..',
  ],
]
export const PENGUIN_PAL: GridPalette = { ...SHARED_PAL, n: '#202e37', w: '#ebede9', r: '#da863e' }

/** 骆驼：单峰 + 直立长颈 + 沙金皮 + 长腿 */
export const CAMEL: Grid[] = [
  [
    '..............ll.',
    '.............lll.',
    '.............lel.',
    '............llll.',
    '............tl...',
    '...........ll....',
    '..........ll.....',
    '......llllll.....',
    '...lllllllllll...',
    '..llllllllllll...',
    '..mmmmmmmmmmm....',
    '...nn.nn..nn.nn..',
    '...nn.nn..nn.nn..',
    '...hh.hh..hh.hh..',
  ],
]
export const CAMEL_PAL: GridPalette = { ...SHARED_PAL, l: '#d9a03a', m: '#be772b', n: '#884b2b', t: '#7a4841' }

/** 蝎子：低伏宽体 + 前螯 + 上翘毒尾 */
export const SCORPION: Grid[] = [
  [
    '.........yn..',
    '......nnn....',
    '....nnn......',
    '...nnnnnnnn..',
    '..nnnnnnnnen.',
    '..n.n.n...nn.',
    '..........nn.',
  ],
]
export const SCORPION_PAL: GridPalette = { ...SHARED_PAL, n: '#884b2b' }

/** 蛇：波纹蜿蜒 + 头部膨大 + 金瞳 */
export const SNAKE: Grid[] = [
  [
    '..........lll..',
    '..........lelr.',
    '.....llllllll..',
    '..lllllllll....',
    '.llllllll......',
    '....lll........',
  ],
]
export const SNAKE_PAL: GridPalette = { ...SHARED_PAL, l: '#75a743', e: '#e8c170' }

/** 马：昂首挺颈 + 鬃毛 + 四长蹄（chestnut 三阶 + 灰/黑/白变体） */
export const HORSE_STAND: Grid = [
  '.............ltl.',
  '............llll.',
  '............llel.',
  '...........lllmm.',
  '..........tlll...',
  '.........ttll....',
  '........ttll.....',
  '.tllllllttll.....',
  '.tllllllllll.....',
  '.tmmmmmmmmmm.....',
  '.tnnnnnnnnnn.....',
  '..nn.nn..nn.nn...',
  '..nn.nn..nn.nn...',
  '..hh.hh..hh.hh...',
]
export const HORSE_WALK_A: Grid = [
  '.............ltl.',
  '............llll.',
  '............llel.',
  '...........lllmm.',
  '..........tlll...',
  '.........ttll....',
  '........ttll.....',
  '.tllllllttll.....',
  '.tllllllllll.....',
  '.tmmmmmmmmmm.....',
  '.tnnnnnnnnnn.....',
  '.nn.nn....nn.nn..',
  '.nn.nn....nn.nn..',
  '.hh.hh....hh.hh..',
]
export const HORSE_WALK_B: Grid = [
  '.............ltl.',
  '............llll.',
  '............llel.',
  '...........lllmm.',
  '..........tlll...',
  '.........ttll....',
  '........ttll.....',
  '.tllllllttll.....',
  '.tllllllllll.....',
  '.tmmmmmmmmmm.....',
  '.tnnnnnnnnnn.....',
  '....nnn..nnn.....',
  '....nnn..nnn.....',
  '....hhh..hhh.....',
]
export const HORSE_PAL: GridPalette = { ...SHARED_PAL, l: '#ad7757', m: '#7a4841', n: '#4d2b32', t: '#4d2b32' }
export const HORSE_GREY: GridPalette = { ...SHARED_PAL, l: '#819796', m: '#577277', n: '#394a50', t: '#394a50' }
export const HORSE_BLACK: GridPalette = { ...SHARED_PAL, l: '#577277', m: '#394a50', n: '#202e37', t: '#202e37' }
export const HORSE_WHITE: GridPalette = { ...SHARED_PAL, l: '#ebede9', m: '#a8b5b2', n: '#819796', t: '#819796' }

/** 鸡：红冠白身黄喙 */
export const CHICKEN: Grid[] = [
  [
    '..rr.....',
    '.wwww....',
    '.ywewwy..',
    '.ywwwww..',
    '.ywwww...',
    '..mmm....',
    '..y.y....',
  ],
]
export const CHICKEN_PAL: GridPalette = { ...SHARED_PAL, w: '#f3e8cb', r: '#a53030', y: '#e8c170' }

/** 猪：浑圆粉身 + 圆盘鼻 + 小耳 */
export const PIG: Grid[] = [
  [
    '.....pp........',
    '...ppppppp.....',
    '..ppppppppppp..',
    '.ppppppppppmm..',
    '.ppppppppppmm..',
    '.pppppppppppp..',
    '..pppppppppp...',
    '..pp.pp..pp.pp.',
    '..mm.mm..mm.mm.',
    '..mm.mm..mm.mm.',
    '..hh.hh..hh.hh.',
  ],
]
export const PIG_PAL: GridPalette = { ...SHARED_PAL, p: '#df84a5', m: '#c65197' }

/** 狐：橙背白腹 + 蓬尾白尖 + 尖耳 */
export const FOX: Grid[] = [
  [
    '.........l...l.',
    '........llllll.',
    '........llllel.',
    '.........lllln.',
    '.w..llllllllll.',
    '.wwllllllllll..',
    '.wwwllwwwwwww..',
    '..ww.wwwwwww...',
    '..nn.nn..nn.nn.',
    '..nn.nn..nn.nn.',
    '..hh.hh..hh.hh.',
  ],
]
export const FOX_PAL: GridPalette = { ...SHARED_PAL, l: '#cf573c', n: '#4d2b32', w: '#ebede9' }

/** 蟹：俯视对称 —— 宽壳 + 双螯前伸 + 侧步足 */
export const CRAB: Grid[] = [
  [
    '.nn.........nn.',
    '..nn...ee..nn..',
    '...nnnnnnnnn...',
    '..nnnnnnnnnnn..',
    '...nnnnnnnnn...',
    '.n..n..n..n..n.',
    '.n..n..n..n..n.',
  ],
]
export const CRAB_PAL: GridPalette = { ...SHARED_PAL, n: '#a53030', e: '#10141f' }

/** 龟：穹甲纹路 + 探头 + 桨足 */
export const TURTLE: Grid[] = [
  [
    '....gggg.....',
    '..gggggggg...',
    '.ggdggdggdggg.',
    '.ggdggdggdgeg.',
    '.gggggggggg..',
    '..dd..dd..dd.',
    '..dd..dd..dd.',
  ],
]
export const TURTLE_PAL: GridPalette = { ...SHARED_PAL, g: '#468232', d: '#d0da91', e: '#10141f' }

/** 鲨鱼：背鳍 + 白肚 + 前突吻 */
export const SHARK: Grid[] = [
  [
    '.......nn.......',
    '......lnn.......',
    '.n.....nnnn.....',
    '..n..nnnnnnnnnn.',
    '.nnnnnnnnnnnne..',
    '.n.wwwwwwwwww...',
    '..n.......ww....',
  ],
]
export const SHARK_PAL: GridPalette = { ...SHARED_PAL, n: '#577277', w: '#c7cfcc', e: '#10141f' }

/** 鹰：V 字展翅 + 白头黄喙（两帧扑翼） */
export const EAGLE_A: Grid = [
  '.nn.........nn.',
  '..nn.......nn..',
  '..nnn.....nnn..',
  '...nnn...nnn...',
  '...nnnn.nnnn...',
  '....nnnnnnnn...',
  '.....nnnnwwwr..',
  '......nnnnww...',
  '.......nnn.....',
  '.......www.....',
]
export const EAGLE_B: Grid = [
  '...............',
  '...............',
  '...............',
  '...............',
  '....nnnnnnnn...',
  '...nnnnnnnnn...',
  '..nnnnnnnnwwr..',
  '.nnn..nnn.www..',
  'nnn....nnn.....',
  'nn......nn.....',
]
export const EAGLE_PAL: GridPalette = { ...SHARED_PAL, n: '#7a4841', w: '#ebede9', r: '#e8c170', e: '#10141f' }
