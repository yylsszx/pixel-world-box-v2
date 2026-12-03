// ============ fdmath.ts — fdlibm 位精确移植（TS 生产版） ============
// 与 rust-core/src/jsmath.rs 同算法同常量（对 netlib 原始 C 编译版 200000 样本 0 位差验证）。
// 【v1.5 跨路径 parity】V8 的 Math.hypot（Torque 自研缩放法）与 Math.sin（FMA 收缩编译）
// 与 fdlibm 存在末位位差（实测引擎值域 hypot 35%/sin 0.3% 位差——moveUnit/密度场/逃逸
// 角度全线受累，跨路径快照永不相等的根因之一）。模拟路径（与 Rust 批内核成对镜像的
// JS 函数：moveUnit/updateUnit 逃逸段/密度场/物理/风场）必须与内核同源 —— 双侧 fdlibm。
// 渲染/UI/一次性世界生成等非镜像路径仍用原生 Math.*（性能优先，不涉确定性）。
// 注意：JS 位运算符优先级与 Rust 不同（== 紧于 |），全部表达式显式括号对齐 Rust 语义。

const _buf = new ArrayBuffer(8);
const _f64 = new Float64Array(_buf);
const _u32 = new Uint32Array(_buf);

/** f64 高 32 位（i32 语义） */
function hiWord(x: number): number { _f64[0] = x; return _u32[1] | 0; }
/** f64 低 32 位（u32 语义） */
function loWord(x: number): number { _f64[0] = x; return _u32[0] >>> 0; }
/** 覆写高 32 位 */
function setHi(x: number, h: number): number { _f64[0] = x; _u32[1] = h | 0; return _f64[0]; }

// ---------------- __ieee754_hypot（fdlibm） ----------------
export function fdHypot(x: number, y: number): number {
  let a = x;
  let b = y;
  let ha = hiWord(x) & 0x7fffffff;
  let hb = hiWord(y) & 0x7fffffff;
  if (hb > ha) {
    const t = a; a = b; b = t;
    const th = ha; ha = hb; hb = th;
  }
  a = setHi(a, ha);
  b = setHi(b, hb);
  if (ha - hb > 0x3c00000) {
    return a + b;
  }
  let k = 0;
  if (ha > 0x5f300000) {
    if (ha >= 0x7ff00000) {
      let w = a + b;
      if (((ha & 0xfffff) | loWord(a)) === 0) {
        w = a;
      }
      if (((hb ^ 0x7ff00000) | loWord(b)) === 0) {
        w = b;
      }
      return w;
    }
    ha -= 0x25800000;
    hb -= 0x25800000;
    k += 600;
    a = setHi(a, ha);
    b = setHi(b, hb);
  }
  if (hb < 0x20b00000) {
    if (hb <= 0x000fffff) {
      if ((hb | loWord(b)) === 0) {
        return a;
      }
      const t1a = setHi(0.0, 0x7fd00000);
      b *= t1a;
      a *= t1a;
      k -= 1022;
    } else {
      ha += 0x25800000;
      hb += 0x25800000;
      k -= 600;
      a = setHi(a, ha);
      b = setHi(b, hb);
    }
  }
  let w = a - b;
  if (w > b) {
    const t1 = setHi(0.0, ha);
    const t2 = a - t1;
    w = Math.sqrt(t1 * t1 - (b * -b - t2 * (a + t1)));
  } else {
    a = a + a;
    const y1 = setHi(0.0, hb);
    const y2 = b - y1;
    const t1b = setHi(0.0, ha + 0x00100000);
    const t2b = a - t1b;
    w = Math.sqrt(t1b * y1 - (w * -w - (t1b * y2 + t2b * b)));
  }
  if (k !== 0) {
    const t1c = setHi(1.0, (hiWord(1.0) + (k * (1 << 20))) | 0);
    return t1c * w;
  }
  return w;
}

// ---------------- sin/cos 内核（fdlibm k_sin/k_cos + 中幅 rem_pio2） ----------------
const S_HALF = 5.00000000000000000000e-01;
const S_S1 = -1.66666666666666324348e-01;
const S_S2 = 8.33333333332248946124e-03;
const S_S3 = -1.98412698298579493134e-04;
const S_S4 = 2.75573137070700676789e-06;
const S_S5 = -2.50507602534068634195e-08;
const S_S6 = 1.58969099521155010221e-10;

function kSin(x: number, y: number, iy: number): number {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix < 0x3e400000) {
    if (Math.trunc(x) === 0) {
      return x;
    }
  }
  const z = x * x;
  const v = z * x;
  const r = S_S2 + z * (S_S3 + z * (S_S4 + z * (S_S5 + z * S_S6)));
  if (iy === 0) {
    return x + v * (S_S1 + z * r);
  }
  return x - ((z * (S_HALF * y - v * r) - y) - v * S_S1);
}

const C_ONE = 1.00000000000000000000e+00;
const C_C1 = 4.16666666666666019037e-02;
const C_C2 = -1.38888888888741095749e-03;
const C_C3 = 2.48015872894767294178e-05;
const C_C4 = -2.75573143513906633035e-07;
const C_C5 = 2.08757232129817482790e-09;
const C_C6 = -1.13596475577881948265e-11;

function kCos(x: number, y: number): number {
  const ix = hiWord(x) & 0x7fffffff;
  if (ix < 0x3e400000) {
    if (Math.trunc(x) === 0) {
      return C_ONE;
    }
  }
  const z = x * x;
  const r = z * (C_C1 + z * (C_C2 + z * (C_C3 + z * (C_C4 + z * (C_C5 + z * C_C6)))));
  if (ix < 0x3FD33333) {
    return C_ONE - (0.5 * z - (z * r - x * y));
  }
  const qx = ix > 0x3fe90000
    ? 0.28125
    : setHi(0.0, (ix - 0x00200000) | 0);
  const hz = 0.5 * z - qx;
  const a = C_ONE - qx;
  return a - (hz - (z * r - x * y));
}

const RP_HALF = 5.00000000000000000000e-01;
const RP_PIO2_1 = 1.57079632673412561417e+00;
const RP_PIO2_1T = 6.07710050650619224932e-11;
const RP_PIO2_2 = 6.07710050630396597660e-11;
const RP_PIO2_2T = 2.02226624879595063154e-21;
const RP_PIO2_3 = 2.02226624871116645580e-21;
const RP_PIO2_3T = 8.47842766036889956997e-32;
const RP_INVPIO2 = 6.36619772367581382433e-01;
const RP_NPIO2_HW = [
  0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C,
  0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C,
  0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A,
  0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
  0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
  0x404858EB, 0x404921FB,
];

/** 中幅 rem_pio2（游戏值域 |x| ≤ 8；大幅分支不可达——与 jsmath.rs rem_pio2_med 同构） */
function remPio2Med(x: number, y: Float64Array): number {
  const hx = hiWord(x);
  const ix = hx & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    y[0] = x;
    y[1] = 0.0;
    return 0;
  }
  if (ix < 0x4002d97c) {
    let z: number;
    if (hx > 0) {
      z = x - RP_PIO2_1;
      if (ix !== 0x3ff921fb) {
        y[0] = z - RP_PIO2_1T;
        y[1] = (z - y[0]) - RP_PIO2_1T;
      } else {
        z -= RP_PIO2_2;
        y[0] = z - RP_PIO2_2T;
        y[1] = (z - y[0]) - RP_PIO2_2T;
      }
      return 1;
    }
    z = x + RP_PIO2_1;
    if (ix !== 0x3ff921fb) {
      y[0] = z + RP_PIO2_1T;
      y[1] = (z - y[0]) + RP_PIO2_1T;
    } else {
      z += RP_PIO2_2;
      y[0] = z + RP_PIO2_2T;
      y[1] = (z - y[0]) + RP_PIO2_2T;
    }
    return -1;
  }
  if (ix <= 0x413921fb) {
    let t = Math.abs(x);
    let n = (t * RP_INVPIO2 + RP_HALF) | 0;
    const fn_ = n;
    let r = t - fn_ * RP_PIO2_1;
    let w = fn_ * RP_PIO2_1T;
    if (n < 32 && ix !== RP_NPIO2_HW[n - 1]) {
      y[0] = r - w;
    } else {
      const j = ix >>> 20;
      y[0] = r - w;
      let i = j - ((hiWord(y[0]) >>> 20) & 0x7ff);
      if (i > 16) {
        t = r;
        w = fn_ * RP_PIO2_2;
        r = t - w;
        w = fn_ * RP_PIO2_2T - ((t - r) - w);
        y[0] = r - w;
        i = j - ((hiWord(y[0]) >>> 20) & 0x7ff);
        if (i > 49) {
          const t2 = r;
          const w2 = fn_ * RP_PIO2_3;
          const r2 = t2 - w2;
          const w3 = fn_ * RP_PIO2_3T - ((t2 - r2) - w2);
          y[0] = r2 - w3;
        }
      }
    }
    y[1] = (r - y[0]) - w;
    if (hx < 0) {
      y[0] = -y[0];
      y[1] = -y[1];
      return -n;
    }
    return n;
  }
  y[0] = x;
  y[1] = 0.0;
  return 0;
}

const _sinY = new Float64Array(2);

/** fdlibm sin（与 jsmath.rs fd_sin 位一致；替换镜像路径中的 Math.sin） */
export function fdSin(x: number): number {
  const n = remPio2Med(x, _sinY);
  switch (n & 3) {
    case 0: return kSin(_sinY[0], _sinY[1], 1);
    case 1: return kCos(_sinY[0], _sinY[1]);
    case 2: return -kSin(_sinY[0], _sinY[1], 1);
    default: return -kCos(_sinY[0], _sinY[1]);
  }
}

/** fdlibm cos（与 jsmath.rs fd_cos 位一致——V8 Math.cos 在引擎值域本就位等，此出口为对称保险） */
export function fdCos(x: number): number {
  const n = remPio2Med(x, _sinY);
  switch (n & 3) {
    case 0: return kCos(_sinY[0], _sinY[1]);
    case 1: return -kSin(_sinY[0], _sinY[1], 1);
    case 2: return -kCos(_sinY[0], _sinY[1]);
    default: return kSin(_sinY[0], _sinY[1], 1);
  }
}
