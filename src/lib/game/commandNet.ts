// ============ 指挥神经网络（v1.17.1）：文明统帅网络 × 军团战术网络 —— 在线强化学习 ============
// 用户主诉：「文明和军队都没有各自的经过强化学习的中央神经网络」。
// 本模块给两者各配一颗小型 actor-critic 策略网络（Float32Array 单段布局，纯 TS，零依赖）：
//   · 文明 → 统帅网络（战略）：每国一颗，输入战局国情，输出作战目标（斩首/决战/蚕食）、
//     集结阈值、攻势锐度；奖励来自战争分数 / 会战胜负 / 领土增减 —— 在线策略梯度学习
//   · 军团 → 战术网络：每支军团一颗，输入战场态势，输出战术动作（压进/接敌/整队/迂回/脱离）；
//     奖励来自击杀 / 伤亡 / 士气 / 目标推进；军团覆灭或凯旋时权重按 EMA 并入本国「军制网络」，
//     新建军团以军制网络为初值 —— 军团各自学习，文明累积传承（拉马克式）
//
// 数学：h = tanh(W1·x + b1)；策略 logits z = W2·h + b2；π = softmax(z)；价值 v = Wv·h + bv。
// 学习：REINFORCE with baseline（优势 = r − v）+ 熵正则 + 价值头回归；梯度逐参数手写，
// 全部 f64 算术；动作采样用引擎 rng（确定性，存档/回放一致）。
export interface NetShape {
  readonly nin: number;
  readonly nh: number;
  /** 输出总数 */
  readonly nout: number;
  /** 前 nSoft 个输出为 softmax 多选一头；其余为独立 sigmoid 二元头（默认 nsoft = nout） */
  readonly nsoft?: number;
}

export function netParams(s: NetShape): number {
  return s.nin * s.nh + s.nh + s.nh * s.nout + s.nout + s.nh + 1;
}

/** Xavier 初始化（确定性：由调用方传入 rng） */
export function createNet(s: NetShape, rng: () => number, scale = 1): Float32Array {
  const w = new Float32Array(netParams(s));
  const a1 = scale / Math.sqrt(s.nin);
  const a2 = scale / Math.sqrt(s.nh);
  let p = 0;
  for (let i = 0; i < s.nin * s.nh; i++) w[p++] = (rng() * 2 - 1) * a1;
  for (let i = 0; i < s.nh; i++) w[p++] = 0;
  for (let i = 0; i < s.nh * s.nout; i++) w[p++] = (rng() * 2 - 1) * a2;
  for (let i = 0; i < s.nout; i++) w[p++] = 0;
  for (let i = 0; i < s.nh; i++) w[p++] = (rng() * 2 - 1) * a2;
  w[p++] = 0;
  return w;
}

export interface ForwardOut {
  /** 隐层（训练复用） */
  h: Float64Array;
  /** 策略 logits */
  z: Float64Array;
  /** 动作概率：前 nsoft 为 softmax 分布；其后为各二元头的 σ（动作 1 的概率） */
  pi: Float64Array;
  /** 价值估计 */
  v: number;
}

const scratch = new Map<string, ForwardOut>();
function getScratch(s: NetShape): ForwardOut {
  const key = `${s.nin}:${s.nh}:${s.nout}`;
  let o = scratch.get(key);
  if (!o) { o = { h: new Float64Array(s.nh), z: new Float64Array(s.nout), pi: new Float64Array(s.nout), v: 0 }; scratch.set(key, o); }
  return o;
}

/** 前向：返回复用的暂存对象（调用方不得持有跨决策） */
export function forwardNet(w: Float32Array, s: NetShape, x: ArrayLike<number>): ForwardOut {
  const o = getScratch(s);
  // 布局：[W1 nin×nh][b1 nh][W2 nh×nout][b2 nout][Wv nh][bv]
  for (let j = 0; j < s.nh; j++) {
    let acc = w[s.nin * s.nh + j]; // b1
    for (let i = 0; i < s.nin; i++) acc += w[j * s.nin + i] * x[i];
    o.h[j] = Math.tanh(acc);
  }
  const w2 = s.nin * s.nh + s.nh;
  for (let k = 0; k < s.nout; k++) {
    let acc = w[w2 + s.nh * s.nout + k]; // b2
    for (let j = 0; j < s.nh; j++) acc += w[w2 + k * s.nh + j] * o.h[j];
    o.z[k] = acc;
  }
  const wv = w2 + s.nh * s.nout + s.nout;
  let v = 0;
  for (let j = 0; j < s.nh; j++) v += w[wv + j] * o.h[j];
  o.v = v + w[wv + s.nh];
  // 前 nsoft：softmax（数值稳定）；其余：sigmoid 二元头
  const ns = s.nsoft ?? s.nout;
  let mx = -Infinity;
  for (let k = 0; k < ns; k++) if (o.z[k] > mx) mx = o.z[k];
  let sum = 0;
  for (let k = 0; k < ns; k++) { o.pi[k] = Math.exp(o.z[k] - mx); sum += o.pi[k]; }
  for (let k = 0; k < ns; k++) o.pi[k] /= sum;
  for (let k = ns; k < s.nout; k++) o.pi[k] = 1 / (1 + Math.exp(-o.z[k]));
  return o;
}

/** 从 π 采样动作索引（rng = 引擎随机源） */
export function sampleAction(pi: ArrayLike<number>, n: number, rng: () => number): number {
  let r = rng();
  for (let k = 0; k < n; k++) { r -= pi[k]; if (r <= 0) return k; }
  return n - 1;
}

/** 采样全部动作：[softmax 索引, 各二元头 0/1…] */
export function sampleActions(w: Float32Array, s: NetShape, x: ArrayLike<number>, rng: () => number): { f: ForwardOut; actions: number[] } {
  const f = forwardNet(w, s, x);
  const ns = s.nsoft ?? s.nout;
  const actions = [sampleAction(f.pi, ns, rng)];
  for (let k = ns; k < s.nout; k++) actions.push(rng() < f.pi[k] ? 1 : 0);
  return { f, actions };
}

export interface TrainCfg { lr: number; lrV: number; entCoef: number; gradClip: number }

const DEFAULT_TRAIN: TrainCfg = { lr: 0.03, lrV: 0.03, entCoef: 0.02, gradClip: 3 }; // 价值头学得比策略慢：优势信号在基线追上前持续指路

/** 单步策略梯度更新（优势 = reward − value）：
 *  ∇W ← advantage · ∇log π(a) + entCoef · ∇H(π) ；价值头做 (v − r)² 回归。原地更新 w。 */
export function trainStep(w: Float32Array, s: NetShape, x: ArrayLike<number>, f: ForwardOut, actions: number[], reward: number, cfg: TrainCfg = DEFAULT_TRAIN): void {
  const adv = reward - f.v;
  const { nin, nh, nout } = s;
  const ns = s.nsoft ?? nout;
  // dz：softmax 头 = advantage·(onehot − π) + 熵梯度；二元头 = advantage·(a − σ)
  const dz = new Float64Array(nout);
  let H = 0;
  for (let k = 0; k < ns; k++) { const pk = Math.max(1e-9, f.pi[k]); H -= pk * Math.log(pk); }
  for (let k = 0; k < nout; k++) {
    if (k < ns) {
      const onehot = k === actions[0] ? 1 : 0;
      const dEnt = -f.pi[k] * (Math.log(Math.max(1e-9, f.pi[k])) + H); // ∂H/∂z_k
      dz[k] = adv * (onehot - f.pi[k]) + cfg.entCoef * dEnt;
    } else {
      const a = actions[k - ns] ?? 0;
      const sg = f.pi[k];
      // 二元头熵 H = −(σ log σ + (1−σ) log(1−σ))，∂H/∂z = σ(1−σ)·log((1−σ)/σ)
      const dEnt = sg * (1 - sg) * Math.log(Math.max(1e-9, (1 - sg) / Math.max(1e-9, sg)));
      dz[k] = adv * (a - sg) + cfg.entCoef * dEnt;
    }
  }
  // dh = W2ᵀ·dz ；再经 tanh 导数
  const dh = new Float64Array(nh);
  const w2 = nin * nh + nh;
  for (let j = 0; j < nh; j++) {
    let acc = 0;
    for (let k = 0; k < nout; k++) acc += w[w2 + k * nh + j] * dz[k];
    dh[j] = acc * (1 - f.h[j] * f.h[j]);
  }
  // 第二层：W2 += lr · dz ⊗ h ；b2 += lr · dz
  for (let k = 0; k < nout; k++) {
    const g = clip(dz[k], cfg.gradClip) * cfg.lr;
    for (let j = 0; j < nh; j++) w[w2 + k * nh + j] += g * f.h[j];
    w[w2 + nh * nout + k] += g;
  }
  // 第一层：W1 += lr · dh ⊗ x ；b1 += lr · dh
  for (let j = 0; j < nh; j++) {
    const g = clip(dh[j], cfg.gradClip) * cfg.lr;
    if (g === 0) continue;
    for (let i = 0; i < nin; i++) w[j * nin + i] += g * x[i];
    w[nin * nh + j] += g;
  }
  // 价值头：(v − r)² → 梯度 2(v − r)·h
  const wv = w2 + nh * nout + nout;
  const dv = 2 * (f.v - reward) * cfg.lrV;
  for (let j = 0; j < nh; j++) w[wv + j] -= dv * f.h[j];
  w[wv + nh] -= dv;
}

function clip(v: number, c: number): number {
  return v > c ? c : v < -c ? -c : v;
}

/** 权重 EMA 并入（军制网络传承：target = (1−k)·target + k·src） */
export function emaInto(target: Float32Array, src: Float32Array, k: number): void {
  const n = Math.min(target.length, src.length);
  for (let i = 0; i < n; i++) target[i] = (1 - k) * target[i] + k * src[i];
}

/** Float32Array ↔ number[]（存档 JSON 往返） */
export function netToPlain(w: Float32Array | undefined): number[] | undefined {
  if (!w) return undefined;
  return Array.from(w);
}
export function netFromPlain(p: unknown, expectLen: number): Float32Array | undefined {
  if (!Array.isArray(p) || p.length !== expectLen) return undefined;
  const out = new Float32Array(expectLen);
  for (let i = 0; i < expectLen; i++) { const v = Number(p[i]); out[i] = Number.isFinite(v) ? v : 0; }
  return out;
}
