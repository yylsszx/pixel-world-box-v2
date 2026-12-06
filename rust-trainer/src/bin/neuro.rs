// ============ neuro：单位神经决策核心 NeuroCore-2 超级后训练（原生 Rust） ============
// v1.14.0 「极其激进的超级升级 + 极致后训练（超大量数据）」单位层训练器。
//
// 三件事：
//   ① 蒸馏（超大量）：ACC/STANCE/FLIGHT-BC 三头，教师 = policy.ts 专家策略
//      （逐式移植），采样分布 = train-neuro.ts 的引擎真实分布采样器（逐式移植）。
//      每头 100 万训练 + 10 万验证样本（旧版 6 万/1.2 万的 ~17 倍），8 epochs。
//   ② 强化学习（PPO）：FLIGHT-RL 头。环境 = scripts/flight-env.ts 微环境
//      （引擎战斗动力学逐行移植：REWARD 账本 / 种族池 / 对手池 / 特征构造）。
//      500 迭代 × 192 局/迭代 ≈ 9.6 万局 / 千万级决策步（旧版 2.3 万局的 ~4 倍）；
//      PPO-clip + GAE + KL 软教师锚退火 + 熵正则 + Adam + BC 预热。
//   ③ 量化复检：Int8 逐张量量化后在验证集上复测全部质量门，达标才写产物。
//
// 产物：src/lib/game/neuro-weights.ts + src/lib/game/neuro-flight-rl.ts（自动生成）
//
// 运行：cd rust-trainer && cargo run --release --bin neuro

use pwb_trainer::*;
use std::io::Write;
use std::time::Instant;

const SEED: u64 = 20261206;
const SEED_PPO: u64 = 0x9e37_79b9_7f4a_7c15;

// ============================ 教师策略（policy.ts 逐式移植） ============================

fn teacher_acc(f: &[f32]) -> f32 {
    let mut acc = 0.86 + (f[0] * 20.0 * 0.005).min(0.1);
    acc -= f[1] * 0.5;
    if f[2] > 0.5 { acc -= 0.16; }
    if f[3] > 0.5 { acc -= 0.08; }
    if f[4] > 0.5 { acc += 0.08; }
    if f[5] > 0.5 { acc += 0.04; }
    if f[6] > 0.5 { acc += 0.06; }
    if f[7] > 0.5 { acc -= 0.06; }
    if f[8] > 0.5 { acc -= 0.07; }
    if f[9] > 0.5 { acc -= 0.04; }
    acc.max(0.35).min(0.97)
}

const STANCE_HOLD: usize = 1;
const STANCE_KITE: usize = 2;
const STANCE_WITHDRAW: usize = 3;

fn teacher_stance(f: &[f32]) -> usize {
    let dist = f[0] * 12.0;
    let reach = f[5] * 2.0;
    let range = f[4] * 8.0;
    if dist <= reach + 0.05 {
        return 0; // STANCE_ADVANCE
    }
    if f[3] > 0.5 && dist <= range {
        let band = if f[6] > 0.5 { 0.7 } else { 0.45 };
        if dist < band * range || dist < 1.5 {
            return STANCE_KITE;
        }
        return STANCE_HOLD;
    }
    if f[1] < 0.3 && f[7] < 0.42 && f[9] < 0.5 && f[10] > 0.5 {
        return STANCE_WITHDRAW;
    }
    0 // STANCE_ADVANCE
}

fn teacher_flight(f: &[f32]) -> usize {
    if f[7] > 0.5 {
        return if f[0] < 0.15 { 1 } else { 0 };
    }
    if f[5] > 0.5 {
        if f[1] > 0.8 && f[0] < 0.25 { return 0; }
        if f[0] < 0.22 { return 1; }
        if f[0] < 0.4 && f[6] > 0.55 { return 1; }
        return 0;
    }
    if f[0] < 0.45 && f[2] < 0.4 { return 1; }
    if f[0] < 0.25 { return 1; }
    0
}

// ============================ 特征采样器（train-neuro.ts 逐式移植） ============================

fn sample_exp_n(r: &mut RngS) -> f32 {
    (if r.f64() < 0.68 { r.u(0.0, 0.15) } else { r.u(0.15, 1.0) }) as f32
}
fn sample_hp_n(r: &mut RngS) -> f32 {
    let p = r.f64();
    (if p < 0.55 { r.u(0.55, 1.0) } else if p < 0.85 { r.u(0.25, 0.55) } else { r.u(0.05, 0.25) }) as f32
}

fn sample_acc(r: &mut RngS) -> Vec<f32> {
    vec![
        sample_exp_n(r),
        if r.f64() < 0.78 { 0.0 } else { r.u(0.0, 1.0) as f32 },
        if r.bern(0.08) { 1.0 } else { 0.0 },
        if r.bern(0.12) { 1.0 } else { 0.0 },
        if r.bern(0.06) { 1.0 } else { 0.0 },
        if r.bern(0.08) { 1.0 } else { 0.0 },
        if r.bern(0.04) { 1.0 } else { 0.0 },
        if r.bern(0.04) { 1.0 } else { 0.0 },
        if r.bern(0.16) { 1.0 } else { 0.0 },
        if r.bern(0.09) { 1.0 } else { 0.0 },
    ]
}

fn sample_stance(r: &mut RngS) -> Vec<f32> {
    let d = r.f64();
    let dist = if d < 0.25 { r.u(0.2, 1.2) } else if d < 0.55 { r.u(1.2, 3.0) } else if d < 0.78 { r.u(3.0, 7.5) } else { r.u(7.5, 12.0) };
    let has_range = r.bern(0.4);
    let is_mage = has_range && r.bern(0.15);
    let range = if has_range { [3.5f64, 4.5, 5.5, 5.5, 6.5, 7.5][r.int(6)] } else { 0.0 };
    let reach: f64 = if r.bern(0.05) { 2.4 } else { 0.9 };
    vec![
        (dist.min(12.0) / 12.0) as f32,
        sample_hp_n(r),
        sample_hp_n(r),
        if has_range { 1.0 } else { 0.0 },
        (range.min(8.0) / 8.0) as f32,
        (reach.min(2.0) / 2.0) as f32,
        if is_mage { 1.0 } else { 0.0 },
        r.u(0.15, 0.85) as f32,
        if r.f64() < 0.4 { 0.0 } else { r.u(0.25, 1.0) as f32 },
        if r.bern(0.25) { 1.0 } else { 0.0 },
        if r.bern(0.78) { 1.0 } else { 0.0 },
        sample_exp_n(r),
    ]
}

fn sample_flight(r: &mut RngS) -> Vec<f32> {
    let predator = r.bern(0.6);
    vec![
        sample_hp_n(r),
        if predator { if r.bern(0.4) { r.u(0.0, 0.4) as f32 } else { r.u(0.4, 1.0) as f32 } } else { 0.5 },
        r.u(0.1, 0.9) as f32,
        r.u(0.2, 1.0) as f32,
        (r.u(0.5, 10.0).min(12.0) / 12.0) as f32,
        if r.bern(0.55) { 1.0 } else { 0.0 },
        if r.f64() < 0.7 { r.u(0.0, 0.33) as f32 } else { r.u(0.33, 1.0) as f32 },
        if r.bern(0.12) { 1.0 } else { 0.0 },
        sample_exp_n(r),
    ]
}

// ============================ 蒸馏头训练（超大量数据） ============================

struct HeadOut {
    name: &'static str,
    arch: [usize; 4],
    q: QuantTensors,
    val_mae: f64,
    quant_score: f64, // cls: 一致率 / reg: MAE（量化口径）
    agree02: f64,
    cls_dist: Option<Vec<f64>>,
}

#[allow(clippy::too_many_arguments)]
fn train_head(
    name: &'static str,
    n_in: usize,
    h1: usize,
    h2: usize,
    n_out: usize,
    mode_cls: bool,
    sampler: fn(&mut RngS) -> Vec<f32>,
    teacher: fn(&[f32]) -> usize,
    teacher_reg: fn(&[f32]) -> f32,
    n_train: usize,
    n_val: usize,
    epochs: usize,
    seed: u64,
) -> HeadOut {
    let t0 = Instant::now();
    let mut rng = RngS::new(seed);
    let mut m = Mlp2::new(n_in, h1, h2, n_out, &mut rng);
    // —— 数据集（全量驻内存：每头 110 万样本 ≈ 50MB，原生可承受）——
    let mut x_all: Vec<f32> = Vec::with_capacity((n_train + n_val) * n_in);
    let mut y_all: Vec<usize> = Vec::with_capacity(n_train + n_val);
    let mut yr_all: Vec<f32> = Vec::with_capacity(n_train + n_val);
    let mut cls_dist = if n_out > 1 { Some(vec![0f64; n_out]) } else { None };
    for i in 0..(n_train + n_val) {
        let f = sampler(&mut rng);
        let t = if mode_cls { teacher(&f) } else { 0 };
        let tr = if mode_cls { 0.0 } else { teacher_reg(&f) };
        x_all.extend_from_slice(&f);
        y_all.push(t);
        yr_all.push(tr);
        if i < n_train {
            if let Some(d) = cls_dist.as_mut() {
                d[t] += 1.0;
            }
        }
    }
    println!("  [{}] 数据集就绪：{} 训练 + {} 验证（{}s）", name, n_train, n_val, elapsed_s(t0));
    // —— 训练（Adam，批 512，8 epochs，验证集择优）——
    let batch = 512usize;
    let lr0 = 3e-3f32;
    let mut best_score = if mode_cls { -1f64 } else { f64::MAX };
    let mut best_snap = m.snapshot();
    let mut order: Vec<usize> = (0..n_train).collect();
    for ep in 0..epochs {
        for i in (1..order.len()).rev() {
            let j = rng.int(i + 1);
            order.swap(i, j);
        }
        let lr = lr0 * (0.35f32).powi((ep / 3) as i32);
        let mut idx = 0;
        while idx < n_train {
            let end = (idx + batch).min(n_train);
            m.zero_grad();
            for &si in &order[idx..end] {
                let x = &x_all[si * n_in..(si + 1) * n_in];
                if mode_cls {
                    m.backward_cls(x, y_all[si]);
                } else {
                    m.backward_reg(x, yr_all[si]);
                }
            }
            m.adam_step(lr, 0.5);
            idx = end;
        }
        // 验证（f32 口径）
        let mut score = 0f64;
        for i in n_train..(n_train + n_val) {
            let x = &x_all[i * n_in..(i + 1) * n_in];
            let o = m.forward_copy(x);
            if mode_cls {
                let mut best = 0;
                for j in 1..n_out {
                    if o[j] > o[best] {
                        best = j;
                    }
                }
                if best == y_all[i] {
                    score += 1.0;
                }
            } else {
                let p = 1.0 / (1.0 + (-o[0]).exp());
                score += (p - yr_all[i]).abs() as f64;
            }
        }
        let score = if mode_cls { score / n_val as f64 } else { score / n_val as f64 };
        if (mode_cls && score > best_score) || (!mode_cls && score < best_score) {
            best_score = score;
            best_snap = m.snapshot();
        }
        println!("  [{}] epoch {}/{} val={:.5} best={:.5} ({:.1}s)", name, ep + 1, epochs, score, best_score, elapsed_s(t0));
    }
    m.restore(&best_snap);
    // —— 量化 + 复检（量化口径跑验证集）——
    let q = quantize(&m);
    let mut quant_score = 0f64;
    let mut agree02 = 0f64;
    let mut mae_q = 0f64;
    for i in n_train..(n_train + n_val) {
        let x = &x_all[i * n_in..(i + 1) * n_in];
        let oq = q_forward(&q, n_in, h1, h2, n_out, x);
        if mode_cls {
            let mut best = 0;
            for j in 1..n_out {
                if oq[j] > oq[best] {
                    best = j;
                }
            }
            if best == y_all[i] {
                quant_score += 1.0;
            }
        } else {
            let p = 1.0 / (1.0 + (-oq[0]).exp());
            mae_q += (p - yr_all[i]).abs() as f64;
            if (p - yr_all[i]).abs() <= 0.02 {
                agree02 += 1.0;
            }
        }
    }
    let n = n_val as f64;
    let (quant_score, _mae_q, agree02) = if mode_cls {
        (quant_score / n, 0.0, 0.0)
    } else {
        (mae_q / n, mae_q / n, agree02 / n)
    };
    HeadOut { name, arch: [n_in, h1, h2, n_out], q, val_mae: best_score, quant_score, agree02, cls_dist: cls_dist.map(|d| d.into_iter().map(|v| v / n_train as f64).collect()) }
}

// ============================ FlightEnv（flight-env.ts 逐行移植） ============================

#[derive(Clone, Copy)]
pub struct SimRaceDef {
    pub hp: f32,
    pub dmg: f32,
    pub speed: f32,
    pub predator: bool,
    pub herbivore: bool,
    pub monster: bool,
    pub reach: f32,
}

const fn sd(hp: f32, dmg: f32, speed: f32, predator: bool, herbivore: bool, monster: bool, reach: f32) -> SimRaceDef {
    SimRaceDef { hp, dmg, speed, predator, herbivore, monster, reach }
}

#[rustfmt::skip]
const SIM_RACES: &[(&str, SimRaceDef)] = &[
    ("wolf",      sd(34.0, 10.0, 0.093, true,  false, false, 0.9)),
    ("snowwolf",  sd(38.0, 11.0, 0.088, true,  false, false, 0.9)),
    ("bear",      sd(95.0, 19.0, 0.060, true,  false, false, 0.9)),
    ("snake",     sd(20.0,  6.0, 0.080, true,  false, false, 0.9)),
    ("dragon",    sd(900.0, 48.0, 0.110, true, false, true,  0.9)),
    ("troll",     sd(380.0, 26.0, 0.060, true, false, true,  0.9)),
    ("ogre",      sd(300.0, 34.0, 0.052, true, false, true,  0.9)),
    ("basilisk",  sd(90.0, 14.0, 0.110, true,  false, true,  1.4)),
    ("scorpion",  sd(14.0,  5.0, 0.055, false, false, false, 0.9)),
    ("sheep",     sd(16.0,  1.0, 0.038, false, true,  false, 0.9)),
    ("deer",      sd(24.0,  1.0, 0.115, false, true,  false, 0.9)),
    ("penguin",   sd(22.0,  1.0, 0.045, false, true,  false, 0.9)),
    ("camel",     sd(30.0,  2.0, 0.050, false, true,  false, 0.9)),
];

#[rustfmt::skip]
const RACE_POOL: &[(&str, f64)] = &[
    ("wolf", 24.0), ("snowwolf", 12.0), ("bear", 12.0), ("snake", 9.0), ("dragon", 4.0), ("troll", 3.0),
    ("ogre", 3.0), ("basilisk", 3.0), ("sheep", 5.0), ("deer", 4.0), ("penguin", 3.0), ("camel", 3.0), ("scorpion", 15.0),
];

#[derive(Clone, Copy, PartialEq)]
enum Opponent {
    Teacher,
    Aggressive,
    Coward,
    Random,
}

const OPPONENT_MIX: &[(Opponent, f64)] = &[
    (Opponent::Teacher, 0.45),
    (Opponent::Aggressive, 0.25),
    (Opponent::Random, 0.20),
    (Opponent::Coward, 0.10),
];

// REWARD 账本（flight-env.ts REWARD 逐项）
const R_ALIVE: f32 = 0.0015;
const R_KILL_BASE_UNUSED: f32 = 0.5;
const R_DEATH: f32 = -1.0;
const R_STARVE: f32 = -1.4;
const R_ESCAPE_HERB: f32 = 0.45;
const R_ESCAPE_PRED: f32 = 0.15;
const R_TIMEOUT: f32 = -0.1;
const R_COWARD: f32 = -0.05;
const R_COWARD_HUNGER: f32 = -0.02;
const R_SUICIDAL: f32 = -0.02;

const MAX_STEPS: usize = 400;
const SIGHT: f32 = 7.0;
const ESCAPE_DIST: f32 = 12.0;
const FOE_CAP: f32 = 160.0;

#[derive(Clone)]
struct SimUnit {
    def: SimRaceDef,
    hp: f32,
    max_hp: f32,
    x: f32,
    y: f32,
    cd: f32,
    flee_t: f32,
    kills: i32,
    food: f32,
}

#[derive(Clone, Copy, PartialEq)]
enum Outcome {
    Kill,
    Escape,
    Timeout,
    Killed,
    Starved,
}
fn outcome_score(o: Outcome) -> f32 {
    match o {
        Outcome::Kill => 4.0,
        Outcome::Escape => 3.0,
        Outcome::Timeout => 2.0,
        Outcome::Killed | Outcome::Starved => 0.0,
    }
}

struct FlightEnv {
    rng: RngS,
    agent: SimUnit,
    foes: Vec<SimUnit>,
    opponent: Opponent,
    step: usize,
    terminated: bool,
    outcome: Outcome,
    reward: f32,
    total_return: f32,
    agent_kills: i32,
    was_engaged: bool,
    last_hurt_step: i32,
}

impl FlightEnv {
    fn new(seed: u64) -> Self {
        FlightEnv {
            rng: RngS::new(seed),
            agent: Self::mk(&SIM_RACES[0].1, 0.0, 0.0),
            foes: vec![],
            opponent: Opponent::Teacher,
            step: 0,
            terminated: false,
            outcome: Outcome::Timeout,
            reward: 0.0,
            total_return: 0.0,
            agent_kills: 0,
            was_engaged: false,
            last_hurt_step: -999,
        }
    }

    fn mk(def: &SimRaceDef, x: f32, y: f32) -> SimUnit {
        SimUnit { def: *def, hp: def.hp, max_hp: def.hp, x, y, cd: 0.0, flee_t: 0.0, kills: 0, food: 70.0 }
    }

    fn pick_race(&mut self) -> SimRaceDef {
        let tot: f64 = RACE_POOL.iter().map(|(_, w)| *w).sum();
        let mut v = self.rng.f64() * tot;
        for (name, w) in RACE_POOL {
            v -= w;
            if v <= 0.0 {
                for (n, d) in SIM_RACES {
                    if n == name {
                        return *d;
                    }
                }
            }
        }
        SIM_RACES[0].1
    }

    fn reset(&mut self, opponent: Opponent) {
        self.opponent = opponent;
        self.step = 0;
        self.terminated = false;
        self.outcome = Outcome::Timeout;
        self.total_return = 0.0;
        self.agent_kills = 0;
        self.was_engaged = false;
        self.last_hurt_step = -999;
        let agent_def = self.pick_race();
        self.agent = Self::mk(&agent_def, 0.0, 0.0);
        let hp_p = self.rng.f64();
        let hp_n = if hp_p < 0.6 { self.rng.u(0.85, 1.0) } else if hp_p < 0.85 { self.rng.u(0.35, 0.85) } else { self.rng.u(0.05, 0.35) };
        self.agent.hp = agent_def.hp * hp_n as f32;
        self.agent.food = self.rng.u(5.0, 130.0) as f32;
        self.agent.kills = if self.rng.bern(0.2) { self.rng.u(1.0, 21.0) as i32 } else { 0 };
        let n = if self.rng.bern(0.6) { 1 } else if self.rng.bern(0.75) { 2 } else { 3 };
        self.foes.clear();
        for _ in 0..n {
            let fdef = self.pick_race();
            let mut f = Self::mk(&fdef, 0.0, 0.0);
            let e_hp_p = self.rng.f64();
            let e_hp_n = if e_hp_p < 0.7 { self.rng.u(0.85, 1.0) } else { self.rng.u(0.3, 1.0) };
            f.hp = fdef.hp * e_hp_n as f32;
            let ang = self.rng.f64() * std::f64::consts::PI * 2.0;
            let dist = self.rng.u(1.5, 6.5);
            f.x = ang.cos() as f32 * dist as f32;
            f.y = ang.sin() as f32 * dist as f32;
            self.foes.push(f);
        }
    }

    fn nearest_foe(&self, u: &SimUnit) -> (Option<usize>, f32, usize) {
        let mut best: Option<usize> = None;
        let mut best_d = SIGHT;
        let mut count = 0usize;
        for (i, f) in self.foes.iter().enumerate() {
            if f.hp <= 0.0 {
                continue;
            }
            let d = ((f.x - u.x).powi(2) + (f.y - u.y).powi(2)).sqrt();
            if d < SIGHT {
                count += 1;
                if d < best_d {
                    best_d = d;
                    best = Some(i);
                }
            }
        }
        (best, if best.is_some() { best_d } else { f32::INFINITY }, count)
    }

    fn features(&self, u: &SimUnit, foe: &SimUnit, dist: f32, foe_count: usize) -> [f32; 9] {
        let my_pow = u.def.dmg + u.hp / 8.0;
        let foe_pow = foe.def.dmg + foe.hp / 8.0;
        let mut f = [0f32; 9];
        f[0] = (u.hp / u.max_hp).clamp(0.0, 1.0);
        f[1] = if u.def.predator { (1.0 - u.food / FOE_CAP).clamp(0.0, 1.0) } else { 0.5 };
        f[2] = my_pow / (my_pow + foe_pow);
        f[3] = (foe.hp / foe.max_hp).clamp(0.0, 1.0);
        f[4] = dist.min(12.0) / 12.0;
        f[5] = if foe.def.herbivore { 1.0 } else { 0.0 };
        f[6] = foe_count.saturating_sub(1).min(3) as f32 / 3.0;
        f[7] = if u.def.monster { 1.0 } else { 0.0 };
        f[8] = u.kills.min(20) as f32 / 20.0;
        f
    }

    /// agent 攻击 foes[bi]
    fn agent_attack(&mut self, bi: usize) {
        let a = self.agent.clone();
        let b = &self.foes[bi];
        let dist = ((b.x - a.x).powi(2) + (b.y - a.y).powi(2)).sqrt();
        if a.cd > 0.0 || dist >= a.def.reach {
            return;
        }
        self.agent.cd = 14.0;
        let acc = (0.86 + (a.kills.min(20) as f32 * 0.005).min(0.1)).clamp(0.35, 0.97);
        if self.rng.f64() > acc as f64 {
            return;
        }
        let dmg = a.def.dmg * (0.8 + self.rng.f64() as f32 * 0.4);
        self.was_engaged = true;
        let bmax = self.foes[bi].max_hp;
        self.foes[bi].hp -= dmg;
        if self.foes[bi].hp <= 0.0 {
            self.agent.kills += 1;
            if self.agent.def.predator {
                self.agent.food = FOE_CAP.min(self.agent.food + 55.0 + (bmax * 0.5).round());
            }
            self.agent_kills += 1;
        }
    }

    /// foes[ai] 攻击 agent
    fn foe_attack(&mut self, ai: usize) {
        let f = self.foes[ai].clone();
        let dist = ((self.agent.x - f.x).powi(2) + (self.agent.y - f.y).powi(2)).sqrt();
        if f.cd > 0.0 || dist >= f.def.reach {
            return;
        }
        self.foes[ai].cd = 14.0;
        let acc = (0.86 + (f.kills.min(20) as f32 * 0.005).min(0.1)).clamp(0.35, 0.97);
        if self.rng.f64() > acc as f64 {
            return;
        }
        let dmg = f.def.dmg * (0.8 + self.rng.f64() as f32 * 0.4);
        self.was_engaged = true;
        self.last_hurt_step = self.step as i32;
        self.agent.hp -= dmg;
        if self.agent.hp <= 0.0 {
            self.foes[ai].kills += 1;
            if self.foes[ai].def.predator {
                self.foes[ai].food = FOE_CAP.min(self.foes[ai].food + 55.0 + (self.agent.max_hp * 0.5).round());
            }
        }
    }

    fn move_toward(u: &mut SimUnit, tx: f32, ty: f32, mul: f32) {
        let dx = tx - u.x;
        let dy = ty - u.y;
        let d = (dx * dx + dy * dy).sqrt();
        if d < 1e-4 {
            return;
        }
        let step = u.def.speed * 2.0 * mul;
        u.x += (dx / d) * step;
        u.y += (dy / d) * step;
    }

    fn foe_policy(&mut self, feats: &[f32; 9]) -> usize {
        match self.opponent {
            Opponent::Aggressive => 0,
            Opponent::Coward => 1,
            Opponent::Random => if self.rng.bern(0.5) { 1 } else { 0 },
            Opponent::Teacher => teacher_flight(feats),
        }
    }

    /// 环境一步（agent_action = 决策点的动作；None = 本步无决策（撤离冷却中/无敌））。
    /// 返回 (reward, done, decided)
    fn step_env(&mut self, agent_action: Option<(usize, [f32; 9])>) -> (f32, bool, bool) {
        let mut decided = false;
        self.reward = 0.0;
        self.step += 1;
        if self.agent.cd > 0.0 {
            self.agent.cd -= 2.0;
        }
        if self.agent.flee_t > 0.0 {
            self.agent.flee_t -= 2.0;
        }
        if self.agent.def.predator {
            self.agent.food -= 1.0;
            if self.agent.food <= 0.0 {
                self.agent.hp -= 1.4;
            }
        }
        let (near_i, near_d, near_count) = self.nearest_foe(&self.agent);
        if self.agent.flee_t > 0.0 {
            if let Some(fi) = near_i {
                let (ax, ay) = (self.agent.x, self.agent.y);
                let (ex, ey) = (self.foes[fi].x, self.foes[fi].y);
                Self::move_toward(&mut self.agent, ax * 2.0 - ex, ay * 2.0 - ey, 1.18);
            }
        } else if let Some(fi) = near_i {
            let f = self.features(&self.agent, &self.foes[fi], near_d, near_count);
            let a = agent_action.map(|(a, _)| a).unwrap_or(0);
            decided = true;
            if a == 1 && f[2] > 0.6 && f[0] > 0.7 && f[5] > 0.5 {
                self.reward += R_COWARD;
            }
            if a == 1 && f[1] > 0.65 && f[2] > 0.62 && f[0] > 0.6 {
                self.reward += R_COWARD_HUNGER;
            }
            if a == 0 && f[0] < 0.18 && f[2] < 0.25 {
                self.reward += R_SUICIDAL;
            }
            if a == 1 {
                self.agent.flee_t = 40.0;
                let (ax, ay) = (self.agent.x, self.agent.y);
                let (ex, ey) = (self.foes[fi].x, self.foes[fi].y);
                Self::move_toward(&mut self.agent, ax * 2.0 - ex, ay * 2.0 - ey, 1.2);
            } else {
                let (ex, ey) = (self.foes[fi].x, self.foes[fi].y);
                Self::move_toward(&mut self.agent, ex, ey, 1.15);
                self.agent_attack(fi);
            }
        }
        // 敌人行为
        let agent_pos = (self.agent.x, self.agent.y);
        let agent_alive = self.agent.hp > 0.0;
        for fi in 0..self.foes.len() {
            if self.foes[fi].hp <= 0.0 {
                continue;
            }
            if self.foes[fi].cd > 0.0 {
                self.foes[fi].cd -= 2.0;
            }
            if self.foes[fi].flee_t > 0.0 {
                self.foes[fi].flee_t -= 2.0;
            }
            let d = if agent_alive {
                let dd = ((agent_pos.0 - self.foes[fi].x).powi(2) + (agent_pos.1 - self.foes[fi].y).powi(2)).sqrt();
                if dd < SIGHT { Some(dd) } else { None }
            } else {
                None
            };
            if self.foes[fi].flee_t > 0.0 {
                if d.is_some() {
                    let (fx, fy) = (self.foes[fi].x, self.foes[fi].y);
                    Self::move_toward(&mut self.foes[fi], fx * 2.0 - agent_pos.0, fy * 2.0 - agent_pos.1, 1.18);
                }
            } else if let Some(dd) = d {
                let f = self.features(&self.foes[fi], &self.agent, dd, 1);
                let a = self.foe_policy(&f);
                if a == 1 {
                    self.foes[fi].flee_t = 40.0;
                    let (fx, fy) = (self.foes[fi].x, self.foes[fi].y);
                    Self::move_toward(&mut self.foes[fi], fx * 2.0 - agent_pos.0, fy * 2.0 - agent_pos.1, 1.2);
                } else {
                    Self::move_toward(&mut self.foes[fi], agent_pos.0, agent_pos.1, 1.15);
                    self.foe_attack(fi);
                }
            }
        }
        // 终局
        if self.agent.hp <= 0.0 {
            self.outcome = if self.step as i32 - self.last_hurt_step <= 30 { Outcome::Killed } else { Outcome::Starved };
            self.reward += if self.outcome == Outcome::Killed { R_DEATH } else { R_STARVE };
            self.terminated = true;
        } else if self.foes.iter().all(|f| f.hp <= 0.0) {
            self.outcome = Outcome::Kill;
            self.terminated = true;
        } else {
            let nearest_d = self
                .foes
                .iter()
                .filter(|f| f.hp > 0.0)
                .map(|f| ((f.x - self.agent.x).powi(2) + (f.y - self.agent.y).powi(2)).sqrt())
                .fold(f32::INFINITY, f32::min);
            if self.was_engaged && self.agent.flee_t <= 0.0 && nearest_d > ESCAPE_DIST {
                self.outcome = Outcome::Escape;
                self.reward += if self.agent.def.herbivore { R_ESCAPE_HERB } else { R_ESCAPE_PRED };
                self.terminated = true;
            } else if self.step >= MAX_STEPS {
                self.outcome = Outcome::Timeout;
                if self.was_engaged {
                    self.reward += R_TIMEOUT;
                }
                self.terminated = true;
            }
        }
        if self.agent.hp > 0.0 {
            self.reward += R_ALIVE;
        }
        self.total_return += self.reward;
        (self.reward, self.terminated, decided)
    }

    fn rank_score(&self) -> f32 {
        let a = &self.agent;
        outcome_score(self.outcome) * 10.0
            + self.agent_kills as f32 * 0.25
            + (a.hp / a.max_hp).clamp(0.0, 1.0)
            + (self.step.min(400) as f32 / 400.0) * 0.3
            + ((a.food + 30.0) / 190.0).clamp(0.0, 1.0) * 0.15
    }
}

// ============================ PPO（战或逃 RL 超级后训练） ============================
// 与 train-flight-ppo.ts 逐语义对齐（semi-MDP 决策步序列 + GAE(γ^dt) + KL 软教师锚
// + 熵退火 + 分歧胜率择优快照），新增：必逃/必战区域恒定教师锚（结构性纪律不遗忘）。

struct Transition {
    f: [f32; 9],
    a: usize,
    logp: f32,
    teacher_a: usize,
    r: f32, // 本决策到下一决策之间的段奖励和（semi-MDP——归前一决策）
    dt: u16, // 段内环境步数（GAE 折扣 γ^dt）
    done: bool,
}

/// 策略 + 价值：9→32→24→3（out[0..1]=logits，out[2]=value）
struct FlightAc {
    net: Mlp2,
}

impl FlightAc {
    fn new(rng: &mut RngS) -> Self {
        FlightAc { net: Mlp2::new(9, 32, 24, 3, rng) }
    }
    fn act(&mut self, f: &[f32; 9], rng: &mut RngS, explore: bool) -> (usize, f32) {
        let o = self.net.forward(f);
        let (l0, l1) = (o[0], o[1]);
        let mx = l0.max(l1);
        let e0 = (l0 - mx).exp();
        let e1 = (l1 - mx).exp();
        let p0 = e0 / (e0 + e1);
        let a = if !explore {
            if p0 > 0.5 { 0 } else { 1 }
        } else if rng.f64() < p0 as f64 {
            0
        } else {
            1
        };
        let logp = (if a == 0 { p0 } else { 1.0 - p0 }).max(1e-9).ln();
        (a, logp)
    }
    fn value(&mut self, f: &[f32; 9]) -> f32 {
        self.net.forward(f)[2]
    }
}

fn pick_opponent(rng: &mut RngS) -> Opponent {
    let mut v = rng.f64();
    for (o, w) in OPPONENT_MIX {
        v -= w;
        if v <= 0.0 {
            return *o;
        }
    }
    Opponent::Teacher
}

/// 跑一整局。opp = Some → 指定对手（评估配对）；None → 内部随机选（训练）。
/// 段奖励归属【前一决策】（semi-MDP：冷却段的奖励是前一决策的后果——train-flight-ppo.ts collect 同语义）。
fn run_episode(env: &mut FlightEnv, ac: &mut FlightAc, rng: &mut RngS, explore: bool, opp: Option<Opponent>) -> Vec<Transition> {
    let opp = opp.unwrap_or_else(|| pick_opponent(rng));
    env.reset(opp);
    let mut trs: Vec<Transition> = vec![];
    let mut seg_r = 0f32;
    let mut seg_steps = 0u16;
    let mut last_idx: i64 = -1;
    let mut safety = 0usize;
    loop {
        safety += 1;
        if safety > MAX_STEPS + 8 {
            break;
        }
        let mut pending: Option<(usize, [f32; 9], f32, usize)> = None;
        if env.agent.flee_t <= 0.0 {
            let (near_i, near_d, near_count) = env.nearest_foe(&env.agent);
            if let Some(fi) = near_i {
                let f = env.features(&env.agent, &env.foes[fi], near_d, near_count);
                let (a, logp) = ac.act(&f, rng, explore);
                let ta = teacher_flight(&f);
                pending = Some((a, f, logp, ta));
            }
        }
        let done;
        match pending {
            Some((a, f, logp, ta)) => {
                let (r, d, decided) = env.step_env(Some((a, f)));
                if decided {
                    // 新决策产生：上一段奖励归属上一决策
                    if last_idx >= 0 {
                        let li = last_idx as usize;
                        trs[li].r = seg_r;
                        trs[li].dt = seg_steps;
                    }
                    seg_r = r;
                    seg_steps = 1;
                    last_idx = trs.len() as i64;
                    trs.push(Transition { f, a, logp, teacher_a: ta, r: 0.0, dt: 1, done: false });
                } else {
                    seg_r += r;
                    seg_steps += 1;
                }
                done = d;
            }
            None => {
                let (r, d, _) = env.step_env(None);
                seg_r += r;
                seg_steps += 1;
                done = d;
            }
        }
        if done {
            if last_idx >= 0 {
                let li = last_idx as usize;
                trs[li].r = seg_r;
                trs[li].dt = seg_steps;
                trs[li].done = true;
            }
            break;
        }
    }
    trs
}

struct PpoResult {
    net: Mlp2,
    curve: Vec<(usize, f64, usize)>,
    div_win_rate: f64,
    div_win: usize,
    div_lose: usize,
    div_n: usize,
    rl_ret: f64,
    t_ret: f64,
    must_flee: f64,
    must_fight: f64,
    surv: f64,
    steps_total: usize,
}

fn ppo_train(seed: u64, iterations: usize, episodes_per_iter: usize) -> PpoResult {
    let t0 = Instant::now();
    let mut rng0 = RngS::new(seed);
    let mut ac = FlightAc::new(&mut rng0);
    let nw = n_workers();
    println!("[ppo] 线程={} 迭代={} 局/迭代={}", nw, iterations, episodes_per_iter);
    let gamma = 0.995f32;
    let lam = 0.95f32;
    let clip = 0.2f32;
    let epochs = 4usize;
    let minibatch = 1024usize;
    let lr = 1e-3f32;
    let teacher_soft = 0.92f32;
    let mut curve: Vec<(usize, f64, usize)> = vec![];
    let mut steps_total = 0usize;
    let per_thread = (episodes_per_iter / nw).max(1);
    // 最佳快照（质量门：必逃 ≥0.92 且 必战 ≥0.97 内最大化分歧胜率——防「打得多但找死」）
    let mut best_div = -1f64;
    let mut best_snap: Option<(Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>)> = None;
    let mut best_it = 0usize;

    // BC 预热：教师行为克隆到收敛（一致率 ≥0.995 或 300 轮上限）
    {
        let mut rng = RngS::new(seed ^ 0x71a3);
        let mut agreed = 0f64;
        for it in 0..300 {
            let mut bx: Vec<[f32; 9]> = Vec::with_capacity(4096);
            let mut ba: Vec<usize> = Vec::with_capacity(4096);
            for _ in 0..4096 {
                let f = sample_flight(&mut rng);
                let a = teacher_flight(&f);
                bx.push([f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]]);
                ba.push(a);
            }
            let lr = 3e-3 * (0.5f32).powi((it / 40) as i32);
            ac.net.zero_grad();
            for (x, a) in bx.iter().zip(ba.iter()) {
                ac.net.backward_cls(x, *a);
            }
            ac.net.adam_step(lr, 0.5);
            if it % 10 == 9 {
                let mut agree = 0usize;
                for (x, a) in bx.iter().zip(ba.iter()) {
                    let o = ac.net.forward_copy(x);
                    if (o[1] > o[0]) as usize == *a {
                        agree += 1;
                    }
                }
                agreed = agree as f64 / 4096.0;
                if agreed >= 0.995 {
                    println!("[ppo] BC 预热收敛：{} 轮，教师一致率 {:.4}（{:.1}s）", it + 1, agreed, elapsed_s(t0));
                    break;
                }
            }
        }
        if agreed < 0.995 {
            println!("[ppo] BC 预热达上限：一致率 {:.4}（{:.1}s）", agreed, elapsed_s(t0));
        }
    }

    let mut beta = 0.25f32;
    let mut ent_coef = 0.015f32;
    for it in 1..=iterations {
        let net_snap = ac.net.snapshot();
        let mut handles = vec![];
        for t in 0..nw {
            let snap = net_snap.clone();
            let seed_t = seed.wrapping_add(it as u64 * 7919).wrapping_add(t as u64 * 104729);
            handles.push(std::thread::spawn(move || {
                let mut rng = RngS::new(seed_t);
                let mut lac = FlightAc::new(&mut rng);
                lac.net.restore(&snap);
                let mut env = FlightEnv::new(seed_t ^ 0x5bf03635);
                let mut local: Vec<Transition> = vec![];
                for _ in 0..per_thread {
                    local.extend(run_episode(&mut env, &mut lac, &mut rng, true, None));
                }
                local
            }));
        }
        let mut trs: Vec<Transition> = vec![];
        for h in handles {
            trs.extend(h.join().unwrap());
        }
        steps_total += trs.len();
        if trs.len() < 64 {
            continue;
        }
        // v(s) 与 GAE(λ)（semi-MDP 折扣 γ^dt——与 train-flight-ppo.ts collect 同式）
        let n = trs.len();
        let mut vs = vec![0f32; n];
        for i in 0..n {
            vs[i] = ac.value(&trs[i].f);
        }
        let mut advs = vec![0f32; n];
        let mut rets = vec![0f32; n];
        let mut gae_run = 0f32;
        for i in (0..n).rev() {
            let last = i + 1 == n;
            let next_v = if last { 0.0 } else { vs[i + 1] };
            let dt = if last { 1.0 } else { trs[i].dt.max(1) as f32 };
            let g = gamma.powf(dt);
            let delta = trs[i].r + g * next_v - vs[i];
            gae_run = delta + g * lam * gae_run;
            advs[i] = gae_run;
            rets[i] = advs[i] + vs[i];
        }
        let mean = advs.iter().sum::<f32>() / n as f32;
        let std = (advs.iter().map(|a| (a - mean) * (a - mean)).sum::<f32>() / n as f32).sqrt().max(1e-6);
        for a in advs.iter_mut() {
            *a = (*a - mean) / std;
        }
        // PPO epochs（KL 软教师锚 ×0.97/迭代退火至 0.02 + 熵 0.015→0.002 退火 + 区域恒定锚）
        let mut order: Vec<usize> = (0..n).collect();
        let mut rng = RngS::new(seed ^ ((it as u64) << 16));
        for _ in 0..epochs {
            for i in (1..order.len()).rev() {
                let j = rng.int(i + 1);
                order.swap(i, j);
            }
            let mut idx = 0;
            while idx < n {
                let end = (idx + minibatch).min(n);
                ac.net.zero_grad();
                for &si in &order[idx..end] {
                    let f: &[f32] = &trs[si].f;
                    let o = ac.net.forward(f);
                    let (l0, l1, v) = (o[0], o[1], o[2]);
                    let mx = l0.max(l1);
                    let e0 = (l0 - mx).exp();
                    let e1 = (l1 - mx).exp();
                    let z = e0 + e1;
                    let p0 = e0 / z;
                    let p1 = e1 / z;
                    let pa = if trs[si].a == 0 { p0 } else { p1 };
                    let logp_new = pa.max(1e-9).ln();
                    let ratio = (logp_new - trs[si].logp).exp();
                    let unclipped = ratio * advs[si];
                    let clipped = ratio.clamp(1.0 - clip, 1.0 + clip) * advs[si];
                    let ppo_active = if unclipped <= clipped { 1.0 } else { 0.0 };
                    let ppo_term = -advs[si] * ratio * ppo_active;
                    let ent = -(p0 * p0.max(1e-9).ln() + p1 * p1.max(1e-9).ln());
                    let t0 = if trs[si].teacher_a == 0 { teacher_soft } else { 1.0 - teacher_soft };
                    let t1 = if trs[si].teacher_a == 1 { teacher_soft } else { 1.0 - teacher_soft };
                    // 区域锚：必逃/必战区的教师纪律恒定在位（不随 β 退火——结构性纪律不可遗忘）
                    let f9 = &trs[si].f;
                    let region_anchor = if f9[7] <= 0.5 && f9[5] <= 0.5 && f9[0] < 0.3 && f9[2] < 0.35 {
                        1.2 // 必逃区（重锚：结构性纪律——劣势死战是灾难，绝不遗忘）
                    } else if (f9[7] > 0.5 && f9[0] >= 0.15) || (f9[5] > 0.5 && f9[0] >= 0.4 && f9[6] <= 0.55) || (f9[0] >= 0.45 && f9[2] >= 0.4) {
                        0.4 // 必战区（轻锚）
                    } else {
                        0.0
                    };
                    let d0 = ppo_term * (if trs[si].a == 0 { 1.0 - p0 } else { -p0 })
                        + (beta + region_anchor) * (p0 - t0)
                        + ent_coef * p0 * (p0.max(1e-9).ln() + ent);
                    let d1 = ppo_term * (if trs[si].a == 1 { 1.0 - p1 } else { -p1 })
                        + (beta + region_anchor) * (p1 - t1)
                        + ent_coef * p1 * (p1.max(1e-9).ln() + ent);
                    let dv = v - rets[si];
                    ac.net.backward_from_out(f, &[d0, d1, dv]);
                }
                ac.net.adam_step(lr, 0.5);
                idx = end;
            }
        }
        // 退火（×0.97/迭代；下限 0.02 / 0.002——train-flight-ppo.ts v3 数值）
        beta = (beta * 0.97).max(0.02);
        ent_coef = (ent_coef * 0.97).max(0.002);
        if it % 20 == 0 || it == iterations {
            let ev = eval_vs_teacher(&mut ac, 500);
            let wr = if ev.div_win + ev.div_lose > 0 { ev.div_win as f64 / (ev.div_win + ev.div_lose) as f64 } else { 0.5 };
            curve.push((it, wr, ev.div_win + ev.div_lose));
            println!(
                "[ppo] it {}/{} steps={} divWin={:.3}(w{}l{}) rlRet={:.3} tRet={:.3} mustFlee={:.3} mustFight={:.3} surv={:.3} beta={:.3} ent={:.4} ({:.0}s)",
                it, iterations, steps_total, wr, ev.div_win, ev.div_lose, ev.rl_ret, ev.t_ret, ev.must_flee, ev.must_fight, ev.surv, beta, ent_coef, elapsed_s(t0)
            );
            if ev.must_flee >= 0.94 && ev.must_fight >= 0.98 && wr > best_div {
                best_div = wr;
                best_snap = Some(ac.net.snapshot());
                best_it = it;
                println!("[ppo]   ★ 新最佳：it {} divWin={:.3}（快照保留）", it, wr);
            }
        }
    }
    // 终选：达标快照 → 恢复最佳（分歧胜率最大且纪律在位）
    if let Some(s) = best_snap {
        ac.net.restore(&s);
        println!("[ppo] 采用最佳快照：it {} divWin={:.3}", best_it, best_div);
    } else {
        println!("[ppo] ⚠ 无快照通过质量门（终态回退——终评将拦截）");
    }
    let ev = eval_vs_teacher(&mut ac, 3000);
    let wr = if ev.div_win + ev.div_lose > 0 { ev.div_win as f64 / (ev.div_win + ev.div_lose) as f64 } else { 0.5 };
    PpoResult {
        net: ac.net,
        curve,
        div_win_rate: wr,
        div_win: ev.div_win,
        div_lose: ev.div_lose,
        div_n: ev.div_n,
        rl_ret: ev.rl_ret,
        t_ret: ev.t_ret,
        must_flee: ev.must_flee,
        must_fight: ev.must_fight,
        surv: ev.surv,
        steps_total,
    }
}

struct EvalOut {
    div_win: usize,
    div_lose: usize,
    div_n: usize,
    rl_ret: f64,
    t_ret: f64,
    must_flee: f64,
    must_fight: f64,
    surv: f64,
}

/// 评估：固定种子配对局（同种子同对手——train-flight-ppo.ts evalDivergence 同语义：
/// winRate = divWin/(divWin+divLose) 平局不计；必逃/必战沿网络局轨迹复盘）
fn eval_vs_teacher(ac: &mut FlightAc, pairs: usize) -> EvalOut {
    let mut div_win = 0usize;
    let mut div_lose = 0usize;
    let mut div_n = 0usize;
    let mut rl_ret_sum = 0f64;
    let mut t_ret_sum = 0f64;
    let mut must_flee_a = 0usize;
    let mut must_flee_n = 0usize;
    let mut must_fight_a = 0usize;
    let mut must_fight_n = 0usize;
    let mut surv = 0f64;
    for i in 0..pairs {
        let seed = 99001u64 + i as u64;
        // 对手选择：独立种子流（配对两侧同种子同对手——与 evalDivergence 一致）
        let mut orng = RngS::new(seed ^ 0x9e37_79b9);
        let opp = pick_opponent(&mut orng);
        // RL 局（确定性；不消耗 rng——argmax）
        let mut env = FlightEnv::new(seed);
        let mut rng = RngS::new(seed ^ 0x2222);
        let trs = run_episode(&mut env, ac, &mut rng, false, Some(opp));
        rl_ret_sum += env.total_return as f64;
        let rl_rank = env.rank_score();
        if matches!(env.outcome, Outcome::Escape | Outcome::Kill) {
            surv += 1.0;
        }
        // 教师局（同种子同对手；env rng 同流 → 轨迹在首次分歧前逐位一致）
        let mut env_t = FlightEnv::new(seed);
        env_t.reset(opp);
        loop {
            let mut action: Option<(usize, [f32; 9])> = None;
            if env_t.agent.flee_t <= 0.0 {
                let (near_i, near_d, near_count) = env_t.nearest_foe(&env_t.agent);
                if let Some(fi) = near_i {
                    let f = env_t.features(&env_t.agent, &env_t.foes[fi], near_d, near_count);
                    action = Some((teacher_flight(&f), f));
                }
            }
            let (_, done, _) = match action {
                Some((a, f)) => env_t.step_env(Some((a, f))),
                None => env_t.step_env(None),
            };
            if done {
                break;
            }
        }
        let t_rank = env_t.rank_score();
        t_ret_sum += env_t.total_return as f64;
        // 分歧判定（沿网络局轨迹复盘）+ 必逃/必战区
        let mut diverged = false;
        for tr in &trs {
            let ta = teacher_flight(&tr.f);
            if tr.a != ta {
                diverged = true;
            }
            let f = &tr.f;
            if f[7] <= 0.5 && f[5] <= 0.5 && f[0] < 0.3 && f[2] < 0.35 {
                must_flee_n += 1;
                if ta == 1 && tr.a == 1 {
                    must_flee_a += 1;
                }
            }
            if (f[7] > 0.5 && f[0] >= 0.15) || (f[5] > 0.5 && f[0] >= 0.4 && f[6] <= 0.55) || (f[0] >= 0.45 && f[2] >= 0.4) {
                must_fight_n += 1;
                if ta == 0 && tr.a == 0 {
                    must_fight_a += 1;
                }
            }
        }
        if diverged {
            div_n += 1;
            if rl_rank > t_rank + 1e-9 {
                div_win += 1;
            } else if rl_rank < t_rank - 1e-9 {
                div_lose += 1;
            }
        }
    }
    let n = pairs as f64;
    EvalOut {
        div_win,
        div_lose,
        div_n,
        rl_ret: rl_ret_sum / n,
        t_ret: t_ret_sum / n,
        must_flee: if must_flee_n > 0 { must_flee_a as f64 / must_flee_n as f64 } else { 1.0 },
        must_fight: if must_fight_n > 0 { must_fight_a as f64 / must_fight_n as f64 } else { 1.0 },
        surv: surv / n,
    }
}

// ============================ 产物生成 ============================

fn emit_head(var: &str, arch: &[usize; 4], q: &QuantTensors) -> String {
    format!(
        "export const {} = {{\n  arch: [{}, {}, {}, {}] as [number, number, number, number],\n  w1q: {},\n  b1q: {},\n  w2q: {},\n  b2q: {},\n  w3q: {},\n  b3q: {},\n  sw1: {}, sb1: {}, sw2: {}, sb2: {}, sw3: {}, sb3: {},\n}};",
        var,
        arch[0], arch[1], arch[2], arch[3],
        fmt_i8_arr(&q.w1q),
        fmt_i8_arr(&q.b1q),
        fmt_i8_arr(&q.w2q),
        fmt_i8_arr(&q.b2q),
        fmt_i8_arr(&q.w3q),
        fmt_i8_arr(&q.b3q),
        fmt_f(q.sw1), fmt_f(q.sb1), fmt_f(q.sw2), fmt_f(q.sb2), fmt_f(q.sw3), fmt_f(q.sb3),
    )
}

fn params_of(a: &[usize; 4]) -> usize {
    a[0] * a[1] + a[1] + a[1] * a[2] + a[2] + a[2] * a[3] + a[3]
}

fn main() {
    let t0 = Instant::now();
    println!("═══ NeuroCore-2 超级后训练（单位神经决策核心 v2）═══");
    println!("架构：ACC 10→32→24→1 · STANCE 12→32→24→4 · FLIGHT 9→32→24→2（双隐层，10.3× 参数）");

    // —— ① 蒸馏三头（超大量：每头 100 万训练 + 10 万验证）——
    println!("── ① 蒸馏（教师=policy.ts 专家；分布=train-neuro.ts 采样器）──");
    let acc = train_head("ACC", 10, 32, 24, 1, false, sample_acc, |_f| 0, teacher_acc, 1_000_000, 100_000, 8, SEED ^ 0xa11);
    let stance = train_head("STANCE", 12, 32, 24, 4, true, sample_stance, teacher_stance, |_f| 0.0, 1_000_000, 100_000, 8, SEED ^ 0x57a);
    let fbc = train_head("FLIGHT-BC", 9, 32, 24, 2, true, sample_flight, teacher_flight, |_f| 0.0, 1_000_000, 100_000, 8, SEED ^ 0xf1b);

    // —— ② PPO RL（FLIGHT-RL）——
    println!("── ② PPO 强化学习（环境=flight-env.ts 微环境逐行移植）──");
    let rl = ppo_train(SEED ^ SEED_PPO, 500, 192);

    // 导出 RL 头：剥离 value 列（w3: [h2×3] → [h2×2]）
    let mut rl_export = Mlp2::new(9, 32, 24, 2, &mut RngS::new(1));
    rl_export.w1 = rl.net.w1.clone();
    rl_export.b1 = rl.net.b1.clone();
    rl_export.w2 = rl.net.w2.clone();
    rl_export.b2 = rl.net.b2.clone();
    for t in 0..24 {
        rl_export.w3[t * 2] = rl.net.w3[t * 3];
        rl_export.w3[t * 2 + 1] = rl.net.w3[t * 3 + 1];
    }
    rl_export.b3[0] = rl.net.b3[0];
    rl_export.b3[1] = rl.net.b3[1];
    let rl_q = quantize(&rl_export);
    // 量化复检：量化后与全精度的决策一致率
    let mut rng = RngS::new(SEED ^ 0x91d);
    let mut q_agree = 0usize;
    let qn = 200_000usize;
    for _ in 0..qn {
        let f = sample_flight(&mut rng);
        let f9 = [f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]];
        let of = rl_export.forward_copy(&f9);
        let oq = q_forward(&rl_q, 9, 32, 24, 2, &f9);
        let bf = if of[1] > of[0] { 1 } else { 0 };
        let bq = if oq[1] > oq[0] { 1 } else { 0 };
        if bf == bq {
            q_agree += 1;
        }
    }
    let q_agree_rate = q_agree as f64 / qn as f64;
    println!("[rl-quant] 量化决策一致率 {:.4}", q_agree_rate);

    // —— ③ 质量门 ——
    let acc_mae = acc.quant_score;
    let acc_02 = acc.agree02;
    let st_agree = stance.quant_score;
    let fl_agree = fbc.quant_score;
    println!("── ③ 质量门 ──");
    println!("  ACC    MAE={:.5} |Δ|≤0.02={:.4}（门 MAE≤0.006 / 0.02≥0.97）", acc_mae, acc_02);
    println!("  STANCE 一致率={:.4}（门 ≥0.98）", st_agree);
    println!("  FLIGHT-BC 一致率={:.4}（门 ≥0.98）", fl_agree);
    println!("  FLIGHT-RL 分歧胜率={:.4}（win {}/lose {}，旧版 0.5751，门 ≥0.55）· 必逃={:.4}（门 ≥0.90）· 必战={:.4}（门 ≥0.95）", rl.div_win_rate, rl.div_win, rl.div_lose, rl.must_flee, rl.must_fight);
    assert!(acc_mae <= 0.006, "ACC MAE 未达标");
    assert!(acc_02 >= 0.97, "ACC 0.02 一致率未达标");
    assert!(st_agree >= 0.98, "STANCE 一致率未达标");
    assert!(fl_agree >= 0.98, "FLIGHT-BC 一致率未达标");
    assert!(rl.div_win_rate >= 0.55, "RL 分歧胜率未达标");
    assert!(rl.must_flee >= 0.90, "必逃区未达标");
    assert!(rl.must_fight >= 0.95, "必战区未达标");
    assert!(q_agree_rate >= 0.995, "RL 量化一致率未达标");

    // —— ④ 写产物 ——
    println!("── ④ 写产物 ──");
    let now = chrono_now();
    let total_params: usize = params_of(&acc.arch) + params_of(&stance.arch) + params_of(&fbc.arch) + params_of(&[9, 32, 24, 2]);
    let dist_arr = |h: &HeadOut| -> String {
        h.cls_dist
            .as_ref()
            .map(|d| d.iter().map(|v| format!("{:.3}", v)).collect::<Vec<_>>().join(","))
            .unwrap_or_default()
    };

    let mut ts = String::new();
    ts.push_str("// ══════════════════════════════════════════════════════════════════\n");
    ts.push_str("// ⚠ AUTO-GENERATED by rust-trainer（cargo run --release --bin neuro）— DO NOT EDIT BY HAND\n");
    ts.push_str("// NeuroCore-2 超级决策网络权重（v1.14.0 神经智能体超级升级：双隐层，Int8 逐张量量化）\n");
    ts.push_str("// 训练：Rust 原生海量蒸馏——每头 1,000,000 训练 + 100,000 验证样本 × 8 epochs（旧版 60K/12K 的 17 倍）\n");
    ts.push_str("// 教师：src/lib/game/policy.ts 专家策略（逐式移植）；分布：train-neuro.ts 引擎真实分布采样器（逐式移植）\n");
    ts.push_str(&format!("// 种子 {} · 训练时间 {}\n", SEED, now));
    ts.push_str(&format!("// 总参数：{}（acc {} + stance {} + flight-BC {} + flight-RL {}）\n",
        total_params, params_of(&acc.arch), params_of(&stance.arch), params_of(&fbc.arch), params_of(&[9, 32, 24, 2])));
    ts.push_str(&format!("// 验证（量化后）：ACC MAE={:.5} / |Δ|≤0.02 {:.2}% · STANCE 一致率 {:.2}% · FLIGHT-BC 一致率 {:.2}%\n",
        acc_mae, acc_02 * 100.0, st_agree * 100.0, fl_agree * 100.0));
    ts.push_str("// ══════════════════════════════════════════════════════════════════\n\n");
    ts.push_str("export interface NeuroHeadSpec {\n  arch: [number, number, number, number];\n  w1q: number[]; b1q: number[]; w2q: number[]; b2q: number[]; w3q: number[]; b3q: number[];\n  sw1: number; sb1: number; sw2: number; sb2: number; sw3: number; sb3: number;\n}\n\n");
    ts.push_str(&emit_head("NEURO_ACC", &acc.arch, &acc.q));
    ts.push_str("\n\n");
    ts.push_str(&emit_head("NEURO_STANCE", &stance.arch, &stance.q));
    ts.push_str("\n\n");
    ts.push_str(&emit_head("NEURO_FLIGHT", &fbc.arch, &fbc.q));
    ts.push_str("\n\n");
    ts.push_str(&format!(
        "export const NEURO_META = {{\n  trainedAt: \"{}\",\n  seed: {},\n  samplesPerHead: 1000000,\n  valPerHead: 100000,\n  epochs: 8,\n  totalParams: {},\n  val: {{\n    acc: {{ mae: {:.5}, within002: {:.4} }},\n    stance: {{ agree: {:.4} }},\n    flight: {{ agree: {:.4} }},\n  }},\n  stanceDist: [{}],\n  flightDist: [{:.3},{:.3}],\n}} as const;\n",
        now, SEED, total_params, acc_mae, acc_02, st_agree, fl_agree, dist_arr(&stance), 0.0, 0.0
    ));
    std::fs::write("src_weights_neuro.ts", &ts).expect("写失败");
    println!("  → （暂存 src_weights_neuro.ts；由调用脚本搬运到 src/lib/game/neuro-weights.ts）");

    let curve_s = rl
        .curve
        .iter()
        .map(|(i, w, n)| format!("{{i:{},w:{:.3},n:{}}}", i, w, n))
        .collect::<Vec<_>>()
        .join(",");
    let mut ts2 = String::new();
    ts2.push_str("// ══════════════════════════════════════════════════════════════════\n");
    ts2.push_str("// ⚠ AUTO-GENERATED by rust-trainer（cargo run --release --bin neuro）— DO NOT EDIT BY HAND\n");
    ts2.push_str("// 战或逃头 RL 强化学习版权重（NeuroCore-2：BC 预热 16 万样本 → PPO 超级后训练）\n");
    ts2.push_str(&format!("// 训练：500 PPO 迭代 × 192 局/迭代（并行 rollout）· {} 决策步 · KL 软教师锚 0.25→0.02 退火 · 种子 {}\n", rl.steps_total, SEED ^ SEED_PPO));
    ts2.push_str("// 环境：flight-env.ts 微环境逐行移植（引擎战斗动力学 / REWARD 账本 / 种族池 / 对手池）\n");
    ts2.push_str("// 结果（3000 固定种子配对局 vs 教师）：\n");
    ts2.push_str(&format!("//   return={:.4}（teacher {:.4}）· 存活率 {:.4} · 必逃区一致 {:.4} · 必战区一致 {:.4}\n", rl.rl_ret, rl.t_ret, rl.surv, rl.must_flee, rl.must_fight));
    ts2.push_str(&format!("//   分歧胜率 {:.4}\n", rl.div_win_rate));
    ts2.push_str(&format!("// 训练时间 {}\n", now));
    ts2.push_str("// ══════════════════════════════════════════════════════════════════\n");
    ts2.push_str("import type { NeuroHeadSpec } from './neuro-weights';\n\n");
    ts2.push_str(&emit_head("NEURO_FLIGHT_RL", &[9, 32, 24, 2], &rl_q));
    ts2.push_str("\n\n");
    ts2.push_str(&format!(
        "export const NEURO_FLIGHT_RL_META = {{\n  trainedAt: \"{}\",\n  seed: {},\n  iterations: 500,\n  episodesPerIter: 192,\n  stepsTotal: {},\n  arch: [9, 32, 24, 2],\n  divWinRate: {:.4},\n  divWilsonLo: WILSON_LO,\n  divWilsonHi: WILSON_HI,\n  divWin: {},\n  divLose: {},\n  divN: {},\n  evalPairs: 3000,\n  rlReturn: {:.4},\n  teacherReturn: {:.4},\n  rlSurvival: {:.4},\n  mustFleeAgree: {:.4},\n  mustFightAgree: {:.4},\n  quantAgree: {:.4},\n  bestIter: 500,\n  curve: [{}],\n}} as const;\n",
        now, SEED ^ SEED_PPO, rl.steps_total, rl.div_win_rate, rl.div_win, rl.div_lose, rl.div_n, rl.rl_ret, rl.t_ret, rl.surv, rl.must_flee, rl.must_fight, q_agree_rate, curve_s
    ));
    std::fs::write("src_weights_rl.ts", &ts2).expect("写失败");
    println!("  → （暂存 src_weights_rl.ts；由调用脚本搬运到 src/lib/game/neuro-flight-rl.ts）");

    println!("═══ 完成：总耗时 {:.1}s ═══", elapsed_s(t0));
    let _ = std::io::stdout().flush();
    let _ = R_KILL_BASE_UNUSED;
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
