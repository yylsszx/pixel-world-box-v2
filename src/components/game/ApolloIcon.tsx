'use client';
// ============ Apollo 营造图标：真实建筑精灵缩略图 ============
// 工具栏按钮直接渲染 Apollo 烘焙精灵（contain 缩放、最近邻锐利）——
// 选中「宝塔」按钮看到的就是落地后的宝塔本体，零抽象图标翻译损耗。
import { useEffect, useRef } from 'react';
import { getBuildingSprite } from '@/lib/game/art/apollo/sprite';
import { APOLLO_BY_KIND } from '@/lib/game/art/apollo/registry';

interface Props {
  kind: string;
  size?: number;
  className?: string;
}

export function ApolloIcon({ kind, size = 26, className }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const info = APOLLO_BY_KIND[kind];
    if (!info) return;
    const sprite = getBuildingSprite(info.kind, info.fw, info.fh, 0, 0, 1, 4);
    if (!sprite) return;
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = false;
    const scale = Math.min((size * 0.86) / sprite.width, (size * 0.86) / sprite.height);
    const w = Math.max(1, Math.round(sprite.width * scale));
    const h = Math.max(1, Math.round(sprite.height * scale));
    ctx.drawImage(sprite, (size - w) >> 1, (size - h) >> 1, w, h);
  }, [kind, size]);

  return (
    <canvas
      ref={ref}
      className={className}
      style={{ width: size, height: size, imageRendering: 'pixelated' }}
      aria-hidden
    />
  );
}
