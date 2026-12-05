'use client';

// ============ 运行时错误提示条（RuntimeFaults） ============
// 把未捕获的异常与未处理的 Promise 拒绝直接显示在页面上：
// 平板 / 手机没有开发者工具，出错时用户也能看到原因并截图反馈（而不是只剩黑屏）。
// 最多显示 3 条，可关闭；全部记录同时挂到 window.__wbFaults 供调试读取。
// 【v1.10.1 黑屏根治】新增 wb:fault 自定义事件通道 —— 主渲染循环 try/catch 吞掉的
// 每帧异常（此前只进 console，平板上永远不可见）也经此通道上屏；携带 fatal 标记的
// 故障（自愈失败 / 心跳停止）附「重载页面」按钮与一键复制诊断。
// 【v1.13.2 弹窗轰炸根治】同一错误的每帧重抛不再逐条刷屏：
//   ① 相同文本（前 120 字符）8 秒窗口内合并为一条并累加 ×N 计数；
//   ② UI 状态经 ref 镜像 + 400ms 节流刷出（60fps 事件源不再驱动每帧 React 重渲染）；
//   ③ 完整明细仍逐条进 window.__wbFaults（上限 50 条），取证面零损失。
import { useEffect, useRef, useState } from 'react';

interface Fault {
  at: number;
  kind: 'error' | 'rejection' | 'loop';
  text: string;
  fatal?: boolean;
  /** 合并计数（v1.13.2：同一文本 8s 窗口内重复出现的次数） */
  n?: number;
}

const MAX_SHOW = 3;
const MAX_TEXT = 480;
const MERGE_WINDOW_MS = 8000;
const FLUSH_MS = 400;

function describe(kind: Fault['kind'], reason: unknown): string {
  const err = reason as { message?: unknown; stack?: unknown; filename?: unknown; lineno?: unknown } | null;
  const msg = typeof err?.message === 'string' ? err.message : String(reason ?? '');
  const where = typeof err?.filename === 'string' ? ` @${err.filename}:${String(err.lineno ?? '')}` : '';
  const stack = typeof err?.stack === 'string' ? `\n${err.stack.split('\n').slice(1, 4).join('\n')}` : '';
  const tag = kind === 'rejection' ? '未处理的异步错误' : kind === 'loop' ? '渲染循环错误' : '脚本错误';
  return `${tag}：${msg}${where}${stack}`.slice(0, MAX_TEXT);
}

/** 一键复制诊断信息（用户粘贴回反馈即可定位；无开发者工具的设备唯一取证面） */
function copyDiagnostics(): void {
  const w = window as unknown as {
    __wbEngine?: { perf?: Record<string, number>; tickCount?: number; speed?: number; units?: unknown[]; seed?: number };
    __wbCortex?: { state?: unknown };
    __wbFaults?: Fault[];
  };
  const eng = w.__wbEngine;
  const lines = [
    `UA: ${navigator.userAgent}`,
    `viewport: ${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio}`,
    `seed: ${eng?.seed ?? 'n/a'} speed: ${eng?.speed ?? 'n/a'} tick: ${eng?.tickCount ?? 'n/a'} units: ${eng?.units?.length ?? 'n/a'}`,
    `perf: ${eng ? JSON.stringify(eng.perf) : 'n/a'}`,
    `cortex: ${w.__wbCortex?.state ? JSON.stringify(w.__wbCortex.state) : 'n/a'}`,
    `faults: ${JSON.stringify((w.__wbFaults ?? []).map((f) => f.text.slice(0, 160)))}`,
  ];
  const text = lines.join('\n');
  void navigator.clipboard?.writeText(text).then(
    () => alert('诊断信息已复制，请粘贴给开发者'),
    () => alert(text),
  );
}

export function RuntimeFaults() {
  const [faults, setFaults] = useState<Fault[]>([]);
  const uiRef = useRef<Fault[]>([]); // 展示镜像（record 直接改，节流刷入 state）
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const flush = () => {
      timerRef.current = null;
      setFaults(uiRef.current.map((f) => ({ ...f }))); // 浅拷贝断开引用，触发渲染
    };
    const scheduleFlush = () => {
      if (timerRef.current) return;
      timerRef.current = setTimeout(flush, FLUSH_MS);
    };
    const record = (f: Fault) => {
      const w = window as unknown as { __wbFaults?: Fault[] };
      // 完整明细日志（取证面，不合并；上限 50 条滚动）
      w.__wbFaults = [...(w.__wbFaults ?? []), f].slice(-50);
      // —— 展示面：同文本 8s 窗口合并 + ×N 计数 ——
      const list = uiRef.current;
      const last = list[list.length - 1];
      if (
        last &&
        last.text.slice(0, 120) === f.text.slice(0, 120) &&
        f.at - last.at < MERGE_WINDOW_MS
      ) {
        last.at = f.at;
        last.n = (last.n ?? 1) + 1;
        last.fatal = last.fatal || f.fatal === true;
      } else {
        list.push({ ...f, n: 1 });
        if (list.length > MAX_SHOW) list.splice(0, list.length - MAX_SHOW);
      }
      scheduleFlush();
    };
    const onerror = (e: ErrorEvent) => record({ at: Date.now(), kind: 'error', text: describe('error', e.error ?? e.message) });
    const onrejection = (e: PromiseRejectionEvent) => record({ at: Date.now(), kind: 'rejection', text: describe('rejection', e.reason) });
    // 【v1.10.1】主循环通道：detail = { text, fatal }（GameCanvas 每帧 try/catch 的错误不再静默）
    const onLoopFault = (e: Event) => {
      const d = (e as CustomEvent<{ text?: string; fatal?: boolean }>).detail ?? {};
      record({ at: Date.now(), kind: 'loop', text: describe('loop', d.text ?? '未知错误'), fatal: d.fatal === true });
    };
    window.addEventListener('error', onerror);
    window.addEventListener('unhandledrejection', onrejection);
    window.addEventListener('wb:fault', onLoopFault as EventListener);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      window.removeEventListener('error', onerror);
      window.removeEventListener('unhandledrejection', onrejection);
      window.removeEventListener('wb:fault', onLoopFault as EventListener);
    };
  }, []);

  if (faults.length === 0) return null;
  const fatal = faults.some((f) => f.fatal);
  return (
    <div
      role="alert"
      className="fixed left-2 right-2 top-2 z-[9999] max-h-[38vh] overflow-auto rounded-lg border border-red-500/60 bg-black/90 px-3 py-2 text-[12px] leading-relaxed text-red-200 shadow-lg"
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-bold text-red-300">游戏出错了（请截图反馈）</span>
        <span className="flex gap-1.5">
          <button
            type="button"
            className="rounded border border-red-400/40 px-1.5 py-0.5 text-[11px] text-red-200/90 hover:bg-red-500/20"
            onClick={copyDiagnostics}
          >
            复制诊断
          </button>
          {fatal && (
            <button
              type="button"
              className="rounded border border-amber-400/60 bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/40"
              onClick={() => window.location.reload()}
            >
              重载页面
            </button>
          )}
          <button
            type="button"
            className="rounded border border-red-400/50 px-1.5 py-0.5 text-[11px] text-red-200 hover:bg-red-500/20"
            onClick={() => {
              uiRef.current = [];
              setFaults([]);
            }}
          >
            关闭
          </button>
        </span>
      </div>
      {faults.map((f, i) => (
        <pre key={`${f.at}-${i}`} className="whitespace-pre-wrap break-all font-mono">
          {f.text}
          {(f.n ?? 1) > 1 ? `（该错误 8 秒内重复 ×${f.n} 次——已自动去重，详情见「复制诊断」）` : ''}
        </pre>
      ))}
    </div>
  );
}
