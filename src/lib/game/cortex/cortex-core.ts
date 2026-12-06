// ============ 文明皮层 · 演化宿主（CortexHost v5 Hyperion RSI） ============
// 传输无关的「大脑银行」：持有全部文明的网络实例，承载完整演化账本——
//   · (1+1)-ES 自适应进化：候选网络执政一整个「世代」（若干游戏年），
//     期末适应度对比父代基线（EMA），优则收编（adopt）、劣则废弃（reject）
//   · 1/5 成功法则：每 10 代校正一次变异步长 σ（目标成功率 20%）
//   · 停滞逃逸与「文明革新」：长期无进展 → σ 脉冲放大；仍无进展 → 从本能重新开始
//   · 文明交流（集体学习）：底部文明小概率借鉴顶部文明权重再变异（可开关）
//   · value 头的演化压力：|自我评估 − 适应度EMA| 计入奖励——自我认知必须诚实
//
// v1.14.0 神经智能体超级升级——RSI（递归自我改进）四件套：
//   · 基础模型预载：新文明隐藏层预载 rust-trainer 超大量后训练的治国先验
//     （42007 参数基础模型；人格偏置仍生于种族本能——认知与本能分层）
//   · 元参数演化（learning-to-learn）：每文明自调 [αv, βpi, 熵, 好奇心, 洞察增益]
//     五维元参数——世代结算按进展收编/回滚（改进的学习器产出更强的改进：递归）
//   · 洞察方向 EMA（经验的复利）：收编时把奏效的变异方向 EMA 进洞察向量；
//     后续变异沿洞察方向强化探索——成功不再是一次性事件
//   · 好奇心内在奖励：世界模型头预测下一心跳核心国情，预测误差经元好奇心权重
//     调制成内在奖励（适度惊奇驱动探索，过度混乱受罚）；世界模型由在线 AC
//     与回放持续训练——一个持续建模自己世界的「灵魂」
//   · 优先经验回放：|δ| 越大的转移越优先重学（样本效率：TD 误差优先）
//
// 被 cortex.worker.ts（Worker 模式）与 cortex-client.ts（内联回退模式）共用，
// 也在 scripts/cortex-test.ts（Node）中直跑——三端同一份账本，禁止分叉。
import {
  AC_ALPHA_V_DEFAULT,
  AC_BETA_PI_DEFAULT,
  AC_ENT_DEFAULT,
  AC_WM_W_DEFAULT,
  CX_ARCH_VERSION,
  CX_IN,
  CX_NDIR,
  CX_O_W4,
  CX_OUT,
  CX_PARAMS,
  CX_WM_IDX,
  CX_WM_N,
  CX_SV_TAU,
  cxACUpdate,
  cxAdaptSigma,
  cxForward,
  cxInit,
  cxMutate,
  cxSigmaInit,
  cxValid,
  makeScratch,
  mulberry32,
  type AcHyper,
  type CxScratch,
  type Rng,
} from './nn';
import { foundationWeights } from './foundation-loader';
import type { CxKernel } from './cx-kernel';

// ---------------- 演化超参（「终版数值，禁止随手调整」——同项目惯例） ----------------
/** σ 初始值（权重尺度） */
export const CX_SIGMA0 = 0.08;
/** σ 钳制域（× 用户倍率前的绝对域） */
export const CX_SIGMA_MIN = 0.008;
export const CX_SIGMA_MAX = 0.25;
/** 1/5 法则校正周期（代）与增益（1.22^±1 ≈ 目标成功率 20% 的经典增益） */
export const CX_ADAPT_EVERY = 10;
export const CX_ADAPT_GAIN = 1.22;
/** 适应度基线（父代锚点）：收编时上跳 0.6、拒绝时缓慢下探 0.08（跟随环境退化，不追逐单个坏候选） */
export const CX_FIT_JUMP = 0.6;
export const CX_FIT_DRIFT = 0.08;
/** 噪声裕量门：接受需超出基线 margin = 0.8×噪声带宽（带宽 = |fit−基线| 的 EMA）。
 *  k=0.8 ≈ P(Z>0.8) ≈ 21% 基线接受率——与 1/5 法则同频：真有改进空间时接受率升破 20%
 *  → σ 放大探索；接近最优时跌破 20% → σ 收缩；噪声永远打不穿裕量门（防漂移） */
export const CX_MARGIN_K = 0.8;
/** 停滞多少代触发 σ 脉冲 / 精英回滚 / 革新（革新 = 人格重置回本能，隐层认知保留） */
export const CX_STAG_PULSE = 24;
/** v2 精英记忆回滚门槛：长期无进展 → 回滚到历史最优权重再探索（演化只进不退） */
export const CX_STAG_ELITE = 36;
export const CX_STAG_REVOLT = 72;
/** value 头诚实惩罚系数（奖励中扣除） */
export const CX_VALUE_PENALTY = 0.08;
/** 文明交流：触发概率 / 借鉴后 σ 放大 */
export const CX_DIFFUSE_P = 0.08;
export const CX_DIFFUSE_SIGMA_MUL = 1.5;
/** 适应度历史保留长度（面板 sparkline） */
export const CX_HIST_LEN = 40;
/** v4.1 经验回放缓冲（#113 遗留池③）：每文明转移环形账本容量 / 起播门槛 / 每心跳回放样本数。
 *  v5 优先化：|δ| 加权抽样（(prio+ε)^0.6 比例采样——TD 误差大的转移优先重学）。
 *  off-policy 比率校正（内核内建 clamp [0.25,4]）罩住跨世代回放；v(s') 以现权重重估。 */
export const CX_REPLAY_LEN = 48;
export const CX_REPLAY_MIN = 6;
export const CX_REPLAY_K = 3;
export const CX_REPLAY_PRIORITY_A = 0.6; // 优先级指数（0 = 均匀；1 = 全看 |δ|）

// —— v5 RSI 元参数（learning-to-learn：逐文明自调自己的学习机器）——
/** 元参数语义：[0]αv 价值学习率 [1]βpi 策略学习率 [2]ent 熵系数 [3]curi 好奇心权重 [4]exploit 洞察增益 */
export const CX_META_N = 5;
export const CX_META_DEFAULT = [AC_ALPHA_V_DEFAULT, AC_BETA_PI_DEFAULT, AC_ENT_DEFAULT, 0.15, 0.3] as const;
/** 元参数钳制域（学习率类防失控；好奇心/洞察防成瘾） */
export const CX_META_LO = [0.0005, 0.0002, 0.0005, 0.0, 0.0] as const;
export const CX_META_HI = [0.01, 0.008, 0.01, 0.5, 1.2] as const;
/** 元参数变异强度（对数域 τ；世代边界一次） */
export const CX_META_TAU = [0.2, 0.2, 0.2, 0.3, 0.3] as const;
/** 好奇心内在奖励形（适度惊奇驱动，过度混乱受罚）：rInt = curi×(2·me − 4·me²) */
export const CX_CURI_SHAPE = { a: 2.0, b: 4.0 } as const;

/** 回放样本（转移的完整快照：s / s' / a / log π_old(a|s) / r / 优先级） */
interface CxReplayT {
  x: Float32Array;
  xn: Float32Array;
  a: number;
  logp: number;
  r: number;
  /** 优先级 = 最近一次更新该转移时的 |δ|（v5 优先化回放） */
  prio: number;
}

// ---------------- 消息协议（client ↔ host；typed-array 载荷走 Transferable） ----------------
export interface CxCivSeed {
  id: number;
  /** 实例随机种子（worldKey 与 civId 派生：同世界同文明可复现） */
  seed: number;
  /** 种族底色人格六维（本能初始化目标） */
  instinct: number[];
  /** 出生年份（存档账本用） */
  born: number;
  /** 种族 id（存档匹配校验：同文明位换种族则丢弃旧权重） */
  race: number;
}
export type CxMsgIn =
  | { t: 'init'; worldKey: string; civs: CxCivSeed[]; wasmUrl?: string }
  | { t: 'ensure'; civs: CxCivSeed[] }
  | { t: 'drop'; ids: number[] }
  | { t: 'infer'; ids: Int32Array; x: Float32Array }
  | { t: 'inferElite'; ids: Int32Array; x: Float32Array }
  | { t: 'reward'; ids: Int32Array; r: Float32Array; v: Float32Array }
  | { t: 'advance'; ids: Int32Array; year: number }
  | { t: 'config'; learning?: boolean; sigmaScale?: number; diffusion?: boolean }
  | { t: 'snapshot' }
  | { t: 'save' }
  | { t: 'reset' };
export type CxMsgOut =
  | { t: 'ready'; loaded: number; fresh: number; degraded: boolean }
  | { t: 'decisions'; ids: Int32Array; y: Float32Array }
  | {
      t: 'advanced';
      events: { id: number; adopted: boolean; fit: number; sigma: number; gen: number; note: 'adopt' | 'reject' | 'pulse' | 'revolt' | 'diffuse' }[];
    }
  | { t: 'snap'; snap: CxSnapshot }
  | { t: 'saved'; ok: boolean; count: number; degraded: boolean };

// ---------------- 面板/神谕快照 ----------------
export interface CxCivSnap {
  id: number;
  gen: number;
  sigma: number;
  /** 适应度 EMA（父代基线；面板横条按全场上/下四分位着色） */
  fit: number;
  value: number;
  adopted: number;
  revolutions: number;
  diffusions: number;
  dormant: boolean;
  learning: boolean;
  persona: { war: number; build: number; farm: number; trade: number; sea: number; faith: number };
  directive: number;
  directiveP: number;
  /** v4 世代内在线 actor-critic：累计学习步数 / |δ| EMA（真·强化学习的实绩账） */
  acN: number;
  acDelta: number;
  /** v4.1 经验回放：累计回放步数 / 缓冲填充度（样本效率的实绩账） */
  acR: number;
  replayFill: number;
  /** v5 RSI 实绩：好奇心累计内在奖励与步数 / 世界模型预测误差 EMA / 元参数快照 / 洞察强度 */
  curiSum: number;
  curiN: number;
  wmErr: number;
  meta: number[];
  insightStrength: number;
  hist: number[];
}
export interface CxSnapshot {
  worldKey: string;
  learning: boolean;
  sigmaScale: number;
  diffusion: boolean;
  degraded: boolean;
  civs: CxCivSnap[];
  /** 全场世代总和 / 推理累计耗时 µs 均摊 */
  totalGens: number;
  inferUs: number;
}

// ---------------- 持久化后端（IndexedDB；Node 测试注入内存实现） ----------------
export interface CxRecord {
  key: string;
  id: number;
  av: number;
  race: number;
  w: Float32Array;
  sigma: number;
  gen: number;
  fit: number;
  adopted: number;
  revolutions: number;
  diffusions: number;
  born: number;
  hist: number[];
  savedAt: number;
  /** v3 逐参数步长向量（缺失 = 旧存档 → 重置为初值） */
  sv?: Float32Array;
  /** v5 RSI 元参数（缺失 = 初值；长度 ≠ CX_META_N = 重置） */
  meta?: number[];
  /** v5 洞察方向向量（缺失 = 零向量） */
  insight?: Float32Array;
}
export interface CxPersist {
  /** 读出该 worldKey 的全部记录（可按前缀扫描后过滤） */
  load(worldKey: string): Promise<CxRecord[]>;
  saveAll(worldKey: string, recs: CxRecord[]): Promise<void>;
  clear(worldKey: string): Promise<void>;
}

// ---------------- 实例账本 ----------------
interface CxInst {
  id: number;
  parent: Float32Array;
  candidate: Float32Array;
  scratch: CxScratch;
  /** 逐参数步长向量（v3；全局 sigma 是它的倍率） */
  sigmaVec: Float32Array;
  /** 上次变异各坐标的标准噪声（收编后自适应的依据） */
  lastNoise: Float32Array;
  sigma: number;
  gen: number;
  /** 父代基线适应度（锚点；比较基准） */
  fitEMA: number;
  /** v2 精英记忆：历史最优权重与共适应度（停滞期回滚目标——演化只进不退） */
  bestW: Float32Array | null;
  bestFit: number;
  /** 噪声带宽估计（|fit−基线| 的 EMA；接受裕量门用） */
  spread: number;
  /** 候选世代内累计奖励 / 累计观察窗数 */
  candReward: number;
  candWindows: number;
  /** 上次决策输出的 value（诚实惩罚用） */
  lastValue: number;
  lastPersona: Float32Array; // 6 维（变更门槛用）
  lastDirective: number;
  /** 谕令 softmax 概率（置信门槛用） */
  lastDirP: number;
  adopted: number;
  revolutions: number;
  diffusions: number;
  /** 自上次收编以来经过的代数（停滞计数） */
  stagnation: number;
  /** 近 CX_ADAPT_EVERY 代收编数（1/5 法则） */
  succWindow: number;
  genWindow: number;
  dormant: boolean;
  learning: boolean;
  born: number;
  hist: number[];
  rng: Rng;
  /** 种族底色本能（革新/重置的回退目标） */
  instinct: number[];
  /** 种族 id（存档匹配校验） */
  race: number;
  /** 本实例最近一次被推理的全局序号（休眠判定） */
  lastSeenSeq: number;
  // —— v4 世代内在线 actor-critic（转移账本：上心跳决策 → 本心跳奖励 + 新态自评）——
  /** 待决转移态 s（上心跳特征包拷贝） */
  pendX: Float32Array | null;
  /** 待决转移的谕令动作 a */
  pendA: number;
  /** 决策时 log π(a|s)（off-policy 比率用） */
  pendLogp: number;
  /** 决策时 v(s)（诊断对照） */
  pendV: number;
  /** 本窗奖励（reward 消息入账；诚实惩罚扣减后） */
  pendR: number;
  /** 转移有效旗（首个心跳只建账不更新） */
  pendW: boolean;
  /** 在线学习累计步数 / |δ| EMA（面板） */
  acN: number;
  acDelta: number;
  // —— v4.1 经验回放缓冲（#113 遗留池③）：在线步完成的转移入环形账本，每心跳抽样重学 ——
  /** 回放环形账本（学习关闭时不积累；世代边界不清空——跨代回放由比率校正罩住） */
  replay: CxReplayT[];
  /** 回放累计步数（面板实绩账：与 acN 分开计——在线步与回放步各自司职） */
  replayN: number;
  // —— v5 RSI：元参数 / 洞察方向 / 世界模型预测 / 好奇心实绩 ——
  /** 元参数 [αv, βpi, ent, curi, exploit]（世代边界演化——learning-to-learn） */
  meta: Float32Array;
  /** 本世代待结算的元参数候选（收编才生效） */
  metaCand: Float32Array;
  /** 洞察方向 EMA（单位化；收编时并入奏效方向——经验的复利） */
  insight: Float32Array;
  /** 决策时世界模型预测（tanh 域 8 维——下心跳与实测对账生好奇心） */
  pendWm: Float32Array;
  /** 好奇心累计入账（面板实绩：内在奖励的总和） */
  curiSum: number;
  curiN: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * 演化宿主。一次实例承载全部文明（推理 µs 级：百文明单心跳 <1ms，
 * 无需每文明一线程——Worker 数量本身是稀缺资源，单舱多网即隔离：
 * 每实例独占权重数组与 RNG，互不共享任何可变状态）。
 */
export class CortexHost {
  readonly insts = new Map<number, CxInst>();
  worldKey = '';
  learning = true;
  sigmaScale = 1;
  diffusion = true;
  degraded = false;
  /** 推理累计 ns / 次数（性能面板） */
  private inferNs = 0;
  private inferN = 0;
  private rng: Rng = mulberry32(0xc0ffee);
  private lastPersist: Promise<unknown> = Promise.resolve();
  private scratch: CxScratch = makeScratch();
  /** Rust/WASM 内核（null = JS 回退路径） */
  kernel: CxKernel | null = null;
  /** 全局推理序号（休眠判定基准） */
  private seq = 0;

  constructor(private persist: CxPersist | null) {}

  /** 接入 Rust/WASM 内核（装载成功后调用；传 null = 退回 JS 路径） */
  setKernel(k: CxKernel | null): void {
    this.kernel = k;
  }

  /** init：装载数据库记录（同世界续演化）+ 新文明本能初始化 */
  async init(worldKey: string, civs: CxCivSeed[]): Promise<CxMsgOut[]> {
    this.worldKey = worldKey;
    this.rng = mulberry32(hashStr(worldKey));
    this.insts.clear();
    let loaded = 0;
    let fresh = 0;
    if (this.persist) {
      try {
        const recs = await this.persist.load(worldKey);
        const byId = new Map(recs.map((r) => [r.id, r]));
        for (const c of civs) {
          const r = byId.get(c.id);
          if (r && r.av === CX_ARCH_VERSION && r.race === c.race && r.w.length === CX_PARAMS && cxValid(r.w)) {
            this.insts.set(c.id, this.instFrom(r, c));
            loaded++;
          }
        }
      } catch {
        this.degraded = true;
      }
    } else {
      this.degraded = true;
    }
    for (const c of civs) {
      if (!this.insts.has(c.id)) {
        this.insts.set(c.id, this.freshInst(c));
        fresh++;
      }
    }
    return [{ t: 'ready', loaded, fresh, degraded: this.degraded }];
  }

  private freshInst(c: CxCivSeed): CxInst {
    const rng = mulberry32((c.seed >>> 0) || 1);
    const parent = cxInit(rng, c.instinct, foundationWeights());
    const instinct = Array.from(c.instinct, (v) => (Number.isFinite(v) ? Math.min(0.95, Math.max(0.05, v)) : 0.5));
    return {
      id: c.id,
      parent,
      candidate: parent.slice(),
      scratch: makeScratch(),
      sigmaVec: cxSigmaInit(),
      lastNoise: new Float32Array(CX_PARAMS),
      sigma: CX_SIGMA0,
      gen: 0,
      fitEMA: 0,
      bestW: null,
      bestFit: -Infinity,
      spread: 0.05,
      candReward: 0,
      candWindows: 0,
      lastValue: 0,
      lastPersona: new Float32Array([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]),
      lastDirective: 0,
      lastDirP: 0,
      adopted: 0,
      revolutions: 0,
      diffusions: 0,
      stagnation: 0,
      succWindow: 0,
      genWindow: 0,
      dormant: false,
      learning: this.learning,
      born: c.born,
      hist: [],
      rng,
      instinct,
      race: c.race,
      lastSeenSeq: 0,
      // v4 在线 actor-critic 转移账本（首心跳只建账不更新）
      pendX: null, pendA: 0, pendLogp: 0, pendV: 0, pendR: 0, pendW: false, acN: 0, acDelta: 0,
      // v4.1 经验回放缓冲（新鲜实例零账本）
      replay: [], replayN: 0,
      // v5 RSI：元参数初值 / 洞察零向量 / 世界模型预测账
      meta: Float32Array.from(CX_META_DEFAULT),
      metaCand: Float32Array.from(CX_META_DEFAULT),
      insight: new Float32Array(CX_PARAMS),
      pendWm: new Float32Array(CX_WM_N),
      curiSum: 0, curiN: 0,
    };
  }

  private instFrom(r: CxRecord, c: CxCivSeed): CxInst {
    // 恢复的实例：候选=父代拷贝（下个世代从存档权重重新变异）
    const inst = this.freshInst(c);
    inst.parent = r.w.slice();
    inst.candidate = r.w.slice();
    inst.sigma = clamp(r.sigma, CX_SIGMA_MIN, CX_SIGMA_MAX);
    inst.gen = r.gen;
    inst.fitEMA = Number.isFinite(r.fit) ? r.fit : 0;
    inst.adopted = r.adopted;
    inst.revolutions = r.revolutions;
    inst.diffusions = r.diffusions;
    inst.born = r.born;
    inst.hist = Array.isArray(r.hist) ? r.hist.slice(-CX_HIST_LEN) : [];
    if (r.sv && r.sv.length === CX_PARAMS && cxValid(r.sv)) inst.sigmaVec = r.sv.slice();
    // v5 RSI 账本恢复（旧档缺失 = 初值）
    if (Array.isArray(r.meta) && r.meta.length === CX_META_N) {
      inst.meta = Float32Array.from(r.meta, (v, k) => clamp(Number.isFinite(v) ? v : CX_META_DEFAULT[k], CX_META_LO[k], CX_META_HI[k]));
      inst.metaCand = inst.meta.slice();
    }
    if (r.insight && r.insight.length === CX_PARAMS && cxValid(r.insight)) inst.insight = r.insight.slice();
    return inst;
  }

  /** 主消息入口（同步部分；init/save 返回 Promise 由调用方决定何时发起） */
  handle(msg: CxMsgIn): CxMsgOut[] | Promise<CxMsgOut[]> {
    switch (msg.t) {
      case 'ensure': {
        for (const c of msg.civs) if (!this.insts.has(c.id)) this.insts.set(c.id, this.freshInst(c));
        return [];
      }
      case 'drop': {
        for (const id of msg.ids) this.insts.delete(id);
        return [];
      }
      case 'infer':
        return [this.infer(msg.ids, msg.x, false)];
      case 'inferElite':
        return [this.infer(msg.ids, msg.x, true)];
      case 'reward':
        this.reward(msg.ids, msg.r, msg.v);
        return [];
      case 'advance':
        return [this.advance(msg.ids)];
      case 'config': {
        if (typeof msg.learning === 'boolean') {
          this.learning = msg.learning;
          for (const i of this.insts.values()) i.learning = msg.learning;
        }
        if (typeof msg.sigmaScale === 'number') this.sigmaScale = clamp(msg.sigmaScale, 0.25, 3);
        if (typeof msg.diffusion === 'boolean') this.diffusion = msg.diffusion;
        return [];
      }
      case 'snapshot':
        return [{ t: 'snap', snap: this.snapshot() }];
      case 'save':
        return this.save().then((m) => [m]);
      case 'reset':
        return this.reset().then((m) => [m]);
      default:
        return [];
    }
  }

  /** 推理（候选执政/精英透视；elite=true 用父代权重——QA 与测试看精英策略用） */
  private infer(ids: Int32Array, x: Float32Array, elite = false): CxMsgOut {
    const n = ids.length;
    const y = new Float32Array(n * CX_OUT);
    this.seq++;
    const seq = this.seq;
    const t0 = nowNs();
    if (this.kernel) {
      // Rust/WASM 批量前向：整批一次过线（每文明权重写入内核缓冲区）
      const slots: number[] = [];
      const weights: Float32Array[] = [];
      for (let k = 0; k < n; k++) {
        const inst = this.insts.get(ids[k]);
        if (!inst) continue; // 未注册：留零（client ensure 后即有）
        slots.push(k);
        weights.push(elite ? inst.parent : inst.candidate);
      }
      if (slots.length > 0) {
        const xs = new Float32Array(slots.length * CX_IN);
        for (let j = 0; j < slots.length; j++) xs.set(x.subarray(slots[j] * CX_IN, slots[j] * CX_IN + CX_IN), j * CX_IN);
        const yr = this.kernel.forward(weights, xs);
        for (let j = 0; j < slots.length; j++) {
          const out = yr.subarray(j * CX_OUT, (j + 1) * CX_OUT);
          y.set(out, slots[j] * CX_OUT);
          // 精英透视不改写执政账本（lastValue/lastPersona 保留候选的真实状态）
          if (!elite) this.noteInfer(this.insts.get(ids[slots[j]])!, out, seq, xs.subarray(j * CX_IN, j * CX_IN + CX_IN), this.kernel);
        }
      }
    } else {
      for (let k = 0; k < n; k++) {
        const inst = this.insts.get(ids[k]);
        if (!inst) continue; // 未注册：留零（client ensure 后即有）
        const xk = x.subarray(k * CX_IN, k * CX_IN + CX_IN);
        const out = cxForward(elite ? inst.parent : inst.candidate, xk, inst.scratch);
        y.set(out, k * CX_OUT);
        if (elite) continue; // 精英透视不改写执政账本
        this.noteInfer(inst, out, seq, xk, null);
      }
    }
    // 两个心跳未被推理 → 休眠（client 活跃集调度所数；面板可见）
    for (const inst of this.insts.values()) inst.dormant = seq - inst.lastSeenSeq > 2;
    this.inferNs += nowNs() - t0;
    this.inferN += n;
    return { t: 'decisions', ids, y };
  }

  /** 候选路径的执政账本更新（自我评估 / 人格 / 谕令 / 休眠计时）。
   *  v4：先完成上心跳的在线 actor-critic 转移（δ = pendR + γ·v(s') − v(s)，off-policy
   *  比率校正 + 价值 TD + 熵正则——内核 cx_ac_update / JS 孪生 cxACUpdate），再记新转移。
   *  v4.1：完成的转移入回放缓冲（#113 遗留池③）——缓冲达起播门槛后每心跳抽 K 条重学。
   *  v5：好奇心内在奖励（世界模型预测误差 × 元好奇心权重）并入转移奖励；
   *  AC 超参走元参数（learning-to-learn）；世界模型头由每次更新在线训练；
   *  回放按 |δ| 优先化。 */
  private noteInfer(inst: CxInst, out: ArrayLike<number>, seq: number, x: ArrayLike<number>, kernel: CxKernel | null): void {
    const vNext = Math.tanh(out[14]);
    // —— 完成转移 (s, a, r, s')：世代内在线学习（演化之外的终身学习腿）——
    if (inst.pendW && inst.learning && inst.pendX !== null) {
      // v5 世界模型目标：当前特征包（= 上决策的 s'）核心国情（tanh 域）
      const wmT = new Float32Array(CX_WM_N);
      for (let j = 0; j < CX_WM_N; j++) wmT[j] = Math.tanh((x as ArrayLike<number>)[CX_WM_IDX[j]] / 1.5);
      // v5 好奇心：预测误差 → 内在奖励（适度惊奇 +，过度混乱 −）
      let me = 0;
      let meSq = 0;
      for (let j = 0; j < CX_WM_N; j++) {
        const err = Math.abs(inst.pendWm[j] - wmT[j]);
        me += err;
        meSq += err * err;
      }
      me /= CX_WM_N;
      meSq /= CX_WM_N;
      const rInt = inst.meta[3] * (CX_CURI_SHAPE.a * me - CX_CURI_SHAPE.b * meSq);
      inst.curiSum += rInt;
      inst.curiN++;
      // v5 元超参包（RSI：每文明自己的学习机器由自己调）
      const hyper: AcHyper = { alphaV: inst.meta[0], betaPi: inst.meta[1], ent: inst.meta[2], wmW: AC_WM_W_DEFAULT };
      const backup = inst.candidate.slice(); // 拒绝时回滚（NaN/越界防御）
      const delta = kernel !== null
        ? kernel.acUpdate(inst.candidate, inst.pendX, inst.pendA, inst.pendLogp, inst.pendR + rInt, vNext, hyper, wmT)
        : cxACUpdate(inst.candidate, inst.pendX, inst.scratch, inst.pendA, inst.pendLogp, inst.pendR + rInt, vNext, hyper, wmT);
      if (Number.isFinite(delta)) {
        inst.acN++;
        inst.acDelta = inst.acDelta * 0.9 + Math.abs(delta) * 0.1;
      } else {
        inst.candidate = backup; // 坏步丢弃：权重与账本双回滚
      }
      // v4.1 回放缓冲：完成的转移入环形账本（v5：优先级初值 = 本步 |δ|）
      this.pushReplay(inst, inst.pendX, x, inst.pendA, inst.pendLogp, inst.pendR + rInt, Number.isFinite(delta) ? Math.abs(delta) : 0);
      // v4.1 经验回放：账本达起播门槛 → 每心跳按 |δ| 优先抽 K 条重学（v' 现权重重估）
      if (inst.learning && inst.replay.length >= CX_REPLAY_MIN) this.replayStep(inst);
    }
    inst.lastValue = vNext;
    for (let j = 0; j < 6; j++) inst.lastPersona[j] = out[j];
    inst.lastDirective = argmaxDir(out);
    inst.lastDirP = softmaxPDir(out, inst.lastDirective);
    // —— 记新转移（s', a', ·, ·)：下心跳的 reward 消息补 r ——
    inst.pendX = Float32Array.from(x as ArrayLike<number>);
    inst.pendA = inst.lastDirective;
    inst.pendLogp = Math.log(Math.max(1e-12, inst.lastDirP));
    inst.pendV = vNext;
    inst.pendR = 0;
    inst.pendW = true;
    // v5 世界模型预测入账（下心跳与实测对账生好奇心）
    for (let j = 0; j < CX_WM_N; j++) inst.pendWm[j] = Math.tanh(out[15 + j]);
    inst.dormant = false;
    inst.lastSeenSeq = seq;
  }

  /** v4.1 回放缓冲入账（v5 优先级）：完成的转移快照入环形账本（超容满则海汰最旧） */
  private pushReplay(inst: CxInst, x: ArrayLike<number>, xn: ArrayLike<number>, a: number, logp: number, r: number, prio: number): void {
    if (!inst.learning) return; // 学习关闭 = 学习机械完全不活动（缓冲不积累；重启后从新经验续账）
    if (!Number.isFinite(r)) return; // 坏奖励的转移不入账（NaN 防御与在线步同纪律）
    if (inst.replay.length >= CX_REPLAY_LEN) inst.replay.splice(0, inst.replay.length - CX_REPLAY_LEN + 1);
    inst.replay.push({ x: Float32Array.from(x), xn: Float32Array.from(xn), a, logp, r, prio });
  }

  /** v4.1 经验回放步（v5 优先化）：从环形账本按 |δ| 加权抽 K 条重学（有放回；
   *  (prio+ε)^α 比例采样——TD 误差大的转移优先重学，样本效率内生提升）。
   *  inst.rng 驱动（学习随机性在 Worker 侧，不要求跨路径一致）。内核路径权重只往返一次。
   *  任一样本 NaN → 整批回滚；回放的 |δ| 回写转移优先级（学透的经验自然让位新经验）。 */
  private replayStep(inst: CxInst): void {
    const buf = inst.replay;
    const k = Math.min(CX_REPLAY_K, buf.length);
    if (k <= 0) return;
    // 优先级权重（幂律软化：α=0.6——大幅领先但不饿死低 |δ| 经验）
    const wsum = new Float64Array(buf.length);
    let acc = 0;
    for (let j = 0; j < buf.length; j++) {
      acc += Math.pow(buf[j].prio + 0.02, CX_REPLAY_PRIORITY_A);
      wsum[j] = acc;
    }
    const pick = () => {
      const v = inst.rng() * acc;
      for (let j = 0; j < buf.length; j++) if (v <= wsum[j]) return j;
      return buf.length - 1;
    };
    const xs = new Float32Array(k * CX_IN);
    const xns = new Float32Array(k * CX_IN);
    const as = new Int32Array(k);
    const lps = new Float32Array(k);
    const rs = new Float32Array(k);
    const picks: number[] = [];
    for (let j = 0; j < k; j++) {
      const pi = pick();
      picks.push(pi);
      const t = buf[pi];
      xs.set(t.x, j * CX_IN);
      xns.set(t.xn, j * CX_IN);
      as[j] = t.a;
      lps[j] = t.logp;
      rs[j] = t.r;
    }
    const hyper: AcHyper = { alphaV: inst.meta[0], betaPi: inst.meta[1], ent: inst.meta[2], wmW: AC_WM_W_DEFAULT };
    const backup = inst.candidate.slice();
    const deltas = this.kernel !== null
      ? this.kernel.replayBatch(inst.candidate, xs, xns, as, lps, rs, hyper)
      : cxReplayBatchJs(inst.candidate, inst.scratch, xs, xns, as, lps, rs, hyper);
    let ok = true;
    for (let j = 0; j < k; j++) {
      if (!Number.isFinite(deltas[j])) { ok = false; break; }
    }
    if (ok) {
      inst.replayN += k;
      // 优先级回写：|δ| 更新该转移的优先级（学透 → 衰减 → 让位）
      for (let j = 0; j < k; j++) {
        const t = buf[picks[j]];
        if (t) t.prio = Math.abs(deltas[j]);
      }
      inst.acDelta = inst.acDelta * 0.85 + avgAbs(deltas) * 0.15; // |δ| EMA 同账（健康度统一口径）
    } else {
      inst.candidate = backup; // 坏批整批丢弃：权重回滚
    }
  }

  /** 奖励入账（r = 本窗适应度；v = 本窗开始时网络的自我评估）。
   *  v4：同额进入在线学习账（pendR）——下心跳 infer 完成转移 (s,a,r,s')。 */
  private reward(ids: Int32Array, r: Float32Array, v: Float32Array): void {
    for (let k = 0; k < ids.length; k++) {
      const inst = this.insts.get(ids[k]);
      if (!inst) continue;
      const honest = CX_VALUE_PENALTY * Math.abs(v[k] - clamp(inst.fitEMA, -1.5, 1.5));
      inst.candReward += r[k] - honest;
      inst.candWindows++;
      inst.pendR = r[k] - honest; // v4 在线 actor-critic 的转移奖励
    }
  }

  // ---------------- 世代结算（(1+1)-ES + 1/5 法则 + 停滞逃逸 + 交流） ----------------
  private advance(ids: Int32Array): CxMsgOut {
    const events: Extract<CxMsgOut, { t: 'advanced' }>['events'] = [];
    // 排行（文明交流的供体池）
    const ranked = [...this.insts.values()].filter((i) => ids.includes(i.id)).sort((a, b) => b.fitEMA - a.fitEMA);
    for (const inst of ranked) {
      if (!inst.learning) continue;
      const fit = inst.candWindows > 0 ? inst.candReward / inst.candWindows : 0;
      inst.hist.push(Math.round(fit * 1000) / 1000);
      if (inst.hist.length > CX_HIST_LEN) inst.hist.shift();
      let note: 'adopt' | 'reject' | 'pulse' | 'revolt' | 'diffuse' = 'reject';
      // 噪声裕量门：须超出父代锚点 CX_MARGIN_K×噪声带宽才算真改进（防「打赢近期平均即收编」的漂移病态）
      const margin = CX_MARGIN_K * inst.spread + 0.01;
      const better = fit > inst.fitEMA + margin;
      if (better && cxValid(inst.candidate)) {
        inst.parent = inst.candidate;
        // v3 逐参数步长自适应：本次奏效的变异里，大步坐标放大、小步坐标收缩
        if (this.kernel) this.kernel.adapt(inst.sigmaVec, inst.lastNoise);
        else cxAdaptSigma(inst.sigmaVec, inst.lastNoise, CX_SV_TAU);
        // v5 RSI 闭环：收编 → 元参数候选生效（learning-to-learn）+ 洞察方向 EMA 并入
        // （奏效的变异方向成为下一次探索的先验——成功不再是一次性事件）
        inst.meta = inst.metaCand.slice();
        let inNorm = 0;
        for (let k = 0; k < CX_PARAMS; k++) {
          inst.insight[k] = inst.insight[k] * 0.85 + inst.lastNoise[k] * 0.15;
          inNorm += inst.insight[k] * inst.insight[k];
        }
        if (inNorm > 1e-12) {
          inNorm = Math.sqrt(inNorm);
          for (let k = 0; k < CX_PARAMS; k++) inst.insight[k] /= inNorm;
        }
        inst.adopted++;
        inst.stagnation = 0;
        inst.succWindow++;
        inst.fitEMA = fit * CX_FIT_JUMP + inst.fitEMA * (1 - CX_FIT_JUMP); // 锚点上跳：新父代成绩即新基准
        // v2 精英记忆：历史最优同步（演化只进不退的锚）
        if (inst.fitEMA > inst.bestFit) {
          inst.bestFit = inst.fitEMA;
          inst.bestW = inst.parent.slice();
        }
        note = 'adopt';
      } else {
        // 缓慢下探（环境退化跟随）：不追逐单个坏候选，只认系统性下滑
        inst.fitEMA = inst.fitEMA * (1 - CX_FIT_DRIFT) + Math.min(fit, inst.fitEMA) * CX_FIT_DRIFT;
        inst.stagnation++;
        // v5 RSI：拒绝 → 元参数候选回滚（退化的学习器不保留）+ 洞察缓慢遗忘（过时经验让位）
        inst.metaCand = inst.meta.slice();
        for (let k = 0; k < CX_PARAMS; k++) inst.insight[k] *= 0.98;
      }
      // 噪声带宽更新（在基线更新之后度量当代残差）
      inst.spread = Math.max(0.02, inst.spread * 0.7 + Math.abs(fit - inst.fitEMA) * 0.3);
      inst.gen++;
      inst.genWindow++;
      // 1/5 法则：整窗校正 σ
      if (inst.genWindow >= CX_ADAPT_EVERY) {
        const rate = inst.succWindow / inst.genWindow;
        const mul = rate > 0.2 ? CX_ADAPT_GAIN : rate < 0.2 ? 1 / CX_ADAPT_GAIN : 1;
        inst.sigma = clamp(inst.sigma * mul, CX_SIGMA_MIN, CX_SIGMA_MAX);
        inst.succWindow = 0;
        inst.genWindow = 0;
      }
      // 停滞逃逸 → σ 脉冲
      if (inst.stagnation > 0 && inst.stagnation % CX_STAG_PULSE === 0) {
        inst.sigma = clamp(inst.sigma * 2.2, CX_SIGMA_MIN, CX_SIGMA_MAX);
        note = 'pulse';
      }
      // v2 精英记忆回滚：长期僵滞且手握历史最优 → 回滚最优权重再探索（不丢全部积累）
      if (inst.stagnation > 0 && inst.stagnation % CX_STAG_ELITE === 0 && inst.bestW && inst.bestFit > inst.fitEMA + 0.05) {
        inst.parent = inst.bestW.slice();
        inst.fitEMA = inst.bestFit;
        inst.sigma = clamp(inst.sigma * 1.6, CX_SIGMA_MIN, CX_SIGMA_MAX);
        note = 'pulse';
      }
      /** 生成下一代候选：全局 σ/σ0 × 用户倍率作逐参数步长的倍率；Rust 内核优先。
       *  v5 RSI：变异沿洞察方向强化（exploit 元参数控制增益——成功方向的经验复利）。 */
      const nextCandidate = (src: Float32Array): Float32Array => {
        const scale = clamp((inst.sigma / CX_SIGMA0) * this.sigmaScale, 0.02, 6);
        if (this.kernel) {
          const r = this.kernel.mutate(src, inst.sigmaVec, scale, inst.insight, inst.meta[4], inst.rng);
          inst.lastNoise.set(r.noise);
          return r.w;
        }
        return cxMutate(src, inst.sigmaVec, scale, inst.rng, inst.lastNoise, inst.insight, inst.meta[4]);
      };
      /** v5 RSI 元参数候选：世代边界对数域变异（收编才生效——learning-to-learn 的
       *  (1+1)-ES：改进的学习器被保留，退化的被回滚；递归自我改进的闭环）。 */
      const metaMutate = () => {
        const m = inst.meta.slice();
        for (let k = 0; k < CX_META_N; k++) {
          m[k] = clamp(m[k] * Math.exp(CX_META_TAU[k] * gaussLike(inst.rng)), CX_META_LO[k], CX_META_HI[k]);
        }
        inst.metaCand = m;
      };
      metaMutate();
      // 文明革新：长期僵死 → 人格重置回种族本能，隐层认知保留（世代账本保留）
      if (inst.stagnation >= CX_STAG_REVOLT) {
        const seed = (Math.floor(this.rng() * 0xffffffff) ^ inst.id) >>> 0;
        const born = this.freshInst({ id: inst.id, seed, instinct: inst.instinct, born: inst.born, race: inst.race });
        // 认知保留：隐藏干线（W1..W3/B3）沿用旧权重，仅输出层（W4/B4）重置回本能
        born.parent.set(inst.parent.subarray(0, CX_O_W4), 0);
        born.candidate = born.parent.slice();
        born.gen = inst.gen;
        born.revolutions = inst.revolutions + 1;
        born.sigma = clamp(inst.sigma, 0.06, 0.15);
        born.hist = inst.hist;
        born.sigmaVec = inst.sigmaVec; // 步长地形是学来的：人格重置不丢
        this.insts.set(inst.id, born);
        events.push({ id: inst.id, adopted: false, fit, sigma: born.sigma, gen: born.gen, note: 'revolt' });
        continue;
      }
      // 文明交流（集体学习）：底部文明小概率借鉴顶部文明
      if (this.diffusion && ranked.length >= 6 && inst.fitEMA < ranked[Math.floor(ranked.length * 0.6)].fitEMA && this.rng() < CX_DIFFUSE_P) {
        const donor = ranked[Math.floor(this.rng() * Math.max(1, Math.floor(ranked.length * 0.3)))];
        if (donor && donor.id !== inst.id) {
          inst.parent = nextCandidate(donor.parent);
          // v5 交流升级：连洞察方向一起借鉴（文化的复利传播）
          let dn = 0;
          for (let k = 0; k < CX_PARAMS; k++) {
            inst.insight[k] = inst.insight[k] * 0.6 + donor.insight[k] * 0.4;
            dn += inst.insight[k] * inst.insight[k];
          }
          if (dn > 1e-12) {
            dn = Math.sqrt(dn);
            for (let k = 0; k < CX_PARAMS; k++) inst.insight[k] /= dn;
          }
          inst.diffusions++;
          inst.sigma = clamp(inst.sigma, CX_SIGMA_MIN, CX_SIGMA_MAX);
          note = 'diffuse';
        }
      }
      inst.candidate = nextCandidate(inst.parent);
      inst.candReward = 0;
      inst.candWindows = 0;
      events.push({ id: inst.id, adopted: note === 'adopt', fit, sigma: inst.sigma, gen: inst.gen, note });
    }
    return { t: 'advanced', events };
  }

  // ---------------- 快照 ----------------
  snapshot(): CxSnapshot {
    const civs: CxCivSnap[] = [];
    let totalGens = 0;
    for (const i of this.insts.values()) {
      totalGens += i.gen;
      // 解码当前人格（从 lastPersona logits）
      const p = { war: 0, build: 0, farm: 0, trade: 0, sea: 0, faith: 0 };
      const keys = ['war', 'build', 'farm', 'trade', 'sea', 'faith'] as const;
      for (let j = 0; j < 6; j++) p[keys[j]] = Math.round((0.05 + 0.9 * sig(i.lastPersona[j])) * 100) / 100;
      civs.push({
        id: i.id,
        gen: i.gen,
        sigma: Math.round(i.sigma * 1000) / 1000,
        fit: Math.round(i.fitEMA * 1000) / 1000,
        value: Math.round(i.lastValue * 100) / 100,
        adopted: i.adopted,
        revolutions: i.revolutions,
        diffusions: i.diffusions,
        dormant: i.dormant,
        learning: i.learning,
        persona: p,
        directive: i.lastDirective,
        directiveP: i.lastDirP,
        acN: i.acN,
        acDelta: Math.round(i.acDelta * 1000) / 1000,
        acR: i.replayN,
        replayFill: i.replay.length,
        curiSum: Math.round(i.curiSum * 1000) / 1000,
        curiN: i.curiN,
        wmErr: Math.round((i.curiN > 0 ? i.curiSum / Math.max(1, i.curiN) : 0) * 1000) / 1000,
        meta: Array.from(i.meta, (v) => Math.round(v * 10000) / 10000),
        insightStrength: Math.round(insightStrength(i.insight) * 1000) / 1000,
        hist: i.hist.slice(-CX_HIST_LEN),
      });
    }
    civs.sort((a, b) => b.fit - a.fit);
    return {
      worldKey: this.worldKey,
      learning: this.learning,
      sigmaScale: this.sigmaScale,
      diffusion: this.diffusion,
      degraded: this.degraded,
      civs,
      totalGens,
      inferUs: this.inferN > 0 ? (this.inferNs / this.inferN) / 1000 : 0,
    };
  }

  // ---------------- 持久化 ----------------
  async save(): Promise<CxMsgOut> {
    if (!this.persist) return { t: 'saved', ok: false, count: 0, degraded: true };
    const recs: CxRecord[] = [];
    for (const i of this.insts.values()) {
      recs.push({
        key: `${this.worldKey}#${i.id}`,
        id: i.id,
        av: CX_ARCH_VERSION,
        race: i.race,
        w: i.parent,
        sigma: i.sigma,
        gen: i.gen,
        fit: i.fitEMA,
        adopted: i.adopted,
        revolutions: i.revolutions,
        diffusions: i.diffusions,
        born: i.born,
        hist: i.hist,
        sv: i.sigmaVec,
        meta: Array.from(i.meta),
        insight: i.insight,
        savedAt: Date.now(),
      });
    }
    try {
      await (this.lastPersist = this.persist.saveAll(this.worldKey, recs));
      return { t: 'saved', ok: true, count: recs.length, degraded: false };
    } catch {
      this.degraded = true;
      return { t: 'saved', ok: false, count: 0, degraded: true };
    }
  }

  private async reset(): Promise<CxMsgOut> {
    const seeds: CxCivSeed[] = [];
    for (const i of this.insts.values()) seeds.push({ id: i.id, seed: seedOf(this.worldKey, i.id), instinct: i.instinct, born: i.born, race: i.race });
    if (this.persist) {
      try {
        await (this.lastPersist = this.persist.clear(this.worldKey));
      } catch {
        this.degraded = true;
      }
    }
    this.insts.clear();
    for (const s of seeds) this.insts.set(s.id, this.freshInst(s));
    return { t: 'snap', snap: this.snapshot() };
  }

  /** 等待在途持久化落盘（beforeunload 用） */
  flush(): Promise<unknown> {
    return this.lastPersist;
  }
}

// ---------------- 小工具 ----------------
/** 洞察向量强度（L2 范数——0 = 无洞察积累，1 = 满配准） */
function insightStrength(insight: Float32Array): number {
  let s = 0;
  for (let k = 0; k < insight.length; k++) s += insight[k] * insight[k];
  return Math.sqrt(s);
}

/** |δ| 批均值（回放步的 |δ| EMA 输入） */
function avgAbs(xs: Float32Array): number {
  let s = 0;
  for (let j = 0; j < xs.length; j++) s += Math.abs(xs[j]);
  return xs.length > 0 ? s / xs.length : 0;
}

/** v4.1 JS 回退路径的回放批（与内核 replayBatch 同语义：v' 现权重重估 + off-policy 校正 + NaN 前拒绝） */
function cxReplayBatchJs(w: Float32Array, s: CxScratch, xs: Float32Array, xns: Float32Array, as: Int32Array, lps: Float32Array, rs: Float32Array, hyper: AcHyper): Float32Array {
  const k = as.length;
  const deltas = new Float32Array(k);
  const wmT = new Float32Array(CX_WM_N);
  for (let j = 0; j < k; j++) {
    const outN = cxForward(w, xns.subarray(j * CX_IN, j * CX_IN + CX_IN), s);
    const vNext = Math.tanh(outN[14]);
    // 世界模型目标：后继态核心国情（tanh 域——回放同样训练世界模型）
    for (let u = 0; u < CX_WM_N; u++) wmT[u] = Math.tanh(xns[j * CX_IN + CX_WM_IDX[u]] / 1.5);
    deltas[j] = cxACUpdate(w, xs.subarray(j * CX_IN, j * CX_IN + CX_IN), s, as[j], lps[j], rs[j], vNext, hyper, wmT);
  }
  return deltas;
}

function sig(z: number): number {
  return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
}
function argmaxDir(out: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < CX_NDIR; i++) if (out[6 + i] > out[6 + best]) best = i;
  return best;
}
/** 谕令 softmax 概率（取第 k 项；谕令头 = 输出 6..6+CX_NDIR-1） */
/** 标准正态近似（Box–Muller；宿主侧元参数变异用——与 nn.ts gauss 同式内联） */
function gaussLike(rng: Rng): number {
  const u = Math.max(1e-9, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function softmaxPDir(out: ArrayLike<number>, k: number): number {
  let m = -Infinity;
  for (let i = 0; i < CX_NDIR; i++) if (out[6 + i] > m) m = out[6 + i];
  let z = 0;
  let e = 0;
  for (let i = 0; i < CX_NDIR; i++) {
    const v = Math.exp(out[6 + i] - m);
    z += v;
    if (i === k) e = v;
  }
  return z > 0 ? e / z : 0;
}
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
export function seedOf(worldKey: string, civId: number): number {
  return (hashStr(`${worldKey}#${civId}`) ^ 0x5bd1e995) >>> 0;
}
function nowNs(): number {
  return typeof performance !== 'undefined' ? performance.now() * 1e6 : Date.now() * 1e6;
}
