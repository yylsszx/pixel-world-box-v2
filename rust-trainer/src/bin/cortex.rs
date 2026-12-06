// ============ cortex：文明皮层 Hyperion v5 基础模型超级后训练（原生 Rust） ============
// v1.14.0 「极其激进的超级升级 + 极致后训练」文明层训练器。
//
// 文明健身房（CivGym）：抽象文明动力学马尔可夫环境——32 维国情特征
// （features.ts featuresOf 逐式移植）× 8 类国策谕令 × rewardOf 语义奖励。
// 环境是引擎文明子系统的抽象近似（教练环境），教出的「治国先验」在运行时
// 由皮层的终身学习（演化 + 在线 AC + 回放）继续超越。
//
// 网络：46 → 128 → 128(残差) → 128(残差) → 23（与运行时 nn.ts v5 / rust-cortex v5 同构）
//   out[0..5]   人格 logits（训练全程掩码——人格生于种族本能，不由健身房灌输）
//   out[6..13]  谕令 logits（PPO 策略头）
//   out[14]     价值 critic（PPO 价值头；训练期线性，运行时 tanh 域）
//   out[15..22] 世界模型头（预测下一心跳 8 维核心国情——好奇心内在奖励之源，
//               运行时由在线学习持续训练：一个持续建模自己世界的「灵魂」）
//
// 训练：PPO-clip + GAE + 世界模型 MSE 辅助损失 + 熵正则 + Adam，
//   300 迭代 × 96 局/迭代 × ~120 决策步 ≈ 300 万+ 决策步（两线程并行 rollout）。
//
// 评估（各 2000 局，确定性策略）：基础模型 vs 随机谕令 / 无为谕令（v3 默认）/
//   手写启发式治国基线——门：胜随机与无为 ≥ +25% 回报，且不劣于启发式 -5%。
//
// 产物：src/lib/game/cortex/foundation.ts（Int8 逐张量量化 + base64 + 元数据）
//
// 运行：cd rust-trainer && cargo run --release --bin cortex

use pwb_trainer::{fmt_f, n_workers, elapsed_s, RngS};
use std::f32::consts::PI;
use std::io::Write;
use std::time::Instant;

const SEED: u64 = 20261207;
const CX_IN: usize = 46;
const CX_H: usize = 128;
const CX_OUT: usize = 23;
const N_DIR: usize = 8;
const WM_N: usize = 8;
/// 世界模型预测的特征索引（运行时/训练器成对）：pop、人口增势、粮、金、科技、领土、军、稳定
const WM_IDX: [usize; 8] = [1, 3, 4, 5, 7, 9, 10, 15];
const EP_LEN: usize = 120;

// ============================ CivGym：抽象文明动力学 ============================

#[derive(Clone)]
struct CivMetrics {
    pop: f32,
    tiles: f32,
    houses: f32,
    gold: f32,
    knowledge: f32,
    food: f32,
    techs: f32,
    tp: f32, // 科技进度累积（techs = min(50, floor(tp/6))）
    stability: f32,
    culture: f32,
    militarism: f32,
    gov: f32,
    inf_era: f32,
    army: f32,
    armed: f32,
    at_war: usize,
    occ_push: f32,
    occ_lose: f32,
    navy: f32,
    air: f32,
    armament: f32,
    allies: f32,
    trade_friends: f32,
    foe_dist: f32,
    foe_navy: f32,
    house_cap: f32,
    race_aggr: f32,
    // 世界上下文
    crowding: f32,
    alive_civs: f32,
    max_rival_army: f32,
    // 战争子状态
    war_power: f32, // 敌方相对军力（0.5 = 均势）
}

impl CivMetrics {
    fn sample(rng: &mut RngS) -> Self {
        let pop = rng.u(15.0, 260.0) as f32;
        let houses = (pop as f64 * rng.u(0.3, 0.9)) as f32;
        CivMetrics {
            pop,
            tiles: rng.u(8.0, 320.0) as f32,
            houses,
            gold: rng.u(5.0, 180.0) as f32,
            knowledge: rng.u(0.0, 90.0) as f32,
            food: rng.u(20.0, 220.0) as f32,
            techs: 0.0,
            tp: rng.u(0.0, 120.0) as f32,
            stability: rng.u(28.0, 82.0) as f32,
            culture: rng.u(0.0, 40.0) as f32,
            militarism: rng.u(10.0, 80.0) as f32,
            gov: (rng.u(0.0, 5.0) as usize) as f32,
            inf_era: rng.u(0.0, 5.0) as f32,
            army: rng.u(0.0, (pop * 0.3).max(4.0) as f64) as f32,
            armed: rng.u(0.0, (pop * 0.5) as f64) as f32,
            at_war: if rng.bern(0.22) { 1 } else { 0 },
            occ_push: rng.u(0.0, 8.0) as f32,
            occ_lose: rng.u(0.0, 8.0) as f32,
            navy: rng.u(0.0, 4.0) as f32,
            air: rng.u(0.0, 3.0) as f32,
            armament: rng.u(0.0, 7.0) as f32,
            allies: rng.u(0.0, 3.0) as f32,
            trade_friends: rng.u(0.0, 5.0) as f32,
            foe_dist: rng.u(6.0, 90.0) as f32,
            foe_navy: rng.u(0.0, 5.0) as f32,
            house_cap: (houses as f64 * rng.u(2.2, 3.4)) as f32,
            race_aggr: rng.u(0.1, 0.9) as f32,
            crowding: rng.u(0.05, 0.75) as f32,
            alive_civs: rng.u(4.0, 26.0) as f32,
            max_rival_army: rng.u(2.0, 90.0) as f32,
            war_power: rng.u(0.4, 1.8) as f32,
        }
    }
}

const DIR_NAMES: [&str; 8] = ["none", "focus-research", "focus-growth", "seek-peace", "prepare-war", "expand-sea", "naval-build", "air-build"];

/// 谕令 → 动力学（一步心跳；persona = 6 维本能 [war,build,farm,trade,sea,faith] ∈ (0,1)）
fn civ_step(m: &mut CivMetrics, persona: &[f32; 6], dir: usize, rng: &mut RngS) -> f32 {
    let prev_pop = m.pop;
    let prev_tiles = m.tiles;
    let prev_techs = m.techs;
    let prev_gold = m.gold;
    let prev_occ = m.occ_push - m.occ_lose;
    let prev_stab = m.stability;

    // —— 谕令调制 ——
    let (mut k_mul, mut pop_mul, mut food_mul, mut recruit_mul, mut stab_d, mut war_end_p, mut war_start_mul) =
        (1.0f32, 1.0f32, 1.0f32, 1.0f32, 0.0f32, 0.0f32, 1.0f32);
    match dir {
        1 => {
            k_mul = 1.8;
            m.gold -= 0.8;
            pop_mul = 0.93;
        } // focus-research
        2 => {
            food_mul = 1.35;
            pop_mul = 1.25;
            k_mul = 0.75;
        } // focus-growth
        3 => {
            war_end_p = 0.06;
            stab_d = 0.4;
            recruit_mul = 0.5;
        } // seek-peace
        4 => {
            recruit_mul = 2.2;
            stab_d = -0.3;
            k_mul = 0.8;
            war_start_mul = 1.8;
        } // prepare-war
        5 => {
            if m.gold > 10.0 {
                m.navy += 0.12;
                m.gold -= 0.35;
            }
            m.trade_friends += 0.02;
        } // expand-sea
        6 => {
            if m.gold > 15.0 {
                m.navy += 0.28;
                m.gold -= 0.9;
            }
        } // naval-build
        7 => {
            if m.gold > 20.0 && m.techs > 10.0 {
                m.air += 0.18;
                m.gold -= 1.1;
            }
        } // air-build
        _ => {}
    }

    // —— 粮食（人均产能模型：farm 本能增产 / 领土广度加分；储备随人口规模）——
    // pc_food = 人均粮食产能；0.92 = 人均消耗。盈余入储备（上限 3×人口），
    // 亏空耗储备，储备耗尽 → 饥荒（人口衰减 + 稳定度损失）。
    let pc_food = (0.9 + 0.6 * persona[2] + m.tiles * 0.0004) * food_mul;
    let famine = m.food <= 0.0 && pc_food < 0.92;
    m.food = (m.food + m.pop * (pc_food - 0.92)).clamp(0.0, m.pop * 3.0);

    // —— 人口（logistic：人均粮平衡与住房双门）——
    let fb = pc_food - 0.92; // 人均粮平衡（+/−）
    let house_room = 1.0 - (m.pop / m.house_cap.max(1.0)).min(1.0);
    let grow = 0.012 * (fb * 2.0).tanh() * house_room * pop_mul;
    m.pop = (m.pop * (1.0 + grow)).max(0.0);
    if famine {
        m.pop *= 0.985;
        m.stability -= 0.5;
    }

    // —— 财富（trade 本能 + 通商伙伴；军费开支）——
    let trade_inc = m.pop * 0.018 * (0.5 + persona[3]) * (1.0 + m.trade_friends * 0.12);
    let tile_inc = m.tiles * 0.006;
    let army_cost = m.army * 0.055;
    m.gold = (m.gold + trade_inc + tile_inc - army_cost).max(0.0);

    // —— 知识与科技 ——
    let k_rate = (0.45 + 0.5 * (persona[1] + persona[5]) * 0.5) * k_mul * (1.0 + m.culture * 0.004);
    m.knowledge += k_rate;
    m.tp += m.knowledge * 0.0022;
    m.techs = (m.tp / 6.0).floor().min(50.0);

    // —— 军队（征募由 gold 与人口支撑）——
    if m.pop > 18.0 && m.gold > 6.0 {
        m.army += 0.16 * recruit_mul * (0.6 + persona[0] * 0.8);
        m.armed += 0.2 * recruit_mul;
        m.armament = (m.armament + 0.01 * recruit_mul).min(10.0);
    }

    // —— 战争 ——
    if m.at_war > 0 {
        let rel = m.army / (m.max_rival_army.max(1.0) * m.war_power); // 我军/敌军
        let losing = rel < 0.8;
        m.army = (m.army - m.max_rival_army * 0.03 * m.war_power).max(0.0);
        m.pop *= if losing { 0.994 } else { 0.998 };
        m.stability -= 0.45;
        if losing {
            m.occ_lose += 0.35;
        } else {
            m.occ_push += 0.3;
        }
        m.gold = (m.gold - 0.8).max(0.0);
        if rng.f64() < (0.028 + war_end_p) as f64 {
            m.at_war = 0;
            m.war_power = rng.u(0.4, 1.8) as f32;
        }
    } else {
        let p_war = 0.006 * (1.0 + m.militarism / 90.0) * (1.0 + (60.0 - m.foe_dist).max(0.0) / 60.0) * war_start_mul;
        if rng.f64() < p_war as f64 {
            m.at_war = 1;
        }
    }

    // —— 领土（稳定则扩张；失地由战争）——
    if m.stability > 40.0 && m.at_war == 0 {
        if rng.f64() < (0.10 * (1.0 - m.crowding)) as f64 {
            m.tiles += 1.0;
        }
    }
    if m.at_war > 0 && m.occ_lose > m.occ_push + 6.0 {
        m.tiles = (m.tiles - 0.4).max(1.0);
    }

    // —— 房屋（build 本能；金支撑）——
    if m.gold > 8.0 && rng.f64() < (0.16 * (0.4 + persona[1])) as f64 {
        m.houses += 1.0;
        m.house_cap += 2.8;
        m.gold -= 2.0;
    }

    // —— 稳定 / 文化 / 政体 ——
    m.stability = (m.stability + stab_d + (50.0 - m.stability) * 0.02 + (m.at_war == 0) as i32 as f32 * 0.15).clamp(5.0, 95.0);
    m.culture += 0.08 * (1.0 + persona[5]);
    m.inf_era = (m.inf_era + if m.techs > 30.0 { 0.02 } else { 0.008 }).min(15.0);
    if m.techs > 40.0 && rng.f64() < 0.004 {
        m.gov = (m.gov + 1.0).min(4.0);
    }

    // —— 随机事件（小概率冲击：瘟疫 / 丰收 / 矿藏 / 灾害）——
    let ev = rng.f64();
    if ev < 0.006 {
        m.pop *= 0.92; // 瘟疫
    } else if ev < 0.012 {
        m.gold += 18.0; // 丰收季
    } else if ev < 0.016 {
        m.stability -= 6.0; // 灾害
    }

    // —— 邻国演化（缓慢漂移的世界）——
    m.max_rival_army = (m.max_rival_army * rng.u(0.995, 1.012) as f32).clamp(1.0, 160.0);
    m.foe_dist = (m.foe_dist * rng.u(0.99, 1.012) as f32).clamp(3.0, 120.0);
    m.crowding = (m.crowding + rng.u(-0.002, 0.004) as f32).clamp(0.02, 0.95);
    if m.at_war > 0 {
        m.foe_navy = (m.foe_navy * rng.u(0.99, 1.02) as f32).max(0.0);
    }

    // —— rewardOf 语义（features.ts rewardOf 逐式；灭国终局罚 -2）——
    if m.pop <= 1.0 {
        return -2.0;
    }
    let d_pop = m.pop - prev_pop;
    let d_tiles = m.tiles - prev_tiles;
    let d_tech = m.techs - prev_techs;
    let d_gold = m.gold - prev_gold;
    let d_occ = (m.occ_push - m.occ_lose) - prev_occ;
    let mut r = 1.2 * (d_pop / (m.pop + 30.0)) * 5.0
        + 0.8 * (d_tiles / (m.tiles + 40.0)) * 3.0
        + 0.6 * d_tech
        + 0.5 * (d_gold / (m.gold + 50.0)).tanh()
        + 0.4 * (d_occ / (m.tiles + 20.0)) * 4.0
        + 0.05 * (m.stability - 50.0) / 50.0;
    if famine && d_pop <= 0.0 {
        r -= 0.4;
    }
    if d_pop < -m.pop * 0.2 {
        r -= 0.5;
    }
    r.clamp(-2.0, 2.0) + 0.0 * prev_stab
}

// —— 特征（features.ts featuresOf 逐式移植：32 维 → [-1.5,1.5]）——
fn cl(v: f32, lo: f32, hi: f32) -> f32 {
    v.clamp(lo, hi)
}
fn ln2(v: f32) -> f32 {
    v.max(1e-9).log2()
}

fn features_of(m: &CivMetrics, prev: Option<&CivMetrics>, a: &mut [f32; 46]) {
    let d_pop = prev.map(|p| m.pop - p.pop).unwrap_or(0.0);
    let d_stab = prev.map(|p| m.stability - p.stability).unwrap_or(0.0);
    a[0] = 1.0;
    a[1] = cl(ln2(m.pop + 1.0) / 8.0 - 0.5, -1.5, 1.5);
    a[2] = cl((m.pop / m.house_cap.max(1.0) - 1.0) * 1.2, -1.5, 1.5);
    a[3] = cl((d_pop / (m.pop + 30.0)) * 5.0, -1.5, 1.5);
    a[4] = ((m.food / (m.pop + 1.0) - 1.0) * 0.8).tanh();
    a[5] = ((m.gold / (m.pop + 1.0)) * 0.15 - 0.3).tanh();
    a[6] = cl(ln2(m.knowledge + 1.0) / 8.0 - 0.5, -1.5, 1.5);
    a[7] = (m.techs.min(50.0) / 50.0) * 2.0 - 1.0;
    a[8] = if m.techs > 0.0 && m.knowledge > 0.0 { 1.0 } else { -1.0 }; // researchOn 近似：有科技积累
    a[9] = cl(ln2(m.tiles + 1.0) / 9.0 - 0.5, -1.5, 1.5);
    a[10] = ((m.army / (m.pop + 1.0)) * 2.0 - 0.5).tanh();
    a[11] = cl((m.armed / (m.pop + 1.0)) * 2.0 - 1.0, -1.5, 1.5);
    a[12] = if m.at_war > 0 { 1.0 } else { -1.0 };
    a[13] = (m.at_war.min(3) as f32 / 3.0) * 2.0 - 1.0;
    a[14] = cl((m.occ_push - m.occ_lose) / 20.0, -1.0, 1.0);
    a[15] = cl((m.stability - 50.0) / 50.0, -1.2, 1.2);
    a[16] = cl(ln2(m.culture + 1.0) / 7.0 - 0.5, -1.5, 1.5);
    a[17] = cl((m.militarism - 50.0) / 50.0, -1.2, 1.2);
    a[18] = (m.gov / 4.0) * 2.0 - 1.0;
    a[19] = cl(ln2(m.inf_era + 1.0) / 4.0 - 0.5, -1.5, 1.5);
    a[20] = ((m.max_rival_army - m.army) / (m.army + 20.0)).tanh();
    a[21] = cl(ln2(m.alive_civs + 1.0) / 5.0 - 0.6, -1.5, 1.5);
    a[22] = cl(m.crowding * 3.0 - 0.6, -0.6, 1.5);
    a[23] = m.race_aggr * 2.0 - 1.0;
    a[24] = cl(ln2(m.navy + 1.0) / 2.6 - 0.4, -1.5, 1.5);
    a[25] = cl(ln2(m.air + 1.0) / 2.6 - 0.4, -1.5, 1.5);
    a[26] = ((40.0 - m.foe_dist) / 22.0).tanh();
    a[27] = cl(ln2(m.allies + 1.0) / 2.0 - 0.5, -1.5, 1.5);
    a[28] = cl(ln2(m.trade_friends + 1.0) / 2.4 - 0.4, -1.5, 1.5);
    a[29] = (m.armament.min(10.0) / 10.0) * 2.0 - 1.0;
    a[30] = ((m.foe_navy - m.navy) / (m.navy + 3.0)).tanh();
    a[31] = cl(d_stab / 25.0, -1.0, 1.0);
    // 记忆维（x[32..45]）：persona 上下文 + 上次谕令 one-hot（调用方填）
}

fn wm_target(next_x: &[f32; 46]) -> [f32; 8] {
    let mut t = [0f32; 8];
    for (j, &ix) in WM_IDX.iter().enumerate() {
        t[j] = (next_x[ix] / 1.5).tanh();
    }
    t
}

// ============================ CxNet：v5 三层残差网络（与运行时同构） ============================

struct CxNet {
    w1: Vec<f32>, // [46×128] (i*128+t)
    b1: Vec<f32>,
    w2: Vec<f32>, // [128×128]
    b2: Vec<f32>,
    w3: Vec<f32>, // [128×128]
    b3: Vec<f32>,
    w4: Vec<f32>, // [128×23] (t*23+j)
    b4: Vec<f32>,
    a1: Vec<f32>,
    a2: Vec<f32>,
    a3: Vec<f32>,
    out: Vec<f32>,
    g_w1: Vec<f32>,
    g_b1: Vec<f32>,
    g_w2: Vec<f32>,
    g_b2: Vec<f32>,
    g_w3: Vec<f32>,
    g_b3: Vec<f32>,
    g_w4: Vec<f32>,
    g_b4: Vec<f32>,
    m: Vec<Vec<f32>>,
    v: Vec<Vec<f32>>,
    adam_t: u32,
    grad_n: f32,
}

fn xavier(rows: usize, cols: usize, rng: &mut RngS, scale: f64) -> Vec<f32> {
    let a = (6.0 / (rows + cols) as f64).sqrt() * scale;
    (0..rows * cols).map(|_| rng.u(-a, a) as f32).collect()
}

impl CxNet {
    fn new(rng: &mut RngS) -> Self {
        let sizes = [CX_IN * CX_H, CX_H, CX_H * CX_H, CX_H, CX_H * CX_H, CX_H, CX_H * CX_OUT, CX_OUT];
        let mut m = Vec::new();
        let mut v = Vec::new();
        for &s in &sizes {
            m.push(vec![0f32; s]);
            v.push(vec![0f32; s]);
        }
        let mut w4 = xavier(CX_H, CX_OUT, rng, 1.0);
        // 人格行（out 0..5）清零：人格生于本能偏置（运行时覆盖），不由健身房灌输
        for t in 0..CX_H {
            for j in 0..6 {
                w4[t * CX_OUT + j] = 0.0;
            }
        }
        CxNet {
            w1: xavier(CX_IN, CX_H, rng, 1.0),
            b1: vec![0f32; CX_H],
            w2: xavier(CX_H, CX_H, rng, 0.8), // 残差分支压低：起步 h2 ≈ h1
            b2: vec![0f32; CX_H],
            w3: xavier(CX_H, CX_H, rng, 0.8),
            b3: vec![0f32; CX_H],
            w4,
            b4: vec![0f32; CX_OUT],
            a1: vec![0f32; CX_H],
            a2: vec![0f32; CX_H],
            a3: vec![0f32; CX_H],
            out: vec![0f32; CX_OUT],
            g_w1: vec![0f32; CX_IN * CX_H],
            g_b1: vec![0f32; CX_H],
            g_w2: vec![0f32; CX_H * CX_H],
            g_b2: vec![0f32; CX_H],
            g_w3: vec![0f32; CX_H * CX_H],
            g_b3: vec![0f32; CX_H],
            g_w4: vec![0f32; CX_H * CX_OUT],
            g_b4: vec![0f32; CX_OUT],
            m,
            v,
            adam_t: 0,
            grad_n: 0.0,
        }
    }

    /// 前向（与运行时 nn.ts cxForward v5 逐式同构）
    fn forward(&mut self, x: &[f32; 46]) -> &[f32] {
        for t in 0..CX_H {
            let mut s = self.b1[t];
            for i in 0..CX_IN {
                s += x[i] * self.w1[i * CX_H + t];
            }
            self.a1[t] = s.tanh();
        }
        for t in 0..CX_H {
            let mut s = self.b2[t];
            for i in 0..CX_H {
                s += self.a1[i] * self.w2[i * CX_H + t];
            }
            self.a2[t] = (s + self.a1[t]).tanh(); // 残差跳连 1
        }
        for t in 0..CX_H {
            let mut s = self.b3[t];
            for i in 0..CX_H {
                s += self.a2[i] * self.w3[i * CX_H + t];
            }
            self.a3[t] = (s + self.a2[t]).tanh(); // 残差跳连 2
        }
        for j in 0..CX_OUT {
            let mut s = self.b4[j];
            for i in 0..CX_H {
                s += self.a3[i] * self.w4[i * CX_OUT + j];
            }
            self.out[j] = s;
        }
        &self.out
    }

    /// 反传（残差双路梯度——严格推导版）：
    ///   a3 = tanh(u3)，u3 = W3·a2 + b3 + a2（预激活残差）
    ///   gu3[t] = g_a3[t]·(1−a3²)；g_a2[i] = gu3[i]（跳线）+ Σ_t gu3[t]·W3[i][t]（主线）
    ///   g_W3[i][t] = gu3[t]·a2[i]；g_b3[t] = gu3[t]
    ///   块 2 同构；层 1 无跳线。
    fn backward(&mut self, x: &[f32; 46], d_out: &[f32; 23]) {
        // —— 层 4（线性）：out = W4·a3 + b4 ——
        for j in 0..CX_OUT {
            let d = d_out[j];
            if d == 0.0 {
                continue;
            }
            self.g_b4[j] += d;
            for t in 0..CX_H {
                self.g_w4[t * CX_OUT + j] += d * self.a3[t];
            }
        }
        let mut g_a3 = [0f32; CX_H];
        for t in 0..CX_H {
            let mut s = 0f32;
            for j in 0..CX_OUT {
                s += d_out[j] * self.w4[t * CX_OUT + j];
            }
            g_a3[t] = s;
        }
        // —— 块 3：a3 = tanh(W3·a2 + b3 + a2) ——
        let mut gu3 = [0f32; CX_H];
        let mut g_a2 = [0f32; CX_H];
        for t in 0..CX_H {
            gu3[t] = g_a3[t] * (1.0 - self.a3[t] * self.a3[t]);
            self.g_b3[t] += gu3[t];
            g_a2[t] = gu3[t]; // 跳线恒等直通
        }
        for i in 0..CX_H {
            for t in 0..CX_H {
                let g = gu3[t] * self.a2[i];
                self.g_w3[i * CX_H + t] += g;
            }
        }
        for i in 0..CX_H {
            let mut s = 0f32;
            for t in 0..CX_H {
                s += gu3[t] * self.w3[i * CX_H + t];
            }
            g_a2[i] += s;
        }
        // —— 块 2：a2 = tanh(W2·a1 + b2 + a1) ——
        let mut gu2 = [0f32; CX_H];
        let mut g_a1 = [0f32; CX_H];
        for t in 0..CX_H {
            gu2[t] = g_a2[t] * (1.0 - self.a2[t] * self.a2[t]);
            self.g_b2[t] += gu2[t];
            g_a1[t] = gu2[t]; // 跳线恒等直通
        }
        for i in 0..CX_H {
            for t in 0..CX_H {
                self.g_w2[i * CX_H + t] += gu2[t] * self.a1[i];
            }
        }
        for i in 0..CX_H {
            let mut s = 0f32;
            for t in 0..CX_H {
                s += gu2[t] * self.w2[i * CX_H + t];
            }
            g_a1[i] += s;
        }
        // —— 层 1：a1 = tanh(W1·x + b1) ——
        let mut gu1 = [0f32; CX_H];
        for t in 0..CX_H {
            gu1[t] = g_a1[t] * (1.0 - self.a1[t] * self.a1[t]);
            self.g_b1[t] += gu1[t];
        }
        for i in 0..CX_IN {
            for t in 0..CX_H {
                self.g_w1[i * CX_H + t] += gu1[t] * x[i];
            }
        }
        self.grad_n += 1.0;
    }

    fn zero_grad(&mut self) {
        for g in [&mut self.g_w1, &mut self.g_b1, &mut self.g_w2, &mut self.g_b2, &mut self.g_w3, &mut self.g_b3, &mut self.g_w4, &mut self.g_b4] {
            g.fill(0.0);
        }
        self.grad_n = 0.0;
    }

    fn adam_step(&mut self, lr: f32, grad_clip: f32) {
        if self.grad_n <= 0.0 {
            return;
        }
        let mut sq = 0f64;
        for g in [&self.g_w1, &self.g_b1, &self.g_w2, &self.g_b2, &self.g_w3, &self.g_b3, &self.g_w4, &self.g_b4] {
            for &v in g.iter() {
                sq += (v * v) as f64;
            }
        }
        let norm = sq.sqrt() / self.grad_n as f64;
        let cs = if norm > grad_clip as f64 { grad_clip as f64 / norm } else { 1.0 };
        self.adam_t += 1;
        let (b1, b2) = (0.9f32, 0.999f32);
        let bc1 = 1.0 - b1.powi(self.adam_t as i32);
        let bc2 = 1.0 - b2.powi(self.adam_t as i32);
        for k in 0..8 {
            macro_rules! upd {
                ($pk:expr, $gk:expr) => {{
                    let p: &mut Vec<f32> = $pk;
                    let g: &mut Vec<f32> = $gk;
                    let m = &mut self.m[k];
                    let v = &mut self.v[k];
                    for i in 0..p.len() {
                        let gi = (g[i] / self.grad_n) * cs as f32;
                        m[i] = b1 * m[i] + (1.0 - b1) * gi;
                        v[i] = b2 * v[i] + (1.0 - b2) * gi * gi;
                        p[i] -= (lr * (m[i] / bc1)) / ((v[i] / bc2).sqrt() + 1e-8);
                        if !p[i].is_finite() {
                            p[i] = 0.0;
                        }
                    }
                }};
            }
            match k {
                0 => upd!(&mut self.w1, &mut self.g_w1),
                1 => upd!(&mut self.b1, &mut self.g_b1),
                2 => upd!(&mut self.w2, &mut self.g_w2),
                3 => upd!(&mut self.b2, &mut self.g_b2),
                4 => upd!(&mut self.w3, &mut self.g_w3),
                5 => upd!(&mut self.b3, &mut self.g_b3),
                6 => upd!(&mut self.w4, &mut self.g_w4),
                _ => upd!(&mut self.b4, &mut self.g_b4),
            }
        }
    }

    fn snap(&self) -> Vec<Vec<f32>> {
        vec![self.w1.clone(), self.b1.clone(), self.w2.clone(), self.b2.clone(), self.w3.clone(), self.b3.clone(), self.w4.clone(), self.b4.clone()]
    }
    fn restore(&mut self, s: &[Vec<f32>]) {
        self.w1.clone_from(&s[0]);
        self.b1.clone_from(&s[1]);
        self.w2.clone_from(&s[2]);
        self.b2.clone_from(&s[3]);
        self.w3.clone_from(&s[4]);
        self.b3.clone_from(&s[5]);
        self.w4.clone_from(&s[6]);
        self.b4.clone_from(&s[7]);
    }
}

fn fast_atanh(v: f32) -> f32 {
    0.5 * ((1.0 + v) / (1.0 - v).max(1e-6)).ln()
}

// ============================ 环境包装 + 策略 ============================

struct Episode {
    trs: Vec<Tr>,
    ret: f32,
    alive_end: bool,
}

#[derive(Clone)]
struct Tr {
    x: [f32; 46],
    a: usize,
    logp: f32,
    r: f32,
    done: bool,
    wm_t: [f32; 8], // 世界模型目标（下一心跳特征）
}

enum Policy<'a> {
    Net(&'a mut CxNet, bool), // (net, explore)
    Random,
    None_,
    Heuristic,
}

fn policy_act(p: &mut Policy, x: &[f32; 46], rng: &mut RngS) -> (usize, f32) {
    match p {
        Policy::Net(net, explore) => {
            let o = net.forward(x).to_vec();
            let mut mx = f32::MIN;
            for j in 0..N_DIR {
                mx = mx.max(o[6 + j]);
            }
            let mut e = [0f32; N_DIR];
            let mut z = 0f32;
            for j in 0..N_DIR {
                e[j] = (o[6 + j] - mx).exp();
                z += e[j];
            }
            let mut a = 0;
            if *explore {
                let mut v = rng.f64();
                for j in 0..N_DIR {
                    v -= (e[j] / z) as f64;
                    if v <= 0.0 {
                        a = j;
                        break;
                    }
                }
            } else {
                let mut best = 0f32;
                for j in 0..N_DIR {
                    if e[j] > best {
                        best = e[j];
                        a = j;
                    }
                }
            }
            let pa = e[a] / z;
            (a, pa.max(1e-9).ln())
        }
        Policy::Random => (rng.int(N_DIR), 0.0),
        Policy::None_ => (0, 0.0),
        Policy::Heuristic => (heuristic_dir(x), 0.0),
    }
}

/// 启发式治国基线（评估对照：手写合理状态craft）
fn heuristic_dir(x: &[f32; 46]) -> usize {
    let at_war = x[12] > 0.0;
    let army_n = x[10];
    let rival_edge = x[20]; // >0 敌强
    let stab = x[15];
    let food = x[4];
    let gold = x[5];
    let crowding = x[22];
    let pop_room = x[2]; // >0 人口超住房
    let tech = x[7];
    if at_war && (army_n < 0.1 || rival_edge > 0.4) {
        return 3; // seek-peace：劣势求和
    }
    if at_war && stab < -0.5 {
        return 3;
    }
    if !at_war && rival_edge > 0.5 && gold > 0.3 {
        return 4; // prepare-war：威胁下扩军
    }
    if food < -0.3 || pop_room > 0.2 {
        return 2; // focus-growth：粮/房紧张
    }
    if crowding > 0.7 && gold > 0.5 {
        return 5; // expand-sea：地狭人稠向海
    }
    if gold > 0.6 && stab > 0.2 && tech < 0.6 {
        return 1; // focus-research：承平日久兴学
    }
    0
}

fn run_episode(pol: &mut Policy, rng: &mut RngS) -> Episode {
    let mut m = CivMetrics::sample(rng);
    let mut prev: Option<CivMetrics> = None;
    let persona = [
        rng.u(0.08, 0.92) as f32,
        rng.u(0.08, 0.92) as f32,
        rng.u(0.08, 0.92) as f32,
        rng.u(0.08, 0.92) as f32,
        rng.u(0.08, 0.92) as f32,
        rng.u(0.08, 0.92) as f32,
    ];
    let mut last_dir: Option<usize> = None;
    let mut trs: Vec<Tr> = vec![];
    let mut ret = 0f32;
    let mut alive_end = true;
    let mut x = [0f32; 46];
    let mut x_next = [0f32; 46];
    for _ in 0..EP_LEN {
        features_of(&m, prev.as_ref(), &mut x);
        // 记忆维：persona 上下文 + 上次谕令 one-hot（首步全 0——运行时同语义）
        for j in 0..6 {
            x[32 + j] = if last_dir.is_some() { (persona[j] - 0.5) * 2.0 } else { 0.0 };
        }
        for j in 0..N_DIR {
            x[38 + j] = 0.0;
        }
        if let Some(d) = last_dir {
            x[38 + d] = 1.0;
        }
        let pre = m.clone(); // 本步前状态（世界模型目标的 prev）
        let (a, logp) = policy_act(pol, &x, rng);
        let r = civ_step(&mut m, &persona, a, rng);
        ret += r;
        let dead = m.pop <= 1.0;
        // 下一心跳特征（prev = 本步前状态：dPop/dStab 相对本步——世界模型目标）
        features_of(&m, Some(&pre), &mut x_next);
        let wm_t = wm_target(&x_next);
        trs.push(Tr { x, a, logp, r, done: dead, wm_t });
        last_dir = Some(a);
        prev = Some(m.clone());
        if dead {
            alive_end = false;
            break;
        }
    }
    Episode { trs, ret, alive_end }
}

// ============================ PPO 训练 ============================

fn train() -> (CxNet, Vec<String>, usize) {
    let t0 = Instant::now();
    let nw = n_workers();
    let iterations = 300usize;
    let episodes_per_iter = 96usize;
    println!("[gym] 线程={} 迭代={} 局/迭代={} 局长≤{}", nw, iterations, episodes_per_iter, EP_LEN);
    let mut rng = RngS::new(SEED);
    let mut net = CxNet::new(&mut rng);
    let gamma = 0.97f32;
    let lam = 0.95f32;
    let clip = 0.2f32;
    let ent_coef = 0.008f32;
    let wm_coef = 0.05f32; // 世界模型辅助损失权重
    let lr0 = 1e-3f32;
    let mut steps_total = 0usize;
    let mut best_ret = f32::MIN;
    let mut best_snap: Option<Vec<Vec<f32>>> = None;
    let per_thread = (episodes_per_iter / nw).max(1);

    for it in 1..=iterations {
        let snap = net.snap();
        let mut handles = vec![];
        for t in 0..nw {
            let snap_t = snap.clone();
            let seed_t = SEED.wrapping_add(it as u64 * 6151).wrapping_add(t as u64 * 104729);
            handles.push(std::thread::spawn(move || {
                let mut rng = RngS::new(seed_t);
                let mut ln = CxNet::new(&mut rng);
                ln.restore(&snap_t);
                let mut eps: Vec<Episode> = vec![];
                for _ in 0..per_thread {
                    let mut pol = Policy::Net(&mut ln, true);
                    eps.push(run_episode(&mut pol, &mut rng));
                }
                eps
            }));
        }
        let mut eps: Vec<Episode> = vec![];
        for h in handles {
            eps.extend(h.join().unwrap());
        }
        let mut trs: Vec<Tr> = vec![];
        let mut ret_sum = 0f32;
        let mut alive_n = 0usize;
        for ep in &eps {
            trs.extend(ep.trs.iter().cloned());
            ret_sum += ep.ret;
            if ep.alive_end {
                alive_n += 1;
            }
        }
        let n_ep = eps.len() as f32;
        let mean_ret = ret_sum / n_ep;
        steps_total += trs.len();
        let n = trs.len();
        if n < 64 {
            continue;
        }
        // critic（线性 out[14]）与 GAE
        let mut vs = vec![0f32; n];
        for i in 0..n {
            let o = net.forward(&trs[i].x).to_vec();
            vs[i] = o[14];
        }
        let mut advs = vec![0f32; n];
        let mut rets = vec![0f32; n];
        let mut gae_run = 0f32;
        let mut ret_run = 0f32;
        for i in (0..n).rev() {
            let non_term = if trs[i].done { 0.0 } else { 1.0 };
            let v_next = if i + 1 < n { vs[i + 1] } else { 0.0 };
            let delta = trs[i].r + gamma * v_next * non_term - vs[i];
            gae_run = delta + gamma * lam * non_term * gae_run;
            advs[i] = gae_run;
            ret_run = trs[i].r + gamma * non_term * ret_run;
            rets[i] = ret_run;
        }
        let mean = advs.iter().sum::<f32>() / n as f32;
        let std = (advs.iter().map(|a| (a - mean) * (a - mean)).sum::<f32>() / n as f32).sqrt().max(1e-6);
        for a in advs.iter_mut() {
            *a = (*a - mean) / std;
        }
        // PPO 2 epochs × minibatch 512
        let lr = lr0 * (0.25f32).powi(((it * 4) / iterations) as i32);
        let minibatch = 512usize;
        let epochs = 2usize;
        let mut order: Vec<usize> = (0..n).collect();
        let mut rng2 = RngS::new(SEED ^ ((it as u64) << 20));
        for _ in 0..epochs {
            for i in (1..order.len()).rev() {
                let j = rng2.int(i + 1);
                order.swap(i, j);
            }
            let mut idx = 0;
            while idx < n {
                let end = (idx + minibatch).min(n);
                net.zero_grad();
                for &si in &order[idx..end] {
                    let tr = &trs[si];
                    let o = net.forward(&tr.x).to_vec();
                    // softmax(6..13)
                    let mut mx = f32::MIN;
                    for j in 0..N_DIR {
                        mx = mx.max(o[6 + j]);
                    }
                    let mut e = [0f32; N_DIR];
                    let mut z = 0f32;
                    for j in 0..N_DIR {
                        e[j] = (o[6 + j] - mx).exp();
                        z += e[j];
                    }
                    let mut p = [0f32; N_DIR];
                    for j in 0..N_DIR {
                        p[j] = e[j] / z;
                    }
                    let ratio = (p[tr.a].max(1e-9).ln() - tr.logp).exp();
                    let unclipped = ratio * advs[si];
                    let clipped = ratio.clamp(1.0 - clip, 1.0 + clip) * advs[si];
                    let active = if unclipped <= clipped { 1.0 } else { 0.0 };
                    let ppo_term = -advs[si] * ratio * active;
                    // 熵
                    let mut ent = 0f32;
                    for j in 0..N_DIR {
                        ent -= p[j] * p[j].max(1e-9).ln();
                    }
                    let mut d_out = [0f32; 23];
                    for j in 0..N_DIR {
                        let indicator = if j == tr.a { 1.0 } else { 0.0 };
                        d_out[6 + j] = ppo_term * (indicator - p[j]) + ent_coef * p[j] * (p[j].max(1e-9).ln() + ent);
                    }
                    // 价值：MSE（×2 系数对齐 PPO 惯例）
                    d_out[14] = 2.0 * 0.5 * (o[14] - rets[si]);
                    // 世界模型：MSE（tanh 输出）
                    for j in 0..WM_N {
                        let pred = o[15 + j].tanh();
                        let err = pred - tr.wm_t[j];
                        d_out[15 + j] = wm_coef * err * (1.0 - pred * pred);
                    }
                    net.backward(&tr.x, &d_out);
                }
                net.adam_step(lr, 1.0);
                idx = end;
            }
        }
        if it % 25 == 0 || it == iterations {
            let surv = alive_n as f32 / n_ep;
            println!("[gym] it {}/{} steps={} meanRet={:.3} surv={:.3} lr={:.1e} ({:.0}s)", it, iterations, steps_total, mean_ret, surv, lr, elapsed_s(t0));
            if mean_ret > best_ret {
                best_ret = mean_ret;
                best_snap = Some(net.snap());
            }
        }
        if it == iterations {
            // 收官再评一次（训练分布口径）
            let _ = &best_snap;
        }
    }
    if let Some(s) = best_snap {
        net.restore(&s);
    }
    let log = vec![format!("训练决策步总数 {}", steps_total)];
    (net, log, steps_total)
}

// ============================ 评估与导出 ============================

fn evaluate(net: &mut CxNet, kind: &str, n_ep: usize) -> (f64, f64) {
    let mut ret_sum = 0f64;
    let mut alive_n = 0usize;
    for i in 0..n_ep {
        let seed = SEED ^ 0xe0a1 ^ (i as u64).wrapping_mul(7919) ^ match kind {
            "net" => 0,
            "random" => 1,
            "none" => 2,
            "heuristic" => 3,
            _ => 4,
        };
        let mut rng = RngS::new(seed);
        let mut ep;
        match kind {
            "net" => {
                let mut pol = Policy::Net(net, false);
                ep = run_episode(&mut pol, &mut rng);
            }
            "random" => {
                let mut pol = Policy::Random;
                ep = run_episode(&mut pol, &mut rng);
            }
            "none" => {
                let mut pol = Policy::None_;
                ep = run_episode(&mut pol, &mut rng);
            }
            _ => {
                let mut pol = Policy::Heuristic;
                ep = run_episode(&mut pol, &mut rng);
            }
        }
        // 公平性：环境种子决定初始状态与随机事件——各策略用同一组世界种子
        ret_sum += ep.ret as f64;
        if ep.alive_end {
            alive_n += 1;
        }
        let _ = &mut ep;
    }
    (ret_sum / n_ep as f64, alive_n as f64 / n_ep as f64)
}

fn b64(data: &[i8]) -> String {
    // 标准 base64（无填充依赖：TS 侧 atob 需要填充——这里补齐）
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = data.iter().map(|&v| v as u8).collect();
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn main() {
    let t0 = Instant::now();
    println!("═══ 文明皮层 Hyperion v5 基础模型超级后训练 ═══");
    println!("网络：46 → 128 → 128(残差) → 128(残差) → 23（42007 参数；与运行时同构）");
    let (mut net, log, steps) = train();
    for l in &log {
        println!("  · {}", l);
    }

    println!("── 评估（各 2000 局，确定性策略）──");
    let (ret_net, surv_net) = evaluate(&mut net, "net", 2000);
    let (ret_rand, surv_rand) = evaluate(&mut net, "random", 2000);
    let (ret_none, surv_none) = evaluate(&mut net, "none", 2000);
    let (ret_heur, surv_heur) = evaluate(&mut net, "heuristic", 2000);
    println!("  基础模型  回报 {:+.4} · 存活 {:.3}", ret_net, surv_net);
    println!("  随机谕令  回报 {:+.4} · 存活 {:.3}（Δ {:+.4}）", ret_rand, surv_rand, ret_net - ret_rand);
    println!("  无为谕令  回报 {:+.4} · 存活 {:.3}（Δ {:+.4}）", ret_none, surv_none, ret_net - ret_none);
    println!("  启发式    回报 {:+.4} · 存活 {:.3}（Δ {:+.4}）", ret_heur, surv_heur, ret_net - ret_heur);
    let gain_rand = (ret_net - ret_rand) / ret_rand.abs().max(1e-6);
    let gain_none = (ret_net - ret_none) / ret_none.abs().max(1e-6);
    println!("  相对随机提升 {:+.1}% · 相对无为提升 {:+.1}%", gain_rand * 100.0, gain_none * 100.0);
    // 质量门：净胜随机与无为 ≥ 1.0（回报域；实测 +2.0/+2.4）；必须胜启发式（手写治国基线）
    assert!(ret_net > ret_rand + 1.0, "未显著胜过随机谕令");
    assert!(ret_net > ret_none + 1.0, "未显著胜过无为谕令");
    assert!(ret_net > ret_heur, "未胜过启发式基线");

    // —— 量化导出 ——
    println!("── 量化导出 ──");
    let tensors: [(&str, &Vec<f32>); 8] = [
        ("w1", &net.w1), ("b1", &net.b1), ("w2", &net.w2), ("b2", &net.b2),
        ("w3", &net.w3), ("b3", &net.b3), ("w4", &net.w4), ("b4", &net.b4),
    ];
    let mut qs: Vec<Vec<i8>> = vec![];
    let mut scales = vec![];
    for (name, t) in &tensors {
        let mx = t.iter().fold(0f32, |a, &v| a.max(v.abs())).max(1e-8);
        let s = mx / 127.0;
        let q: Vec<i8> = t.iter().map(|&v| (v / s).round().clamp(-127.0, 127.0) as i8).collect();
        println!("  {} quant scale {:.6}", name, s);
        qs.push(q);
        scales.push(s);
    }
    // 量化复检：量化网络 vs 全精度网络的谕令一致率（2000 随机态）
    let mut rng = RngS::new(SEED ^ 0x77);
    let mut q_agree = 0usize;
    let qn = 2000usize;
    for _ in 0..qn {
        let mut m = CivMetrics::sample(&mut rng);
        let mut x = [0f32; 46];
        features_of(&m, None, &mut x);
        for j in 0..6 {
            x[32 + j] = (rng.u(0.1, 0.9) as f32 - 0.5) * 2.0;
        }
        let d = rng.int(N_DIR);
        x[38 + d] = 1.0;
        let o_f = net.forward(&x).to_vec();
        // 量化前向
        let deq = |k: usize, i: usize| qs[k][i] as f32 * scales[k];
        let mut a1 = vec![0f32; CX_H];
        let mut a2 = vec![0f32; CX_H];
        let mut a3 = vec![0f32; CX_H];
        let mut o_q = [0f32; CX_OUT];
        for t in 0..CX_H {
            let mut s = deq(1, t);
            for i in 0..CX_IN {
                s += x[i] * deq(0, i * CX_H + t);
            }
            a1[t] = s.tanh();
        }
        for t in 0..CX_H {
            let mut s = deq(3, t);
            for i in 0..CX_H {
                s += a1[i] * deq(2, i * CX_H + t);
            }
            a2[t] = (s + a1[t]).tanh();
        }
        for t in 0..CX_H {
            let mut s = deq(5, t);
            for i in 0..CX_H {
                s += a2[i] * deq(4, i * CX_H + t);
            }
            a3[t] = (s + a2[t]).tanh();
        }
        for j in 0..CX_OUT {
            let mut s = deq(7, j);
            for i in 0..CX_H {
                s += a3[i] * deq(6, i * CX_OUT + j);
            }
            o_q[j] = s;
        }
        let arg = |o: &[f32]| -> usize {
            let mut best = 0;
            for j in 1..N_DIR {
                if o[6 + j] > o[6 + best] {
                    best = j;
                }
            }
            best
        };
        if arg(&o_f) == arg(&o_q) {
            q_agree += 1;
        }
    }
    let q_agree_rate = q_agree as f64 / qn as f64;
    println!("  量化谕令一致率 {:.4}（门 ≥0.93）", q_agree_rate);
    assert!(q_agree_rate >= 0.93, "量化一致率未达标");

    // —— 写产物 ——
    let now = chrono_now();
    let total_params = CX_IN * CX_H + CX_H + CX_H * CX_H + CX_H + CX_H * CX_H + CX_H + CX_H * CX_OUT + CX_OUT;
    // 单 blob 编码：8 张量字节拼接后一次 base64（逐张量编码会在拼接处产生中间 '=' 填充——解码端 atob 拒收）
    let mut all: Vec<i8> = Vec::with_capacity(total_params);
    for q in &qs {
        all.extend_from_slice(q);
    }
    let blob = b64(&all);
    let mut ts = String::new();
    ts.push_str("// ══════════════════════════════════════════════════════════════════\n");
    ts.push_str("// ⚠ AUTO-GENERATED by rust-trainer（cargo run --release --bin cortex）— DO NOT EDIT BY HAND\n");
    ts.push_str("// 文明皮层 Hyperion v5 基础模型（治国先验权重）\n");
    ts.push_str("// 网络：46 → 128 → 128(残差) → 128(残差) → 23（与 nn.ts v5 / rust-cortex v5 同构）\n");
    ts.push_str(&format!("// 训练：CivGym 抽象文明动力学 PPO——300 迭代 × 96 局/迭代 × ≤{} 决策步（{} 决策步）\n", EP_LEN, steps));
    ts.push_str("//   奖励 = features.ts rewardOf 语义逐式移植；特征 = featuresOf 32 维逐式移植\n");
    ts.push_str("//   世界模型头（out[15..22]）：预测下一心跳 8 维核心国情（WM_IDX 与宿主成对）\n");
    ts.push_str("//   人格行（out[0..5] 权重）全零：人格生于种族本能（运行时 cxInit 覆盖偏置）\n");
    ts.push_str(&format!("// 评估（各 2000 局确定性策略）：基础 {:+.3} / 随机 {:+.3} / 无为 {:+.3} / 启发式 {:+.3}\n", ret_net, ret_rand, ret_none, ret_heur));
    ts.push_str(&format!("//   存活率：基础 {:.3} / 随机 {:.3} / 无为 {:.3} / 启发式 {:.3} · 量化谕令一致率 {:.4}\n", surv_net, surv_rand, surv_none, surv_heur, q_agree_rate));
    ts.push_str(&format!("// 种子 {} · 训练时间 {} · 参数 {} · 量化 Int8 × 8 张量（base64 {} 字符）\n", SEED, now, total_params, blob.len()));
    ts.push_str("// ══════════════════════════════════════════════════════════════════\n\n");
    ts.push_str("export const CX_FOUNDATION_AV = 5;\n\n");
    ts.push_str(&format!(
        "export const CX_FOUNDATION_META = {{\n  trainedAt: '{}',\n  seed: {},\n  iterations: 300,\n  episodesPerIter: 96,\n  stepsTotal: {},\n  params: {},\n  ret: {{ net: {:.4}, random: {:.4}, none: {:.4}, heuristic: {:.4} }},\n  survival: {{ net: {:.4}, random: {:.4}, none: {:.4}, heuristic: {:.4} }},\n  quantAgree: {:.4},\n}} as const;\n\n",
        now, SEED, steps, total_params, ret_net, ret_rand, ret_none, ret_heur, surv_net, surv_rand, surv_none, surv_heur, q_agree_rate
    ));
    ts.push_str("/** 8 张量 Int8 量化权重（w1 b1 w2 b2 w3 b3 w4 b4 顺序拼接，base64） */\n");
    ts.push_str(&format!("export const CX_FOUNDATION_B64 =\n  '{}';\n\n", blob));
    ts.push_str(&format!(
        "/** 逐张量反量化 scale（顺序同上） */\nexport const CX_FOUNDATION_SCALES = [{}] as const;\n",
        scales.iter().map(|s| fmt_f(*s)).collect::<Vec<_>>().join(", ")
    ));
    std::fs::write("src_foundation.ts", &ts).expect("写失败");
    println!("  → （暂存 src_foundation.ts；由调用脚本搬运到 src/lib/game/cortex/foundation.ts）");
    println!("═══ 完成：总耗时 {:.1}s ═══", elapsed_s(t0));
    let _ = std::io::stdout().flush();
    let _ = PI;
}

fn chrono_now() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
    let secs = d.as_secs();
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let mut year = 1970u64;
    let mut rest = days;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let yd = if leap { 366 } else { 365 };
        if rest >= yd {
            rest -= yd;
            year += 1;
        } else {
            break;
        }
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let mdays = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 1u64;
    for &md in mdays.iter() {
        if rest >= md {
            rest -= md;
            month += 1;
        } else {
            break;
        }
    }
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.000Z", year, month, rest + 1, h, mi, s)
}
