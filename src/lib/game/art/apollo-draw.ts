// ============ Apollo 营造装饰渲染（#96 营造神力） ============
// 坐标系与 art/structures.drawArtBuilding 完全一致：层 B 内 scale(0.25) 进
// 8px/格 art 空间，cx = x*8+4（格心）、base = y*8+8（地面线）；精灵水平居中、
// 底边压地面线（含 PAD_BOT 内衬）。落影已烘焙在精灵里（THB shadowRows）。
// 夜窗点亮：与 structures 同一 dayPhase 夜窗 → Look.night 0..3 分桶。

import type { DecorBuilding } from '../types'
import type { GameEngine } from '../engine'
import { getBuildingSprite } from './apollo/sprite'
import { APOLLO_BY_KIND } from './apollo/registry'

/** dayPhase → 夜桶（0 白昼 / 1 黄昏 / 2 深夜；与建筑归家灯火同窗口）。 */
function nightBucketOf(engine: GameEngine): number {
  const p = engine.dayPhase()
  if (p > 0.545 && p < 0.865) return p > 0.62 && p < 0.79 ? 2 : 1
  return 0
}

/** 绘制一件营造装饰（层 B 坐标：调用方已在 ×4 transform；内部自包 0.25）。 */
export function drawApolloDecor(wc: CanvasRenderingContext2D, engine: GameEngine, d: DecorBuilding): void {
  const info = APOLLO_BY_KIND[d.kind]
  if (!info) return // 未知 kind（跨版本存档）静默跳过
  const night = nightBucketOf(engine)
  const snow = engine.nature.season === 3 // 冬季雪顶（与文明建筑同待遇）
  const cv = getBuildingSprite(info.kind, info.fw, info.fh, d.variant & 7, night, 1, 4, '', snow)
  if (!cv) return
  wc.save()
  wc.scale(0.25, 0.25)
  try {
    const cx = d.x * 8 + 4
    const base = d.y * 8 + 8
    const dx = cx - (cv.width >> 1)
    const dy = base - cv.height + 4 // PAD_BOT：底边贴地面线
    wc.drawImage(cv, dx, dy)
  } finally {
    wc.restore()
  }
}
