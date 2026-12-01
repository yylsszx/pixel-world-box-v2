// ============ Apollo 动物网格（The Human Box pixel-fauna 移植·17 种新元素） ============
// 全员 1:1 原生像素：INK 暖深描边、左上光源、每材质 2-3 大地色阶、朝右（flip 镜像）。
// 帧序 = 行走帧 +（ grazers ）静立帧。来源：thehumanbox (MIT) pixel-fauna.ts。

import type { Grid, GridPalette } from './grid'

/** 共享字母调色（THB PALETTE 内联展开） */
export const APOLLO_FAUNA_PAL: GridPalette = {
  1: '#b0a48b',
  2: '#5a5147',
  3: '#b88a36',
  4: '#8a6024',
  A: '#4f6838',
  B: '#8e6642',
  C: '#4f6838',
  D: '#4e3622',
  E: '#d6ae4e',
  F: '#a84a2c',
  G: '#4e3622',
  H: '#eceee4',
  I: '#2b2117',
  J: '#c7a468',
  K: '#6b7f3f',
  L: '#cdb588',
  M: '#8e6642',
  N: '#857b69',
  O: '#6e4d30',
  P: '#a99470',
  Q: '#c4683e',
  R: '#76301e',
  S: '#cdb588',
  T: '#cdb588',
  U: '#23505d',
  V: '#4f6838',
  W: '#b7c1c0',
  X: '#a8854e',
  Y: '#b88a36',
  Z: '#6e4d30',
  a: '#8f9c55',
  b: '#6e4d30',
  c: '#608d84',
  d: '#3d5230',
  e: '#cdb588',
  f: '#c4683e',
  g: '#5f6e48',
  h: '#8e6642',
  i: '#d6ae4e',
  j: '#b7c1c0',
  k: '#3c352e',
  l: '#d6ae4e',
  m: '#4e3622',
  n: '#b0a48b',
  o: '#2b2117',
  p: '#ce9488',
  q: '#b0a48b',
  r: '#b04234',
  s: '#a99470',
  t: '#346268',
  u: '#2e6569',
  v: '#8f9c55',
  w: '#eceee4',
  x: '#c7a468',
  y: '#d6ae4e',
  z: '#eceee4',
}

export const COW: Grid[] = [
  [
    '.........o.o..',
    '.oooooooookko.',
    'owwwkkwwwowkwo',
    'owwkkkwwwwowpo',
    'owwwkwwWWWoppo',
    'oWwwwwWWWWoooo',
    '.oWWWWWWWWo...',
    '.oko.oko.oko..',
    '.ooo.ooo.ooo..',
  ],
  [
    '.........o.o..',
    '.oooooooookko.',
    'owwwkkwwwowkwo',
    'owwkkkwwwwowpo',
    'owwwkwwWWWoppo',
    'oWwwwwWWWWoooo',
    '.oWWWWWWWWo...',
    '..oko.ookoo...',
    '..ooo..ooo....',
  ],
  [
    '..............',
    '.oooooooooo...',
    'owwwkkwwwwwo..',
    'owwkkkwwwWWoo.',
    'owwwkwwWWWokko',
    'oWwwwwWWWWowko',
    '.oWWWWWWWWoppo',
    '.oko.oko.oooo.',
    '.ooo.ooo......',
  ],
]

export const CAT: Grid[] = [
  [
    '.......o.o.',
    'oo....onono',
    'ono...onnno',
    '.ono.onono.',
    '.onnnnnNNo.',
    '.onNNN222o.',
    '.oNo.o2o2o.',
    '.ooo.ooooo.',
  ],
  [
    '.......o.o.',
    'oo....onono',
    'ono...onnno',
    '.ono.onono.',
    '.onnnnnNNo.',
    '.onNNN222o.',
    '..oNoo2o2o.',
    '..oooooooo.',
  ],
]

export const DUCK: Grid[] = [
  [
    '....oooo..',
    '...oyyyyo.',
    '..oyyyYYQo',
    '.oyyyYYYYo',
    'oyyYYYYYo.',
    '.oYYYYYo..',
    '..oQo.oQo.',
    '..ooo.ooo.',
  ],
  [
    '....oooo..',
    '...oyyyyo.',
    '..oyyyYYQo',
    '.oyyyYYYYo',
    'oyyYYYYYo.',
    '.oYYYYYo..',
    '.oQo...oQo',
    '.ooo...ooo',
  ],
]

export const CROCODILE: Grid[] = [
  [
    '..oooo..oooo..',
    '.oCCCCooCCCCo.',
    'oCCCCCCCddddddo',
    'oPPPPPPPPddddo',
    '.oCdo....oCdo.',
    '.oooo....oooo.',
  ],
  [
    '..oooo..oooo..',
    '.oCCCCooCCCCo.',
    'oCCCCCCCddddddo',
    'oPPPPPPPPddddo',
    '..oCdo..oCdo..',
    '..oooo..oooo..',
  ],
]

export const MONKEY: Grid[] = [
  [
    '.....oooo..',
    '....oMMMMo.',
    '...oMMMTTo.',
    '...oMMbbTo.',
    '.ooMMMbbbo.',
    'oMo.oMbbDo.',
    '.oo..oDo.oDo',
    '.....ooo.ooo',
  ],
  [
    '.....oooo..',
    '....oMMMMo.',
    '...oMMMTTo.',
    '...oMMbbTo.',
    '.ooMMMbbbo.',
    'oMo.oMbbDo.',
    '.oo.oDo..oDo',
    '....ooo..ooo',
  ],
]

export const GOAT: Grid[] = [
  [
    '.......oo..',
    '......oSSo.',
    '.ooooobbbbo',
    'oSbbbbbbDDo',
    'obbbbbDDDDo',
    '.obDo..obDo',
    '.oooo..oooo',
  ],
  [
    '.......oo..',
    '......oSSo.',
    '.ooooobbbbo',
    'oSbbbbbbDDo',
    'obbbbbDDDDo',
    '..obDo.obDo',
    '..oooo.oooo',
  ],
]

export const ELEPHANT: Grid[] = [
  [
    '..oooooooo..',
    '.o11111NNNo.',
    'o11111NNNNNo',
    'o111NNNN22so',
    'o11NNNN22o.o',
    '.oN2o..o2o..',
    '.oooo..ooo..',
  ],
  [
    '..oooooooo..',
    '.o11111NNNo.',
    'o11111NNNNNo',
    'o111NNNN22so',
    'o11NNNN22o.o',
    '..oN2o.o2o..',
    '..oooo.ooo..',
  ],
]

export const LION: Grid[] = [
  [
    '......oooo.',
    '.....o4444o',
    '.oooo44334o',
    'oyyy333444o',
    'oyy3333XXo.',
    '.o3Xo..oXo.',
    '.oooo..ooo.',
  ],
  [
    '......oooo.',
    '.....o4444o',
    '.oooo44334o',
    'oyyy333444o',
    'oyy3333XXo.',
    '..o3Xo.oXo.',
    '..oooo.ooo.',
  ],
]

export const ZEBRA: Grid[] = [
  [
    '.......ooo.',
    '......owkwo',
    '.ooooowkwko',
    'owkwkwkWWo.',
    'owkWkWkwWo.',
    '.okWo..okWo',
    '.oooo..oooo',
  ],
  [
    '.......ooo.',
    '......owkwo',
    '.ooooowkwko',
    'owkwkwkWWo.',
    'owkWkWkwWo.',
    '..okWo.okWo',
    '..oooo.oooo',
  ],
]

export const POLAR_BEAR: Grid[] = [
  [
    '..ooooooo...',
    '.owwwwwWwo..',
    'owwwwwwWWwo.',
    'owwwwwWWWWwo',
    'owwWWWWsssWo',
    '.oWWo..oWWo.',
    '.oooo..oooo.',
  ],
  [
    '..ooooooo...',
    '.owwwwwWwo..',
    'owwwwwwWWwo.',
    'owwwwwWWWWwo',
    'owwWWWWsssWo',
    '..oWWo.oWWo.',
    '..oooo.oooo.',
  ],
]

export const KANGAROO: Grid[] = [
  [
    '.....ooo...',
    '....ohhbo..',
    '...ohhhbo..',
    '..ohhhbbbo.',
    'ooohbbbbDo.',
    'ohbbbbDDDo.',
    '..oDDo.oDDo',
    '..oooo.oooo',
  ],
  [
    '.....ooo...',
    '....ohhbo..',
    '...ohhhbo..',
    '..ohhhbbbo.',
    'ooohbbbbDo.',
    'ohbbbbDDDo.',
    '.oDDo..oDDo',
    '.oooo..oooo',
  ],
]

export const OWL: Grid[] = [
  [
    '.oo.....oo.',
    'oOOoooooOOo',
    'oOLLLLLLLOo',
    'oOLEoLoELOo',
    'oOLLLyLLGOo',
    '.oOLLLGGGo.',
    '.oGGGGGGGo.',
    '..oyo.oyo..',
  ],
  [
    '.oo.....oo.',
    'oOOoooooOOo',
    'oOLLLLLLLOo',
    'oOLEoLoELOo',
    'oOLLLyLLGOo',
    'ooOLLLGGGoo',
    '.oGGGGGGGo.',
    '..oyo.oyo..',
  ],
]

export const BEE: Grid[] = [
  [
    '.oo...oo.',
    'ojjo.ojjo',
    'oiIiIiIio',
    '.oIiIiIo.',
    '..ooooo..',
  ],
  [
    '..oo.oo..',
    '.ojjjjjo.',
    'oiIiIiIio',
    '.oIiIiIo.',
    '..ooooo..',
  ],
]

export const FROG: Grid[] = [
  [
    '.ooo..ooo.',
    'ovwvoovwvo',
    'ovvvvvVVVo',
    'ovVVVVdddo',
    '.ovVVdddo.',
    '.oVo..oVo.',
  ],
  [
    '.ooo..ooo.',
    'ovwvoovwvo',
    'ovvvvvVVVo',
    'ovVVVVdddo',
    '.ovVVdddo.',
    'oVVo..oVVo',
  ],
]

export const WHALE: Grid[] = [
  [
    '.....oo........',
    '...ouuuoo......',
    '.ouuuuuuUUo.oo.',
    'ouuuuuUUUUUouUo',
    'ououuUUUUUUUUo.',
    '.ozzzzzzzzzUo..',
    '..oooooooooo...',
  ],
  [
    '.....oo........',
    '...ouuuoo......',
    '.ouuuuuuUUo.oo.',
    'ouuuuuUUUUUouUo',
    'ououuUUUUUUUUo.',
    '.ozzzzzzzzzUo..',
    '..oooooooooo...',
  ],
]

export const ALIEN: Grid[] = [
  [
    '..oooo..',
    '.ovvvvo.',
    'ovoaavao',
    'ovvaaavo',
    '.ovaavo.',
    '..ovvo..',
    '.oAAAAo.',
    'oAoAAoAo',
    '..oAoAo.',
    '..ooooo.',
  ],
  [
    '..oooo..',
    '.ovvvvo.',
    'ovoaavao',
    'ovvaaavo',
    '.ovaavo.',
    '..ovvo..',
    '.oAAAAo.',
    'oAoAAoAo',
    '..oAAo..',
    '..oooo..',
  ],
]

export const UFO: Grid[] = [
  [
    '...oooooo...',
    '..occcccco..',
    '.oqqqqqqNNo.',
    'oqlqqlqqlNNo',
    '.oNNNNNNNNo.',
    '..olo..olo..',
  ],
  [
    '...oooooo...',
    '..occcccco..',
    '.oqqqqqqNNo.',
    'oqlqqlqqlNNo',
    '.oNNNNNNNNo.',
    '...oloolo...',
  ],
]
