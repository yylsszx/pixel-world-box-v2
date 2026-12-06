// ============ 文明皮层 · 超级决策神经网络核心「Hyperion」（Cortex NN v5） ============
// 「每文明一颗心」：v5 记忆残差网络——46 态 → 128 → 128(残差) → 128(残差) → 23 策略，
// 42007 参数（v4 的 5.2 倍）Float32Array 单段布局。前向与变异的热循环在 Rust/WASM 内核
// （rust-cortex/ → public/wasm/wbcore_cx.wasm，接线见 cx-kernel.ts）；本文件是
//   · 数学定义的单一真相源（结构常量 / 解码 / 初始化 / JS 回退前向与变异）
//   · WASM 不可用时的内联回退——同一数学式的 JS 实现（Worker / 主线程 / Node 通用）
//
// v5 相对 v4（46→64→64→15，8143 参数）的升级（v1.14.0 神经智能体超级升级）：
//   · 三层双残差干线（128 宽）：表达力 5.2 倍——rust-trainer 以 300 万+ 决策步
//     PPO 后训练出的「治国基础模型」即为此构型（新文明生于学能：隐藏层预载基础模型，
//     人格偏置仍生于种族本能——认知与本能分层）
//   · 世界模型头（out[15..22]）：预测下一心跳 8 维核心国情（CX_WM_IDX）——好奇心
//     内在奖励之源；由在线学习持续训练（一个持续建模自己世界的「灵魂」）
//   · 洞察方向变异（RSI）：变异 = 高斯探索 + 沿历史成功方向的强化（经验的复利）
//   · 在线 AC 元学习率：alpha_v / beta_pi / ent / wm_w 逐文明自调（learning-to-learn）
//   · 反传梯度修正：v4 的残差梯度近似 (1−(h2−h1)²) 在 v5 修正为严格推导的
//     预激活残差双路梯度 gu = g·(1−h²)（跳线恒等 + 主线 Wᵉ）
//
// 输出 23 维（解码见 decodePolicy / decodeWm）：
//   [0..5]   人格六维 logits（sigmoid → 0.05..0.95）：war/build/farm/trade/sea/faith
//   [6..13]  国策谕令 logits（softmax）：无/格物/生聚/偃武/备战/航向/制海/空权
//   [14]     自我评估 value（tanh）：演化压力使其逼近自身适应度 EMA
//   [15..22] 世界模型：下一心跳核心国情预测（tanh 域，逐维见 CX_WM_IDX/CX_WM_LABEL）
import type { CivBrain } from '../types';

/** 国情特征维数（features.ts 写入 x[0..31]；x[32..45] 是决策记忆，见 cxWriteContext） */
export const CX_FEATS = 32;
export const CX_IN = 46;
export const CX_H1 = 128;
export const CX_H2 = 128;
export const CX_H3 = 128;
export const CX_OUT = 23;
/** 权重分段偏移（单段 Float32Array 布局） */
export const CX_O_W1 = 0;
export const CX_O_B1 = CX_IN * CX_H1;
export const CX_O_W2 = CX_O_B1 + CX_H1;
export const CX_O_B2 = CX_O_W2 + CX_H1 * CX_H2;
export const CX_O_W3 = CX_O_B2 + CX_H2;
export const CX_O_B3 = CX_O_W3 + CX_H2 * CX_H3;
export const CX_O_W4 = CX_O_B3 + CX_H3;
export const CX_O_B4 = CX_O_W4 + CX_H3 * CX_OUT;
/** 参数总量（含全部偏置） */
export const CX_PARAMS = CX_O_B4 + CX_OUT;
/** 架构指纹（存档校验：结构变更则丢弃旧权重） */
export const CX_ARCH_VERSION = 5; // v5 Hyperion：三层双残差 + 世界模型头 + 元学习率 AC + 洞察变异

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

/** 世界模型预测的特征索引（宿主/训练器成对：与 rust-trainer cortex.rs WM_IDX 一致） */
export const CX_WM_IDX = [1, 3, 4, 5, 7, 9, 10, 15] as const;
/** 世界模型逐维语义（面板/诊断口径） */
export const CX_WM_LABEL = ['人口', '人口增势', '粮食', '财富', '科技', '领土', '军备', '稳定'] as const;
/** 世界模型头宽度 */
export const CX_WM_N = 8;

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
  h3: Float32Array;
  out: Float32Array;
}
export function makeScratch(): CxScratch {
  return { h1: new Float32Array(CX_H1), h2: new Float32Array(CX_H2), h3: new Float32Array(CX_H3), out: new Float32Array(CX_OUT) };
}

/**
 * 前向传播（v5 三层双残差）：
 *   h1 = tanh(W1·x + b1)
 *   h2 = tanh(W2·h1 + b2) + h1   ← 预激活残差跳连
 *   h3 = tanh(W3·h2 + b3) + h2   ← 预激活残差跳连
 *   out = W4·h3 + b4（线性输出头）
 * x 必须长度 ≥ CX_IN（多余忽略）；结果写入 s.out 并返回。
 */
export function cxForward(w: Float32Array, x: ArrayLike<number>, s: CxScratch): Float32Array {
  const { h1, h2, h3, out } = s;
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
    h2[t] = Math.tanh(acc + h1[t]); // 残差跳连 1
  }
  for (let t = 0; t < CX_H3; t++) {
    let acc = w[CX_O_B3 + t];
    const base = CX_O_W3 + t;
    for (let i = 0; i < CX_H2; i++) acc += h2[i] * w[base + i * CX_H3];
    h3[t] = Math.tanh(acc + h2[t]); // 残差跳连 2
  }
  for (let j = 0; j < CX_OUT; j++) {
    let acc = w[CX_O_B4 + j];
    const base = CX_O_W4 + j;
    for (let i = 0; i < CX_H3; i++) acc += h3[i] * w[base + i * CX_OUT];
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

/** 网络输出解码（前 15 维原始输出 → 游戏语义） */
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

/** 世界模型头解码（out[15..22] → 8 维预测，tanh 域 −1..1；逐维语义见 CX_WM_LABEL） */
export function decodeWm(out: ArrayLike<number>): Float32Array {
  const wm = new Float32Array(CX_WM_N);
  for (let j = 0; j < CX_WM_N; j++) wm[j] = Math.tanh(out[15 + j]);
  return wm;
}

/**
 * 「生于本能，长于学能」初始化（v5）：
 *   · foundation 提供 → 隐藏层（W1/W2/W3 + b1/b2/b3）与输出权重 W4 预载基础模型，
 *     人格输出偏置 b4[0..5] 覆盖为种族本能 logit（人格生于本能），
 *     谕令/价值/世界模型偏置保留基础模型学得的值（治国先验生于海量后训练）
 *   · foundation 缺失 → 全新随机初始化（W1/W2 小随机 + W3/W4 近零——退化兼容）
 */
export function cxInit(rng: Rng, instinct: ArrayLike<number>, foundation?: Float32Array | null): Float32Array {
  const w = new Float32Array(CX_PARAMS);
  if (foundation && foundation.length === CX_PARAMS) {
    w.set(foundation);
  } else {
    const xav = (fanIn: number, fanOut: number) => Math.sqrt(6 / (fanIn + fanOut));
    let a = xav(CX_IN, CX_H1);
    for (let i = CX_O_W1; i < CX_O_B1; i++) w[i] = (rng() * 2 - 1) * a;
    a = xav(CX_H1, CX_H2);
    for (let i = CX_O_W2; i < CX_O_B2; i++) w[i] = (rng() * 2 - 1) * a * 0.8; // 残差分支压低：起步 h2 ≈ h1
    a = xav(CX_H2, CX_H3);
    for (let i = CX_O_W3; i < CX_O_B3; i++) w[i] = (rng() * 2 - 1) * a * 0.8;
    for (let i = CX_O_W4; i < CX_O_B4; i++) w[i] = gauss(rng, 0.005); // 输出层近零：人格由本能偏置决定（128 宽干线 σ 0.008→0.005——人格纯度优先）
  }
  // 人格偏置恒为种族本能（无论基础模型与否——人格不可灌输，本能不可覆盖）
  for (let j = 0; j < 6; j++) w[CX_O_B4 + j] = logit01(instinct[j]);
  if (!foundation || foundation.length !== CX_PARAMS) {
    // 随机初始化时的谕令先验：微偏「无为」
    w[CX_O_B4 + 6] = 0.6;
    for (let j = 7; j < 6 + CX_NDIR; j++) w[CX_O_B4 + j] = -0.4;
    w[CX_O_B4 + 14] = 0;
  }
  return w;
}

/**
 * 写入决策记忆（x[32..45]）：上次人格六维（0.05..0.95 → −1..1）+ 上次谕令 one-hot。
 * 首次决策（无记忆）全写 0。
 */
export function cxWriteContext(
  x: Float32Array,
  off: number,
  prevPersona: ArrayLike<number> | undefined,
  prevDirective: number | undefined,
): void {
  const o = off + CX_FEATS;
  for (let j = 0; j < 6; j++) x[o + j] = prevPersona ? (prevPersona[j] - 0.5) * 2 : 0;
  for (let j = 0; j < CX_NDIR; j++) x[o + 6 + j] = 0;
  if (prevDirective !== undefined && prevDirective >= 0 && prevDirective < CX_NDIR) x[o + 6 + prevDirective] = 1;
}

/**
 * 初始逐参数步长向量（v5）：隐藏层 0.06；输出层权重 0.02、输出偏置 0.05——
 * 基础模型预载的输出层已含学得先验，探索步长要更克制（一代之内不把先验冲成噪声）。
 */
export function cxSigmaInit(): Float32Array {
  const s = new Float32Array(CX_PARAMS).fill(0.06);
  s.fill(0.03, CX_O_W2, CX_O_B2); // 中层残差分支
  s.fill(0.03, CX_O_W3, CX_O_B3);
  s.fill(0.02, CX_O_W4, CX_O_B4);
  s.fill(0.05, CX_O_B4, CX_PARAMS);
  return s;
}

/** 逐参数步长向量的绝对钳制域 */
export const CX_SV_MIN = 0.002;
export const CX_SV_MAX = 0.5;
/** 收编后逐参数自适应的学习率（τ；每代最多改动约 ±e^τ） */
export const CX_SV_TAU = 0.08;

/**
 * 高斯变异（返回新数组；src 不动）—— (1+1)-ES 的变异算子 + RSI 洞察方向。
 * sig 为逐参数步长向量；scale 为全局倍率。insight 为单位化的历史成功方向 EMA
 * （缺省 null = 纯探索）；insightGain ∈ [0, ~1.2] 控制沿洞察方向的强化强度。
 * w'[i] = src[i] + sig[i]·scale·(ξ_i + insightGain·insight_i)
 * 各坐标的标准噪声 ξ 写入 noise（收编后 cxAdaptSigma 用——只记探索噪声）。
 */
export function cxMutate(
  src: Float32Array,
  sig: Float32Array,
  scale: number,
  rng: Rng,
  noise: Float32Array,
  insight: Float32Array | null = null,
  insightGain = 0,
): Float32Array {
  const w = new Float32Array(CX_PARAMS);
  const ig = Math.max(0, Math.min(4, Number.isFinite(insightGain) ? insightGain : 0));
  for (let i = 0; i < CX_PARAMS; i++) {
    const xi = gauss(rng);
    noise[i] = xi;
    const sd = sig[i] * scale;
    w[i] = src[i] + xi * sd + (insight && ig > 0 ? sd * ig * insight[i] : 0);
  }
  return w;
}

/** 收编后逐参数步长自适应：σ[i] *= exp(τ × (ξ[i]² − 1))，钳制到 [CX_SV_MIN, CX_SV_MAX] */
export function cxAdaptSigma(sig: Float32Array, noise: Float32Array, tau: number): void {
  for (let i = 0; i < CX_PARAMS; i++) {
    const f = Math.exp(tau * (noise[i] * noise[i] - 1));
    sig[i] = Math.min(CX_SV_MAX, Math.max(CX_SV_MIN, sig[i] * f));
  }
}

/** 权重健全性（NaN/爆炸拒绝入库——与 neuro.ts 上线门同哲学） */
export function cxValid(w: Float32Array): boolean {
  for (let i = 0; i < CX_PARAMS; i++) {
    const v = w[i];
    if (!Number.isFinite(v) || Math.abs(v) > 80) return false;
  }
  return true;
}

// ---------------- v5：世代内在线 actor-critic（JS 回退孪生——与内核 cx_ac_update 功能等价） ----------------
// 转移 (s, a, r, s')：对 w 就地更新（f32 语义）。返回 δ；NaN 输入 → NaN（宿主丢弃该步）。
// 超参逐文明（RSI learning-to-learn：宿主元参数演化驱动）；世界模型目标 wmT[8]。
export const AC_GAMMA = 0.9;
export const AC_ALPHA_V_DEFAULT = 0.004;
export const AC_BETA_PI_DEFAULT = 0.002;
export const AC_ENT_DEFAULT = 0.003;
export const AC_WM_W_DEFAULT = 0.25;

export interface AcHyper {
  alphaV: number;
  betaPi: number;
  ent: number;
  wmW: number;
}

export function cxACUpdate(
  w: Float32Array,
  x: ArrayLike<number>,
  s: CxScratch,
  action: number,
  logpOld: number,
  reward: number,
  vNext: number,
  hyper: AcHyper,
  wmT: ArrayLike<number>,
): number {
  const { h1, h2, h3, out } = s;
  // 前向（缓存）
  cxForward(w, x, s);
  const a = Math.max(0, Math.min(7, action | 0));
  // 谕令 softmax
  let mx = -Infinity;
  for (let j = 0; j < 8; j++) mx = Math.max(mx, out[6 + j]);
  const p: number[] = [];
  let z = 0;
  for (let j = 0; j < 8; j++) { p[j] = Math.exp(out[6 + j] - mx); z += p[j]; }
  for (let j = 0; j < 8; j++) p[j] /= z;
  const logpNew = Math.log(p[a] + 1e-12);
  // TD 误差
  const vS = Math.tanh(out[14]);
  const delta = reward + AC_GAMMA * vNext - vS;
  if (!Number.isFinite(delta)) return NaN;
  // off-policy 比率
  let ratio = Math.exp(logpNew - logpOld);
  if (!Number.isFinite(ratio)) ratio = 1;
  ratio = Math.max(0.25, Math.min(4, ratio));
  // 熵
  let hEnt = 0;
  for (let j = 0; j < 8; j++) hEnt -= p[j] * Math.log(p[j] + 1e-12);
  // 元学习率防御钳制（与内核同域）
  const av = Number.isFinite(hyper.alphaV) ? Math.max(0, Math.min(0.05, hyper.alphaV)) : AC_ALPHA_V_DEFAULT;
  const bp = Number.isFinite(hyper.betaPi) ? Math.max(0, Math.min(0.02, hyper.betaPi)) : AC_BETA_PI_DEFAULT;
  const ec = Number.isFinite(hyper.ent) ? Math.max(0, Math.min(0.02, hyper.ent)) : AC_ENT_DEFAULT;
  const ww = Number.isFinite(hyper.wmW) ? Math.max(0, Math.min(1.0, hyper.wmW)) : AC_WM_W_DEFAULT;
  // 输出梯度
  const gOut = new Float64Array(CX_OUT);
  gOut[14] = av * delta;
  for (let j = 0; j < 8; j++) {
    if (j === a) gOut[6 + j] -= bp * ratio * delta;
    else gOut[6 + j] += bp * ratio * delta * p[j];
    gOut[6 + j] += bp * ec * p[j] * (Math.log(p[j] + 1e-12) + hEnt);
  }
  // 世界模型头 MSE（tanh 域；梯度取负——权重 += g 是「下降」方向）
  for (let j = 0; j < CX_WM_N; j++) {
    const pred = Math.tanh(out[15 + j]);
    if (!Number.isFinite(pred)) continue;
    const err = pred - wmT[j];
    gOut[15 + j] = -ww * err * (1 - pred * pred);
  }
  // —— 反传（严格残差双路梯度：与内核 cx_ac_update 同式）——
  // 世界模型行不回传干线（读出头专属：与策略/价值学习零干扰）。
  // 读出步按 ‖h3‖² 归一化（与内核同式——未归一化会随干线宽度发散）。
  const gTrunk = Float64Array.from(gOut);
  for (let j = 0; j < CX_WM_N; j++) gTrunk[15 + j] = 0;
  let h3sq = 0;
  for (let t = 0; t < CX_H3; t++) h3sq += h3[t] * h3[t];
  const wmInv = h3sq > 1e-8 ? 1 / h3sq : 0;
  // 层 4（线性）：g_h3 = W4ᵉ·gTrunk
  const gH3 = new Float64Array(CX_H3);
  for (let t = 0; t < CX_H3; t++) {
    let acc = 0;
    for (let j = 0; j < CX_OUT; j++) acc += gTrunk[j] * w[CX_O_W4 + t * CX_OUT + j];
    gH3[t] = acc;
  }
  // 块 3：h3 = tanh(W3·h2 + b3 + h2)
  const gu3 = new Float64Array(CX_H3);
  const gH2 = new Float64Array(CX_H2);
  for (let t = 0; t < CX_H3; t++) {
    gu3[t] = gH3[t] * (1 - h3[t] * h3[t]);
    gH2[t] = gu3[t]; // 跳线恒等直通
  }
  // 块 2：h2 = tanh(W2·h1 + b2 + h1)
  const gu2 = new Float64Array(CX_H2);
  const gH1 = new Float64Array(CX_H1);
  for (let t = 0; t < CX_H2; t++) {
    gu2[t] = gH2[t] * (1 - h2[t] * h2[t]);
    gH1[t] = gu2[t]; // 跳线恒等直通
  }
  // 层 1：h1 = tanh(W1·x + b1)
  const gu1 = new Float64Array(CX_H1);
  for (let t = 0; t < CX_H1; t++) {
    gu1[t] = gH1[t] * (1 - h1[t] * h1[t]);
  }
  // 越界预检（任一坐标 NaN/|v|>80 → 整步拒绝）
  for (let t = 0; t < CX_H1; t++) {
    for (let i = 0; i < CX_IN; i++) {
      const v = w[CX_O_W1 + i * CX_H1 + t] + gu1[t] * x[i];
      if (!Number.isFinite(v) || Math.abs(v) > 80) return NaN;
    }
  }
  for (let t = 0; t < CX_H2; t++) {
    for (let i = 0; i < CX_H1; i++) {
      const v = w[CX_O_W2 + i * CX_H2 + t] + gu2[t] * h1[i];
      if (!Number.isFinite(v) || Math.abs(v) > 80) return NaN;
    }
  }
  for (let t = 0; t < CX_H3; t++) {
    for (let i = 0; i < CX_H2; i++) {
      const v = w[CX_O_W3 + i * CX_H3 + t] + gu3[t] * h2[i];
      if (!Number.isFinite(v) || Math.abs(v) > 80) return NaN;
    }
  }
  for (let t = 0; t < CX_H3; t++) {
    for (let j = 0; j < CX_OUT; j++) {
      const g = j >= 15 ? gOut[j] * wmInv : gOut[j];
      const v = w[CX_O_W4 + t * CX_OUT + j] + g * h3[t];
      if (!Number.isFinite(v) || Math.abs(v) > 80) return NaN;
    }
  }
  // 就地更新
  for (let t = 0; t < CX_H1; t++) {
    for (let i = 0; i < CX_IN; i++) w[CX_O_W1 + i * CX_H1 + t] += gu1[t] * x[i];
    const vb = w[CX_O_B1 + t] + gu1[t];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B1 + t] = vb;
  }
  for (let t = 0; t < CX_H2; t++) {
    for (let i = 0; i < CX_H1; i++) w[CX_O_W2 + i * CX_H2 + t] += gu2[t] * h1[i];
    const vb = w[CX_O_B2 + t] + gu2[t];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B2 + t] = vb;
  }
  for (let t = 0; t < CX_H3; t++) {
    for (let i = 0; i < CX_H2; i++) w[CX_O_W3 + i * CX_H3 + t] += gu3[t] * h2[i];
    const vb = w[CX_O_B3 + t] + gu3[t];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B3 + t] = vb;
  }
  for (let t = 0; t < CX_H3; t++) {
    for (let j = 0; j < CX_OUT; j++) {
      const g = j >= 15 ? gOut[j] * wmInv : gOut[j];
      w[CX_O_W4 + t * CX_OUT + j] += g * h3[t];
    }
  }
  for (let j = 0; j < CX_OUT; j++) {
    const vb = w[CX_O_B4 + j] + gOut[j];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B4 + j] = vb;
  }
  return delta;
}
