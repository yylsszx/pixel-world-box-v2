// ============ 文明皮层 · 主线程客户端（cortexClient） ============
// 常驻单例（Driver 心跳驱动）：主线程只做「取态→打包→落地」三件事，
// 推理与演化全在 Worker（失败时内联回退——同一份 CortexHost 代码，主线程跑，功能不丢）。
//
// 心跳节律（1s 一次，由 CortexDriver 驱动）：
//   ① collectMetrics 一次扫描收齐全部文明指标（O(units+occ+wars+owner)）
//   ② reward：与上心跳指标的差分 → 适应度包（全部存活文明，含休眠——记账不需要推理）
//   ③ infer：活跃集特征包 → Worker 批量前向 → 决策包回传落地
//        活跃集 = 交战国 + 本心跳世代到期国 + 轮转片（其余每 3 心跳至少刷一次）；
//        面板打开时全量刷新（full 模式）。休眠文明沿用上一次人格——「睡着的文明不做新决策」
//   ④ ensure/drop：新王国注册大脑、灭亡国卸载（增量，文明数不变时零消息）
//   ⑤ advance：游戏年推进 ≥ CX_GEN_YEARS 的文明打包送演化结算
//   ⑥ 周期事务：每 5 心跳刷快照（面板/神谕共用）；每 30 心跳 + 页面隐藏时落盘 IndexedDB
import type { GameEngine } from '../engine';
import { CortexHost, seedOf, type CxCivSeed, type CxMsgIn, type CxMsgOut, type CxSnapshot } from './cortex-core';
import { CX_KERNEL_FILE, loadCxKernel } from './cx-kernel';
import { openCxDb, idbPersist } from './idb-persist';
import { collectMetrics, featuresOf, rewardOf, type CxMetrics } from './features';
import { CX_DIRECTIVES, CX_IN, CX_OUT, cxWriteContext, decodePolicy } from './nn';

/** Rust 内核地址（静态导出 basePath 与游戏引擎 wasm 同目录） */
const CX_KERNEL_URL = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/${CX_KERNEL_FILE}`;

/** 一个世代 = 10 游戏年（1x 速度 ≈ 27s；10x ≈ 2.7s） */
export const CX_GEN_YEARS = 10;
/** 人格写入门槛：任一维漂移超过此值才落地（防每秒改写引擎人格对象） */
const PERSONA_EPS = 0.02;
/** 外脑（LLM 中枢）决策保留期：这些游戏年内皮层让位不覆盖人格 */
const LLM_WINDOW_YEARS = 3;
/** 谕令冷却（游戏年）与置信门槛 */
const DIRECTIVE_CD = 8;
const DIRECTIVE_CONF = 0.55;
/** 面板/神谕快照刷新间隔（心跳数） */
const SNAP_EVERY = 5;
/** IndexedDB 落盘间隔（心跳数） */
const SAVE_EVERY = 30;

export interface CortexConfig {
  on: boolean;
  sigmaScale: number;
  diffusion: boolean;
}

class CortexClient {
  config: CortexConfig = { on: true, sigmaScale: 1, diffusion: true };
  mode: 'worker' | 'inline' | 'off' = 'off';
  private worker: Worker | null = null;
  private host: CortexHost | null = null; // 内联回退
  private worldKey = '';
  private initToken = 0;
  private ready = false;
  private hb = 0;
  private prev = new Map<number, CxMetrics>();
  private known = new Set<number>();
  private lastValues = new Map<number, number>();
  private lastAdvanceYear = new Map<number, number>();
  private lastDirectiveYear = new Map<number, number>();
  /** 决策记忆（v3 网络的时间输入）：文明 → 上次人格 / 上次谕令 */
  private lastPol = new Map<number, { persona: number[]; directive: number }>();
  private snap: CxSnapshot | null = null;
  private listeners = new Set<() => void>();
  private fullRefresh = false;
  private saving = false;
  /** 已发出的 advance 消息数（QA 调试） */
  advancedSent = 0;

  // ---------------- 对外 API ----------------
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  getSnapshot(): CxSnapshot | null {
    return this.snap;
  }
  setFullRefresh(v: boolean): void {
    this.fullRefresh = v;
  }
  configure(cfg: Partial<CortexConfig>): void {
    let dirty = false;
    if (typeof cfg.on === 'boolean' && cfg.on !== this.config.on) {
      this.config.on = cfg.on;
      dirty = true;
    }
    if (typeof cfg.sigmaScale === 'number' && cfg.sigmaScale !== this.config.sigmaScale) {
      this.config.sigmaScale = cfg.sigmaScale;
      dirty = true;
    }
    if (typeof cfg.diffusion === 'boolean' && cfg.diffusion !== this.config.diffusion) {
      this.config.diffusion = cfg.diffusion;
      dirty = true;
    }
    if (dirty && this.ready) this.send({ t: 'config', learning: this.config.on, sigmaScale: this.config.sigmaScale, diffusion: this.config.diffusion });
    if (cfg.on === false) void this.forceSave(); // 关闭即落盘（学习成果不丢）
  }
  async reset(): Promise<void> {
    if (!this.ready) return;
    this.send({ t: 'reset' });
    this.lastAdvanceYear.clear();
    this.lastDirectiveYear.clear();
  }
  async forceSave(): Promise<void> {
    if (!this.ready || this.saving) return;
    this.saving = true;
    try {
      if (this.worker) this.send({ t: 'save' });
      else if (this.host) await this.host.save();
    } finally {
      this.saving = false;
    }
  }

  // ---------------- 世界跟随 ----------------
  /** 世界变化（新世界/读档）：worldKey=seed，重建大脑舱并等 ready 回执 */
  private async reinit(worldKey: string, seeds: CxCivSeed[]): Promise<void> {
    const token = ++this.initToken;
    this.ready = false;
    this.worldKey = worldKey;
    this.prev.clear();
    this.known.clear();
    this.lastValues.clear();
    this.lastAdvanceYear.clear();
    this.lastDirectiveYear.clear();
    this.lastPol.clear();
    this.snap = null;
    if (typeof window !== 'undefined' && !this.worker && !this.host) this.spawn();
    if (!this.worker && !this.host) return; // SSR / spawn 失败：静默待下轮
    if (this.worker) {
      this.send({ t: 'init', worldKey, civs: seeds, wasmUrl: CX_KERNEL_URL }); // ready 回执在 onmessage 里翻转
    } else if (this.host) {
      const outs = await this.host.init(worldKey, seeds);
      if (token !== this.initToken) return; // 期间又换世界：丢弃本次结果
      for (const o of outs) if (o.t !== 'ready') this.consume(o);
      this.ready = true;
    }
    this.hb = 0;
  }

  /** Worker 优先；构造失败（老浏览器/严格 CSP）→ 内联 CortexHost（同代码同持久化） */
  private spawn(): void {
    try {
      this.worker = new Worker(new URL('./cortex.worker.ts', import.meta.url), { type: 'module' });
      this.mode = 'worker';
      this.worker.onmessage = (ev: MessageEvent<CxMsgOut>) => {
        const m = ev.data;
        if (!m || typeof m !== 'object' || !('t' in m)) return;
        if (m.t === 'ready') {
          this.ready = true;
          this.send({ t: 'config', learning: this.config.on, sigmaScale: this.config.sigmaScale, diffusion: this.config.diffusion });
          this.requestSnapshot();
        } else {
          this.consume(m);
        }
      };
      this.worker.onerror = () => {
        // Worker 挂了（极罕见）：切内联回退，世界照跑
        this.worker?.terminate();
        this.worker = null;
        void this.fallbackInline();
      };
    } catch {
      void this.fallbackInline();
    }
  }

  private async fallbackInline(): Promise<void> {
    if (this.worker || this.host) return;
    this.mode = 'inline';
    const db = await openCxDb();
    this.host = new CortexHost(db ? idbPersist(db) : null);
    this.host.setKernel(await loadCxKernel(CX_KERNEL_URL));
    if (this.worldKey) await this.reinit(this.worldKey, []);
  }

  private send(msg: CxMsgIn): void {
    if (this.worker) {
      if (msg.t === 'infer') this.worker.postMessage(msg, [msg.x.buffer]);
      else this.worker.postMessage(msg);
    } else if (this.host) {
      const out = this.host.handle(msg);
      void (out instanceof Promise ? out.then((l) => l.forEach((m) => this.consume(m))) : out.forEach((m) => this.consume(m)));
    }
  }

  // ---------------- 心跳 ----------------
  heartbeat(eng: GameEngine): void {
    if (typeof window === 'undefined') return;
    if (!this.config.on) return;
    const worldKey = `w${eng.seed}`;
    if (worldKey !== this.worldKey) {
      void this.reinit(worldKey, civSeedsOf(eng));
      return;
    }
    if (!this.ready) return;
    this.hb++;
    const { civs, ctx } = collectMetrics(eng);
    const year = ctx.yearF;
    // ② 奖励包：全部存活文明差分记账（首心跳只建基线）
    const prevMap = this.prev;
    if (prevMap.size > 0) {
      const ids: number[] = [];
      const rs: number[] = [];
      const vs: number[] = [];
      for (const m of civs.values()) {
        const p = prevMap.get(m.id);
        if (!p) continue;
        ids.push(m.id);
        rs.push(rewardOf(m, p));
        vs.push(this.lastValues.get(m.id) ?? 0);
      }
      if (ids.length > 0) {
        // 世界相对化（v3）：减去其余文明平均成绩的一半——丰年普涨 / 灾年普跌是环境所致，
        // 不是网络的功劳；只留「比同期邻居经营得更好」的那部分作为演化信号
        if (ids.length > 1) {
          const total = rs.reduce((a, b) => a + b, 0);
          for (let i = 0; i < rs.length; i++) rs[i] -= 0.5 * ((total - rs[i]) / (rs.length - 1));
        }
        this.send({ t: 'reward', ids: Int32Array.from(ids), r: Float32Array.from(rs), v: Float32Array.from(vs) });
      }
    }
    this.prev = civs;
    // ④ 新王国注册 / 灭亡国卸载（增量：文明名单无变化时零消息）
    const fresh: CxCivSeed[] = [];
    const aliveIds: number[] = [];
    for (const c of eng.civs) {
      if (!c.alive) continue;
      aliveIds.push(c.id);
      if (!this.known.has(c.id)) {
        const b = eng.defaultBrainOf(c);
        fresh.push({ id: c.id, seed: seedOf(worldKey, c.id), instinct: [b.war, b.build, b.farm, b.trade, b.sea, b.faith], born: Math.floor(year), race: c.race });
      }
    }
    if (fresh.length > 0) this.send({ t: 'ensure', civs: fresh });
    const gone: number[] = [];
    for (const id of this.known) if (!civs.has(id) || !civs.get(id)!.alive) gone.push(id);
    if (gone.length > 0) this.send({ t: 'drop', ids: gone });
    this.known = new Set(aliveIds);
    // ③ 推理包：活跃集调度（交战国/到期国每心跳；其余轮转；面板开=全量）
    const active: number[] = [];
    const feats = new Float32Array(aliveIds.length * CX_IN);
    let n = 0;
    for (const m of civs.values()) {
      if (!m.alive || m.pop < 8) continue;
      const due = year - (this.lastAdvanceYear.get(m.id) ?? year) >= CX_GEN_YEARS;
      const hot = m.atWarCount > 0 || due || m.occLose > 0;
      if (hot || this.fullRefresh || (this.hb + m.id) % 3 === 0) {
        featuresOf(m, ctx, prevMap.get(m.id), feats, n * CX_IN);
        const lp = this.lastPol.get(m.id);
        cxWriteContext(feats, n * CX_IN, lp?.persona, lp?.directive);
        active.push(m.id);
        n++;
      }
    }
    if (n > 0) {
      this.send({ t: 'infer', ids: Int32Array.from(active), x: feats.subarray(0, n * CX_IN).slice() });
    }
    // ⑤ 世代到期结算
    const dueIds: number[] = [];
    for (const id of aliveIds) {
      const m = civs.get(id)!;
      if (m.pop < 15) continue;
      const last = this.lastAdvanceYear.get(id);
      if (last == null) {
        this.lastAdvanceYear.set(id, year);
        continue;
      }
      if (year - last >= CX_GEN_YEARS) {
        dueIds.push(id);
        this.lastAdvanceYear.set(id, year);
      }
    }
    if (dueIds.length > 0) {
      this.advancedSent++;
      this.send({ t: 'advance', ids: Int32Array.from(dueIds), year: Math.floor(year) });
    }
    // ⑥ 周期事务
    if (this.hb % SNAP_EVERY === 0) this.requestSnapshot();
    if (this.hb % SAVE_EVERY === 0) void this.forceSave();
  }

  // ---------------- 决策落地 ----------------
  private consume(m: CxMsgOut): void {
    switch (m.t) {
      case 'decisions': {
        const eng = currentEngine();
        if (!eng) return;
        for (let k = 0; k < m.ids.length; k++) {
          const id = m.ids[k];
          const pol = decodePolicy(m.y.subarray(k * CX_OUT, k * CX_OUT + CX_OUT));
          this.lastValues.set(id, pol.value);
          this.lastPol.set(id, { persona: [pol.persona.war, pol.persona.build, pol.persona.farm, pol.persona.trade, pol.persona.sea, pol.persona.faith], directive: pol.directive === 'none' ? 0 : CX_DIRECTIVES.indexOf(pol.directive) });
          this.applyPersona(eng, id, pol);
          this.applyDirective(eng, id, pol);
        }
        break;
      }
      case 'advanced': {
        const eng = currentEngine();
        if (!eng) return;
        for (const e of m.events) {
          const c = eng.civs[e.id];
          if (!c?.alive) continue;
          if (e.note === 'revolt') {
            eng.addEvent('brain', `「${c.name}」皮层革新：旧策尽废，回归种族本能重开演化（第 ${e.gen} 代）`, { colorHex: c.colorHex, x: eng.civCenterX(c), y: eng.civCenterY(c) });
          } else if (e.note === 'adopt' && e.gen % 10 === 0) {
            eng.addEvent('brain', `「${c.name}」皮层第 ${e.gen} 代收编：适应度 ${e.fit >= 0 ? '+' : ''}${e.fit.toFixed(2)}，变异常宽 σ=${e.sigma.toFixed(3)}`, { colorHex: c.colorHex, x: eng.civCenterX(c), y: eng.civCenterY(c) });
          }
        }
        break;
      }
      case 'snap':
        this.snap = m.snap;
        for (const fn of this.listeners) fn();
        break;
      default:
        break;
    }
  }

  /** 人格落地：漂移超门槛才写；外脑（LLM 中枢）决策窗口内让位 */
  private applyPersona(eng: GameEngine, id: number, pol: ReturnType<typeof decodePolicy>): void {
    const c = eng.civs[id];
    if (!c?.alive) return;
    const br = c.brain;
    if (br?.src === 'ai' && typeof br.noteYear === 'number' && eng.yearF - br.noteYear < LLM_WINDOW_YEARS) return; // 外脑刚决断：让它说完
    const cur = eng.brainOf(c);
    const p = pol.persona;
    const keys = ['war', 'build', 'farm', 'trade', 'sea', 'faith'] as const;
    let moved = false;
    for (const k of keys) if (Math.abs(p[k] - cur[k]) > PERSONA_EPS) moved = true;
    if (!moved) return;
    eng.setCivBrain(id, p, undefined, 'cortex');
  }

  /** 谕令落地：置信 ≥0.55 且冷却 8 游戏年；'none' 不动作（谕令自带 10 年时效自然过期） */
  private applyDirective(eng: GameEngine, id: number, pol: ReturnType<typeof decodePolicy>): void {
    const c = eng.civs[id];
    if (!c?.alive || pol.directive === 'none' || pol.directiveP < DIRECTIVE_CONF) return;
    if (eng.yearF - (this.lastDirectiveYear.get(id) ?? -999) < DIRECTIVE_CD) return;
    if (eng.activeCivDirective(id) === pol.directive) return;
    if (eng.setCivDirective(id, pol.directive)) this.lastDirectiveYear.set(id, eng.yearF);
  }

  private requestSnapshot(): void {
    if (!this.ready) return;
    this.send({ t: 'snapshot' });
  }

  /** 页面隐藏/beforeunload：尽力落盘 */
  onHidden(): void {
    if (this.config.on) void this.forceSave();
  }
}

/** 引擎指针由 Driver 注入（client 不 import gameStore，避免环） */
let engineRef: GameEngine | null = null;
export function setEngineRef(eng: GameEngine | null): void {
  engineRef = eng;
}
function currentEngine(): GameEngine | null {
  return engineRef;
}

/** QA 调试口：透视客户端心跳内部状态（agent-browser / 控制台用） */
function installDebugHandle(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as Record<string, unknown>;
  w.__wbCortex = {
    get state() {
      return {
        mode: cortexClient.mode,
        ready: (cortexClient as unknown as { ready: boolean }).ready,
        worldKey: (cortexClient as unknown as { worldKey: string }).worldKey,
        hb: (cortexClient as unknown as { hb: number }).hb,
        known: [...(cortexClient as unknown as { known: Set<number> }).known],
        lastAdvanceYear: Object.fromEntries((cortexClient as unknown as { lastAdvanceYear: Map<number, number> }).lastAdvanceYear),
        advancedSent: (cortexClient as unknown as { advancedSent: number }).advancedSent,
        snapshot: cortexClient.getSnapshot()?.totalGens ?? -1,
      };
    },
  };
}
installDebugHandle();

/** 全部存活文明 → 皮层种子（本能 = 种族底色人格六维） */
function civSeedsOf(eng: GameEngine): CxCivSeed[] {
  const worldKey = `w${eng.seed}`;
  const out: CxCivSeed[] = [];
  for (const c of eng.civs) {
    if (!c.alive) continue;
    const b = eng.defaultBrainOf(c);
    out.push({ id: c.id, seed: seedOf(worldKey, c.id), instinct: [b.war, b.build, b.farm, b.trade, b.sea, b.faith], born: 0, race: c.race });
  }
  return out;
}

export const cortexClient = new CortexClient();
