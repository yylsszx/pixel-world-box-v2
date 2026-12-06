'use client';
// ============ CortexPanel：文明皮层（桌面左侧栏 + 移动端底部抽屉） ============
// 每文明微型神经网络的自演化仪表：
//   · 全局区：学习总开关 / 变异强度倍率 / 文明交流 / 重置；大脑数·世代总和·推理 µs·持久化徽章
//   · 文明行（按适应度排序）：色点 · 国名 · 世代 G · σ · 适应度条 · 状态（学习中/休眠）
//     · 人格六维微型条形图（好战/筑城/重农/通商/向海/虔信——皮层当前执政人格）
//     · 谕令章（格物/生聚/偃武/备战/航向 + 置信度）
//     · 展开行：适应度历史 sparkline + 自评 value + 收编/交流/革新计数
// 数据：cortexClient 订阅（Worker 每 5 心跳回推快照；引擎侧取国名/配色）。
import { useEffect, useMemo, useState } from 'react';
import { useGameStore, getEngine } from '@/store/gameStore';
import { cortexClient } from '@/lib/game/cortex/cortex-client';
import type { CxCivSnap, CxSnapshot } from '@/lib/game/cortex/cortex-core';
import { CX_DIRECTIVES, CX_DIRECTIVE_LABEL, CX_PARAMS } from '@/lib/game/cortex/nn';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dna, X, Zap, TrendingUp, Moon, Sparkles, RotateCcw, Users, Trophy } from 'lucide-react';

/** 人格六维元数据（色 + 名） */
const DIMS: { key: 'war' | 'build' | 'farm' | 'trade' | 'sea' | 'faith'; label: string; color: string }[] = [
  { key: 'war', label: '好战', color: '#f87171' },
  { key: 'build', label: '筑城', color: '#fbbf24' },
  { key: 'farm', label: '重农', color: '#4ade80' },
  { key: 'trade', label: '通商', color: '#facc15' },
  { key: 'sea', label: '向海', color: '#38bdf8' },
  { key: 'faith', label: '虔信', color: '#c084fc' },
];

/** 适应度历史 sparkline（正绿负红，零轴虚线） */
function FitSpark({ hist }: { hist: number[] }) {
  if (hist.length < 2) return <div className="h-6" aria-label="尚无历史" />;
  const W = 252;
  const H = 26;
  const lo = Math.min(-0.05, ...hist);
  const hi = Math.max(0.05, ...hist);
  const px = (i: number) => (i / (hist.length - 1)) * (W - 4) + 2;
  const py = (v: number) => H - 3 - ((v - lo) / (hi - lo)) * (H - 6);
  const zeroY = py(0);
  const pts = hist.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-6 w-full" role="img" aria-label={`最近 ${hist.length} 代适应度曲线`}>
      <line x1={0} y1={zeroY} x2={W} y2={zeroY} stroke="#52525b" strokeWidth={0.6} strokeDasharray="2 2" />
      <polyline points={pts} fill="none" stroke="#34d399" strokeWidth={1.2} strokeLinejoin="round" />
      {hist.map((v, i) => (v >= 0 ? null : <circle key={i} cx={px(i)} cy={py(v)} r={1} fill="#fb7185" />))}
    </svg>
  );
}

/** 人格六维微型条形图（0.05..0.95 → 条高） */
function PersonaBars({ p }: { p: CxCivSnap['persona'] }) {
  return (
    <div className="flex h-8 items-end gap-[3px]" role="img" aria-label={`人格六维：好战${p.war.toFixed(2)} 筑城${p.build.toFixed(2)} 重农${p.farm.toFixed(2)} 通商${p.trade.toFixed(2)} 向海${p.sea.toFixed(2)} 虔信${p.faith.toFixed(2)}`}>
      {DIMS.map((d) => (
        <div key={d.key} className="flex w-full flex-col items-center gap-[1px]">
          <div className="flex h-6 w-full items-end rounded-sm bg-zinc-800/80">
            <div className="w-full rounded-sm" style={{ height: `${Math.max(6, ((p[d.key] - 0.05) / 0.9) * 100)}%`, background: d.color, opacity: 0.85 }} />
          </div>
          <span className="text-[6.5px] leading-none text-zinc-500">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

/** 文明行 */
function CivRow({ c, maxAbsFit }: { c: CxCivSnap; maxAbsFit: number }) {
  const eng = getEngine();
  const civ = eng?.civs[c.id];
  const [open, setOpen] = useState(false);
  const dead = !civ?.alive;
  const name = civ?.name ?? `文明 ${c.id}`;
  const fitPct = Math.min(100, (Math.abs(c.fit) / Math.max(0.05, maxAbsFit)) * 50);
  const directiveLabel = CX_DIRECTIVE_LABEL[CX_DIRECTIVES[c.directive] ?? 'none'];
  return (
    <div className={`border-b border-zinc-800/70 px-2 py-1.5 ${dead ? 'opacity-40' : ''}`}>
      <button type="button" onClick={() => setOpen(!open)} className="w-full text-left" aria-expanded={open} aria-label={`${name} 皮层详情`}>
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 shrink-0 rounded-sm border border-black/50" style={{ background: civ?.colorHex ?? '#71717a' }} aria-hidden />
          <span className="max-w-[92px] truncate text-[10.5px] font-semibold text-zinc-200">{name}</span>
          <span className="font-mono text-[8.5px] text-zinc-500">G{c.gen}</span>
          {c.dormant && !dead ? <Moon className="h-2.5 w-2.5 text-zinc-600" aria-label="休眠" /> : c.learning ? <Zap className="h-2.5 w-2.5 text-amber-400/80" aria-label="学习中" /> : null}
          <span className="ml-auto flex items-center gap-1">
            {c.adopted > 0 && <span className="font-mono text-[8px] text-emerald-500/90" title="收编代数">▲{c.adopted}</span>}
            <span className={`font-mono text-[9.5px] font-bold ${c.fit >= 0 ? 'text-emerald-300' : 'text-rose-400'}`}>
              {c.fit >= 0 ? '+' : ''}{c.fit.toFixed(2)}
            </span>
          </span>
        </div>
        {/* 适应度条 */}
        <div className="relative mt-1 h-[5px] rounded-sm bg-zinc-800/80">
          <div className="absolute left-1/2 top-0 h-full w-px bg-zinc-600" aria-hidden />
          <div
            className={`absolute top-0 h-full rounded-sm ${c.fit >= 0 ? 'bg-emerald-500/80' : 'bg-rose-500/80'}`}
            style={c.fit >= 0 ? { left: '50%', width: `${fitPct}%` } : { right: '50%', width: `${fitPct}%` }}
          />
        </div>
        <div className="mt-1 flex items-center justify-between gap-1">
          <span className="font-mono text-[7.5px] text-zinc-600">σ{c.sigma.toFixed(3)}</span>
          {c.directive > 0 ? (
            <span className="rounded-sm border border-amber-500/40 bg-amber-500/10 px-1 py-px font-mono text-[7.5px] text-amber-300">
              {directiveLabel} {(c.directiveP * 100).toFixed(0)}%
            </span>
          ) : (
            <span className="font-mono text-[7.5px] text-zinc-600">无为</span>
          )}
          {c.diffusions > 0 && <span className="font-mono text-[7.5px] text-sky-400/80" title="文明交流借鉴次数">⇄{c.diffusions}</span>}
          {c.revolutions > 0 && <span className="font-mono text-[7.5px] text-fuchsia-400/90" title="皮层革新次数">✦{c.revolutions}</span>}
        </div>
      </button>
      {open && (
        <div className="mt-1.5 space-y-1 rounded-sm border border-zinc-800 bg-zinc-950/60 p-1.5">
          <PersonaBars p={c.persona} />
          <div className="flex items-center justify-between font-mono text-[8px] text-zinc-500">
            <span>自评 value {c.value >= 0 ? '+' : ''}{c.value.toFixed(2)}</span>
            <span>{dead ? '已灭亡' : c.dormant ? '休眠（沿用上次人格）' : '活跃'}</span>
          </div>
          {/* v4.1 在线 AC + 经验回放实绩账（真·强化学习的样本效率读数） */}
          <div className="flex items-center justify-between font-mono text-[8px] text-zinc-600" title="在线步 = 每心跳完成一次转移的 actor-critic 更新；回放步 = 从环形账本抽样的离线重学（v' 以现权重重估 + off-policy 比率校正）">
            <span>AC 在线 {c.acN} 步 · 回放 {c.acR} 步</span>
            <span>|δ| {c.acDelta.toFixed(3)} · 缓冲 {c.replayFill}/48</span>
            <span>
              RSI 好奇 {c.curiSum >= 0 ? '+' : ''}{c.curiSum.toFixed(3)} × {c.curiN} · 洞察 {c.insightStrength.toFixed(2)}
              {typeof c.meta === 'object' && c.meta.length === 5 ? ` · 元参[${c.meta.map((v) => v.toFixed(3)).join(' ')}]` : ''}
            </span>
          </div>
          <FitSpark hist={c.hist} />
        </div>
      )}
    </div>
  );
}

function CortexBody() {
  const { cortexOn, setCortexOn, cortexSigma, setCortexSigma, cortexDiffusion, setCortexDiffusion, cortexReset } = useGameStore();
  const [snap, setSnap] = useState<CxSnapshot | null>(cortexClient.getSnapshot());
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => cortexClient.subscribe(() => setSnap(cortexClient.getSnapshot())), []);
  useEffect(() => {
    if (!confirmReset) return;
    const t = window.setTimeout(() => setConfirmReset(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmReset]);

  const civs = snap?.civs ?? [];
  const maxAbsFit = useMemo(() => Math.max(0.05, ...civs.map((c) => Math.abs(c.fit))), [civs]);
  const totalAdopted = useMemo(() => civs.reduce((a, c) => a + c.adopted, 0), [civs]);
  const avgFit = civs.length > 0 ? civs.reduce((a, c) => a + c.fit, 0) / civs.length : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* —— 控制区 —— */}
      <div className="space-y-1.5 border-b border-zinc-800 px-2 py-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[10px] font-bold text-zinc-200">
            <Dna className="h-3 w-3 text-lilac" style={{ color: '#c4b5fd' }} aria-hidden />
            神经演化
            <span className={`rounded-sm px-1 py-px font-mono text-[7.5px] ${cortexOn ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-700/60 text-zinc-400'}`}>
              {cortexOn ? '学习中' : '已暂停'}
            </span>
          </span>
          <Switch checked={cortexOn} onCheckedChange={setCortexOn} aria-label="皮层学习总开关" />
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-12 shrink-0 text-[8.5px] text-zinc-500">变异强度</span>
          <Slider
            value={[cortexSigma]}
            min={0.5}
            max={2}
            step={0.25}
            onValueChange={(v) => setCortexSigma(v[0] ?? 1)}
            className="flex-1"
            aria-label="变异强度倍率"
          />
          <span className="w-8 shrink-0 text-right font-mono text-[8.5px] text-zinc-400">{cortexSigma.toFixed(2)}×</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[8.5px] text-zinc-500">
            <Users className="h-2.5 w-2.5" aria-hidden />
            文明交流（弱者借鉴强者权重）
          </span>
          <Switch checked={cortexDiffusion} onCheckedChange={setCortexDiffusion} aria-label="文明交流开关" />
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (confirmReset) {
              cortexReset();
              setConfirmReset(false);
            } else setConfirmReset(true);
          }}
          className={`h-6 w-full gap-1 border-2 text-[9px] font-bold ${confirmReset ? 'border-rose-500/70 bg-rose-500/10 text-rose-300' : 'border-zinc-700 text-zinc-400 hover:text-zinc-200'}`}
          aria-label="重置全部皮层演化"
        >
          <RotateCcw className="h-3 w-3" aria-hidden />
          {confirmReset ? '确认重置？（权重回种族本能）' : '重置本世界演化'}
        </Button>
      </div>

      {/* —— 全局统计 —— */}
      <div className="grid grid-cols-4 gap-1 border-b border-zinc-800 px-2 py-1.5 font-mono text-[8px] text-zinc-500">
        <div>
          <div className="text-[13px] font-bold leading-none text-zinc-200">{civs.length}</div>
          <div>大脑</div>
        </div>
        <div>
          <div className="text-[13px] font-bold leading-none text-zinc-200">{snap?.totalGens ?? 0}</div>
          <div>世代总和</div>
        </div>
        <div>
          <div className="text-[13px] font-bold leading-none text-emerald-300">{totalAdopted}</div>
          <div>收编代数</div>
        </div>
        <div>
          <div className={`text-[13px] font-bold leading-none ${avgFit >= 0 ? 'text-emerald-300' : 'text-rose-400'}`}>{avgFit >= 0 ? '+' : ''}{avgFit.toFixed(2)}</div>
          <div>平均适应度</div>
        </div>
      </div>
      <div className="flex items-center gap-1 border-b border-zinc-800 px-2 py-1 text-[7.5px] text-zinc-600">
        <span className="font-mono">{(snap?.inferUs ?? 0) > 0 ? `${snap!.inferUs.toFixed(1)} µs/决策` : 'µs/决策 —'}</span>
        <span aria-hidden>·</span>
        <span className="font-mono">{CX_PARAMS} 参数 × {civs.length} 文明</span>
        <span aria-hidden>·</span>
        <span className={snap?.degraded ? 'text-rose-400' : 'text-zinc-500'}>
          {snap == null ? '启动中' : snap.degraded ? '未持久化（内存演化）' : 'IndexedDB 已持久化'}
        </span>
        <span aria-hidden>·</span>
        <span className="font-mono">{snap ? (cortexClient.mode === 'worker' ? 'Worker' : cortexClient.mode === 'inline' ? '内联' : '待机') : ''}</span>
      </div>

      {/* —— 文明列表 —— */}
      {civs.length === 0 ? (
        <div className="px-3 py-4 text-center text-[9px] leading-relaxed text-zinc-600">
          {snap == null
            ? '大脑舱启动中……进入世界后每文明将获得一颗 8143 参数的记忆残差网络（Rust/WASM 内核）'
            : '尚无文明获得皮层（人口 ≥ 8 的文明自动入册）'}
        </div>
      ) : (
        <div className="flex-1">
          {civs.map((c) => (
            <CivRow key={c.id} c={c} maxAbsFit={maxAbsFit} />
          ))}
        </div>
      )}

      {/* —— 技术说明 —— */}
      <div className="mt-auto border-t border-zinc-800 px-2 py-1.5 text-[7.5px] leading-relaxed text-zinc-600">
        <p className="flex items-center gap-1 text-[8.5px] font-bold text-zinc-500">
          <Sparkles className="h-2.5 w-2.5" aria-hidden />
          每文明一颗心 · 自动学习 · 不断演化
        </p>
        <p className="mt-0.5">
          32 维国情 + 决策记忆 → 64→64 残差隐层 → 人格六维 + 国策谕令 + 自评（Rust/WASM 推理与变异）。候选网络执政 {10} 游戏年，
          适应度（人口/领土/科技/战线/稳定）胜过基线即收编——(1+1) 进化策略 + 1/5 法则自适应步长。
          权重 IndexedDB 持久化，刷新后继续演化。
        </p>
      </div>
    </div>
  );
}

export function CortexPanel() {
  const { showCortex, toggleCortex, mobilePanel, openMobilePanel } = useGameStore();
  return (
    <>
      {/* 桌面左侧栏 */}
      {showCortex && (
        <div className="su-dock-panel w-72 flex-col">
          <div className="flex items-center justify-between border-b rounded-t-[13px] border-zinc-700/90 bg-zinc-900/95 px-2 py-1">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-zinc-300">
              <Dna className="h-3.5 w-3.5 text-violet-300" aria-hidden />
              文明皮层
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleCortex}
              aria-label="关闭文明皮层面板"
              className="h-6 w-6 border-2 border-transparent text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
          <div className="flex max-h-[calc(100dvh-96px-33px)] min-h-[300px] flex-col border-2 border-zinc-700/90 bg-zinc-900/95">
            <CortexBody />
          </div>
        </div>
      )}

      {/* 移动端底部抽屉 */}
      <Sheet open={mobilePanel === 'cortex'} onOpenChange={(o) => { if (!o) openMobilePanel('none'); }}>
        <SheetContent side="bottom" className="flex h-[58vh] flex-col rounded-t-md border-2 border-t-4 border-zinc-700 bg-zinc-900/95 p-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <SheetHeader className="border-b-2 border-zinc-800 px-3 py-2">
            <SheetTitle className="flex items-center gap-1.5 text-left text-[12px] font-bold uppercase tracking-widest text-zinc-200">
              <Dna className="h-4 w-4 text-violet-300" aria-hidden />
              文明皮层
            </SheetTitle>
          </SheetHeader>
          <CortexBody />
        </SheetContent>
      </Sheet>
    </>
  );
}
