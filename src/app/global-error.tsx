'use client';

// ============ 全局错误边界（app/global-error.tsx） ============
// 兜住 error.tsx 之上的所有未捕获异常（layout 级 / provider 级崩溃）。
// 线上实测的 "Application error: a client-side exception has occurred" 神秘英文页
// 就是这一层缺失时的 Next.js 默认表现。必须自渲染 <html><body>。
import { useEffect } from 'react';

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[WB-GLOBAL-ERROR]', error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, background: '#131009', color: '#f1e8d6', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, height: '100dvh', padding: 24, textAlign: 'center' }}>
          <div style={{ fontSize: 48 }} aria-hidden>
            ⏳
          </div>
          <h1 style={{ fontSize: 20, fontWeight: 900, margin: 0 }}>世界卡在了时间之外</h1>
          <p style={{ fontSize: 13, lineHeight: 1.8, color: '#a1a1aa', maxWidth: 420, margin: 0 }}>
            发生了未预料的内部错误。刷新页面即可回到世界——本地存档不会丢失。
            若反复出现，请截图下方错误信息反馈。
          </p>
          {error.digest && <p style={{ fontSize: 11, fontFamily: 'monospace', color: '#71717a', margin: 0 }}>错误码：{error.digest}</p>}
          <p style={{ fontSize: 11, fontFamily: 'monospace', color: '#71717a', maxWidth: 560, margin: 0, wordBreak: 'break-all' }}>
            {String(error.message ?? error).slice(0, 200)}
          </p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{ height: 44, padding: '0 24px', fontSize: 14, fontWeight: 900, background: '#fbbf24', color: '#18181b', border: '2px solid #fcd34d', boxShadow: '4px 4px 0 rgba(0,0,0,0.55)', cursor: 'pointer' }}
            >
              再试一次
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ height: 44, padding: '0 24px', fontSize: 14, fontWeight: 700, background: 'rgba(24,24,27,0.8)', color: '#e4e4e7', border: '2px solid #52525b', boxShadow: '4px 4px 0 rgba(0,0,0,0.45)', cursor: 'pointer' }}
            >
              刷新页面
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
