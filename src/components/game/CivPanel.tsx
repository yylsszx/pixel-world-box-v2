'use client';
// ============ CivPanel: 文明详情面板（科技树可视化 + 社会体系四维） ============
// 数据源：engine.getCivInfo 轮询（含 techs/research/gov/stability/culture/militarism/income/expense）
// 布局：桌面右侧固定面板 / 移动端底部抽屉 —— 三个页签：概览 · 科技树 · 社会
import { useEffect, useMemo, useState } from 'react';
import { useGameStore } from '@/store/gameStore';
import { RACES, BUILDING_DEFS } from '@/lib/game/types';
import { TECHS, TECH_BY_KEY, TECH_CATS, ERAS, GOV_DEFS } from '@/lib/game/tech';
import type { TechCat } from '@/lib/game/tech';
import type { CivBrain } from '@/lib/game/types';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  X, Crown, Users, Landmark, Home, Coins, BookOpen, Swords, Crosshair, FlaskConical,
  Lightbulb, Lock, Check, ChevronRight, Scale, Coins as CoinsIcon, Palette, Shield,
  TrendingUp, TrendingDown, Sparkles, PartyPopper, Scroll, Castle, TriangleAlert, Sword, Wheat, Ship, Brain, Tent, BrainCircuit,
} from 'lucide-react';

interface CivInfo {
  id: number;
  name: string;
  raceName: string;
  colorHex: string;
  pop: number;
  tiles: number;
  houses: number;
  houseCap: number;
  kingName: string;
  // —— 文明自然涌现（v1.11）：阶段/实力/绑定数据 ——
  stage: number;
  stageName: string;
  stageKey: string;
  power: number;
  actR: number;
  terrCap: number;
  stageHouseCap: number;
  /** 住宅类建筑存量（阶段住宅上限的对照值；civ.houses 是含田市塔的建筑总数） */
  housesHome: number;
  houseR: number;
  stageAge: number;
  stageDwellNeed: number;
  stageNext: { name: string; pop: number; houses: number; power: number } | null;
  // —— 兴衰起伏（v1.12）：局部退化压力读数 + 凋敝/衰竭观察进度 ——
  decline: { weathering: boolean; exodus: boolean; shrink: boolean };
  declining: boolean;
  declineYears: number;
  languishing: boolean;
  languishYears: number;
  riseFall: boolean;
  // —— v1.13 军事条令（涌现式学习决策体系 L3）：五维军事文化 + 战绩账 ——
  doctrine: { aggression: number; pursuit: number; reserve: number; siege: number; focus: number };
  doctrineAcc?: { w: number; l: number; kr: number };
  doctrineEvo: boolean;
  gold: number;
  knowledge: number;
  food: number;
  army: number;
  builds: { kind: number; n: number }[];
  wars: string[];
  capitalPos: { x: number; y: number } | null;
  techs: string[];
  techCount: number;
  research: string | null;
  researchP: number;
  researchNeed: number;
  gov: number;
  govName: string;
  govDesc: string;
  govBonus: string;
  govYear: number;
  stability: number;
  culture: number;
  militarism: number;
  income: number;
  expense: number;
  // —— 商品市场经济层（v1.15 借鉴众脑纪）：四商品供需/价格/缺货 + 世界价史 ——
  marketGoods: string[];
  marketPrice: number[];
  marketSupply: number[];
  marketDemand: number[];
  marketShortage: boolean[];
  marketWorld: number[];
  marketHist: number[][];
  goodsStock: number[];
  strata: number[];
  /** 经济明细账（与 economyTick 单一事实源同源；null = 尚无建筑统计） */
  eco: {
    marketGold: number;
    templeGold: number;
    portGold: number;
    taxGold: number;
    mulTotal: number;
    upkeepArmy: number;
    upkeepFort: number;
    winter: boolean;
    allyTrade: boolean;
    hoardDrag: boolean;
  } | null;
  // —— 军备/房屋阶位（科技深度绑定）——
  armament: number;
  armamentName: string;
  /** v1.17.1 统帅网络（文明级战略 RL）学习回合数 / 平均回报；军制网络传承代数 */
  stratEp?: number;
  stratAvgR?: number;
  milGen?: number;
  /** 航船档位名（时代深化：木筏/帆船/轮船） */
  navalTierName: string;
  /** 竣工奇观名（0 = 无） */
  wonderName: string;
  /** 持械率：全国国民持有制式武器的比例（军备时代的真实兑现度） */
  armedRate: number;
  /** 已采纳的涌现理念名列表（文化结晶） */
  ideas: string[];
  houseTier: number;
  houseTierName: string;
  // —— 文明中枢（civ-brain 二笔）：六维人格 + 决策纪要 ——
  brain: CivBrain;
  brainSrc: 'ai' | null;
  brainNote: string | null;
  brainNoteYear: number | null;
  // —— 外脑谕令（civ-brain 第三通道）：当前生效谕令（null = 无）——
  directive: string | null;
  directiveLabel: string;
  // —— 超限纪元（无限演化） ——
  infEra: number;
  infName: string;
  infProgress: number;
  infEligible: boolean;
}

interface EngineWindow extends Window {
  __wbEngine?: {
    getCivInfo(id: number): CivInfo | null;
    jumpTo(x: number, y: number): void;
  };
}

function getEng() {
  return (window as EngineWindow).__wbEngine ?? null;
}

type Tab = 'overview' | 'tech' | 'society';

/** 稳定度 → 颜色分档 */
function stabTone(v: number) {
  if (v >= 70) return { bar: 'bg-emerald-400', text: 'text-emerald-300', label: '繁荣安定' };
  if (v >= 45) return { bar: 'bg-lime-400', text: 'text-lime-300', label: '尚且安稳' };
  if (v >= 25) return { bar: 'bg-amber-400', text: 'text-amber-300', label: '动荡不安' };
  return { bar: 'bg-red-500', text: 'text-red-400', label: '风雨飘摇' };
}

/** 军国主义 → 描述 */
function milLabel(v: number) {
  if (v >= 75) return '战争狂热';
  if (v >= 55) return '崇尚武力';
  if (v >= 35) return '居安思危';
  if (v >= 18) return '厌战平和';
  return '不设武备';
}

/** 水平数值条（0-100 / 自定义 max） */
function StatBar({ value, max, tone, height }: { value: number; max: number; tone: string; height?: number }) {
  return (
    <div className="w-full overflow-hidden border border-zinc-700 bg-zinc-800" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={max}>
      <div className={`${tone} transition-[width] duration-500`} style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, height: height ?? 8 }} />
    </div>
  );
}

/** 科技卡：状态（已研/在研/可研/锁定）+ 成本 + 效果 + 依赖 */
function TechCard({ techKey, owned, research, progress }: { techKey: string; owned: boolean; research: boolean; progress: number }) {
  const def = TECH_BY_KEY[techKey];
  if (!def) return null;
  const cat = TECH_CATS.find((c) => c.key === def.cat);
  const state = owned ? 'done' : research ? 'active' : 'lock';
  return (
    <div
      className={`rounded-sm border-2 px-1.5 py-1 ${
        state === 'done'
          ? 'border-emerald-700/70 bg-emerald-950/40'
          : state === 'active'
            ? 'border-amber-500/80 bg-amber-950/30 shadow-[0_0_0_1px_rgba(251,191,36,0.25)]'
            : 'border-zinc-700/70 bg-zinc-900/70'
      }`}
    >
      <div className="flex items-center gap-1">
        <span className="h-2 w-2 shrink-0 border border-black/40" style={{ backgroundColor: cat?.dot }} aria-hidden />
        <span className={`truncate text-[10px] font-bold ${state === 'done' ? 'text-emerald-300' : state === 'active' ? 'text-amber-200' : 'text-zinc-400'}`}>
          {def.name}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5 font-mono text-[8px] text-zinc-500" title={`研究成本 ${def.cost} 知识`}>
          <BookOpen className="h-2.5 w-2.5" aria-hidden />
          {def.cost}
        </span>
        {state === 'done' && <Check className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden />}
        {state === 'lock' && <Lock className="h-2.5 w-2.5 shrink-0 text-zinc-600" aria-hidden />}
      </div>
      <p className="mt-0.5 line-clamp-2 text-[8px] leading-tight text-zinc-500">{def.desc}</p>
      {state === 'active' && (
        <div className="mt-1">
          <div className="mb-0.5 flex justify-between font-mono text-[8px] text-amber-300/90">
            <span>研究中</span>
            <span>{Math.round(progress * 100)}%</span>
          </div>
          <StatBar value={progress * 100} max={100} tone="bg-amber-400" height={4} />
        </div>
      )}
      {state === 'lock' && def.deps.length > 0 && (
        <p className="mt-0.5 truncate text-[8px] text-zinc-600" title={`前置：${def.deps.join('、')}`}>
          需 {def.deps.map((d) => TECH_BY_KEY[d]?.name ?? d).join('·')}
        </p>
      )}
    </div>
  );
}

/** 科技树页：研究领域头卡 + 分类过滤 + 4 纪元分区 */
function TechTab({ civ }: { civ: CivInfo }) {
  const [cat, setCat] = useState<TechCat | 'all'>('all');
  const owned = useMemo(() => new Set(civ.techs), [civ.techs]);
  const research = civ.research;
  const progress = research && civ.researchNeed > 0 ? Math.min(1, civ.researchP / civ.researchNeed) : 0;
  const researching = research ? TECH_BY_KEY[research] : null;
  const list = useMemo(() => (cat === 'all' ? TECHS : TECHS.filter((t) => t.cat === cat)), [cat]);
  // 纪元进度：已研科技落入各纪元的数量
  const eraDone = ERAS.map((_, i) => TECHS.filter((t) => t.era === i && owned.has(t.key)).length);
  const eraTotal = ERAS.map((_, i) => TECHS.filter((t) => t.era === i).length);

  return (
    <div className="flex flex-col gap-2">
      {/* 当前研究 */}
      <div className="rounded-sm border-2 border-amber-600/60 bg-gradient-to-b from-amber-950/50 to-zinc-900/80 px-2 py-2">
        {researching ? (
          <>
            <p className="flex items-center gap-1.5 text-[11px] font-bold text-amber-200">
              <FlaskConical className="h-3.5 w-3.5 shrink-0 animate-pulse" aria-hidden />
              <span className="truncate">正在研究：{researching.name}</span>
            </p>
            <p className="mt-0.5 text-[9px] leading-tight text-zinc-400">{researching.desc}</p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <StatBar value={progress * 100} max={100} tone="bg-amber-400" height={10} />
              <span className="shrink-0 font-mono text-[9px] font-bold text-amber-300">{Math.round(progress * 100)}%</span>
            </div>
            <p className="mt-0.5 font-mono text-[8px] text-zinc-500">
              已投入 {Math.floor(civ.researchP)} / {researching.cost} 知识 · 尚需 {Math.max(0, researching.cost - Math.floor(civ.researchP))}
            </p>
          </>
        ) : (
          <p className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-400">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {civ.techCount >= TECHS.length ? '全科技树已点亮 —— 文明的巅峰' : '等待学者们选定下一个课题…'}
          </p>
        )}
      </div>

      {/* 分类过滤 */}
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="科技领域过滤">
        <button
          type="button"
          onClick={() => setCat('all')}
          aria-pressed={cat === 'all'}
          className={`border-2 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${cat === 'all' ? 'border-amber-400 bg-amber-400/15 text-amber-200' : 'border-zinc-700 bg-zinc-800/80 text-zinc-500 hover:text-zinc-300'}`}
        >
          全部 {civ.techCount}/{TECHS.length}
        </button>
        {TECH_CATS.map((c) => {
          const n = TECHS.filter((t) => t.cat === c.key && owned.has(t.key)).length;
          const tot = TECHS.filter((t) => t.cat === c.key).length;
          const active = cat === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setCat(c.key)}
              aria-pressed={active}
              className={`flex items-center gap-1 border-2 px-1.5 py-0.5 text-[9px] font-bold ${active ? 'border-zinc-300 bg-zinc-700 text-zinc-100' : 'border-zinc-700 bg-zinc-800/80 text-zinc-500 hover:text-zinc-300'}`}
            >
              <span className="h-2 w-2 border border-black/40" style={{ backgroundColor: c.dot }} aria-hidden />
              {c.name} {n}/{tot}
            </button>
          );
        })}
      </div>

      {/* 纪元分区 */}
      {ERAS.map((era, i) => {
        const techsOfEra = list.filter((t) => t.era === i);
        if (techsOfEra.length === 0) return null;
        return (
          <section key={era.name} className="rounded-sm border-2 border-zinc-800 bg-zinc-900/60">
            <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${era.color}`}>{era.name}</span>
              <span className="text-[8px] text-zinc-600">{era.sub}</span>
              <span className="ml-auto font-mono text-[8px] text-zinc-500">{eraDone[i]}/{eraTotal[i]}</span>
            </header>
            <div className="grid grid-cols-2 gap-1.5 p-1.5 lg:grid-cols-3">
              {techsOfEra.map((t) => (
                <TechCard key={t.key} techKey={t.key} owned={owned.has(t.key)} research={research === t.key} progress={progress} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 社会页：政治 / 经济 / 文化 / 军事 四体系 */
function SocietyTab({ civ }: { civ: CivInfo }) {
  const govDef = GOV_DEFS[civ.gov] ?? GOV_DEFS[0];
  const builds = new Map(civ.builds.map((b) => [b.kind, b.n]));
  const net = civ.income - civ.expense;
  const st = stabTone(civ.stability);
  // 政体演进提示（下一档条件）
  const govHints: string[] = [];
  if (civ.gov < 1) govHints.push('人口 ≥ 25 → 君主制');
  if (civ.gov < 2) govHints.push('神殿 + 神学 + 文化 50 → 神权制');
  if (civ.gov < 3) govHints.push('人口 ≥ 60 + 成文法典 + 知识 40 → 共和制');
  if (civ.gov < 4) govHints.push('人口 ≥ 120 + 军国主义 ≥ 55 + 军团军制 → 帝国制');

  return (
    <div className="flex flex-col gap-2">
      {/* —— 文明自然涌现：社会形态 × 深度绑定（领土/房屋分布/活动范围/实力四系联动） —— */}
      <section className="rounded-sm border-2 border-teal-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Tent className="h-3.5 w-3.5 text-teal-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-teal-200">涌现 · 社会形态</h4>
          <span className="ml-auto font-mono text-[8px] text-teal-500">{civ.stageName} · 驻留 {civ.stageAge} 年</span>
        </header>
        <div className="px-2 py-1.5">
          {/* 聚落实力（复合值：扩张速率与活动范围的增益源） */}
          <p className="mb-0.5 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-zinc-500">
            <span>聚落实力</span>
            <span className={`font-mono ${civ.power >= 60 ? 'text-emerald-300' : civ.power >= 30 ? 'text-lime-300' : 'text-amber-300'}`}>{civ.power} / 100</span>
          </p>
          <StatBar value={civ.power} max={100} tone={civ.power >= 60 ? 'bg-emerald-400' : civ.power >= 30 ? 'bg-lime-400' : 'bg-amber-400'} />
          {/* 深度绑定四系：领土 / 房屋分布 / 住房存量 / 活动范围 —— 全部随社会形态与实力联动 */}
          <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[9px] text-zinc-400">
            <span className="flex items-center justify-between" title="领土上限随社会形态封顶；扩张速率 = 阶段基准 × 实力增益">
              <span>领土 <b className={`font-mono ${civ.tiles >= civ.terrCap ? 'text-amber-300' : 'text-zinc-200'}`}>{civ.tiles}</b></span>
              <span className="text-zinc-600">/ {civ.terrCap >= 9999 ? '∞' : civ.terrCap}</span>
            </span>
            <span className="flex items-center justify-between" title="新建筑须落在聚落中心此半径内（营地紧凑成团 → 王都摊开成城）">
              <span>房屋分布 <b className="font-mono text-zinc-200">{civ.houseR >= 999 ? '∞' : `${civ.houseR} 格`}</b></span>
            </span>
            <span className="flex items-center justify-between" title="住宅存量按阶段封顶（人口随之受束——聚落规模与社会形态互相成就；农田集市另计名额）">
              <span>住宅 <b className={`font-mono ${civ.housesHome >= civ.stageHouseCap ? 'text-amber-300' : 'text-zinc-200'}`}>{civ.housesHome}</b></span>
              <span className="text-zinc-600">/ {civ.stageHouseCap >= 999 ? '∞' : civ.stageHouseCap}</span>
            </span>
            <span className="flex items-center justify-between" title="人口活动半径：国民在聚落引力圈内生活，随阶段与实力增长">
              <span>活动范围 <b className="font-mono text-zinc-200">{civ.actR} 格</b></span>
            </span>
          </div>
          {civ.stageNext && (
            <p className="mt-1.5 border-t border-zinc-800 pt-1 text-[9px] leading-relaxed text-zinc-500">
              升格{civ.stageNext.name}：人口 ≥ {civ.stageNext.pop} · 住房 ≥ {civ.stageNext.houses} · 实力 ≥ {civ.stageNext.power} · 驻留 ≥ {civ.stageDwellNeed} 年
            </p>
          )}
          {civ.stage < 4 && (
            <p className="mt-1 text-[8px] leading-relaxed text-zinc-600" title="社会形态解锁表：营地=茅舍 / 村落=农田渔场（农业革命）/ 部落=集市箭塔矿井 / 酋邦=兵营神殿图书馆港口 / 王国=城堡与全部">
              建筑随形态解锁：{civ.stage >= 1 ? '农田✓' : '农田✗'} {civ.stage >= 2 ? '集市✓' : '集市✗'} {civ.stage >= 3 ? '兵营✓' : '兵营✗'} {civ.stage >= 4 ? '城堡✓' : '城堡✗'}——技术随社会逐层涌现
            </p>
          )}
        </div>
      </section>

      {/* —— 政治 —— */}
      <section className="rounded-sm border-2 border-violet-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Landmark className="h-3.5 w-3.5 text-violet-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-violet-200">政治 · 政体</h4>
        </header>
        <div className="px-2 py-1.5">
          <p className="flex items-center gap-1.5 text-[12px] font-bold text-zinc-100">
            <Castle className="h-4 w-4 shrink-0 text-violet-300" aria-hidden />
            {govDef.name}
            <span className="ml-auto font-mono text-[8px] font-normal text-zinc-500">{civ.govYear} 年确立</span>
          </p>
          <p className="mt-0.5 text-[9px] leading-tight text-zinc-400">{govDef.desc}</p>
          <p className="mt-1 rounded-sm border border-violet-800/50 bg-violet-950/30 px-1.5 py-0.5 text-[9px] font-bold text-violet-200">{govDef.bonus}</p>
          <div className="mt-2">
            <p className="mb-0.5 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-zinc-500">
              <span>稳定度</span>
              <span className={`font-mono ${st.text}`}>{civ.stability} · {st.label}</span>
            </p>
            <StatBar value={civ.stability} max={100} tone={st.bar} />
          </div>
          {govHints.length > 0 && (
            <div className="mt-1.5 border-t border-zinc-800 pt-1.5">
              <p className="flex items-center gap-1 text-[8px] font-bold uppercase tracking-wider text-zinc-600">
                <ChevronRight className="h-2.5 w-2.5" aria-hidden />
                政体演进之路
              </p>
              {govHints.map((h) => (
                <p key={h} className="mt-0.5 truncate text-[9px] text-zinc-500" title={h}>{h}</p>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* —— 经济 —— */}
      <section className="rounded-sm border-2 border-yellow-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <CoinsIcon className="h-3.5 w-3.5 text-yellow-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-yellow-200">经济 · 国库</h4>
        </header>
        <div className="px-2 py-1.5">
          <p className="flex items-center gap-1 text-[11px] font-bold text-zinc-100">
            <Coins className="h-3.5 w-3.5 text-yellow-300" aria-hidden />
            国库 {civ.gold} 金
          </p>
          <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[9px]">
            <span className="flex items-center gap-1 text-zinc-400">
              <TrendingUp className="h-2.5 w-2.5 text-emerald-400" aria-hidden />
              岁入 <b className="font-mono text-emerald-300">{civ.income}</b>
            </span>
            <span className="flex items-center gap-1 text-zinc-400">
              <TrendingDown className="h-2.5 w-2.5 text-red-400" aria-hidden />
              岁出 <b className="font-mono text-red-300">{civ.expense}</b>
            </span>
          </div>
          <div className="mt-1">
            <StatBar value={civ.income} max={Math.max(1, civ.income + civ.expense)} tone="bg-emerald-400" height={5} />
            <StatBar value={civ.expense} max={Math.max(1, civ.income + civ.expense)} tone="bg-red-500" height={5} />
          </div>
          <p className={`mt-1 font-mono text-[9px] font-bold ${net >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
            盈余 {net >= 0 ? '+' : ''}{Math.round(net * 10) / 10} 金 / 期
          </p>
          {civ.eco ? (
            <p className="mt-1.5 font-mono text-[8px] leading-relaxed text-zinc-500" title="经济明细账：岁入各项基础值 × 总乘数；岁出为军团军饷与城防维护">
              岁入 集市{civ.eco.marketGold}+港口{civ.eco.portGold}+神殿{civ.eco.templeGold}+税基{civ.eco.taxGold}
              （乘数 ×{civ.eco.mulTotal}{civ.eco.winter ? '·冬 ×0.9' : ''}{civ.eco.allyTrade ? '·盟贸' : ''}{civ.eco.hoardDrag ? '·囤积损耗' : ''}）
              ｜岁出 军饷{civ.eco.upkeepArmy}+城防{civ.eco.upkeepFort}
            </p>
          ) : (
            <p className="mt-1.5 text-[8px] leading-relaxed text-zinc-500">
              岁入来自税基与集市、港口、神殿；岁出为军团军饷与城堡箭塔维护。国库见底时军团士气滑落。
            </p>
          )}
        </div>
      </section>

      {/* —— 商品市场（v1.15 借鉴众脑纪：四商品供需/价格/套利） —— */}
      <section className="rounded-sm border-2 border-amber-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Coins className="h-3.5 w-3.5 text-amber-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-amber-200">商品 · 市况</h4>
        </header>
        <div className="px-2 py-1.5">
          <table className="w-full border-collapse text-[9px]">
            <thead>
              <tr className="text-zinc-500">
                <th className="text-left font-semibold">商品</th>
                <th className="text-right font-semibold">本国价</th>
                <th className="text-right font-semibold">世界价</th>
                <th className="text-right font-semibold">供 / 需</th>
                <th className="text-right font-semibold">库存</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {civ.marketGoods.map((g, i) => (
                <tr key={g} className="border-t border-zinc-800/60">
                  <td className="py-0.5 text-left">
                    {g}
                    {civ.marketShortage[i] ? (
                      <span className="ml-1 rounded-sm bg-red-500/20 px-1 text-[8px] font-bold text-red-400">缺</span>
                    ) : null}
                  </td>
                  <td className="text-right text-zinc-200">{civ.marketPrice[i]?.toFixed(1) ?? '-'}</td>
                  <td className={`text-right ${(civ.marketPrice[i] ?? 0) > (civ.marketWorld[i] ?? 0) ? 'text-red-300' : 'text-emerald-300'}`}>
                    {(civ.marketWorld[i] ?? 0).toFixed(1)}
                  </td>
                  <td className="text-right text-zinc-400">{(civ.marketSupply[i] ?? 0).toFixed(1)} / {(civ.marketDemand[i] ?? 0).toFixed(1)}</td>
                  <td className="text-right text-zinc-500">{(civ.goodsStock[i] ?? 0).toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {civ.marketHist.length >= 2 ? (
            <div className="mt-1.5">
              <p className="text-[8px] font-semibold text-zinc-500">世界物价走势（近期 {civ.marketHist.length} 期）</p>
              <svg viewBox="0 0 100 24" className="mt-0.5 h-6 w-full" preserveAspectRatio="none" aria-hidden>
                {civ.marketGoods.map((g, gi) => {
                  const norm = civ.marketHist.map((h) => Math.min(3.2, h[gi] ?? 1));
                  const pts = norm.map((v, i) => `${(i / Math.max(1, norm.length - 1)) * 100},${24 - (v / 3.2) * 24}`).join(' ');
                  const cols = ['#f2c14e', '#9fb0c2', '#c9b08a', '#8fd0ff'];
                  return <polyline key={g} points={pts} fill="none" stroke={cols[gi]} strokeWidth="1" vectorEffect="non-scaling-stroke" />;
                })}
              </svg>
              <p className="mt-0.5 flex gap-2 font-mono text-[7px] text-zinc-500">
                {civ.marketGoods.map((g, gi) => (
                  <span key={g} style={{ color: ['#f2c14e', '#9fb0c2', '#c9b08a', '#8fd0ff'][gi] }}>{g}</span>
                ))}
              </p>
            </div>
          ) : (
            <p className="mt-1.5 text-[8px] leading-relaxed text-zinc-500">
              粮铁木货四商品随产业与人口起落；商队看两国价差低买高卖，缺货之国百物腾贵、民心受损。
            </p>
          )}
        </div>
      </section>

      {/* —— 阶层满意度（v1.15 借鉴众脑纪：农学商军） —— */}
      <section className="rounded-sm border-2 border-teal-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Users className="h-3.5 w-3.5 text-teal-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-teal-200">阶层 · 民情</h4>
        </header>
        <div className="px-2 py-1.5">
          {['农', '学', '商', '军'].map((name, i) => {
            const v = civ.strata[i] ?? 55;
            const tone = v >= 60 ? 'bg-emerald-400' : v >= 40 ? 'bg-lime-400' : v >= 25 ? 'bg-amber-400' : 'bg-red-500';
            return (
              <div key={name} className="mb-1">
                <div className="flex items-center justify-between text-[9px]">
                  <span className="text-zinc-400">{name}阶层</span>
                  <span className="font-mono text-zinc-300">{Math.round(v)}</span>
                </div>
                <StatBar value={Math.max(0, Math.min(100, v))} max={100} tone={tone} height={4} />
              </div>
            );
          })}
          <p className="mt-1 text-[8px] leading-relaxed text-zinc-500">
            粮仓/文教/市井/军饷分账四方；军心崩坏而王国低稳时，军中兴变箭在弦上。
          </p>
        </div>
      </section>

      {/* —— 文化 —— */}
      <section className="rounded-sm border-2 border-fuchsia-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Palette className="h-3.5 w-3.5 text-fuchsia-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-fuchsia-200">文化 · 风物</h4>
        </header>
        <div className="px-2 py-1.5">
          <p className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-100">
            <Sparkles className="h-3.5 w-3.5 text-fuchsia-300" aria-hidden />
            文化积淀 {civ.culture} 点
          </p>
          <p className="mt-1 text-[9px] leading-relaxed text-zinc-400">
            神殿×{builds.get(10) ?? 0} 与图书馆×{builds.get(8) ?? 0} 涵养文化；文化丰盈时举国庆典（
            <PartyPopper className="inline h-2.5 w-2.5 align-[-2px] text-amber-300" aria-hidden />
            稳定 +3），并反哺学术产出（上限 +50%）。
          </p>
          <p className="mt-1 text-[8px] text-zinc-500">学术反哺：知识产出 +{Math.min(50, Math.round(civ.culture * 0.2))}%</p>
        </div>
      </section>

      {/* —— 军事 —— */}
      <section className="rounded-sm border-2 border-red-800/60 bg-zinc-900/70">
        <header className="flex items-center gap-1.5 border-b-2 border-zinc-800 px-2 py-1">
          <Swords className="h-3.5 w-3.5 text-red-300" aria-hidden />
          <h4 className="text-[10px] font-bold uppercase tracking-widest text-red-200">军事 · 武备</h4>
        </header>
        <div className="px-2 py-1.5">
          <div className="flex items-center gap-1 text-[11px] font-bold text-zinc-100">
            <Shield className="h-3.5 w-3.5 text-red-300" aria-hidden />
            常备军 {civ.army} 人
            {civ.wars.length > 0 && (
              <span className="ml-auto flex items-center gap-1 rounded-sm bg-red-500/20 px-1 py-0.5 text-[8px] font-bold text-red-300">
                <TriangleAlert className="h-2.5 w-2.5" aria-hidden />
                交战 {civ.wars.length}
              </span>
            )}
          </div>
          <div className="mt-1.5">
            <p className="mb-0.5 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-zinc-500">
              <span>军国主义</span>
              <span className="font-mono text-red-300">{civ.militarism} · {milLabel(civ.militarism)}</span>
            </p>
            <StatBar value={civ.militarism} max={100} tone="bg-red-500" />
          </div>
          <p className="mt-1.5 text-[8px] leading-relaxed text-zinc-500">
            战争与胜利推高军国主义（宣战更频繁、军团更多）；和平岁月逐渐偃武。兵营×{builds.get(5) ?? 0} 持续训练战士。
          </p>
          {/* —— v1.13 军事条令：五维军事文化（会战结局驱动——胜则固其道，败则变其术） —— */}
          {civ.doctrineEvo && (
            <div className="mt-1.5 rounded-sm border border-zinc-800 bg-zinc-900/50 px-1.5 py-1">
              <p className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-zinc-500">
                <span>军事条令</span>
                <span className="font-mono text-[8px] text-zinc-400">
                  {civ.doctrineAcc ? `${civ.doctrineAcc.w}胜 ${civ.doctrineAcc.l}败` : '未经战阵'}
                </span>
              </p>
              <div className="mt-1 grid grid-cols-5 gap-1">
                {([
                  ['进攻', civ.doctrine.aggression, 'bg-red-500', '高=斩首直捣王都 / 低=蚕食拔钉'],
                  ['追击', civ.doctrine.pursuit, 'bg-orange-500', '高=咬住溃军穷追 / 低=见好就收'],
                  ['预备', civ.doctrine.reserve, 'bg-amber-500', '高=三线死等战机 / 低=一波压上'],
                  ['围城', civ.doctrine.siege, 'bg-yellow-500', '高=长围久困 / 低=速攻强袭'],
                  ['集火', civ.doctrine.focus, 'bg-lime-500', '左=集火最弱 / 右=猎杀领队'],
                ] as const).map(([label, v, tone, tip]) => (
                  <div key={label} title={tip}>
                    <p className="text-center text-[8px] font-bold text-zinc-400">{label}</p>
                    <div className="mt-0.5 h-1 rounded-full bg-zinc-800">
                      <div className={`h-1 rounded-full ${tone}`} style={{ width: `${Math.round(v * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[7.5px] leading-relaxed text-zinc-600">
                军事文化从会战结局中演化：胜仗固其道、败仗变其术，长期无战向均衡回潮；规模 ≥16 的进取军团可授旗远征（活动范围不受限）。
              </p>
            </div>
          )}
          {civ.wars.length > 0 && (
            <div className="mt-1 rounded-sm border border-red-900/60 bg-red-950/30 px-1.5 py-1">
              {civ.wars.map((w) => (
                <p key={w} className="truncate text-[9px] text-zinc-300">{w}</p>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

/** 概览页 */
function OverviewTab({ civ, onJumpCapital }: { civ: CivInfo; onJumpCapital: () => void }) {
  const civBrainOn = useGameStore((s) => s.civBrainOn);
  const setCivBrainOn = useGameStore((s) => s.setCivBrainOn);
  const research = civ.research ? TECH_BY_KEY[civ.research] : null;
  const progress = research ? Math.min(1, civ.researchP / Math.max(1, civ.researchNeed)) : 0;
  const st = stabTone(civ.stability);
  return (
    <div className="flex flex-col gap-2">
      {/* —— 文明自然涌现：社会形态阶梯（游群→营地→村落→部落→酋邦→王国）—— */}
      <div className="flex flex-col gap-1.5 rounded-sm border-2 border-teal-800/60 bg-teal-950/20 px-2 py-1.5">
        <p className="flex items-center justify-between text-[10px] font-bold text-teal-200">
          <span className="flex items-center gap-1"><Tent className="h-3 w-3" aria-hidden />社会形态 · {civ.stageName}</span>
          <span className="font-mono text-[9px] font-normal text-teal-400">驻留 {civ.stageAge} 年{civ.stage < 4 ? ` / 需 ${civ.stageDwellNeed} 年` : ''}</span>
        </p>
        <div className="flex items-center gap-0.5">
          {['营地', '村落', '部落', '酋邦', '王国'].map((nm, i) => (
            <div key={nm} className="flex flex-1 flex-col items-center gap-0.5">
              <div
                className={`h-1.5 w-full border-2 ${i < civ.stage ? 'border-teal-500 bg-teal-500' : i === civ.stage ? 'border-amber-300 bg-amber-300/60 animate-pulse' : 'border-zinc-700 bg-zinc-800'}`}
                title={nm}
              />
              <span className={`text-[8px] font-bold ${i === civ.stage ? 'text-amber-200' : i < civ.stage ? 'text-teal-400' : 'text-zinc-600'}`}>{nm}</span>
            </div>
          ))}
        </div>
        {civ.stageNext && (
          <div className="flex flex-col gap-0.5 border-t border-teal-900/60 pt-1 text-[9px]">
            <p className="text-[8px] font-bold uppercase tracking-wider text-zinc-500">通向{civ.stageNext.name}</p>
            <p className="flex items-center justify-between text-zinc-400">
              <span>人口</span>
              <span className={`font-mono ${civ.pop >= civ.stageNext.pop ? 'text-emerald-300' : 'text-zinc-300'}`}>{civ.pop}/{civ.stageNext.pop}</span>
            </p>
            <StatBar value={Math.min(civ.pop, civ.stageNext.pop)} max={civ.stageNext.pop} tone={civ.pop >= civ.stageNext.pop ? 'bg-emerald-400' : 'bg-teal-500'} height={3} />
            <p className="flex items-center justify-between text-zinc-400">
              <span>住房</span>
              <span className={`font-mono ${civ.houses >= civ.stageNext.houses ? 'text-emerald-300' : 'text-zinc-300'}`}>{civ.houses}/{civ.stageNext.houses}</span>
            </p>
            <StatBar value={Math.min(civ.houses, civ.stageNext.houses)} max={civ.stageNext.houses} tone={civ.houses >= civ.stageNext.houses ? 'bg-emerald-400' : 'bg-teal-500'} height={3} />
            <p className="flex items-center justify-between text-zinc-400">
              <span>聚落实力</span>
              <span className={`font-mono ${civ.power >= civ.stageNext.power ? 'text-emerald-300' : 'text-zinc-300'}`}>{civ.power}/{civ.stageNext.power}</span>
            </p>
            <StatBar value={Math.min(civ.power, civ.stageNext.power)} max={civ.stageNext.power} tone={civ.power >= civ.stageNext.power ? 'bg-emerald-400' : 'bg-teal-500'} height={3} />
          </div>
        )}
        {/* —— 兴衰起伏（v1.12）：局部退化压力读数（文明整体进步，聚落有枯荣） —— */}
        {civ.riseFall && (
          <div className="flex flex-col gap-1 border-t border-stone-800/80 pt-1">
            <p className="text-[8px] font-bold uppercase tracking-wider text-zinc-500">兴衰</p>
            <div className="flex flex-wrap gap-1">
              {(!civ.decline.weathering && !civ.decline.exodus && !civ.decline.shrink && !civ.declining && !civ.languishing) ? (
                <span className="rounded-sm border border-emerald-800/70 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">欣欣向荣</span>
              ) : (
                <>
                  {civ.decline.weathering && <span className="rounded-sm border border-stone-600 bg-stone-500/10 px-1.5 py-0.5 text-[9px] font-bold text-stone-300" title="人去屋空/实力凋敝/饥荒年月——最外围建筑正被岁月侵蚀为废墟">建筑荒废</span>}
                  {civ.decline.exodus && <span className="rounded-sm border border-orange-700/70 bg-orange-500/10 px-1.5 py-0.5 text-[9px] font-bold text-orange-300" title="动荡/饥荒中的居民正背井离乡，重归荒野游群">人口出走</span>}
                  {civ.decline.shrink && <span className="rounded-sm border border-sky-800/70 bg-sky-500/10 px-1.5 py-0.5 text-[9px] font-bold text-sky-300" title="人烟稀疏/实力不济——最边缘领土正释放回荒野">版图收缩</span>}
                  {civ.declining && <span className="rounded-sm border border-rose-800/70 bg-rose-500/10 px-1.5 py-0.5 text-[9px] font-bold text-rose-300" title="凋敝观察中：持续 12 年即降阶">凋敝观察 {civ.declineYears}/12 年</span>}
                  {civ.languishing && <span className="rounded-sm border border-red-800/70 bg-red-500/15 px-1.5 py-0.5 text-[9px] font-bold text-red-300" title="人口低于存活线：持续 8 年即解体还荒">濒临散场 {civ.languishYears}/8 年</span>}
                </>
              )}
            </div>
            <p className="text-[8px] leading-tight text-zinc-600">废墟 40-80 年风蚀归土 · 出走者或在他乡重燃火种 · 个体有生老盛衰</p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-sm border-2 border-zinc-800 bg-zinc-900/60 px-2 py-2 text-[10px] text-zinc-400">
        <span className="flex items-center gap-1"><Users className="h-3 w-3 text-zinc-500" aria-hidden />人口 <b className="font-mono text-zinc-200">{civ.pop}</b><span className="text-zinc-600">/{civ.houseCap}</span></span>
        <span className="flex items-center gap-1"><Landmark className="h-3 w-3 text-zinc-500" aria-hidden />领土 <b className="font-mono text-zinc-200">{civ.tiles}</b></span>
        <span className="flex items-center gap-1"><Home className="h-3 w-3 text-zinc-500" aria-hidden />房屋 <b className="font-mono text-zinc-200">{civ.houses}</b></span>
        <span className="flex items-center gap-1"><Coins className="h-3 w-3 text-zinc-500" aria-hidden />国库 <b className="font-mono text-yellow-300">{civ.gold}</b></span>
        <span className="flex items-center gap-1"><BookOpen className="h-3 w-3 text-zinc-500" aria-hidden />知识 <b className="font-mono text-sky-300">{civ.knowledge}</b></span>
        <span className="flex items-center gap-1"><Swords className="h-3 w-3 text-zinc-500" aria-hidden />常备军 <b className="font-mono text-red-300">{civ.army}</b></span>
        <span className="col-span-2 flex items-center gap-1" title="农田需农民耕作、渔场需渔民出海——粮仓见底则饥荒（停止繁衍/士气下滑/饿殍）">
          <Wheat className="h-3 w-3 text-zinc-500" aria-hidden />粮仓
          <b className={`font-mono ${civ.food > 40 ? 'text-lime-300' : civ.food > 0 ? 'text-amber-300' : 'text-red-400'}`}>{Math.floor(civ.food)}</b>
          <span className="text-zinc-600">（在岗农民#农田与出海渔场供给）</span>
        </span>
      </div>

      {/* 当前研究速览 */}
      <div className="rounded-sm border-2 border-zinc-800 bg-zinc-900/60 px-2 py-1.5">
        <p className="flex items-center gap-1 text-[10px] font-bold text-zinc-300">
          <Lightbulb className="h-3 w-3 text-amber-300" aria-hidden />
          科技 {civ.techCount}/{TECHS.length}
        </p>
        {research ? (
          <div className="mt-1">
            <p className="truncate text-[9px] text-zinc-400">在研：{research.name}</p>
            <StatBar value={progress * 100} max={100} tone="bg-amber-400" height={5} />
          </div>
        ) : (
          <p className="mt-0.5 text-[9px] text-zinc-500">{civ.techCount >= TECHS.length ? '科技树已全点亮' : '暂无在研课题'}</p>
        )}
        {/* 军备与房居阶位（科技深度绑定的可视化） */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <span className="flex items-center gap-0.5 rounded-sm border border-orange-700/70 bg-orange-500/10 px-1.5 py-0.5 text-[9px] font-bold text-orange-300">
            <Sword className="h-3 w-3" aria-hidden />
            {civ.armamentName}
          </span>
          {civ.armament >= 1 && (
            <span className="flex items-center gap-1 font-mono text-[9px] text-zinc-500" title="军械库随科技自动武装国民（国库出资，军备档位越高产能越大）">
              持械率 <b className={civ.armedRate >= 60 ? 'text-emerald-300' : civ.armedRate >= 30 ? 'text-amber-300' : 'text-zinc-400'}>{civ.armedRate}%</b>
            </span>
          )}
          {/* v1.17.1 统帅网络 × 军制网络：文明与军团各自的强化学习大脑（在线学习） */}
          <span
            className="flex items-center gap-0.5 rounded-sm border border-violet-700/70 bg-violet-500/10 px-1.5 py-0.5 text-[9px] font-bold text-violet-300"
            title={`统帅网络（每国一颗，在线 actor-critic）：定策作战目标/集结阈值/攻势锐度，按战争分数·领土·伤亡·士气结算奖励学习。军制网络：本国历代军团战术网络的 EMA 传承（新军团以此起步）。`}
          >
            <BrainCircuit className="h-3 w-3" aria-hidden />
            统帅 {(civ.stratEp ?? 0) > 0 ? `学习 ${civ.stratEp} 次` : '待战学习'}
            {(civ.stratAvgR ?? 0) !== 0 && <span className={`ml-0.5 font-mono ${(civ.stratAvgR ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{(civ.stratAvgR ?? 0) >= 0 ? '+' : ''}{(civ.stratAvgR ?? 0).toFixed(2)}</span>}
            <span className="ml-1 text-zinc-400">军制 {(civ.milGen ?? 0) > 0 ? `${civ.milGen} 代` : '初代'}</span>
          </span>
          <span className="flex items-center gap-0.5 rounded-sm border border-stone-600 bg-stone-500/10 px-1.5 py-0.5 text-[9px] font-bold text-stone-300">
            <Home className="h-3 w-3" aria-hidden />
            {civ.houseTierName}
          </span>
          {/* 时代深化（v0.76）：航船时代与旷世奇观（世界随科技真变的另两把尺） */}
          <span className="flex items-center gap-0.5 rounded-sm border border-teal-700/70 bg-teal-500/10 px-1.5 py-0.5 text-[9px] font-bold text-teal-300">
            <Ship className="h-3 w-3" aria-hidden />
            {civ.navalTierName}
          </span>
          {civ.wonderName && (
            <span className="flex items-center gap-0.5 rounded-sm border border-amber-600/70 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
              <Landmark className="h-3 w-3" aria-hidden />
              {civ.wonderName}
            </span>
          )}
        </div>
        {/* 已采纳的涌现理念（文化结晶——真实影响经济/稳定/军国/厌战六轴） */}
        {civ.ideas.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <Sparkles className="h-3 w-3 shrink-0 text-fuchsia-300" aria-hidden />
            {civ.ideas.map((nm) => (
              <span key={nm} className="rounded-sm border border-fuchsia-800/70 bg-fuchsia-500/10 px-1.5 py-0.5 text-[9px] font-bold text-fuchsia-300" title="涌现理念：文化丰盈时自然酝酿 / 异邦思想传入">
                {nm}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 社会速览 */}
      <div className="flex flex-col gap-1.5 rounded-sm border-2 border-zinc-800 bg-zinc-900/60 px-2 py-1.5">
        <p className="flex items-center justify-between text-[9px] font-bold text-zinc-500">
          <span>政体</span>
          <span className="text-violet-300">{civ.govName}</span>
        </p>
        <p className="mb-0.5 flex items-center justify-between text-[9px] font-bold text-zinc-500">
          <span>稳定度</span>
          <span className={`font-mono ${st.text}`}>{civ.stability}</span>
        </p>
        <StatBar value={civ.stability} max={100} tone={st.bar} height={5} />
        <p className="mb-0.5 flex items-center justify-between text-[9px] font-bold text-zinc-500">
          <span>军国主义</span>
          <span className="font-mono text-red-300">{civ.militarism}</span>
        </p>
        <StatBar value={civ.militarism} max={100} tone="bg-red-500" height={5} />
      </div>

      {/* 中枢人格六维（civ-brain：驱动宣战/建军/建筑/经济/殖民/信仰六决策点；外脑可改写国运） */}
      <div className="flex flex-col gap-1 rounded-sm border-2 border-cyan-900/60 bg-cyan-950/20 px-2 py-1.5">
        <p className="flex items-center justify-between text-[9px] font-bold text-cyan-300">
          <span className="flex items-center gap-1"><Brain className="h-3 w-3" aria-hidden />中枢人格</span>
          <span className="flex items-center gap-1.5">
            {civ.brainSrc === 'ai' && <span className="rounded-sm border border-cyan-700 bg-cyan-500/10 px-1 py-0.5 text-[8px]">外脑执掌</span>}
            <button
              type="button"
              onClick={() => setCivBrainOn(!civBrainOn)}
              className={`rounded-sm border px-1.5 py-0.5 text-[8px] font-bold transition-colors ${civBrainOn ? 'border-cyan-500 bg-cyan-500/20 text-cyan-200' : 'border-zinc-700 bg-zinc-800 text-zinc-400 hover:bg-zinc-700'}`}
              title="开启后各文明周期性召集中枢外脑（AI）做年度国策决断——六维直接改写这个国家的演化方向"
            >
              外脑决策 {civBrainOn ? 'ON' : 'OFF'}
            </button>
          </span>
        </p>
        {([
          ['war', '好战', 'bg-red-400'],
          ['build', '筑城', 'bg-orange-400'],
          ['farm', '重农', 'bg-lime-400'],
          ['trade', '通商', 'bg-yellow-400'],
          ['sea', '向海', 'bg-teal-400'],
          ['faith', '虔信', 'bg-violet-400'],
        ] as const).map(([dim, label, tone]) => (
          <div key={dim} className="flex items-center gap-1.5">
            <span className="w-7 shrink-0 text-[8px] font-bold text-zinc-500">{label}</span>
            <div className="h-1.5 flex-1 overflow-hidden border border-zinc-700 bg-zinc-800">
              <div className={`${tone} transition-[width] duration-500`} style={{ width: `${civ.brain[dim] * 100}%` }} />
            </div>
            <span className="w-6 shrink-0 text-right font-mono text-[8px] text-zinc-500">{Math.round(civ.brain[dim] * 100)}</span>
          </div>
        ))}
        {civ.brainNote && (
          <p className="mt-0.5 border-t border-zinc-800 pt-1 text-[8px] leading-relaxed text-zinc-400" title={civ.brainNoteYear ? `${civ.brainNoteYear} 年决策纪要` : '决策纪要'}>
            「{civ.brainNote}」{civ.brainNoteYear ? <span className="text-zinc-600">（{civ.brainNoteYear} 年）</span> : null}
          </p>
        )}
        {civ.directive && (
          <p className="mt-0.5 flex items-center gap-1 text-[8px] font-bold text-cyan-300" title="外脑谕令：有限时效（10 年）的轻量国策，到期自动失效">
            <Scroll className="h-2.5 w-2.5" aria-hidden />
            谕令：{civ.directiveLabel}
          </p>
        )}
      </div>

      {/* 超限纪元（无限演化：科技树尽头的不封顶进化——超越阶数/道途/研究进度） */}
      {(civ.infEra > 0 || civ.infEligible) && (
        <div className="flex flex-col gap-1 rounded-sm border-2 border-fuchsia-900/60 bg-fuchsia-950/20 px-2 py-1.5">
          <p className="flex items-center gap-1 text-[9px] font-bold text-fuchsia-300">
            <Sparkles className="h-3 w-3" aria-hidden />
            超限纪元
            {civ.infEra > 0 && (
              <span className="rounded-sm border border-fuchsia-700 bg-fuchsia-500/10 px-1.5 py-0.5 text-[8px] font-bold text-fuchsia-200">
                {civ.infName}
              </span>
            )}
          </p>
          {civ.infEra === 0 ? (
            <p className="text-[8px] text-zinc-500">科技树已尽：这个文明正在向时代的天花板发起冲击</p>
          ) : (
            <p className="text-[8px] text-zinc-500">演化无上限——每次超越按中枢人格选道，阶位与加成永续上探</p>
          )}
          <div className="flex items-center gap-1.5">
            <span className="w-7 shrink-0 text-[8px] font-bold text-zinc-500">超越</span>
            <div className="h-1.5 flex-1 overflow-hidden border border-zinc-700 bg-zinc-800">
              <div className="bg-fuchsia-400 transition-[width] duration-500" style={{ width: `${civ.infProgress * 100}%` }} />
            </div>
            <span className="w-10 shrink-0 text-right font-mono text-[8px] text-zinc-500">{Math.round(civ.infProgress * 100)}%</span>
          </div>
        </div>
      )}

      {/* 建筑 */}
      {civ.builds.length > 0 && (
        <div className="flex flex-wrap gap-1 rounded-sm border-2 border-zinc-800 bg-zinc-900/60 px-2 py-1.5">
          {civ.builds.map((b) => (
            <span key={b.kind} className="rounded-sm border border-zinc-700 bg-zinc-800/70 px-1.5 py-0.5 text-[9px] font-bold text-zinc-400">
              {BUILDING_DEFS[b.kind]?.name ?? '?'} ×{b.n}
            </span>
          ))}
        </div>
      )}

      {civ.capitalPos && (
        <Button
          variant="outline"
          size="sm"
          onClick={onJumpCapital}
          className="h-7 border-zinc-700 bg-zinc-800 px-2 text-[10px] font-bold uppercase text-zinc-300 hover:bg-zinc-700"
        >
          <Crosshair className="mr-1 h-3 w-3" aria-hidden />
          前往首都
        </Button>
      )}
    </div>
  );
}

/** 面板主体（桌面/移动共用）：页签 + 轮询数据 */
function CivPanelBody({ civId, onClose }: { civId: number; onClose: () => void }) {
  const { jumpTo } = useGameStore();
  const [civ, setCiv] = useState<CivInfo | null>(null);
  const [tab, setTab] = useState<Tab>('overview');

  useEffect(() => {
    const read = () => setCiv(getEng()?.getCivInfo(civId) ?? null);
    const first = window.setTimeout(read, 0);
    const timer = window.setInterval(read, 700);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [civId]);

  if (!civ) {
    return <p className="px-3 py-6 text-center text-[11px] text-zinc-600">这个王国已不存在于世上…</p>;
  }
  const race = Object.values(RACES).find((r) => r.name === civ.raceName);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 文明头卡 */}
      <div className="relative border-b-2 border-zinc-800 bg-zinc-900/95 px-2 py-2">
        <div className="flex items-center gap-2 pr-6">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center border-2 border-zinc-700 bg-zinc-800">
            <Crown className="h-5 w-5" style={{ color: civ.colorHex }} aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-bold text-zinc-100">{civ.name}</p>
            <p className="truncate text-[9px] font-bold uppercase tracking-wider text-zinc-500">
              {race?.name ?? civ.raceName}{civ.stage >= 4 ? '王国' : civ.stageName} · {civ.govName}
              {civ.stage >= 4 ? ` · 国王 ${civ.kingName}` : civ.stage >= 2 ? ` · 酋长 ${civ.kingName}` : ' · 无冕先民'}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="关闭文明面板"
            className="absolute right-1 top-1 h-6 w-6 text-zinc-500 hover:text-zinc-200"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      </div>

      {/* 页签 */}
      <div className="flex gap-1 border-b-2 border-zinc-800 bg-zinc-900/90 px-1.5 py-1" role="tablist" aria-label="文明详情页签">
        {([
          { key: 'overview', label: '概览', icon: Scroll },
          { key: 'tech', label: '科技树', icon: Lightbulb },
          { key: 'society', label: '社会', icon: Scale },
        ] as const).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`flex h-6 flex-1 items-center justify-center gap-1 border-2 text-[10px] font-bold uppercase tracking-wide ${
              tab === key ? 'border-amber-400 bg-amber-400/15 text-amber-200' : 'border-zinc-700 bg-zinc-800/80 text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <Icon className="h-3 w-3" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      {/* 内容区（内部滚动） */}
      <div className="game-scroll min-h-0 flex-1 overflow-y-auto bg-zinc-950/40 p-2">
        {tab === 'overview' && <OverviewTab civ={civ} onJumpCapital={() => civ.capitalPos && jumpTo(civ.capitalPos.x, civ.capitalPos.y)} />}
        {tab === 'tech' && <TechTab civ={civ} />}
        {tab === 'society' && <SocietyTab civ={civ} />}
      </div>
    </div>
  );
}

export function CivPanel() {
  const { civPanelCiv, openCivPanel, mobilePanel, openMobilePanel, showChronicle } = useGameStore();
  const isMobileSheet = mobilePanel === 'civ';
  const sheetCiv = isMobileSheet ? civPanelCiv ?? null : null;

  return (
    <>
      {/* 桌面右侧固定面板（移动端隐藏，由底部抽屉承载）；Task 67：贴右上角 top-64，高度动态让位（纪事开→停在其上方，关→停在工具条上方） */}
      {civPanelCiv != null && !isMobileSheet && (
        <div
          className={`pointer-events-auto absolute right-2 top-[60px] z-20 hidden w-72 flex-col border-2 border-zinc-700/90 bg-zinc-900/95 shadow-[0_4px_0_rgba(0,0,0,0.6)] sm:flex su-panel ${
            showChronicle ? 'max-h-[calc(100dvh-496px)]' : 'max-h-[calc(100dvh-192px)]'
          }`}
        >
          <CivPanelBody civId={civPanelCiv} onClose={() => openCivPanel(null)} />
        </div>
      )}
      {/* 移动端底部抽屉 */}
      <Sheet open={isMobileSheet && sheetCiv != null} onOpenChange={(o) => { if (!o) { openMobilePanel('none'); openCivPanel(null); } }}>
        <SheetContent side="bottom" className="flex h-[72dvh] flex-col rounded-t-md border-2 border-t-4 border-zinc-700 bg-zinc-900/95 p-0 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
          <SheetHeader className="sr-only">
            <SheetTitle>文明详情</SheetTitle>
          </SheetHeader>
          {sheetCiv != null && <CivPanelBody civId={sheetCiv} onClose={() => { openMobilePanel('none'); openCivPanel(null); }} />}
        </SheetContent>
      </Sheet>
    </>
  );
}
