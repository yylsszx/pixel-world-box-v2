// ============ 文明皮层 · 超级决策神经网络核心（Cortex NN v3） ============
// 「每文明一颗心」：v3 记忆残差网络——46 态 → 64 → 64（残差跳连）→ 15 策略，
// 8143 参数 Float32Array 单段布局。前向与变异的热循环在 Rust/WASM 内核
// （rust-cortex/ → public/wasm/wbcore_cx.wasm，接线见 cx-kernel.ts）；本文件是
//   · 数学定义的单一真相源（结构常量 / 解码 / 初始化 / JS 回退前向与变异）
//   · WASM 不可用时的内联回退——同一数学式的 JS 实现（Worker / 主线程 / Node 通用）
//
// v3 相对 v2（32→64→64→15，7247 参数）的升级：
//   · 记忆输入：32 维国情 + 6 维上次人格 + 8 维上次谕令 one-hot = 46 维——决策有了时间
//     连续性（能表达「坚持」与「改弦更张」，而不只是对当前国情的无记忆反射）
//   · 逐参数自适应步长：每个权重有自己的 σ（输出层初值小于隐层——出生人格不再被
//     输出层噪声一代冲散）；收编后按各坐标的噪声幅度整形步长（Rust cx_adapt）
//   · Rust 内核：批量前向 + 变异 + 步长自适应全部下沉 WASM（cx-kernel.ts）
// v2 的既有能力（残差跳连 / 精英记忆 / 八类谕令）全部保留。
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

/** 国情特征维数（features.ts 写入 x[0..31]；x[32..45] 是决策记忆，见 cxWriteContext） */
export const CX_FEATS = 32;
export const CX_IN = 46;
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
export const CX_ARCH_VERSION = 4; // v4：+世代内在线 actor-critic（cxACUpdate / 内核 cx_ac_update）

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
 * 初始逐参数步长向量（v3）：隐层 0.08；输出层权重 0.03、输出偏置 0.06——
 * 输出层权重初值仅 ~0.008，与其同量级的步长才不会在一代之内把本能人格冲成噪声。
 */
export function cxSigmaInit(): Float32Array {
  const s = new Float32Array(CX_PARAMS).fill(0.08);
  s.fill(0.03, CX_O_W3, CX_O_B3);
  s.fill(0.06, CX_O_B3, CX_PARAMS);
  return s;
}

/** 逐参数步长向量的绝对钳制域 */
export const CX_SV_MIN = 0.002;
export const CX_SV_MAX = 0.5;
/** 收编后逐参数自适应的学习率（τ；每代最多改动约 ±e^τ） */
export const CX_SV_TAU = 0.08;

/**
 * 高斯变异（返回新数组；src 不动）—— (1+1)-ES 的变异算子。
 * sig 为逐参数步长向量；scale 为全局倍率（全局 σ / σ0 × 用户倍率）。
 * 同时把各坐标的标准噪声 ξ 写入 noise（收编后 cxAdaptSigma 用）。
 */
export function cxMutate(src: Float32Array, sig: Float32Array, scale: number, rng: Rng, noise: Float32Array): Float32Array {
  const w = new Float32Array(CX_PARAMS);
  for (let i = 0; i < CX_PARAMS; i++) {
    const xi = gauss(rng);
    noise[i] = xi;
    w[i] = src[i] + xi * sig[i] * scale;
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
// ---------------- v4：世代内在线 actor-critic（JS 回退孪生——与内核 cx_ac_update 功能等价） ----------------
// 转移 (s, a, r, s')：对 w 就地更新（f32 语义）。返回 δ；NaN 输入 → NaN（宿主丢弃该步）。
// 超参与内核成对（终版数值纪律）：γ=0.9 / α_v=0.004 / β_pi=0.002 / ENT=0.003
export const AC_GAMMA = 0.9;
export const AC_ALPHA_V = 0.004;
export const AC_BETA_PI = 0.002;
export const AC_ENT = 0.003;

export function cxACUpdate(
  w: Float32Array,
  x: ArrayLike<number>,
  s: CxScratch,
  action: number,
  logpOld: number,
  reward: number,
  vNext: number,
): number {
  const { h1, h2, out } = s;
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
  // 输出梯度
  const gOut = new Float64Array(15);
  gOut[14] = AC_ALPHA_V * delta;
  for (let j = 0; j < 8; j++) {
    if (j === a) gOut[6 + j] -= AC_BETA_PI * ratio * delta;
    else gOut[6 + j] += AC_BETA_PI * ratio * delta * p[j];
    gOut[6 + j] -= AC_BETA_PI * AC_ENT * p[j] * (Math.log(p[j] + 1e-12) + hEnt);
  }
  // 反传（残差干线：h2 = tanh(W2·h1+b2) + h1）
  const gH2 = new Float64Array(CX_H2);
  const gPre = new Float64Array(CX_H2);
  const gH1 = new Float64Array(CX_H1);
  for (let j = 0; j < CX_OUT; j++) {
    if (gOut[j] === 0) continue;
    for (let t = 0; t < CX_H2; t++) gH2[t] += gOut[j] * w[CX_O_W3 + t * CX_OUT + j];
  }
  for (let t = 0; t < CX_H2; t++) {
    const tp = h2[t] - h1[t];
    gPre[t] = gH2[t] * (1 - tp * tp);
  }
  for (let i = 0; i < CX_H1; i++) {
    let acc = gH2[i]; // 恒等跳线
    for (let t = 0; t < CX_H2; t++) acc += gPre[t] * w[CX_O_W2 + i * CX_H2 + t];
    gH1[i] = acc;
  }
  for (let t = 0; t < CX_H1; t++) gH1[t] *= 1 - h1[t] * h1[t];
  // 越界预检（任一坐标 NaN/|v|>80 → 整步拒绝）
  for (let t = 0; t < CX_H1; t++) {
    for (let i = 0; i < CX_IN; i++) {
      const v = w[CX_O_W1 + i * CX_H1 + t] + gH1[t] * x[i];
      if (!Number.isFinite(v) || Math.abs(v) > 80) return NaN;
    }
  }
  // 就地更新
  for (let t = 0; t < CX_H1; t++) {
    for (let i = 0; i < CX_IN; i++) w[CX_O_W1 + i * CX_H1 + t] += gH1[t] * x[i];
    const vb = w[CX_O_B1 + t] + gH1[t];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B1 + t] = vb;
  }
  for (let t = 0; t < CX_H2; t++) {
    for (let i = 0; i < CX_H1; i++) w[CX_O_W2 + i * CX_H2 + t] += gPre[t] * h1[i];
    const vb = w[CX_O_B2 + t] + gPre[t];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B2 + t] = vb;
  }
  for (let j = 0; j < CX_OUT; j++) {
    for (let t = 0; t < CX_H2; t++) w[CX_O_W3 + t * CX_OUT + j] += gOut[j] * h2[t];
    const vb = w[CX_O_B3 + j] + gOut[j];
    if (Number.isFinite(vb) && Math.abs(vb) <= 80) w[CX_O_B3 + j] = vb;
  }
  return delta;
}

export function cxValid(w: Float32Array): boolean {
  for (let i = 0; i < CX_PARAMS; i++) {
    const v = w[i];
    if (!Number.isFinite(v) || Math.abs(v) > 80) return false;
  }
  return true;
}
