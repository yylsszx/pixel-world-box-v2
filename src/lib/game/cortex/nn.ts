// ============ 文明皮层 · 超级决策神经网络核心（Cortex NN v2） ============
// 「每文明一颗心」：v2 深残差网络——32 态 → 64 → 64（残差跳连）→ 15 策略，
// 7247 参数 Float32Array 单段布局，前向 ~14k FLOPs（JS typed-array 实测 <2µs/次），
// 依赖为零、可在 Worker 与 Node（测试）双端运行。
//
// v2 相对 v1（24→48→32→13）的升级（用户指令「超级决策网络」）：
//   · 特征 24 → 32 维：新增海军/空军实力、敌国邻近度、盟友数、通商伙伴、军备等级、
//     敌国海军威胁、稳定度趋势 8 维——决策视野从「内政体检」扩到「地缘全局」
//   · 残差跳连（h2 = tanh(h2' + h1)）：更深网络也能保住本能梯度，演化探索不塌缩
//   · 谕令 6 → 8 类：新增「制海令」「空权令」（v1.3 空海军体系的政策面）
//   · 精英记忆（cortex-core）：停滞期回滚最优权重而非清零——演化只进不退
//
// 输出 15 维（解码见 decodePolicy）：
//   [0..5]   人格六维 logits（sigmoid → 0.05..0.95）：war/build/farm/trade/sea/faith
//   [6..13]  国策谕令 logits（softmax）：无/格物/生聚/偃武/备战/航向/制海/空权
//   [14]     自我评估 value（tanh）：演化压力使其逼近自身适应度 EMA
//
// 「生于本能」初始化：输出偏置对齐种族底色人格（defaultBrainOf），出生即表现种族本能，
// 权重在此基础上靠变异探索超越——而不是从零随机人格开局。
import type { CivBrain } from '../types';

export const CX_IN = 32;
export const CX_H1 = 64;
export const CX_H2 = 64;
export const CX_OUT = 15;
/** 权重分段偏移（单段 Float32Array 布局） */
export const CX_O_W1 = 0;
export const CX_O_B1 = CX_IN * CX_H1;
export const CX_O_W2 = CX_O_B1 + CX_H1;
export const CX_O_B2 = CX_O_W2 + CX_H1 * CX_H2;
export const CX_O_W3 = CX_O_B2 + CX_H2;
export const CX_O_B3 = CX_O_W3 + CX_H2 * CX_OUT;
/** 参数总量（含全部偏置） */
export const CX_PARAMS = CX_O_B3 + CX_OUT;
/** 架构指纹（存档校验：结构变更则丢弃旧权重） */
export const CX_ARCH_VERSION = 2;

/** 谕令白名单（与 engine GameEngine.CIV_DIRECTIVES 键全序一致；索引 = 网络输出 6..13） */
export const CX_DIRECTIVES = [
  'none',
  'focus-research',
  'focus-growth',
  'seek-peace',
  'prepare-war',
  'expand-sea',
  'naval-build',
  'air-build',
] as const;
export type CxDirective = (typeof CX_DIRECTIVES)[number];
export const CX_DIRECTIVE_LABEL: Record<CxDirective, string> = {
  none: '无为',
  'focus-research': '格物令',
  'focus-growth': '生聚令',
  'seek-peace': '偃武令',
  'prepare-war': '备战令',
  'expand-sea': '航向令',
  'naval-build': '制海令',
  'air-build': '空权令',
};
/** 谕令输出槽位数（softmax 头宽度） */
export const CX_NDIR = CX_DIRECTIVES.length;

// ---------------- RNG（mulberry32：Worker/主线程/Node 三端同构，种子可复现） ----------------
export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Box–Muller 高斯（σ 缺省 1） */
export function gauss(rng: Rng, sigma = 1): number {
  const u = Math.max(1e-9, rng());
  const v = rng();
  return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 前向 scratch（复用零分配；每实例一份即可，net 权重与 scratch 分离） */
export interface CxScratch {
  h1: Float32Array;
  h2: Float32Array;
  out: Float32Array;
}
export function makeScratch(): CxScratch {
  return { h1: new Float32Array(CX_H1), h2: new Float32Array(CX_H2), out: new Float32Array(CX_OUT) };
}

/**
 * 前向传播（v2 残差网络）：
 *   h1 = tanh(W1·x + b1)
 *   h2 = tanh(h1 + W2·h1 + b2)   ← 残差跳连：本能在深处不失联
 *   out = W3·h2 + b3（线性输出头）
 * x 必须长度 ≥ CX_IN（多余忽略）；结果写入 s.out 并返回。
 */
export function cxForward(w: Float32Array, x: ArrayLike<number>, s: CxScratch): Float32Array {
  const { h1, h2, out } = s;
  for (let t = 0; t < CX_H1; t++) {
    let acc = w[CX_O_B1 + t];
    const base = CX_O_W1 + t;
    for (let i = 0; i < CX_IN; i++) acc += x[i] * w[base + i * CX_H1];
    h1[t] = Math.tanh(acc);
  }
  for (let t = 0; t < CX_H2; t++) {
    let acc = w[CX_O_B2 + t];
    const base = CX_O_W2 + t;
    for (let i = 0; i < CX_H1; i++) acc += h1[i] * w[base + i * CX_H2];
    h2[t] = Math.tanh(acc + h1[t]); // 残差跳连（H1==H2 同宽）
  }
  for (let j = 0; j < CX_OUT; j++) {
    let acc = w[CX_O_B3 + j];
    const base = CX_O_W3 + j;
    for (let i = 0; i < CX_H2; i++) acc += h2[i] * w[base + i * CX_OUT];
    out[j] = acc;
  }
  return out;
}

/** sigmoid（稳定实现） */
function sigmoid(z: number): number {
  return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
}
/** 0.05..0.95 人格域 → logit（本能偏置反解） */
function logit01(p: number): number {
  const c = Math.max(0.02, Math.min(0.98, (p - 0.05) / 0.9)); // 先映射到 (0,1)
  return Math.log(c / (1 - c));
}

/** 网络输出解码（15 维原始输出 → 游戏语义） */
export interface CxPolicy {
  /** 人格六维（0.05..0.95，可直接喂 engine.setCivBrain） */
  persona: Pick<CivBrain, 'war' | 'build' | 'farm' | 'trade' | 'sea' | 'faith'>;
  /** 国策谕令（白名单 kind；'none' = 不颁布） */
  directive: CxDirective;
  /** 谕令 softmax 概率（面板/置信门槛用） */
  directiveP: number;
  /** 自我评估（-1..1；演化压力逼其逼近适应度 EMA） */
  value: number;
}
export function decodePolicy(out: ArrayLike<number>): CxPolicy {
  const persona = {
    war: 0.05 + 0.9 * sigmoid(out[0]),
    build: 0.05 + 0.9 * sigmoid(out[1]),
    farm: 0.05 + 0.9 * sigmoid(out[2]),
    trade: 0.05 + 0.9 * sigmoid(out[3]),
    sea: 0.05 + 0.9 * sigmoid(out[4]),
    faith: 0.05 + 0.9 * sigmoid(out[5]),
  };
  // softmax（数值稳定；谕令头 = 输出 6..6+CX_NDIR-1）
  let m = -Infinity;
  for (let i = 0; i < CX_NDIR; i++) if (out[6 + i] > m) m = out[6 + i];
  let z = 0;
  const e = new Array<number>(CX_NDIR);
  for (let i = 0; i < CX_NDIR; i++) {
    e[i] = Math.exp(out[6 + i] - m);
    z += e[i];
  }
  let best = 0;
  for (let i = 1; i < CX_NDIR; i++) if (e[i] > e[best]) best = i;
  return {
    persona,
    directive: CX_DIRECTIVES[best],
    directiveP: e[best] / z,
    value: Math.tanh(out[14]),
  };
}

/**
 * 「生于本能」初始化：隐层 Xavier 小随机 + 输出层近零，
 * 人格偏置 = 种族底色 logit，谕令偏置微偏「无为」，value 归零。
 * 初始行为 ≈ 种族本能（defaultBrainOf），之后靠变异超越。
 */
export function cxInit(rng: Rng, instinct: ArrayLike<number>): Float32Array {
  const w = new Float32Array(CX_PARAMS);
  const xav = (fanIn: number, fanOut: number) => Math.sqrt(6 / (fanIn + fanOut));
  let a = xav(CX_IN, CX_H1);
  for (let i = CX_O_W1; i < CX_O_B1; i++) w[i] = (rng() * 2 - 1) * a;
  a = xav(CX_H1, CX_H2);
  for (let i = CX_O_W2; i < CX_O_B2; i++) w[i] = (rng() * 2 - 1) * a * 0.8; // 残差分支压低初值：起步 h2 ≈ h1（近恒等映射）
  // 输出层权重近零：出生人格完全由本能偏置决定（v2 噪声 σ 0.02→0.008——残差网更深，本能要更纯）
  for (let i = CX_O_W3; i < CX_O_B3; i++) w[i] = gauss(rng, 0.008);
  for (let j = 0; j < 6; j++) w[CX_O_B3 + j] = logit01(instinct[j]);
  w[CX_O_B3 + 6] = 0.6; // 无为
  for (let j = 7; j < 6 + CX_NDIR; j++) w[CX_O_B3 + j] = -0.4; // 其余谕令出生即抑制
  w[CX_O_B3 + 14] = 0;
  return w;
}

/** 高斯变异（返回新数组；src 不动）—— (1+1)-ES 的变异算子 */
export function cxMutate(src: Float32Array, sigma: number, rng: Rng): Float32Array {
  const w = new Float32Array(CX_PARAMS);
  for (let i = 0; i < CX_PARAMS; i++) w[i] = src[i] + gauss(rng, sigma);
  return w;
}

/** 权重健全性（NaN/爆炸拒绝入库——与 neuro.ts 上线门同哲学） */
export function cxValid(w: Float32Array): boolean {
  for (let i = 0; i < CX_PARAMS; i++) {
    const v = w[i];
    if (!Number.isFinite(v) || Math.abs(v) > 80) return false;
  }
  return true;
}
