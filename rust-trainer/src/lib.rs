// ============ pwb-trainer 公共库：RNG / 双隐层 MLP / Adam / Int8 量化 ============
// 神经智能体超级升级（v1.14.0）的训练基础设施。零第三方依赖（纯 std），
// 原生多线程批量训练——「极致后训练（超大量数据）」的执行体。
//
// 三件套：
//   · SplitMix64 RNG（种子可复现；每线程独立流）
//   · Mlp2：双隐层 tanh MLP（f32 前向缓存 + 手写反传 + Adam + 梯度裁剪）
//   · Int8 逐张量量化（scale = max|w|/127；反量化在运行时 TS 侧完成）

#![allow(clippy::too_many_arguments)]



// ---------------- RNG：splitmix64 ----------------

#[derive(Clone)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng { state: seed }
    }
    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }
    /// [0,1)
    #[inline]
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// [a,b)
    #[inline]
    pub fn uniform(&mut self, a: f64, b: f64) -> f64 {
        a + self.next_f64() * (b - a)
    }
    /// 伯努利
    #[inline]
    pub fn bern(&mut self, p: f64) -> bool {
        self.next_f64() < p
    }
}

/// 带高斯 spare 缓存的 RNG 包装（训练全流程统一入口）
#[derive(Clone)]
pub struct RngS {
    pub r: Rng,
    spare: Option<f64>,
}

impl RngS {
    pub fn new(seed: u64) -> Self {
        RngS { r: Rng::new(seed), spare: None }
    }
    #[inline]
    pub fn f64(&mut self) -> f64 {
        self.r.next_f64()
    }
    #[inline]
    pub fn u(&mut self, a: f64, b: f64) -> f64 {
        a + self.r.next_f64() * (b - a)
    }
    #[inline]
    pub fn bern(&mut self, p: f64) -> bool {
        self.r.next_f64() < p
    }
    /// 标准正态（Box–Muller，spare 缓存）
    #[inline]
    pub fn gauss(&mut self) -> f64 {
        if let Some(v) = self.spare.take() {
            return v;
        }
        let uu = self.r.next_f64().max(1e-12);
        let v = self.r.next_f64();
        let rad = (-2.0 * uu.ln()).sqrt();
        let a = rad * (2.0 * std::f64::consts::PI * v).cos();
        self.spare = Some(rad * (2.0 * std::f64::consts::PI * v).sin());
        a
    }
    /// [0,n) 整数
    #[inline]
    pub fn int(&mut self, n: usize) -> usize {
        (self.r.next_f64() * n as f64) as usize % n.max(1)
    }
}

// ---------------- 双隐层 MLP（f32 + Adam + 手写反传） ----------------

/// 参数布局：w1[n_in×h1] b1[h1] w2[h1×h2] b2[h2] w3[h2×n_out] b3[n_out]
pub struct Mlp2 {
    pub n_in: usize,
    pub h1: usize,
    pub h2: usize,
    pub n_out: usize,
    pub w1: Vec<f32>,
    pub b1: Vec<f32>,
    pub w2: Vec<f32>,
    pub b2: Vec<f32>,
    pub w3: Vec<f32>,
    pub b3: Vec<f32>,
    // 前向缓存
    pub a1: Vec<f32>, // tanh 后的 h1
    pub a2: Vec<f32>, // tanh 后的 h2
    pub out: Vec<f32>, // 线性输出
    // 梯度累加器
    g_w1: Vec<f32>,
    g_b1: Vec<f32>,
    g_w2: Vec<f32>,
    g_b2: Vec<f32>,
    g_w3: Vec<f32>,
    g_b3: Vec<f32>,
    // Adam 矩（与参数一一对应）
    m: Vec<Vec<f32>>,
    v: Vec<Vec<f32>>,
    adam_t: u32,
    grad_count: f32,
}

impl Mlp2 {
    pub fn new(n_in: usize, h1: usize, h2: usize, n_out: usize, rng: &mut RngS) -> Self {
        let xav = |fan_in: usize, fan_out: usize| {
            ((6.0 / (fan_in + fan_out) as f32).sqrt()) as f32
        };
        let mut w1 = vec![0f32; n_in * h1];
        for w in w1.iter_mut() {
            *w = (rng.u(-1.0, 1.0) * xav(n_in, h1) as f64) as f32;
        }
        let mut w2 = vec![0f32; h1 * h2];
        for w in w2.iter_mut() {
            *w = (rng.u(-1.0, 1.0) * xav(h1, h2) as f64) as f32;
        }
        let mut w3 = vec![0f32; h2 * n_out];
        for w in w3.iter_mut() {
            *w = (rng.u(-1.0, 1.0) * xav(h2, n_out) as f64) as f32;
        }
        let params = [
            n_in * h1, h1, h1 * h2, h2, h2 * n_out, n_out,
        ];
        let mut m = Vec::with_capacity(6);
        let mut v = Vec::with_capacity(6);
        for &p in &params {
            m.push(vec![0f32; p]);
            v.push(vec![0f32; p]);
        }
        Mlp2 {
            n_in,
            h1,
            h2,
            n_out,
            w1,
            b1: vec![0f32; h1],
            w2,
            b2: vec![0f32; h2],
            w3,
            b3: vec![0f32; n_out],
            a1: vec![0f32; h1],
            a2: vec![0f32; h2],
            out: vec![0f32; n_out],
            g_w1: vec![0f32; n_in * h1],
            g_b1: vec![0f32; h1],
            g_w2: vec![0f32; h1 * h2],
            g_b2: vec![0f32; h2],
            g_w3: vec![0f32; h2 * n_out],
            g_b3: vec![0f32; n_out],
            m,
            v,
            adam_t: 0,
            grad_count: 0.0,
        }
    }

    /// 参数总量
    pub fn n_params(&self) -> usize {
        self.n_in * self.h1 + self.h1 + self.h1 * self.h2 + self.h2 + self.h2 * self.n_out + self.n_out
    }

    /// 前向（缓存 a1/a2/out）
    #[inline]
    pub fn forward(&mut self, x: &[f32]) -> &[f32] {
        for t in 0..self.h1 {
            let mut s = self.b1[t];
            let base = t;
            for i in 0..self.n_in {
                s += x[i] * self.w1[i * self.h1 + base];
            }
            self.a1[t] = s.tanh();
        }
        for t in 0..self.h2 {
            let mut s = self.b2[t];
            for i in 0..self.h1 {
                s += self.a1[i] * self.w2[i * self.h2 + t];
            }
            self.a2[t] = s.tanh();
        }
        for j in 0..self.n_out {
            let mut s = self.b3[j];
            for i in 0..self.h2 {
                s += self.a2[i] * self.w3[i * self.n_out + j];
            }
            self.out[j] = s;
        }
        &self.out
    }

    /// 前向（不借用缓存地取输出克隆——评估期）
    pub fn forward_copy(&mut self, x: &[f32]) -> Vec<f32> {
        self.forward(x).to_vec()
    }

    /// 反传：给定 dL/dout（已含输出层激活的导数），累积梯度。
    /// 复用最近一次 forward 的缓存（a1/a2）。
    pub fn backward_from_out(&mut self, x: &[f32], d_out: &[f32]) {
        // 输出层
        for j in 0..self.n_out {
            let d = d_out[j];
            if d == 0.0 {
                continue;
            }
            self.g_b3[j] += d;
            for t in 0..self.h2 {
                self.g_w3[t * self.n_out + j] += d * self.a2[t];
            }
        }
        // h2 梯度
        let mut d2 = vec![0f32; self.h2];
        for t in 0..self.h2 {
            let mut s = 0f32;
            for j in 0..self.n_out {
                s += d_out[j] * self.w3[t * self.n_out + j];
            }
            d2[t] = s * (1.0 - self.a2[t] * self.a2[t]);
        }
        for t in 0..self.h2 {
            let d = d2[t];
            if d == 0.0 {
                continue;
            }
            self.g_b2[t] += d;
            for i in 0..self.h1 {
                self.g_w2[i * self.h2 + t] += d * self.a1[i];
            }
        }
        // h1 梯度
        let mut d1 = vec![0f32; self.h1];
        for i in 0..self.h1 {
            let mut s = 0f32;
            for t in 0..self.h2 {
                s += d2[t] * self.w2[i * self.h2 + t];
            }
            d1[i] = s * (1.0 - self.a1[i] * self.a1[i]);
        }
        for i in 0..self.h1 {
            let d = d1[i];
            if d == 0.0 {
                continue;
            }
            self.g_b1[i] += d;
            for k in 0..self.n_in {
                self.g_w1[k * self.h1 + i] += d * x[k];
            }
        }
        self.grad_count += 1.0;
    }

    /// softmax + CE 反传（target = 类别索引）
    pub fn backward_cls(&mut self, x: &[f32], target: usize) {
        let n_out = self.n_out;
        let o = self.forward(x);
        let mut mx = f32::MIN;
        for &v in o.iter() {
            mx = mx.max(v);
        }
        let mut p = vec![0f32; n_out];
        let mut z = 0f32;
        for j in 0..n_out {
            p[j] = (o[j] - mx).exp();
            z += p[j];
        }
        for pj in p.iter_mut() {
            *pj /= z;
        }
        let mut d = vec![0f32; n_out];
        for j in 0..n_out {
            d[j] = p[j] - if j == target { 1.0 } else { 0.0 };
        }
        self.backward_from_out(x, &d);
    }

    /// sigmoid + MSE 反传（单输出回归；target ∈ [0,1]）
    pub fn backward_reg(&mut self, x: &[f32], target: f32) {
        let o = self.forward(x);
        let p = 1.0 / (1.0 + (-o[0]).exp());
        let d0 = 2.0 * (p - target) * p * (1.0 - p);
        self.backward_from_out(x, &[d0]);
    }

    pub fn zero_grad(&mut self) {
        for g in [&mut self.g_w1, &mut self.g_b1, &mut self.g_w2, &mut self.g_b2, &mut self.g_w3, &mut self.g_b3] {
            for v in g.iter_mut() {
                *v = 0.0;
            }
        }
        self.grad_count = 0.0;
    }

    /// Adam 步（全局 L2 裁剪 + 批均值）
    pub fn adam_step(&mut self, lr: f32, grad_clip: f32) {
        if self.grad_count <= 0.0 {
            return;
        }
        // 全局范数
        let mut sq = 0f64;
        for g in [&self.g_w1, &self.g_b1, &self.g_w2, &self.g_b2, &self.g_w3, &self.g_b3] {
            for &v in g.iter() {
                sq += (v * v) as f64;
            }
        }
        let norm = sq.sqrt() / self.grad_count as f64;
        let clip_scale = if norm > grad_clip as f64 { grad_clip as f64 / norm } else { 1.0 };
        self.adam_t += 1;
        let b1 = 0.9f32;
        let b2 = 0.999f32;
        let bc1 = 1.0 - b1.powi(self.adam_t as i32);
        let bc2 = 1.0 - b2.powi(self.adam_t as i32);
        let mut params: [Vec<f32>; 6] = [
            std::mem::take(&mut self.w1),
            std::mem::take(&mut self.b1),
            std::mem::take(&mut self.w2),
            std::mem::take(&mut self.b2),
            std::mem::take(&mut self.w3),
            std::mem::take(&mut self.b3),
        ];
        let mut grads: [Vec<f32>; 6] = [
            std::mem::take(&mut self.g_w1),
            std::mem::take(&mut self.g_b1),
            std::mem::take(&mut self.g_w2),
            std::mem::take(&mut self.g_b2),
            std::mem::take(&mut self.g_w3),
            std::mem::take(&mut self.g_b3),
        ];
        for k in 0..6 {
            let p = &mut params[k];
            let g = &mut grads[k];
            let m = &mut self.m[k];
            let v = &mut self.v[k];
            for i in 0..p.len() {
                let gi = (g[i] / self.grad_count) * clip_scale as f32;
                m[i] = b1 * m[i] + (1.0 - b1) * gi;
                v[i] = b2 * v[i] + (1.0 - b2) * gi * gi;
                p[i] -= (lr * (m[i] / bc1)) / ((v[i] / bc2).sqrt() + 1e-8);
                if !p[i].is_finite() {
                    p[i] = 0.0;
                }
            }
        }
        // 归位（mem::take 取走后放回；顺序 = 取出顺序）
        let (p0, p1, p2, p3, p4, p5) = (params[0].clone(), params[1].clone(), params[2].clone(), params[3].clone(), params[4].clone(), params[5].clone());
        self.w1 = p0;
        self.b1 = p1;
        self.w2 = p2;
        self.b2 = p3;
        self.w3 = p4;
        self.b3 = p5;
        let (g0, g1, g2, g3, g4, g5) = (grads[0].clone(), grads[1].clone(), grads[2].clone(), grads[3].clone(), grads[4].clone(), grads[5].clone());
        self.g_w1 = g0;
        self.g_b1 = g1;
        self.g_w2 = g2;
        self.g_b2 = g3;
        self.g_w3 = g4;
        self.g_b3 = g5;
    }

    /// 权重快照 / 恢复
    pub fn snapshot(&self) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>) {
        (self.w1.clone(), self.b1.clone(), self.w2.clone(), self.b2.clone(), self.w3.clone(), self.b3.clone())
    }
    pub fn restore(&mut self, s: &(Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>)) {
        self.w1.clone_from(&s.0);
        self.b1.clone_from(&s.1);
        self.w2.clone_from(&s.2);
        self.b2.clone_from(&s.3);
        self.w3.clone_from(&s.4);
        self.b3.clone_from(&s.5);
    }

    /// 健全性
    pub fn healthy(&self) -> bool {
        for arr in [&self.w1, &self.b1, &self.w2, &self.b2, &self.w3, &self.b3] {
            for &v in arr.iter() {
                if !v.is_finite() || v.abs() > 80.0 {
                    return false;
                }
            }
        }
        true
    }
}

// ---------------- Int8 逐张量量化 ----------------

pub struct QuantTensors {
    pub w1q: Vec<i8>,
    pub b1q: Vec<i8>,
    pub w2q: Vec<i8>,
    pub b2q: Vec<i8>,
    pub w3q: Vec<i8>,
    pub b3q: Vec<i8>,
    pub sw1: f32,
    pub sb1: f32,
    pub sw2: f32,
    pub sb2: f32,
    pub sw3: f32,
    pub sb3: f32,
}

fn quant_arr(w: &[f32]) -> (Vec<i8>, f32) {
    let mx = w.iter().fold(0f32, |a, &v| a.max(v.abs())).max(1e-8);
    let s = mx / 127.0;
    let q = w.iter().map(|&v| (v / s).round().clamp(-127.0, 127.0) as i8).collect();
    (q, s)
}

pub fn quantize(m: &Mlp2) -> QuantTensors {
    let (w1q, sw1) = quant_arr(&m.w1);
    let (b1q, sb1) = quant_arr(&m.b1);
    let (w2q, sw2) = quant_arr(&m.w2);
    let (b2q, sb2) = quant_arr(&m.b2);
    let (w3q, sw3) = quant_arr(&m.w3);
    let (b3q, sb3) = quant_arr(&m.b3);
    QuantTensors { w1q, b1q, w2q, b2q, w3q, b3q, sw1, sb1, sw2, sb2, sw3, sb3 }
}

/// 量化权重的独立前向（验证量化精度用；不复用 Mlp2 缓存）
pub fn q_forward(q: &QuantTensors, n_in: usize, h1: usize, h2: usize, n_out: usize, x: &[f32]) -> Vec<f32> {
    let mut a1 = vec![0f32; h1];
    let mut a2 = vec![0f32; h2];
    let mut out = vec![0f32; n_out];
    for t in 0..h1 {
        let mut s = q.b1q[t] as f32 * q.sb1;
        for i in 0..n_in {
            s += x[i] * (q.w1q[i * h1 + t] as f32 * q.sw1);
        }
        a1[t] = s.tanh();
    }
    for t in 0..h2 {
        let mut s = q.b2q[t] as f32 * q.sb2;
        for i in 0..h1 {
            s += a1[i] * (q.w2q[i * h2 + t] as f32 * q.sw2);
        }
        a2[t] = s.tanh();
    }
    for j in 0..n_out {
        let mut s = q.b3q[j] as f32 * q.sb3;
        for i in 0..h2 {
            s += a2[i] * (q.w3q[i * n_out + j] as f32 * q.sw3);
        }
        out[j] = s;
    }
    out
}

// ---------------- TS 代码生成 ----------------

pub fn fmt_i8_arr(q: &[i8]) -> String {
    let mut s = String::with_capacity(q.len() * 4 + 2);
    s.push('[');
    for (i, v) in q.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&v.to_string());
    }
    s.push(']');
    s
}

pub fn fmt_f(v: f32) -> String {
    format!("{}", v)
}

/// 挂钟时间（秒，3 位小数）
pub fn elapsed_s(t0: std::time::Instant) -> f32 {
    t0.elapsed().as_secs_f32()
}

/// 并行线程数（至少 1）
pub fn n_workers() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).max(1)
}
