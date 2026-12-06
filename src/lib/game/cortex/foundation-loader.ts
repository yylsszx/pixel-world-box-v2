// ============ 治国基础模型装载器（rust-trainer cortex 产物 → 运行时权重） ============
// foundation.ts 由 rust-trainer 自动生成（Int8 逐张量量化 + base64 + scales）；
// 本模块按需解码为 CX_PARAMS 单段 Float32Array（首次访问懒解码，进程内缓存）。
// 解码失败 / 架构指纹不符 → 返回 null（宿主退回全新随机初始化——功能不丢）。
import { CX_ARCH_VERSION, CX_PARAMS, CX_H1, CX_H2, CX_H3, CX_IN, CX_OUT } from './nn';
import { CX_FOUNDATION_AV, CX_FOUNDATION_B64, CX_FOUNDATION_SCALES } from './foundation';

let cache: Float32Array | null | undefined;

/** 张量布局偏移（与 rust-cortex / nn.ts 成对：w1 b1 w2 b2 w3 b3 w4 b4） */
const T_LEN = [
  CX_IN * CX_H1,
  CX_H1,
  CX_H1 * CX_H2,
  CX_H2,
  CX_H2 * CX_H3,
  CX_H3,
  CX_H3 * CX_OUT,
  CX_OUT,
];

function tensorOffsets(): number[] {
  const offs: number[] = [];
  let acc = 0;
  for (const t of T_LEN) {
    offs.push(acc);
    acc += t;
  }
  return offs;
}

function decode(): Float32Array | null {
  try {
    if (CX_FOUNDATION_AV !== CX_ARCH_VERSION) return null; // 架构指纹不符：弃用
    const total = T_LEN.reduce((a, b) => a + b, 0);
    if (total !== CX_PARAMS) return null;
    // base64 → 字节
    const bin = atob(CX_FOUNDATION_B64);
    if (bin.length !== total) return null; // 长度对不上：产物损坏
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const q = new Int8Array(bytes.buffer);
    // 逐张量反量化
    const w = new Float32Array(CX_PARAMS);
    const offs = tensorOffsets();
    for (let t = 0; t < 8; t++) {
      const o = offs[t];
      const s = CX_FOUNDATION_SCALES[t];
      for (let i = 0; i < T_LEN[t]; i++) w[o + i] = q[o + i] * s;
    }
    // 健全性
    for (let i = 0; i < CX_PARAMS; i++) {
      if (!Number.isFinite(w[i]) || Math.abs(w[i]) > 80) return null;
    }
    return w;
  } catch {
    return null;
  }
}

/** 基础模型权重（懒解码 + 缓存；不可用 → null） */
export function foundationWeights(): Float32Array | null {
  if (cache === undefined) cache = decode();
  return cache;
}

/** 基础模型可用性（诊断/面板） */
export function foundationReady(): boolean {
  return foundationWeights() !== null;
}
