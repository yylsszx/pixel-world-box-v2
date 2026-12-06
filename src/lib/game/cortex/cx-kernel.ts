// ============ 文明皮层 · Rust/WASM 内核接线（Cortex Kernel v5 Hyperion） ============
// rust-cortex/ → public/wasm/wbcore_cx.wasm 的 TS 侧薄封装：
//   · forward(weights[], xs)：批量前向（每文明一份权重 + 一份输入，回 23 维策略输出）
//   · mutate(src, sig, scale, insight, insightGain, rng)：高斯变异 + RSI 洞察方向 + 噪声回执
//   · adapt(sig, noise)：收编后的逐参数步长自适应
//   · acUpdate(...)：世代内在线 actor-critic（元学习率 + 世界模型头——v5）
//   · replayBatch(...)：优先经验回放批
// 不可用（加载失败 / 结构指纹不符 / Node 未注入）时返回 null——宿主自动走 nn.ts 的 JS 回退，
// 功能不丢，只是热循环留在 JS。同一 URL 只实例化一次（Worker 与主线程各自持有自己的实例）。
import {
  AC_ALPHA_V_DEFAULT,
  AC_BETA_PI_DEFAULT,
  AC_ENT_DEFAULT,
  AC_WM_W_DEFAULT,
  CX_ARCH_VERSION,
  CX_IN,
  CX_OUT,
  CX_PARAMS,
  CX_SV_MAX,
  CX_SV_MIN,
  CX_SV_TAU,
  type AcHyper,
  type Rng,
} from './nn';

/** 内核 URL：与游戏引擎 wasm 同目录（basePath 由调用方拼好） */
export const CX_KERNEL_FILE = 'wasm/wbcore_cx.wasm';

export interface CxKernel {
  /** 批量前向：weights[k] × xs[k*IN..] → y[k*OUT..] */
  forward(weights: Float32Array[], xs: Float32Array): Float32Array;
  /** 变异：返回新权重与各坐标标准噪声（src 不动；insight = 单位化成功方向 EMA，可为 null） */
  mutate(src: Float32Array, sig: Float32Array, scale: number, insight: Float32Array | null, insightGain: number, rng: Rng): { w: Float32Array; noise: Float32Array };
  /** 收编后逐参数步长自适应（就地改写 sig） */
  adapt(sig: Float32Array, noise: Float32Array): void;
  valid(w: Float32Array): boolean;
  /** v5 世代内在线 actor-critic：w 就地更新（x = 转移态 s）→ δ（NaN = 拒绝）。
   *  超参逐文明（RSI 元参数）；wmT = 世界模型目标 8 维（好奇心训练面）。 */
  acUpdate(w: Float32Array, x: Float32Array, action: number, logpOld: number, reward: number, vNext: number, hyper: AcHyper, wmT: ArrayLike<number>): number;
  /** v4.1 优先经验回放批：w 就地更新 K 个回放样本——每样本先以现权重重估
   *  v(s')（bufx 第 0 行前向 xn），再对转移态 x 做 ac_update（off-policy 比率校正内建）。
   *  权重只进出内核一次（批首写入/批尾读回）；任一样本 NaN → 不读回（宿主整批回滚）。 */
  replayBatch(w: Float32Array, xs: Float32Array, xns: Float32Array, as: Int32Array, logps: Float32Array, rs: Float32Array, hyper: AcHyper): Float32Array;
}

interface RawExports {
  cx_abi(): number;
  cx_in(): number;
  cx_out(): number;
  cx_params(): number;
  cx_maxn(): number;
  cx_bufw(): number;
  cx_bufx(): number;
  cx_bufy(): number;
  cx_bufs(): number;
  cx_bufn(): number;
  cx_bufi(): number;
  cx_forward(n: number): number;
  cx_valid(slot: number): number;
  cx_mutate(slot: number, scale: number, insightGain: number, rng: bigint): bigint;
  cx_adapt(tau: number, lo: number, hi: number): void;
  cx_ac_update(
    slot: number, action: number, logpOld: number, reward: number, vNext: number,
    alphaV: number, betaPi: number, ent: number, wmW: number,
    wm0: number, wm1: number, wm2: number, wm3: number, wm4: number, wm5: number, wm6: number, wm7: number,
  ): number;
  memory: WebAssembly.Memory;
}

const hyperOr = (h: AcHyper | undefined): [number, number, number, number] => [
  h && Number.isFinite(h.alphaV) ? h.alphaV : AC_ALPHA_V_DEFAULT,
  h && Number.isFinite(h.betaPi) ? h.betaPi : AC_BETA_PI_DEFAULT,
  h && Number.isFinite(h.ent) ? h.ent : AC_ENT_DEFAULT,
  h && Number.isFinite(h.wmW) ? h.wmW : AC_WM_W_DEFAULT,
];

/** 单批前向（≤ maxN 个文明）：权重逐文明写入内核缓冲区，整批一次过线 */
function forwardChunk(
  ex: RawExports,
  w: Float32Array,
  x: Float32Array,
  y: Float32Array,
  views: () => void,
  weights: Float32Array[],
  xs: Float32Array,
  maxN: number,
): Float32Array {
  views();
  const cnt = Math.min(weights.length, maxN);
  for (let k = 0; k < cnt; k++) {
    const wk = weights[k];
    if (wk.length !== CX_PARAMS) throw new Error(`[cortex] 权重长度 ${wk.length} ≠ ${CX_PARAMS}`);
    w.set(wk, k * CX_PARAMS);
  }
  x.set(xs.subarray(0, cnt * CX_IN));
  ex.cx_forward(cnt);
  return y.slice(0, cnt * CX_OUT);
}

let cached: Promise<CxKernel | null> | null = null;

/** 从已编译模块实例化（结构指纹校验失败 → null） */
export function kernelFromModule(mod: WebAssembly.Module): CxKernel | null {
  let ex: RawExports;
  try {
    const inst = new WebAssembly.Instance(mod, {}) as unknown as { exports: RawExports };
    ex = inst.exports;
  } catch {
    return null;
  }
  if (ex.cx_in() !== CX_IN || ex.cx_out() !== CX_OUT || ex.cx_params() !== CX_PARAMS) return null;
  if ((ex.cx_abi() >>> 16) !== CX_ARCH_VERSION) return null;
  const maxN = ex.cx_maxn();
  // 内核缓冲区在首次调用时才分配（会增长 wasm 内存）——先触发全部分配，再取稳定指针
  ex.cx_bufw();
  ex.cx_bufx();
  ex.cx_bufy();
  ex.cx_bufs();
  ex.cx_bufn();
  ex.cx_bufi();
  let w = new Float32Array(ex.memory.buffer, ex.cx_bufw(), (maxN + 1) * CX_PARAMS);
  let x = new Float32Array(ex.memory.buffer, ex.cx_bufx(), maxN * CX_IN);
  let y = new Float32Array(ex.memory.buffer, ex.cx_bufy(), maxN * CX_OUT);
  let s = new Float32Array(ex.memory.buffer, ex.cx_bufs(), CX_PARAMS);
  let n = new Float32Array(ex.memory.buffer, ex.cx_bufn(), CX_PARAMS);
  let i = new Float32Array(ex.memory.buffer, ex.cx_bufi(), CX_PARAMS);
  const views = (): void => {
    // 内存增长后旧视图失效——按需重建
    if (w.buffer !== ex.memory.buffer) {
      w = new Float32Array(ex.memory.buffer, ex.cx_bufw(), (maxN + 1) * CX_PARAMS);
      x = new Float32Array(ex.memory.buffer, ex.cx_bufx(), maxN * CX_IN);
      y = new Float32Array(ex.memory.buffer, ex.cx_bufy(), maxN * CX_OUT);
      s = new Float32Array(ex.memory.buffer, ex.cx_bufs(), CX_PARAMS);
      n = new Float32Array(ex.memory.buffer, ex.cx_bufn(), CX_PARAMS);
      i = new Float32Array(ex.memory.buffer, ex.cx_bufi(), CX_PARAMS);
    }
  };
  return {
    forward(weights, xs) {
      views();
      // 超过单批上限（MAXN）时分块推理——任何文明都不会因批大小被丢弃
      if (weights.length <= maxN) return forwardChunk(ex, w, x, y, views, weights, xs, maxN);
      const out = new Float32Array(weights.length * CX_OUT);
      for (let base = 0; base < weights.length; base += maxN) {
        const part = forwardChunk(
          ex,
          w,
          x,
          y,
          views,
          weights.slice(base, base + maxN),
          xs.subarray(base * CX_IN, Math.min(weights.length, base + maxN) * CX_IN),
          maxN,
        );
        out.set(part, base * CX_OUT);
      }
      return out;
    },
    mutate(src, sig, scale, insight, insightGain, rng) {
      views();
      // 暂存槽 → 第 0 槽作源；结果落在 MAXN 槽
      w.set(src, 0);
      s.set(sig);
      if (insight && insight.length === CX_PARAMS) i.set(insight);
      else i.fill(0);
      // 两个 f64 → 64 位状态（避免字面量语法：工程 tsconfig 目标低于 ES2020）
      const hi = BigInt(Math.floor(rng() * 4294967296));
      const lo = BigInt(Math.floor(rng() * 4294967296));
      const rngState = hi * BigInt(4294967296) + lo;
      ex.cx_mutate(0, scale, insightGain, rngState);
      return { w: w.slice(maxN * CX_PARAMS, (maxN + 1) * CX_PARAMS), noise: n.slice() };
    },
    adapt(sig, noise) {
      views();
      s.set(sig);
      n.set(noise);
      ex.cx_adapt(CX_SV_TAU, CX_SV_MIN, CX_SV_MAX);
      sig.set(s);
    },
    valid(wk) {
      views();
      w.set(wk, 0);
      return ex.cx_valid(0) === 1;
    },
    acUpdate(wk, xk, action, logpOld, reward, vNext, hyper, wmT) {
      views();
      w.set(wk, 0);
      x.set(xk.subarray(0, CX_IN), 0); // 转移态写入 bufx 第 0 行（前向已完成——复用安全）
      const [av, bp, ec, ww] = hyperOr(hyper);
      const t = wmT;
      const delta = ex.cx_ac_update(0, action, logpOld, reward, vNext, av, bp, ec, ww, t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7]);
      if (Number.isFinite(delta)) wk.set(w.subarray(0, CX_PARAMS)); // 更新后的权重读回宿主
      return delta;
    },
    replayBatch(wk, xs, xns, as, logps, rs, hyper) {
      views();
      const k = as.length;
      w.set(wk, 0); // 权重批首一次进内核（K 次更新共用槽 0——免逐样本 168KB 往返）
      const deltas = new Float32Array(k);
      let okAll = true;
      for (let j = 0; j < k; j++) {
        // v(s') 重估：现权重对后继态前向（bufx 第 0 行；bufy 第 0 槽回读）
        x.set(xns.subarray(j * CX_IN, j * CX_IN + CX_IN), 0);
        ex.cx_forward(1);
        const vNext = Math.tanh(y[14]);
        // 世界模型目标：后继态核心国情（tanh 域）——回放同样训练世界模型
        const t: number[] = [];
        for (let u = 0; u < 8; u++) t.push(Math.tanh(xns[j * CX_IN + WM_HOST_IDX[u]] / 1.5));
        // 转移态更新：cx_ac_update 内建 off-policy 比率校正（clamp [0.25,4]）
        x.set(xs.subarray(j * CX_IN, j * CX_IN + CX_IN), 0);
        const [av, bp, ec, ww] = hyperOr(hyper);
        deltas[j] = ex.cx_ac_update(0, as[j], logps[j], rs[j], vNext, av, bp, ec, ww, t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7]);
        if (!Number.isFinite(deltas[j])) okAll = false;
      }
      if (okAll) wk.set(w.subarray(0, CX_PARAMS)); // 全批健康才读回（任一 NaN：内核未写坏步 + 宿主整批回滚）
      return deltas;
    },
  };
}

/** 世界模型特征索引（与 nn.ts CX_WM_IDX 成对——内核接线内部用） */
const WM_HOST_IDX = [1, 3, 4, 5, 7, 9, 10, 15];

/**
 * 加载内核（同一 URL 只加载一次）。wasmUrl 为完整路径；fetch 不可用或加载失败 → null。
 */
export function loadCxKernel(wasmUrl: string): Promise<CxKernel | null> {
  if (!cached) {
    cached = (async () => {
      try {
        if (typeof fetch !== 'function') return null;
        const res = await fetch(wasmUrl);
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const mod = await WebAssembly.compile(buf);
        return kernelFromModule(mod);
      } catch {
        return null;
      }
    })();
    // 失败不缓存：下次心跳可重试
    void cached.then((k) => {
      if (!k) cached = null;
    });
  }
  return cached;
}
