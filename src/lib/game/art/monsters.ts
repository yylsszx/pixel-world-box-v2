// ============ 怪物网格（pwb 神话巨兽 —— THB 规范新画） ============
// 填充网格 + 自动 INK 描边；右朝向；每种至少 2 帧（步态/漂浮/扑翼）。
// 字母：l/m/n=本体三阶 w=白 s=浅沙 d=深棕 y=金/骨 r=红 o=橙 g=绿 b=蓝灰
//       e=眼(墨) E=发光眼(青/紫) t=鬃/暗棕

import type { Grid, GridPalette } from './grid'
import { SHARED_PAL } from './fauna'

// —— 巨龙（Boss 级 22×17：展翼 + 长颈角首 + 蝎尾） ——
export const DRAGON_A: Grid = [
  '.....w..............yy...',
  '....ww......y.....yyy...',
  '....nww.....yy...yyll...',
  '....nnww....lllllyllll..',
  '.....nnww...llllelllmmm.',
  '.....nnnww..llllllmmmm..',
  '......nnww...llllmm.....',
  '......nnnww..llll.......',
  '.......nnwwnyllllll.....',
  '..y...nnnnwwllllllllll..',
  '..yy.nnnnwwwllllllllll..',
  '...yynnnnwwwlllllllll...',
  '....nnnnnwwwlllllllll...',
  '...w.nnnnnwwllllllll....',
  '...ww.nnnww..nnn..nnn...',
  '....wwnnnww..nnn..nnn...',
  '.....ywwy....yy....yy...',
]
export const DRAGON_B: Grid = [
  '.....w..............yy...',
  '....ww......y.....yyy...',
  '....nww.....yy...yyll...',
  '....nnww....lllllyllll..',
  '.....nnww...llllelllmmm.',
  '.....nnnww..llllllmmmm..',
  '......nnww...llllmm.....',
  '......nnnww..llll.......',
  '.......nnwwnyllllll.....',
  '..y...nnnnwwllllllllll..',
  '..yy.nnnnwwwllllllllll..',
  '...yynnnnwwwlllllllll...',
  '....nnnnnwwwlllllllll...',
  '...w.nnnnnwwllllllll....',
  '...ww.nnnww.nnn...nnn...',
  '....wwnnnww.nnn...nnn...',
  '.....ywwy...yy.....yy...',
]
export const DRAGON_PAL: GridPalette = { ...SHARED_PAL, l: '#cf573c', m: '#a53030', n: '#752438', w: '#d7b594', y: '#e8c170' }

// —— 恶魔（14×16：弯角 + 蝠翼 + 箭尾） ——
export const DEMON_A: Grid = [
  '..y..........y.',
  '..yy........yy.',
  '...yy......yy..',
  '....llllllll...',
  '...lllelllell..',
  '...llllllllll..',
  '....lllnnll....',
  'n....llllll....n',
  'nn..llllllll..nn',
  'nnn.llmmmmll.nnn',
  '.nnnllmmmmllnnn.',
  '..nnllllllllnn..',
  '...n.llllll.n...',
  '.....ll..ll.....',
  '.....ll..ll..y..',
  '.....nn..nn.yy..',
]
export const DEMON_B: Grid = [
  '..y..........y.',
  '..yy........yy.',
  '...yy......yy..',
  '....llllllll...',
  '...lllelllell..',
  '...llllllllll..',
  '....lllnnll....',
  'n....llllll....n',
  'nn..llllllll..nn',
  'nnn.llmmmmll.nnn',
  '.nnnllmmmmllnnn.',
  '..nnllllllllnn..',
  '...n.llllll.n...',
  '....ll...ll.....',
  '...ll.....ll.y..',
  '...nn.....nnyy..',
]
export const DEMON_PAL: GridPalette = { ...SHARED_PAL, l: '#a53030', m: '#752438', n: '#411d31', y: '#e8c170' }

// —— 天使（14×16：光环 + 白袍 + 白翼） ——
export const ANGEL_A: Grid = [
  '.....yyyy.....',
  '.....wwww.....',
  '....wwwwww....',
  '....wewwew....',
  '....wwwwww....',
  '.....wwww.....',
  'w....wwww....w',
  'ww..wwwwww..ww',
  'www.wwwwww.www',
  'wwwwwwwwwwwwww',
  '.wwwwmmmmwwww.',
  '..wwwmmmmwww..',
  '...wwwwwwww...',
  '....ww..ww....',
  '....ww..ww....',
  '....ss..ss....',
]
export const ANGEL_B: Grid = [
  '.....yyyy.....',
  '.....wwww.....',
  '....wwwwww....',
  '....wewwew....',
  '....wwwwww....',
  '.....wwww.....',
  'w....wwww....w',
  'ww..wwwwww..ww',
  'www.wwwwww.www',
  'wwwwwwwwwwwwww',
  '.wwwwmmmmwwww.',
  '..wwwmmmmwww..',
  '...wwwwwwww...',
  '...ww....ww...',
  '..ww......ww..',
  '..ss......ss..',
]
export const ANGEL_PAL: GridPalette = { ...SHARED_PAL, w: '#ebede9', m: '#c7cfcc', s: '#d0da91', y: '#e8c170' }

// —— 凤凰（17×12：火尾 + 展翼 + 燃冠） ——
export const PHOENIX_A: Grid = [
  '......y..y........',
  '.....yorroy.......',
  '....yoooooy..o.o..',
  '.....yoooooorro...',
  '..o...yooooyrrro..',
  '.oo..yyoooooyrr...',
  '.oooyo oooooorr...',
  '..oyooo oooorr....',
  '...oyooooooor.....',
  '....yyooooor......',
  '.....yyoor........',
  '......yr..........',
]
export const PHOENIX_B: Grid = [
  '......y..y........',
  '.....yorroy.......',
  '....yoooooy..o.o..',
  '.....yoooooorro...',
  '..o...yooooyrrro..',
  '.oo..yyoooooyrr...',
  '.o.oyo.oooooorr...',
  '...oyoo.oooorr....',
  '....oyooooooor....',
  '.....yyooooor.....',
  '......yyoor.......',
  '.......yr.........',
]
export const PHOENIX_PAL: GridPalette = { ...SHARED_PAL, y: '#e8c170', o: '#cf573c', r: '#a53030' }

// —— 树人（14×16：干腿 + 枝臂 + 叶冠） ——
export const ENT_A: Grid = [
  '....gggggg....',
  '..gggggggggg..',
  '.gggdggggdggg.',
  '.gggggggggggg.',
  '..gg.gggg.gg..',
  '....tttttt....',
  '....tttttt....',
  '.y..ttdtdt..y.',
  '.yy.ttdddd.yy.',
  '..yytdddddyy..',
  '...ttdddddtt..',
  '....tttttt....',
  '....tt..tt....',
  '....tt..tt....',
  '....tt..tt....',
  '....dd..dd....',
]
export const ENT_B: Grid = [
  '....gggggg....',
  '..gggggggggg..',
  '.gggdggggdggg.',
  '.gggggggggggg.',
  '..gg.gggg.gg..',
  '....tttttt....',
  '....tttttt....',
  '.y..ttdtdt..y.',
  '.yy.ttdddd.yy.',
  '..yytdddddyy..',
  '...ttdddddtt..',
  '....tttttt....',
  '...tt....tt...',
  '..tt......tt..',
  '..tt......tt..',
  '..dd......dd..',
]
export const ENT_PAL: GridPalette = { ...SHARED_PAL, g: '#468232', t: '#7a4841', d: '#4d2b32', y: '#75a743' }

// —— 巫妖（12×15：骷髅首 + 暗袍 + 幽光） ——
export const LICH_A: Grid = [
  '....wwww....',
  '...wwwwww...',
  '...wewwew...',
  '....wwww....',
  '....nnnn....',
  '...nnnnnn...',
  '..nnnnnnnn..',
  '.nnnnnnnnnn.',
  '.nnEEnnEEnn.',
  '.nnnnnnnnnn.',
  '..nnnnnnnn..',
  '..nnnnnnnn..',
  '..nnn..nnn..',
  '..nnn..nnn..',
  '..sss..sss..',
]
export const LICH_B: Grid = [
  '....wwww....',
  '...wwwwww...',
  '...wewwew...',
  '....wwww....',
  '....nnnn....',
  '...nnnnnn...',
  '..nnnnnnnn..',
  '.nnnnnnnnnn.',
  '.nnEEnnEEnn.',
  '.nnnnnnnnnn.',
  '..nnnnnnnn..',
  '..nnnnnnnn..',
  '...nnn.nnn..',
  '..nnn...nnn.',
  '..sss...sss.',
]
export const LICH_PAL: GridPalette = { ...SHARED_PAL, w: '#c7cfcc', n: '#402751', E: '#a4dddb', s: '#819796', e: '#10141f' }

// —— 巨魔（16×15：佝偻巨臂 + 苔绿） ——
export const TROLL_A: Grid = [
  '.....gggggg.....',
  '....gggggggg....',
  '....ggegggeg....',
  '....gggggggg....',
  '.....ggmmgg.....',
  '..g..gggggg..g..',
  '.gg.gggggggg.gg.',
  '.gggggmmmmggggg.',
  '..ggggmmmmgggg..',
  '..ggggggggggg...',
  '...gggggggggg...',
  '....gg....gg....',
  '....gg....gg....',
  '....gg....gg....',
  '....dd....dd....',
]
export const TROLL_B: Grid = [
  '.....gggggg.....',
  '....gggggggg....',
  '....ggegggeg....',
  '....gggggggg....',
  '.....ggmmgg.....',
  '..g..gggggg..g..',
  '.gg.gggggggg.gg.',
  '.gggggmmmmggggg.',
  '..ggggmmmmgggg..',
  '..ggggggggggg...',
  '...gggggggggg...',
  '...gg.....gg....',
  '..gg.......gg...',
  '..gg.......gg...',
  '..dd.......dd...',
]
export const TROLL_PAL: GridPalette = { ...SHARED_PAL, g: '#75a743', m: '#468232', d: '#4d2b32', e: '#e8c170' }

// —— 食人魔（15×13：憨胖 + 大棒） ——
export const OGRE_A: Grid = [
  '.....lllll.....',
  '....lllllll....',
  '....llelell....',
  '....lllllll....',
  '...lllllllll..y',
  '..lllllllllllyy',
  '.lllmmmmmlllly.',
  '.llmmmmmmmll.y.',
  '.llmmmmmmmll...',
  '..llllllllll...',
  '...lll..lll....',
  '...lll..lll....',
  '...ddd..ddd....',
]
export const OGRE_B: Grid = [
  '.....lllll.....',
  '....lllllll....',
  '....llelell....',
  '....lllllll....',
  '...lllllllll.y.',
  '..llllllllllyy.',
  '.lllmmmmmlllly.',
  '.llmmmmmmmll.y.',
  '.llmmmmmmmll...',
  '..llllllllll...',
  '....lll.lll....',
  '...lll...lll...',
  '...ddd...ddd...',
]
export const OGRE_PAL: GridPalette = { ...SHARED_PAL, l: '#c09473', m: '#ad7757', d: '#4d2b32', y: '#7a4841', e: '#10141f' }

// —— 克拉肯（17×13：圆穹首 + 触手环展） ——
export const KRAKEN_A: Grid = [
  '.....mmmmmmm.....',
  '...mmmmmmmmmmm...',
  '..mmmEmmmmmEmmm..',
  '..mmmmmmmmmmmmm..',
  '.mmmmmmmmmmmmmmm.',
  '.mmmmmmmmmmmmmmm.',
  '..mmmmmmmmmmmmm..',
  '...mmm.mmm.mmm...',
  '..mm....m....mm..',
  '.mm....mmm....mm.',
  '.m....mm.mm....m.',
  '......mm...mm....',
  '.....mm.....mm...',
]
export const KRAKEN_B: Grid = [
  '.....mmmmmmm.....',
  '...mmmmmmmmmmm...',
  '..mmmEmmmmmEmmm..',
  '..mmmmmmmmmmmmm..',
  '.mmmmmmmmmmmmmmm.',
  '.mmmmmmmmmmmmmmm.',
  '..mmmmmmmmmmmmm..',
  '..mmm..mmm..mmm..',
  '..mm.....m...mm..',
  '.mm....mmm....mm.',
  'mm....mm.mm....mm',
  '.....mm...mm.....',
  '....mm.....mm....',
]
export const KRAKEN_PAL: GridPalette = { ...SHARED_PAL, m: '#7a367b', E: '#df84a5' }

// —— 沙虫（19×10：环节巨躯 + 齿环口） ——
export const SANDWORM_A: Grid = [
  '......lllllll........',
  '....lllsssssllll.....',
  '...llsswywywysslll...',
  '..llswwyyyyyywwslll..',
  '.lllswwyyyyyywwsllll.',
  'llllsswwyyyywwsslllll',
  '.lllllssssssssllllll.',
  '..mmllllllllllmm.....',
  '..mm.llllllll.mm.....',
  '..mm..........mm.....',
]
export const SANDWORM_B: Grid = [
  '......lllllll........',
  '....lllsssssllll.....',
  '...llsswywywysslll...',
  '..llswwyyyyyywwslll..',
  '.lllswwyyyyyywwsllll.',
  'llllsswwyyyywwsslllll',
  '.lllllssssssssllllll.',
  '..mmllllllllllmm.....',
  '...mmllllllll.mm.....',
  '...mm........mm......',
]
export const SANDWORM_PAL: GridPalette = { ...SHARED_PAL, l: '#d9a03a', s: '#be772b', w: '#ebede9', y: '#c09473', m: '#884b2b' }

// —— 蛇怪（16×10：鸡冠 + 蛇躯 + 石化瞳） ——
export const BASILISK_A: Grid = [
  '.....rr..llll.....',
  '....rrr..lell.w...',
  '...rrr..lllllww...',
  '....lllllllllw....',
  '..w..llllllll.....',
  '.wwlllllllll......',
  '...wwllllll.......',
  '.....wwlll........',
  '.......ww.........',
  '..................',
]
export const BASILISK_B: Grid = [
  '.....rr..llll.....',
  '....rrr..lell.w...',
  '...rrr..lllllww...',
  '....lllllllllw....',
  '..w..llllllll.....',
  '.wwlllllllll......',
  '...wwllllll.......',
  '.....wwwll........',
  '.......ww.........',
  '..................',
]
export const BASILISK_PAL: GridPalette = { ...SHARED_PAL, l: '#468232', r: '#a53030', w: '#d0da91', e: '#e8c170' }

// —— 九头蛇（19×13：三颈三首 + 蛇躯） ——
export const HYDRA_A: Grid = [
  '...ll..ll...ll.......',
  '..lel..lel..lel......',
  '..lll..lll..lll......',
  '...ll..ll...ll.......',
  '...ll..ll...lll......',
  '....ll.ll..llll......',
  '....ll.ll.lll........',
  '.....llllllll........',
  '....llllllllll.......',
  '...llllllllllll......',
  '..llllllllllllll.....',
  '...lll..lll..lll.....',
  '...lll..lll..lll.....',
]
export const HYDRA_B: Grid = [
  '...ll..ll...ll.......',
  '..lel..lel..lel......',
  '..lll..lll..lll......',
  '...ll..ll...ll.......',
  '...ll..ll...lll......',
  '....ll.ll..llll......',
  '....ll.ll.lll........',
  '.....llllllll........',
  '....llllllllll.......',
  '...llllllllllll......',
  '..llllllllllllll.....',
  '....lll.lll..lll.....',
  '...lll...lll..lll....',
]
export const HYDRA_PAL: GridPalette = { ...SHARED_PAL, l: '#468232', e: '#e8c170' }
