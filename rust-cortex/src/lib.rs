// ============ wbcortex — 文明皮层决策网络内核 v5「Hyperion」（Rust → WASM） ============
// v1.14.0 神经智能体超级升级：46 → 128 → 128(残差) → 128(残差) → 23，42007 参数
//（v4 的 5.2 倍；rust-trainer 超大量数据后训练出的「治国基础模型」即为此构型）。
//
// 热循环全部下沉 Rust：
//   · cx_forward：批量前向（三层双残差干线）
//       h1 = tanh(W1·x + b1)
//       h2 = tanh(W2·h1 + b2) + h1        ← 预激活残差跳连
//       h3 = tanh(W3·h2 + b3) + h2        ← 预激活残差跳连
//       out = W4·h3 + b4
//   · cx_mutate：高斯变异（逐参数步长向量）+ 洞察方向强化（RSI：沿历史成功方向复利探索）
//       w'[i] = w[i] + σ_i·scale·(ξ_i + insight_gain·insight_i)
//   · cx_adapt：收编后逐参数步长自适应
//   · cx_ac_update（v5）：世代内在线 actor-critic——真正的决策级强化学习：
//       · 超参逐文明自调（alpha_v / beta_pi / ent_coef 由宿主元参数传入——RSI 的
//         learning-to-learn 面向：文明自己演化自己的学习机器）
//       · 世界模型头（out[15..22]）在线 MSE：预测下一心跳 8 维核心国情——好奇心之源
//       · 反传为严格推导的残差双路梯度（v4 的近似梯度在 v5 修正）
//
// 输出 23 维：
//   [0..5]   人格六维 logits（sigmoid → 0.05..0.95）
//   [6..13]  国策谕令 logits（softmax 8 类）
//   [14]     自我评估 value（tanh）
//   [15..22] 世界模型：下一心跳核心国情预测（tanh 域）
//
// 演化账本（世代结算 / 1/5 法则 / 精英回滚 / 革新 / 交流 / 元参数演化）仍在 TS 宿主——
// 它们是每世代一次的标量运算；这里只承接每心跳、每文明的浮点密集部分。
//
// ABI：raw C（无 wasm-bindgen）。缓冲区指针为 wasm 内存字节偏移（TS 侧直接作
// Float32Array 的 byteOffset）。与 JS 回退路径（nn.ts）的功能等价关系：前向是同一
// 数学式的两种实现（f32 对 f64，容差 1e-4 内一致）；变异与在线学习的随机流/浮点序
// 不要求两侧逐位一致（学习本身是探索——按项目定论只求功能等价）。

#![allow(clippy::missing_safety_doc)]
#![allow(static_mut_refs)]
#![allow(clippy::too_many_arguments)]

use std::f32::consts::PI;

// ---------------- 网络结构（与 nn.ts 的常量成对维护；cx_abi 导出供 TS 校验） ----------------
/// 输入维：32 维国情特征 + 6 维人格记忆 + 8 维上次谕令 one-hot
pub const CX_IN: usize = 46;
pub const CX_H1: usize = 128;
pub const CX_H2: usize = 128;
pub const CX_H3: usize = 128;
/// 输出维：人格 6 + 谕令 8 + value 1 + 世界模型 8
pub const CX_OUT: usize = 23;
pub const CX_O_W1: usize = 0;
pub const CX_O_B1: usize = CX_IN * CX_H1;
pub const CX_O_W2: usize = CX_O_B1 + CX_H1;
pub const CX_O_B2: usize = CX_O_W2 + CX_H1 * CX_H2;
pub const CX_O_W3: usize = CX_O_B2 + CX_H2;
pub const CX_O_B3: usize = CX_O_W3 + CX_H2 * CX_H3;
pub const CX_O_W4: usize = CX_O_B3 + CX_H3;
pub const CX_O_B4: usize = CX_O_W4 + CX_H3 * CX_OUT;
pub const CX_PARAMS: usize = CX_O_B4 + CX_OUT;
/// 架构指纹（与 nn.ts CX_ARCH_VERSION 一致）
pub const CX_ARCH_VERSION: u32 = 5; // v5 Hyperion：三层双残差 + 世界模型头 + 元学习率 AC + 洞察变异
/// 单批最多文明数（第 MAXN 槽是变异专用暂存槽）
pub const MAXN: usize = 128;
/// 谕令头宽度（softmax 8 类——与 nn.ts CX_NDIR 成对）
pub const CX_NDIR_HEADS: usize = 8;
/// 世界模型头宽度（out[15..22]——与宿主 CX_WM_IDX 成对）
pub const CX_WM_N: usize = 8;

const W_LEN: usize = (MAXN + 1) * CX_PARAMS;
const S_LEN: usize = CX_PARAMS; // 逐参数步长向量（变异 / 自适应）
const N_LEN: usize = CX_PARAMS; // 上次变异的噪声 ξ（收编后自适应用）
const I_LEN: usize = CX_PARAMS; // 洞察方向向量（RSI：成功变异方向的 EMA——单槽暂存）

struct Bufs {
    w: &'static mut [f32],
    x: &'static mut [f32],
    y: &'static mut [f32],
    s: &'static mut [f32],
    n: &'static mut [f32],
    i: &'static mut [f32],
}

fn leak(len: usize) -> &'static mut [f32] {
    let v = vec![0f32; len];
    Box::leak(v.into_boxed_slice())
}

static mut BUFS: Option<Bufs> = None;

fn bufs() -> &'static mut Bufs {
    unsafe {
        if BUFS.is_none() {
            BUFS = Some(Bufs {
                w: leak(W_LEN),
                x: leak(MAXN * CX_IN),
                y: leak(MAXN * CX_OUT),
                s: leak(S_LEN),
                n: leak(N_LEN),
                i: leak(I_LEN),
            });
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

// ---------------- 单实例前向（ac_update 内部复用） ----------------
#[inline]
fn forward_one(w: &[f32], x: &[f32], h1: &mut [f32], h2: &mut [f32], h3: &mut [f32], out: &mut [f32]) {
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
        h2[t] = (acc + h1[t]).tanh(); // 残差跳连 1
    }
    for t in 0..CX_H3 {
        let mut acc = w[CX_O_B3 + t];
        let base = CX_O_W3 + t;
        for i in 0..CX_H2 {
            acc += h2[i] * w[base + i * CX_H3];
        }
        h3[t] = (acc + h2[t]).tanh(); // 残差跳连 2
    }
    for j in 0..CX_OUT {
        let mut acc = w[CX_O_B4 + j];
        let base = CX_O_W4 + j;
        for i in 0..CX_H3 {
            acc += h3[i] * w[base + i * CX_OUT];
        }
        out[j] = acc;
    }
}

// ---------------- 导出面 ----------------

/// ABI 指纹：(架构版本 << 16) | 参数总量低 16 位；TS 用于确认结构成对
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

/// 洞察方向向量缓冲区（v5 RSI：宿主变异前写入单位化的成功方向 EMA）
#[no_mangle]
pub extern "C" fn cx_bufi() -> u32 {
    bufs().i.as_mut_ptr() as u32
}

/// 批量前向：第 k 文明用 W[k] 与 X[k*IN..]，写 Y[k*OUT..]。n 超出 MAXN 按 MAXN 截断。
#[no_mangle]
pub extern "C" fn cx_forward(n: u32) -> u32 {
    let n = (n as usize).min(MAXN);
    let b = bufs();
    let mut h1 = [0f32; CX_H1];
    let mut h2 = [0f32; CX_H2];
    let mut h3 = [0f32; CX_H3];
    for k in 0..n {
        let w = &b.w[k * CX_PARAMS..(k + 1) * CX_PARAMS];
        let x = &b.x[k * CX_IN..(k + 1) * CX_IN];
        forward_one(w, x, &mut h1, &mut h2, &mut h3, &mut b.y[k * CX_OUT..(k + 1) * CX_OUT]);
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

/// 变异：src = W[slot]，dst = W[MAXN]；步长 = S[i] × scale；
/// RSI 洞察方向：w'[i] = w[i] + σ_i·scale·(ξ_i + insight_gain·I[i])——
/// 沿历史成功变异方向强化探索（经验的复利）。噪声 ξ 写入 N（自适应账本只记探索噪声）。
/// rng 为 splitmix64 状态，返回推进后的状态。
#[no_mangle]
pub extern "C" fn cx_mutate(slot: u32, scale: f32, insight_gain: f32, rng: u64) -> u64 {
    let slot = (slot as usize).min(MAXN);
    let b = bufs();
    let mut st = rng | 1; // 奇数化：全零状态也能推进
    let src = slot * CX_PARAMS;
    let dst = MAXN * CX_PARAMS;
    let mut spare: Option<f32> = None;
    let ig = if insight_gain.is_finite() { insight_gain.clamp(0.0, 4.0) } else { 0.0 };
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
        let noise = z * sd + sd * ig * b.i[i];
        b.n[i] = z;
        b.w[dst + i] = b.w[src + i] + noise;
    }
    st
}

/// 收编后逐参数步长自适应：S[i] *= exp(tau × (ξ[i]² − 1))，并钳制到 [lo, hi]。
#[no_mangle]
pub extern "C" fn cx_adapt(tau: f32, lo: f32, hi: f32) {
    let b = bufs();
    for i in 0..CX_PARAMS {
        let xi = b.n[i];
        let f = (tau * (xi * xi - 1.0)).exp();
        b.s[i] = (b.s[i] * f).clamp(lo, hi);
    }
}

// ---------------- v5：世代内在线 actor-critic（决策级强化学习 + 元学习率 + 世界模型） ----------------
// 转移 (s, a, r, s')：s = 上心跳决策态（宿主经 bufx 第 0 行灌入），a = 上心跳谕令，
// r = 本窗适应度差分（含好奇心内在奖励——宿主合成），s' 的价值 v_next = 本心跳网络自评。
// 超参 alpha_v / beta_pi / ent_coef 逐文明由宿主元参数传入（RSI learning-to-learn 面）。
// 世界模型：out[15..22] 经 tanh 预测下一心跳 8 维核心国情；wm0..wm7 为实测目标，
// wm_w 为辅助损失权重（好奇心的「灵魂建模世界」训练面）。
// 更新（对 W[slot] 就地，f32）：
//   前向缓存 h1/h2/h3/out（同一权重重放 s）
//   δ = r + γ·v_next − tanh(out[14])                    （TD 误差——advantage）
//   ratio = clamp(exp(log π_new(a|s) − logp_old), 0.25, 4)（off-policy 校正）
//   价值头：g[14] = α_v · δ                              （TD(0) 回归）
//   策略头：g[6+a] −= β_pi · ratio · δ；g[6+j] += β_pi · ratio · δ · p_j（j≠a）
//           g[6+j] += β_pi · ENT · p_j·(log p_j + H)      （熵正则——探索不熄）
//   世界模型：pred_j = tanh(out[15+j])；g[15+j] = wm_w · (pred_j − t_j) · (1 − pred_j²)
//   反传（严格残差双路梯度）：gu3 → 跳线恒等 + W3ᵉ 主线 → gu2 → … → gu1 → W1
//   权重就地更新（±80 钳制，NaN 拒绝整步）
pub const AC_GAMMA: f32 = 0.9;

/// 在线 actor-critic 一步：W[slot] 就地更新；x 已由宿主写入 bufx 第 0 行，洞察/步长不涉及。
/// 返回 δ（f32）；NaN 输入或权重越界 → 返回 NaN（宿主丢弃该步并回滚权重）。
#[no_mangle]
pub extern "C" fn cx_ac_update(
    slot: u32,
    action: u32,
    logp_old: f32,
    reward: f32,
    v_next: f32,
    alpha_v: f32,
    beta_pi: f32,
    ent_coef: f32,
    wm_w: f32,
    wm0: f32,
    wm1: f32,
    wm2: f32,
    wm3: f32,
    wm4: f32,
    wm5: f32,
    wm6: f32,
    wm7: f32,
) -> f32 {
    let slot = (slot as usize).min(MAXN);
    let b = bufs();
    let w_base = slot * CX_PARAMS;
    let x = &b.x[0..CX_IN];
    // —— 前向（缓存 h1/h2/h3/out）——
    let mut h1 = [0f32; CX_H1];
    let mut h2 = [0f32; CX_H2];
    let mut h3 = [0f32; CX_H3];
    let mut out = [0f32; CX_OUT];
    forward_one(&b.w[w_base..w_base + CX_PARAMS], x, &mut h1, &mut h2, &mut h3, &mut out);
    // —— 谕令 softmax（out[6..13]）——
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
    for pj in p.iter_mut() { *pj /= z; }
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
    // —— 元学习率防御性钳制（宿主元参数失控时不至于炸网络）——
    let av = if alpha_v.is_finite() { alpha_v.clamp(0.0, 0.05) } else { AC_ALPHA_V_DEFAULT };
    let bp = if beta_pi.is_finite() { beta_pi.clamp(0.0, 0.02) } else { AC_BETA_PI_DEFAULT };
    let ec = if ent_coef.is_finite() { ent_coef.clamp(0.0, 0.02) } else { AC_ENT_DEFAULT };
    let ww = if wm_w.is_finite() { wm_w.clamp(0.0, 1.0) } else { AC_WM_W_DEFAULT };
    // —— 输出梯度 ——
    let mut g_out = [0f32; CX_OUT];
    g_out[14] = av * delta; // 价值头 TD 回归
    for j in 0..CX_NDIR_HEADS {
        if j == a {
            g_out[6 + j] -= bp * ratio * delta; // REINFORCE（上升取负梯）
        } else {
            g_out[6 + j] += bp * ratio * delta * p[j]; // softmax 雅可比
        }
        g_out[6 + j] += bp * ec * p[j] * ((p[j] + 1e-12f32).ln() + h_ent); // 熵正则
    }
    // 世界模型头 MSE（tanh 输出域；梯度取负——权重 += g 是「下降」方向）
    let wm_t = [wm0, wm1, wm2, wm3, wm4, wm5, wm6, wm7];
    for j in 0..CX_WM_N {
        let pred = out[15 + j].tanh();
        if !pred.is_finite() { continue; }
        let err = pred - wm_t[j];
        g_out[15 + j] = -ww * err * (1.0 - pred * pred);
    }
    // —— 反传（严格残差双路梯度）——
    // 世界模型行不回传干线（读出头专属：wm 在共享认知之上快速建模世界，
    // 且与策略/价值学习零干扰——干线只为人格与国策服务）。
    // 读出步按 ‖h3‖² 归一化：logit 每步修正 ww 比例的误差（与干线宽度/激活尺度
    // 无关——未归一化的折叠步长会随 ‖h3‖² 放大而越过 2 发散）。
    let mut g_trunk = g_out;
    for j in 0..CX_WM_N {
        g_trunk[15 + j] = 0.0;
    }
    let mut h3sq = 0f32;
    for t in 0..CX_H3 {
        h3sq += h3[t] * h3[t];
    }
    let wm_inv = if h3sq > 1e-8 { 1.0 / h3sq } else { 0.0 };
    // 层 4（线性）：g_h3 = W4ᵉ·g_trunk
    let mut g_h3 = [0f32; CX_H3];
    for t in 0..CX_H3 {
        let mut s = 0f32;
        for j in 0..CX_OUT {
            s += g_trunk[j] * b.w[w_base + CX_O_W4 + t * CX_OUT + j];
        }
        g_h3[t] = s;
    }
    // 块 3：h3 = tanh(W3·h2 + b3 + h2)
    let mut gu3 = [0f32; CX_H3];
    let mut g_h2 = [0f32; CX_H2];
    for t in 0..CX_H3 {
        gu3[t] = g_h3[t] * (1.0 - h3[t] * h3[t]);
        g_h2[t] = gu3[t]; // 跳线恒等直通
    }
    // 块 2：h2 = tanh(W2·h1 + b2 + h1)
    let mut gu2 = [0f32; CX_H2];
    let mut g_h1 = [0f32; CX_H1];
    for t in 0..CX_H2 {
        gu2[t] = g_h2[t] * (1.0 - h2[t] * h2[t]);
        g_h1[t] = gu2[t]; // 跳线恒等直通
    }
    // h1 经 tanh 的预激活导数
    let mut gu1 = [0f32; CX_H1];
    for t in 0..CX_H1 {
        gu1[t] = g_h1[t] * (1.0 - h1[t] * h1[t]);
    }
    // —— 权重就地更新（先校验后写：NaN/越界整步拒绝）——
    let mut ok = true;
    for t in 0..CX_H1 {
        for i in 0..CX_IN {
            let v = b.w[w_base + CX_O_W1 + i * CX_H1 + t] + gu1[t] * x[i];
            if !v.is_finite() || v.abs() > 80.0 { ok = false; }
        }
    }
    for t in 0..CX_H2 {
        for i in 0..CX_H1 {
            let v = b.w[w_base + CX_O_W2 + i * CX_H2 + t] + gu2[t] * h1[i];
            if !v.is_finite() || v.abs() > 80.0 { ok = false; }
        }
    }
    for t in 0..CX_H3 {
        for i in 0..CX_H2 {
            let v = b.w[w_base + CX_O_W3 + i * CX_H3 + t] + gu3[t] * h2[i];
            if !v.is_finite() || v.abs() > 80.0 { ok = false; }
        }
    }
    for t in 0..CX_H3 {
        for j in 0..CX_OUT {
            let g = if j >= 15 { g_out[j] * wm_inv } else { g_out[j] };
            let v = b.w[w_base + CX_O_W4 + t * CX_OUT + j] + g * h3[t];
            if !v.is_finite() || v.abs() > 80.0 { ok = false; }
        }
    }
    if !ok { return f32::NAN; }
    // 写入（W1/W2/W3/W4 + 全部偏置）
    for t in 0..CX_H1 {
        for i in 0..CX_IN {
            b.w[w_base + CX_O_W1 + i * CX_H1 + t] += gu1[t] * x[i];
        }
        let v = b.w[w_base + CX_O_B1 + t] + gu1[t];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B1 + t] = v; }
    }
    for t in 0..CX_H2 {
        for i in 0..CX_H1 {
            b.w[w_base + CX_O_W2 + i * CX_H2 + t] += gu2[t] * h1[i];
        }
        let v = b.w[w_base + CX_O_B2 + t] + gu2[t];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B2 + t] = v; }
    }
    for t in 0..CX_H3 {
        for i in 0..CX_H2 {
            b.w[w_base + CX_O_W3 + i * CX_H3 + t] += gu3[t] * h2[i];
        }
        let v = b.w[w_base + CX_O_B3 + t] + gu3[t];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B3 + t] = v; }
    }
    for t in 0..CX_H3 {
        for j in 0..CX_OUT {
            let g = if j >= 15 { g_out[j] * wm_inv } else { g_out[j] };
            b.w[w_base + CX_O_W4 + t * CX_OUT + j] += g * h3[t];
        }
    }
    for j in 0..CX_OUT {
        let v = b.w[w_base + CX_O_B4 + j] + g_out[j];
        if v.is_finite() && v.abs() <= 80.0 { b.w[w_base + CX_O_B4 + j] = v; }
    }
    delta
}

/// 元学习率缺省（宿主元参数不可用时回退到 v4 终版数值纪律）
pub const AC_ALPHA_V_DEFAULT: f32 = 0.004;
pub const AC_BETA_PI_DEFAULT: f32 = 0.002;
pub const AC_ENT_DEFAULT: f32 = 0.003;
pub const AC_WM_W_DEFAULT: f32 = 0.25;
