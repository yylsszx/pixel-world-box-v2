'use client';
// ============ v1.13 涌现教学引导（#111 遗留：首次放置文明生物时的弹窗级 onboarding） ============
// 首次把文明生物放进开启「文明涌现」的世界（成为荒野游群）时弹一次：
// 讲清「放置 ≠ 建国」的涌现阶梯 + 本世界正在运转的三层学习体系。
import { Tent, TrendingDown, Swords, BrainCircuit, X } from 'lucide-react';
import { useGameStore } from '@/store/gameStore';
import { sfx } from '@/lib/game/sfx';

export function EmergenceHintModal() {
  const show = useGameStore((s) => s.emergenceHint);
  const dismiss = useGameStore((s) => s.dismissEmergenceHint);
  if (!show) return null;
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]" role="dialog" aria-label="文明涌现引导">
      <div className="relative w-max(92vw,420px)] rounded-sm border-2 border-amber-500/50 bg-zinc-900/97 p-4 shadow-[0_6px_0_rgba(0,0,0,0.6)]">
        <button
          type="button"
          onClick={() => { sfx.click(); dismiss(); }}
          aria-label="关闭"
          className="absolute right-2 top-2 rounded-sm p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
        <h3 className="flex items-center gap-2 text-[13px] font-bold text-amber-200">
          <Tent className="h-4 w-4 text-amber-300" aria-hidden />
          他们流落荒野了——但这正是文明的起点
        </h3>
        <div className="mt-2.5 flex flex-col gap-2 text-[10px] leading-relaxed text-zinc-300">
          <p>
            放置文明生物<b className="text-amber-300">不再直接建国</b>：他们先是同族相依的游群，
            合作繁衍、缓缓凝聚——扎下营地 → 村落 → 部落 → 酋邦 → 最终加冕建国。
            社会形态逐层演化，约需一甲子（1× 速约三分半钟）。
          </p>
          <p className="flex items-start gap-1.5">
            <TrendingDown className="mt-0.5 h-3 w-3 shrink-0 text-stone-400" aria-hidden />
            <span>
              世界有<b className="text-stone-300">兴衰起伏</b>：聚落会荒废、人口会出走、王冠会蒙尘——
              文明整体在进步，个体与局部有生老病死。废墟之下还埋着前朝遗存，等后世来发掘。
            </span>
          </p>
          <p className="flex items-start gap-1.5">
            <Swords className="mt-0.5 h-3 w-3 shrink-0 text-orange-400" aria-hidden />
            <span>
              他们也在<b className="text-orange-300">实战中学习</b>：种族习得战斗文化（胜者越勇、败者学慎），
              王国从会战结局演化军事条令，规模达标的军团可授旗远征。
            </span>
          </p>
          <p className="flex items-start gap-1.5">
            <BrainCircuit className="mt-0.5 h-3 w-3 shrink-0 text-teal-400" aria-hidden />
            <span>想看文明自己的大脑？右侧面板坞的「神经核心」与「文明皮层」实时演着这一切。</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => { sfx.click(); dismiss(); }}
          className="mt-3 w-full rounded-sm border-2 border-amber-600/70 bg-amber-900/40 px-3 py-1.5 text-[11px] font-bold text-amber-200 hover:bg-amber-800/50"
        >
          静观其变
        </button>
      </div>
    </div>
  );
}
