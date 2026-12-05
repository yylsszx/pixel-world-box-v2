'use client';

// ============ 运行时错误提示条（RuntimeFaults） ============
// 把未捕获的异常与未处理的 Promise 拒绝直接显示在页面上：
// 平板 / 手机没有开发者工具，出错时用户也能看到原因并截图反馈（而不是只剩黑屏）。
// 最多显示 3 条，可关闭；全部记录同时挂到 window.__wbFaults 供调试读取。
import { useEffect, useState } from 'react';

interface Fault {
  at: number;
  kind: 'error' | 'rejection';
  text: string;
}

const MAX_SHOW = 3;
const MAX_TEXT = 360;

function describe(kind: Fault['kind'], reason: unknown): string {
  const err = reason as { message?: unknown; stack?: unknown; filename?: unknown; lineno?: unknown } | null;
  const msg = typeof err?.message === 'string' ? err.message : String(reason ?? '');
  const where = typeof err?.filename === 'string' ? ` @${err.filename}:${String(err.lineno ?? '')}` : '';
  const stack = typeof err?.stack === 'string' ? `\n${err.stack.split('\n').slice(1, 4).join('\n')}` : '';
  return `${kind === 'rejection' ? '未处理的异步错误' : '脚本错误'}：${msg}${where}${stack}`.slice(0, MAX_TEXT);
}

export function RuntimeFaults() {
  const [faults, setFaults] = useState<Fault[]>([]);

  useEffect(() => {
    const record = (f: Fault) => {
      const w = window as unknown as { __wbFaults?: Fault[] };
      w.__wbFaults = [...(w.__wbFaults ?? []), f].slice(-20);
      setFaults((prev) => [...prev, f].slice(-MAX_SHOW));
    };
    const onerror = (e: ErrorEvent) => record({ at: Date.now(), kind: 'error', text: describe('error', e.error ?? e.message) });
    const onrejection = (e: PromiseRejectionEvent) => record({ at: Date.now(), kind: 'rejection', text: describe('rejection', e.reason) });
    window.addEventListener('error', onerror);
    window.addEventListener('unhandledrejection', onrejection);
    return () => {
      window.removeEventListener('error', onerror);
      window.removeEventListener('unhandledrejection', onrejection);
    };
  }, []);

  if (faults.length === 0) return null;
  return (
    <div
      role="alert"
      className="fixed left-2 right-2 top-2 z-[9999] max-h-[38vh] overflow-auto rounded-lg border border-red-500/60 bg-black/90 px-3 py-2 text-[12px] leading-relaxed text-red-200 shadow-lg"
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-bold text-red-300">游戏出错了（请截图反馈）</span>
        <button
          type="button"
          className="rounded border border-red-400/50 px-2 py-0.5 text-red-200 hover:bg-red-500/20"
          onClick={() => setFaults([])}
        >
          关闭
        </button>
      </div>
      {faults.map((f) => (
        <pre key={f.at} className="whitespace-pre-wrap break-all font-mono">
          {f.text}
        </pre>
      ))}
    </div>
  );
}
