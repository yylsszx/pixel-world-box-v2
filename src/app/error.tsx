'use client';

// ============ 路由级错误边界（app/error.tsx） ============
// 线上实测：平板弱网下 GameShell 大 chunk（约 2.7MB）加载失败或首次渲染抛错时，
// Next.js 默认只给一句英文 "Application error: a client-side exception has occurred"——
// 用户完全不知道该干什么。此页面给出：发生了什么 / 为什么 / 两个行动按钮（重试 / 回首页）。
// 注：静态导出（output:export）下 error.tsx 照常生效（客户端组件）。
import { useEffect } from 'react';

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[WB-PAGE-ERROR]', error);
  }, [error]);

  const isLoad = /fetch|import|load|network|chunk/i.test(error.message ?? '');
  return (
    <div className="flex h-dvh w-full flex-col items-center justify-center gap-4 bg-[#131009] px-6 text-center text-[#f1e8d6]">
      <div className="text-5xl" aria-hidden>
        🌍
      </div>
      <h1 className="text-xl font-black">世界暂时没能打开</h1>
      <p className="max-w-md text-sm leading-relaxed text-zinc-400">
        {isLoad
          ? '资源下载中断了（网络不稳定时会发生）。点击「再试一次」通常就能恢复——已下载的部分不会重复下载。'
          : '页面渲染时遇到了一个内部错误。点击「再试一次」重新载入；如果反复出现，请把下面的错误码截图反馈。'}
      </p>
      {error.digest && <p className="font-mono text-[11px] text-zinc-500">错误码：{error.digest}</p>}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className="h-11 rounded-none border-2 border-amber-300 bg-amber-400 px-6 text-sm font-black text-zinc-950 shadow-[4px_4px_0_rgba(0,0,0,0.55)] transition-transform hover:translate-x-[2px] hover:translate-y-[2px] active:translate-x-[4px] active:translate-y-[4px] active:shadow-none"
        >
          再试一次
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="h-11 rounded-none border-2 border-zinc-600 bg-zinc-900/80 px-6 text-sm font-bold text-zinc-200 shadow-[4px_4px_0_rgba(0,0,0,0.45)] transition-transform hover:translate-x-[2px] hover:translate-y-[2px] hover:border-amber-400/70 hover:text-amber-200 active:translate-x-[4px] active:translate-y-[4px] active:shadow-none"
        >
          刷新页面
        </button>
      </div>
    </div>
  );
}
