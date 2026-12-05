// ============ wbcortex — 文明皮层决策网络内核 v3（Rust → WASM） ============
// 皮层的两个热循环下沉到 Rust：
//   · cx_forward：批量前向（残差 MLP：46 态 → 64 → 64（残差）→ 15 策略）
//   · cx_mutate ：高斯变异（逐参数步长向量）+ cx_adapt：收编后逐参数步长自适应
// 演化账本（世代结算 / 1/5 法则 / 精英回滚 / 革新 / 交流）仍在 TS 宿主——它们是每世代
// 一次的标量运算，不值得跨 WASM 边界；这里只承接每心跳、每文明的浮点密集部分。
//
// ABI：raw C（无 wasm-bindgen）。TS 先把数据写进导出的静态缓冲区，再调用计算函数，
// 最后读回结果。缓冲区指针为 wasm 内存字节偏移（TS 侧直接作 Float32Array 的 byteOffset）。
//
// 与 JS 回退路径（nn.ts）的关系：前向是同一数学式的两种实现（f32 对 f64，容差 1e-4 内一致）；
// 变异的随机流不同（学习本身是随机的，不要求两路径同序）。

#![allow(clippy::missing_safety_doc)]
#![allow(static_mut_refs)]

use std::f32::consts::PI;

// ---------------- 网络结构（与 nn.ts 的常量成对维护；cx_abi 导出供 TS 校验） ----------------
/// 输入维：32 维国情特征 + 6 维上次人格 + 8 维上次谕令 one-hot
pub const CX_IN: usize = 46;
pub const CX_H1: usize = 64;
pub const CX_H2: usize = 64;
pub const CX_OUT: usize = 15;
pub const CX_O_W1: usize = 0;
pub const CX_O_B1: usize = CX_IN * CX_H1;
pub const CX_O_W2: usize = CX_O_B1 + CX_H1;
pub const CX_O_B2: usize = CX_O_W2 + CX_H1 * CX_H2;
pub const CX_O_W3: usize = CX_O_B2 + CX_H2;
pub const CX_O_B3: usize = CX_O_W3 + CX_H2 * CX_OUT;
pub const CX_PARAMS: usize = CX_O_B3 + CX_OUT;
/// 架构指纹（与 nn.ts CX_ARCH_VERSION 一致）
pub const CX_ARCH_VERSION: u32 = 3;
/// 单批最多文明数（第 MAXN 槽是变异专用暂存槽）
pub const MAXN: usize = 128;

const W_LEN: usize = (MAXN + 1) * CX_PARAMS;
const S_LEN: usize = CX_PARAMS; // 逐参数步长向量（变异 / 自适应）
const N_LEN: usize = CX_PARAMS; // 上次变异的噪声 ξ（收编后自适应用）

struct Bufs {
    w: &'static mut [f32],
    x: &'static mut [f32],
    y: &'static mut [f32],
    s: &'static mut [f32],
    n: &'static mut [f32],
}

fn leak(len: usize) -> &'static mut [f32] {
    let v = vec![0f32; len];
    Box::leak(v.into_boxed_slice())
}

static mut BUFS: Option<Bufs> = None;

fn bufs() -> &'static mut Bufs {
    unsafe {
        if BUFS.is_none() {
            BUFS = Some(Bufs { w: leak(W_LEN), x: leak(MAXN * CX_IN), y: leak(MAXN * CX_OUT), s: leak(S_LEN), n: leak(N_LEN) });
        }
        BUFS.as_mut().unwrap_unchecked()
    }
}

// ---------------- RNG：splitmix64（逐实例种子由 TS 宿主的随机流派生） ----------------
fn splitmix(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9e3779b97f4a7c15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    z ^ (z >> 31)
}

/// (0,1) 开区间均匀样本
fn uniform(state: &mut u64) -> f32 {
    let u = (splitmix(state) >> 40) as f32 / 16777216.0;
    0.5 / 16777216.0 + u * (1.0 - 1.0 / 16777216.0)
}

/// 标准正态样本（Box–Muller）
fn gauss(state: &mut u64) -> (f32, f32) {
    let u = uniform(state).max(1e-12);
    let v = uniform(state);
    let r = (-2.0 * u.ln()).sqrt();
    (r * (2.0 * PI * v).cos(), r * (2.0 * PI * v).sin())
}

fn valid_range(w: &[f32]) -> bool {
    w.iter().all(|&v| v.is_finite() && v.abs() <= 80.0)
}

// ---------------- 导出面 ----------------

/// ABI 指纹：(架构版本 << 16) | 参数总量 < 65536 的校验位；TS 用于确认结构成对
#[no_mangle]
pub extern "C" fn cx_abi() -> u32 {
    (CX_ARCH_VERSION << 16) | (CX_PARAMS as u32 & 0xffff)
}

#[no_mangle]
pub extern "C" fn cx_in() -> u32 {
    CX_IN as u32
}

#[no_mangle]
pub extern "C" fn cx_out() -> u32 {
    CX_OUT as u32
}

#[no_mangle]
pub extern "C" fn cx_params() -> u32 {
    CX_PARAMS as u32
}

#[no_mangle]
pub extern "C" fn cx_maxn() -> u32 {
    MAXN as u32
}

/// 权重缓冲区（第 k 文明占 [k*P, (k+1)*P)；第 MAXN 槽 = 变异暂存）
#[no_mangle]
pub extern "C" fn cx_bufw() -> u32 {
    bufs().w.as_mut_ptr() as u32
}

#[no_mangle]
pub extern "C" fn cx_bufx() -> u32 {
    bufs().x.as_mut_ptr() as u32
}

#[no_mangle]
pub extern "C" fn cx_bufy() -> u32 {
    bufs().y.as_mut_ptr() as u32
}

/// 逐参数步长向量缓冲区
#[no_mangle]
pub extern "C" fn cx_bufs() -> u32 {
    bufs().s.as_mut_ptr() as u32
}

/// 上次变异噪声缓冲区（只读出用；由 cx_mutate 写入）
#[no_mangle]
pub extern "C" fn cx_bufn() -> u32 {
    bufs().n.as_mut_ptr() as u32
}

/// 批量前向：第 k 文明用 W[k] 与 X[k*IN..]，写 Y[k*OUT..]。n 超出 MAXN 按 MAXN 截断。
///
/// h1 = tanh(W1·x + b1)；h2 = tanh(h1 + W2·h1 + b2)；out = W3·h2 + b3
#[no_mangle]
pub extern "C" fn cx_forward(n: u32) -> u32 {
    let n = (n as usize).min(MAXN);
    let b = bufs();
    let mut h1 = [0f32; CX_H1];
    let mut h2 = [0f32; CX_H2];
    for k in 0..n {
        let w = &b.w[k * CX_PARAMS..(k + 1) * CX_PARAMS];
        let x = &b.x[k * CX_IN..(k + 1) * CX_IN];
        for t in 0..CX_H1 {
            let mut acc = w[CX_O_B1 + t];
            let base = CX_O_W1 + t;
            for i in 0..CX_IN {
                acc += x[i] * w[base + i * CX_H1];
            }
            h1[t] = acc.tanh();
        }
        for t in 0..CX_H2 {
            let mut acc = w[CX_O_B2 + t];
            let base = CX_O_W2 + t;
            for i in 0..CX_H1 {
                acc += h1[i] * w[base + i * CX_H2];
            }
            h2[t] = (acc + h1[t]).tanh(); // 残差跳连（H1==H2 同宽）
        }
        let y = &mut b.y[k * CX_OUT..(k + 1) * CX_OUT];
        for j in 0..CX_OUT {
            let mut acc = w[CX_O_B3 + j];
            let base = CX_O_W3 + j;
            for i in 0..CX_H2 {
                acc += h2[i] * w[base + i * CX_OUT];
            }
            y[j] = acc;
        }
    }
    n as u32
}

/// 就地校验第 slot 槽权重（NaN / 爆炸拒绝）→ 1 合法
#[no_mangle]
pub extern "C" fn cx_valid(slot: u32) -> u32 {
    let slot = (slot as usize).min(MAXN);
    let b = bufs();
    valid_range(&b.w[slot * CX_PARAMS..(slot + 1) * CX_PARAMS]) as u32
}

/// 变异：src = W[slot]，dst = W[MAXN]；步长 = S[i] × scale；噪声 ξ 写入 N。
/// rng 为 splitmix64 状态（TS 以两个 f64 派生），返回推进后的状态。
#[no_mangle]
pub extern "C" fn cx_mutate(slot: u32, scale: f32, rng: u64) -> u64 {
    let slot = (slot as usize).min(MAXN);
    let b = bufs();
    let mut st = rng | 1; // 奇数化：全零状态也能推进
    let src = slot * CX_PARAMS;
    let dst = MAXN * CX_PARAMS;
    let mut spare: Option<f32> = None;
    for i in 0..CX_PARAMS {
        let z = match spare.take() {
            Some(v) => v,
            None => {
                let (a, c) = gauss(&mut st);
                spare = Some(c);
                a
            }
        };
        let sd = (b.s[i] * scale).max(0.0);
        let noise = z * sd;
        b.n[i] = z;
        b.w[dst + i] = b.w[src + i] + noise;
    }
    st
}

/// 收编后逐参数步长自适应：S[i] *= exp(tau × (ξ[i]² − 1))，并钳制到 [lo, hi]。
/// 大步奏效的坐标放大步长、小步奏效的坐标收缩——步长随地形自我整形。
#[no_mangle]
pub extern "C" fn cx_adapt(tau: f32, lo: f32, hi: f32) {
    let b = bufs();
    for i in 0..CX_PARAMS {
        let xi = b.n[i];
        let f = (tau * (xi * xi - 1.0)).exp();
        b.s[i] = (b.s[i] * f).clamp(lo, hi);
    }
}
