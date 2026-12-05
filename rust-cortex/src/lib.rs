// ============ wbcortex — 文明皮层决策网络内核 v4（Rust → WASM） ============
// 皮层的热循环下沉到 Rust：
//   · cx_forward：批量前向（残差 MLP：46 态 → 64 → 64（残差）→ 15 策略）
//   · cx_mutate ：高斯变异（逐参数步长向量）+ cx_adapt：收编后逐参数步长自适应
//   · cx_ac_update（v4 新增）：世代内在线 actor-critic——真正的决策级强化学习。
//     每心跳一次决策，下心跳用适应度差分作奖励，对谕令 softmax 头做策略梯度
//     （off-policy 比率校正）+ 对价值头做 TD(0) 回归 + 熵正则保探索。
//     演化（跨世代探索）与学习（世代内信用分配）自此双驱动——「The Human Box 式
//     涌现式自主强化学习」的文明决策层。
// 演化账本（世代结算 / 1/5 法则 / 精英回滚 / 革新 / 交流）仍在 TS 宿主——它们是每世代
// 一次的标量运算，不值得跨 WASM 边界；这里只承接每心跳、每文明的浮点密集部分。
//
// ABI：raw C（无 wasm-bindgen）。TS 先把数据写进导出的静态缓冲区，再调用计算函数，
// 最后读回结果。缓冲区指针为 wasm 内存字节偏移（TS 侧直接作 Float32Array 的 byteOffset）。
//
// 与 JS 回退路径（nn.ts）的关系：前向是同一数学式的两种实现（f32 对 f64，容差 1e-4 内一致）；
// 变异与在线学习的随机流/浮点序不要求两侧逐位一致（学习本身是探索——按项目定论只求功能等价）。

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
pub const CX_ARCH_VERSION: u32 = 4; // v4：+cx_ac_update（世代内在线 actor-critic）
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

// ---------------- v4：世代内在线 actor-critic（决策级强化学习） ----------------
// 转移 (s, a, r, s')：s = 上心跳决策态（宿主经 bufx 第 0 行灌入），a = 上心跳谕令，
// r = 本窗适应度差分（宿主 reward 消息入账），s' 的价值 v_next = 本心跳网络自评。
// 更新（对 W[slot] 就地，f32）：
//   前向缓存 h1/h2/out（同一权重重放 s）
//   δ = r + γ·v_next − tanh(out[14])                    （TD 误差——advantage）
//   ratio = clamp(exp(log π_new(a|s) − logp_old), 0.25, 4)（off-policy 校正——跨世代变异后仍成立）
//   价值头：out[14] 梯 = α_v · δ                          （TD(0) 回归）
//   策略头：out[6+a] 梯 −= β_pi · ratio · δ              （REINFORCE 上升）
//           out[6+j] 梯 += β_pi · ratio · δ · p_j          （softmax 雅可比，j≠a）
//           out[6+j] 梯 −= β_pi · ENT_C · p_j·(log p_j + H)（熵正则——探索不熄）
//   反传残差干线（W2/W1 权重转置乘）+ 权重就地更新（±80 钳制，NaN 拒绝）
// 超参（终版数值纪律）：γ=0.9 / α_v=0.004 / β_pi=0.002 / ENT_C=0.003
pub const AC_GAMMA: f32 = 0.9;
pub const AC_ALPHA_V: f32 = 0.004;
pub const AC_BETA_PI: f32 = 0.002;
pub const AC_ENT: f32 = 0.003;

/// 在线 actor-critic 一步：W[slot] 就地更新；x 已由宿主写入 bufx 第 0 行。
/// 返回 δ（f32）；NaN 输入或权重越界 → 返回 NaN（宿主丢弃该步并回滚权重）。
#[no_mangle]
pub extern "C" fn cx_ac_update(slot: u32, action: u32, logp_old: f32, reward: f32, v_next: f32) -> f32 {
    let slot = (slot as usize).min(MAXN);
    let b = bufs();
    let w_base = slot * CX_PARAMS;
    let x = &b.x[0..CX_IN];
    // —— 前向（缓存 h1/h2/out）——
    let mut h1 = [0f32; CX_H1];
    let mut h2 = [0f32; CX_H2];
    let mut out = [0f32; CX_OUT];
    for t in 0..CX_H1 {
        let mut acc = b.w[w_base + CX_O_B1 + t];
        for i in 0..CX_IN {
            acc += x[i] * b.w[w_base + CX_O_W1 + i * CX_H1 + t];
        }
        h1[t] = acc.tanh();
    }
    for t in 0..CX_H2 {
        let mut acc = b.w[w_base + CX_O_B2 + t];
        for i in 0..CX_H1 {
            acc += h1[i] * b.w[w_base + CX_O_W2 + i * CX_H2 + t];
        }
        h2[t] = (acc + h1[t]).tanh();
    }
    for j in 0..CX_OUT {
        let mut acc = b.w[w_base + CX_O_B3 + j];
        for i in 0..CX_H2 {
            acc += h2[i] * b.w[w_base + CX_O_W3 + i * CX_OUT + j];
        }
        out[j] = acc;
    }
    // —— 谕令 softmax（out[6..13]）与价值（tanh(out[14])）——
    let a = (action as usize).min(CX_NDIR_HEADS - 1);
    let mut mx = f32::MIN;
    for j in 0..CX_NDIR_HEADS {
        if out[6 + j] > mx { mx = out[6 + j]; }
    }
    let mut p = [0f32; 8];
    let mut z = 0f32;
    for j in 0..CX_NDIR_HEADS {
        p[j] = (out[6 + j] - mx).exp();
        z += p[j];
    }
    for j in 0..CX_NDIR_HEADS { p[j] /= z; }
    let logp_new = (p[a] + 1e-12f32).ln();
    // TD 误差（advantage）：δ = r + γ·v' − v(s)
    let v_s = out[14].tanh();
    let delta = reward + AC_GAMMA * v_next - v_s;
    if !delta.is_finite() { return f32::NAN; }
    // off-policy 比率（变异跨世代后 π_new ≠ π_old）
    let mut ratio = (logp_new - logp_old).exp();
    if !ratio.is_finite() { ratio = 1.0; }
    ratio = ratio.clamp(0.25, 4.0);
    // 熵（保探索）
    let mut h_ent = 0f32;
    for j in 0..CX_NDIR_HEADS { h_ent -= p[j] * (p[j] + 1e-12f32).ln(); }
    // —— 输出梯度 ——
    let mut g_out = [0f32; CX_OUT];
    g_out[14] = AC_ALPHA_V * delta; // 价值头 TD 回归
    for j in 0..CX_NDIR_HEADS {
        if j == a {
            g_out[6 + j] -= AC_BETA_PI * ratio * delta; // REINFORCE（上升取负梯）
        } else {
            g_out[6 + j] += AC_BETA_PI * ratio * delta * p[j]; // softmax 雅可比
        }
        g_out[6 + j] -= AC_BETA_PI * AC_ENT * p[j] * ((p[j] + 1e-12f32).ln() + h_ent); // 熵正则
    }
    // —— 反传（残差干线：h2 = tanh(W2·h1+b2) + h1 —— 跳线与主线双路梯度）——
    let mut g_h2 = [0f32; CX_H2]; // 对 h2（残差输出）的梯度
    let mut g_h1 = [0f32; CX_H1];
    for j in 0..CX_OUT {
        if g_out[j] == 0.0 { continue; }
        for t in 0..CX_H2 {
            g_h2[t] += g_out[j] * b.w[w_base + CX_O_W3 + t * CX_OUT + j];
        }
    }
    // 预激活梯度：tanh_pre = h2 − h1（残差拆解）；g_pre = g_h2 · (1 − tanh_pre²)
    let mut g_pre = [0f32; CX_H2];
    for t in 0..CX_H2 {
        let tp = h2[t] - h1[t];
        g_pre[t] = g_h2[t] * (1.0 - tp * tp);
    }
    // h1 梯度：跳线恒等（g_h2 直通）+ W2 主线（g_pre · W2 列）
    for i in 0..CX_H1 {
        let mut acc = g_h2[i]; // 恒等跳线
        for t in 0..CX_H2 {
            acc += g_pre[t] * b.w[w_base + CX_O_W2 + i * CX_H2 + t];
        }
        g_h1[i] = acc;
    }
    // h1 经 tanh 的预激活导数
    for t in 0..CX_H1 {
        let d = 1.0 - h1[t] * h1[t];
        g_h1[t] *= d;
    }
    // —— 权重就地更新（先校验后写：NaN/越界整步拒绝）——
    // 预算新值并检查
    let mut ok = true;
    for t in 0..CX_H1 {
        for i in 0..CX_IN {
            let v = b.w[w_base + CX_O_W1 + i * CX_H1 + t] + g_h1[t] * x[i];
            if !v.is_finite() || v.abs() > 80.0 { ok = false; }
        }
    }
    if !ok { return f32::NAN; }
    for t in 0..CX_H1 {
        for i in 0..CX_IN {
            b.w[w_base + CX_O_W1 + i * CX_H1 + t] += g_h1[t] * x[i];
        }
        let v = b.w[w_base + CX_O_B1 + t] + g_h1[t];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B1 + t] = v; }
    }
    for t in 0..CX_H2 {
        for i in 0..CX_H1 {
            b.w[w_base + CX_O_W2 + i * CX_H2 + t] += g_pre[t] * h1[i];
        }
        let v = b.w[w_base + CX_O_B2 + t] + g_pre[t];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B2 + t] = v; }
    }
    for j in 0..CX_OUT {
        for t in 0..CX_H2 {
            b.w[w_base + CX_O_W3 + t * CX_OUT + j] += g_out[j] * h2[t];
        }
        let v = b.w[w_base + CX_O_B3 + j] + g_out[j];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B3 + j] = v; }
    }
    delta
}

/// 谕令头宽度（softmax 8 类——与 nn.ts CX_NDIR 成对）
const CX_NDIR_HEADS: usize = 8;
