// ============ kernel.rs — v0.99 性能内核扩展（A2 大气场 + A3 物理软分离） ============
// A2 wb_atm_step：atmTick 纯场计算段位精确移植（灰烬平流 / 蒸发+平流 / 降雨 / 洪水累计）。
//    TS 侧每大气步（10 tick）打包 moist/ashF/sst/flood + 气压/风暴表 → 一步 Rust → 拷回 + 效果回放。
// A3 wb_physics_tick：physicsTick 软分离段位精确移植（桶式两两互推 + 不可通行贴边收缩）。
//    成员资格 = pack 时网格（= JS 桶：含死行、slot 稳定序）；距离 = tick 后镜像位置（= JS 现位）。
//
// 位等铁律：全部中间量 f64、运算顺序与 JS 逐行一致；f32 仅是存储宽度（JS Float32Array 同宽，
// 读回即晋升 f64 —— 所有「读回」点都必须经 f32 往返）。超越函数走 jsmath（fdlibm 级 0 位差）。
#![allow(clippy::missing_safety_doc)]

use crate::jsmath::{fd_exp, fd_hypot, js_max, js_min, js_round};
use crate::units::rng_next;
use crate::*;

// ---------------- 常量（与 types.ts / nature.ts 对齐） ----------------
const CELL: f64 = 8.0; // 大气格边长（tile）
const CELL_U: usize = 8;
// T 枚举（types.ts）
const TT_DEEP: u8 = 0;
const TT_WATER: u8 = 1;
const TT_HILL: u8 = 5;
const TT_MOUNTAIN: u8 = 6;
const TT_LAVA: u8 = 8;

// ---------------- ECMA 数值语义 ----------------
/** ECMA ToInt32（|x|>2^53 时 JS 乘法已先行舍入 —— 上游保持 f64 乘即复现） */
#[inline]
fn js_to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    let mut m = t % 4294967296.0;
    if m < 0.0 {
        m += 4294967296.0;
    }
    if m >= 2147483648.0 {
        m -= 4294967296.0;
    }
    m as i32
}

/** noise.ts hash2 位精确（注意：第二行乘法是 JS f64 乘 —— 超过 2^53 的舍入必须保留） */
fn js_hash2(x: f64, y: f64, seed: f64) -> f64 {
    let mut h = js_to_int32(x * 374761393.0 + y * 668265263.0 + seed * 1442695041.0);
    let big = (h ^ (((h as u32) >> 13) as i32)) as f64 * 1274126177.0;
    h = js_to_int32(big);
    h ^= ((h as u32) >> 16) as i32;
    ((h as u32) as f64) / 4294967296.0
}

/** noise.ts valueNoise 位精确 */
fn js_value_noise(x: f64, y: f64, seed: f64) -> f64 {
    let xi = x.floor();
    let yi = y.floor();
    let xf = x - xi;
    let yf = y - yi;
    let v00 = js_hash2(xi, yi, seed);
    let v10 = js_hash2(xi + 1.0, yi, seed);
    let v01 = js_hash2(xi, yi + 1.0, seed);
    let v11 = js_hash2(xi + 1.0, yi + 1.0, seed);
    let sx = xf * xf * (3.0 - 2.0 * xf);
    let sy = yf * yf * (3.0 - 2.0 * yf);
    let l = |a: f64, b: f64, t: f64| a + (b - a) * t;
    l(l(v00, v10, sx), l(v01, v11, sx), sy)
}

// ---------------- f32 段访问（大气场） ----------------
#[inline(always)]
fn f32_at(id: u32, idx: usize) -> f32 {
    let off = off_of(id);
    unsafe {
        let p = state().arena.as_ptr().add(off + idx * 4) as *const u32;
        f32::from_bits(p.read_unaligned())
    }
}
#[inline(always)]
fn set_f32_at(id: u32, idx: usize, v: f32) {
    let off = off_of(id);
    unsafe {
        let p = state().arena.as_mut_ptr().add(off + idx * 4) as *mut u32;
        p.write_unaligned(v.to_bits());
    }
}

// ---------------- A2：大气场内核 ----------------
struct WindCtx {
    aw: usize,
    ah: usize,
    itcz: f64,
    jet: f64,
    wind_phase: f64,
    seed: f64,
    ps_n: usize,
    st_n: usize,
}

/** nature.ts windAt 位精确（三环纬向风 + 双急流 + 湍流 + 气压旋涡 + 风暴环流） */
fn wind_at(c: &WindCtx, cx: usize, cy: usize) -> (f64, f64) {
    let lat = cy as f64 / (c.ah as f64 - 1.0);
    let lat_a = (lat - c.itcz).abs() * 2.0;
    let mut u = if lat_a < 0.32 {
        -0.55 + lat_a * 0.9
    } else if lat_a < 0.72 {
        0.75 - (lat_a - 0.32) * 0.35
    } else {
        -0.45 + (lat_a - 0.72) * 1.6
    };
    let d1 = lat_a - 0.38;
    let g1 = fd_exp(-(d1 * d1) / 0.005);
    let d2 = lat_a - 0.62;
    let g2 = fd_exp(-(d2 * d2) / 0.0098);
    u += (g1 * 0.55 + g2 * 0.95) * c.jet;
    let n = js_value_noise(cx as f64 / 6.0 + c.wind_phase, cy as f64 / 6.0 - c.wind_phase * 0.6, c.seed + 313.0) - 0.5;
    let n2 = js_value_noise(cx as f64 / 9.0 - c.wind_phase * 0.7, cy as f64 / 9.0 + c.wind_phase * 0.4, c.seed + 727.0) - 0.5;
    u += n * 0.5;
    let mut v = n2 * 0.35;
    for k in 0..c.ps_n {
        let px = f64_at(OFF_ATMPS, k * 4);
        let py = f64_at(OFF_ATMPS, k * 4 + 1);
        let kind = f64_at(OFF_ATMPS, k * 4 + 2);
        let str_ = f64_at(OFF_ATMPS, k * 4 + 3);
        let dx = cx as f64 - px / CELL;
        let dy = cy as f64 - py / CELL;
        let d = fd_hypot(dx, dy);
        if d < 7.0 && d > 0.3 {
            let nh = if lat < 0.5 { 1.0 } else { -1.0 };
            let sw = (str_ * 1.35) / (d * 0.8 + 1.0);
            let sgn = if kind == 0.0 { 1.0 } else { -1.0 };
            u += (-dy / d) * nh * sw * sgn + (dx / d) * sw * (if kind == 0.0 { -0.22 } else { 0.16 });
            v += (dx / d) * nh * sw * sgn + (dy / d) * sw * (if kind == 0.0 { -0.22 } else { 0.16 });
        }
    }
    for k in 0..c.st_n {
        let sx = f64_at(OFF_ATMST, k * 3) / CELL;
        let sy = f64_at(OFF_ATMST, k * 3 + 1) / CELL;
        let str_ = f64_at(OFF_ATMST, k * 3 + 2);
        let dx = cx as f64 - sx;
        let dy = cy as f64 - sy;
        let d = fd_hypot(dx, dy);
        if d < 5.0 && d > 0.4 {
            let pull = (str_ * 1.6) / (d * d + 1.0) * 0.8;
            u += (-dy / d) * pull;
            v += (dx / d) * pull;
        }
    }
    (u, v)
}

/** nature.ts cellStats 位精确（水域占比 / 平均海拔）—— 直读镜像地形网格 */
fn cell_stats(w: usize, h: usize, cx: usize, cy: usize) -> (f64, f64) {
    let mut water: i64 = 0;
    let mut elev: i64 = 0;
    let x0 = cx * CELL_U;
    let y0 = cy * CELL_U;
    let mut y = y0;
    while y < y0 + CELL_U && y < h {
        let mut x = x0;
        while x < x0 + CELL_U && x < w {
            let t = u8_at(OFF_TERR, y * w + x);
            if t == TT_DEEP || t == TT_WATER {
                water += 1;
            } else if t == TT_MOUNTAIN {
                elev += 3;
            } else if t == TT_HILL {
                elev += 2;
            } else if t == TT_LAVA {
                elev += 3;
            } else {
                elev += 1;
            }
            x += 1;
        }
        y += 1;
    }
    let n = (CELL_U * CELL_U) as f64;
    (water as f64 / n, elev as f64 / n)
}

/// 大气场一步（每 10 tick 一次）。ctl/psys/storms/moist/ash/sst/flood 由 TS 预先打包；
/// 地形读镜像 OFF_TERR（WBB 活跃时本 tick pack2 已刷新；仅大气内核模式由 TS 自行灌入）。
/// 返回效果格数（OFF_ATMEFF[0]=count，[1..]=格下标升序 —— TS 按原顺序回放 rng 门控效果）。
#[no_mangle]
pub extern "C" fn wb_atm_step() -> u32 {
    let aw = f64_at(OFF_ATMCTL, 8) as usize;
    let ah = f64_at(OFF_ATMCTL, 9) as usize;
    if aw == 0 || ah == 0 || aw * ah > MAX_ATM_CELLS {
        return u32::MAX;
    }
    let st = state();
    let w = st.bw as usize * 4;
    let h = st.bh as usize * 4;
    let n = aw * ah;
    let c = WindCtx {
        aw,
        ah,
        itcz: f64_at(OFF_ATMCTL, 1),
        jet: f64_at(OFF_ATMCTL, 2),
        wind_phase: f64_at(OFF_ATMCTL, 3),
        seed: f64_at(OFF_ATMCTL, 4),
        ps_n: f64_at(OFF_ATMCTL, 5) as usize,
        st_n: f64_at(OFF_ATMCTL, 6) as usize,
    };
    let season = f64_at(OFF_ATMCTL, 0);

    // —— 灰烬平流（半拉格朗日上风取样 + 湍流扩散 + 干沉降）——
    let mut sum = 0f64;
    for cy in 0..ah {
        for cx in 0..aw {
            let i = cy * aw + cx;
            let (u, v) = wind_at(&c, cx, cy);
            let sx = js_min((aw - 1) as f64, js_max(0.0, js_round(cx as f64 - u * 1.6))) as usize;
            let sy = js_min((ah - 1) as f64, js_max(0.0, js_round(cy as f64 - v * 1.6))) as usize;
            let mut a = f32_at(OFF_ATMASH, i) as f64 * 0.9 + f32_at(OFF_ATMASH, sy * aw + sx) as f64 * 0.1;
            a = js_max(0.0, a * 0.996 - 0.00028);
            set_f32_at(OFF_ATMSCR, i, js_min(1.0, a) as f32);
            sum += f32_at(OFF_ATMSCR, i) as f64; // JS：sum += nextA[i]（f32 读回）
        }
    }
    for i in 0..n {
        set_f32_at(OFF_ATMASH, i, f32_at(OFF_ATMSCR, i));
    }
    set_f64_at(OFF_ATMCTL, 7, sum / n as f64); // 全局平均灰烬（tint/滤镜/火山冬判定）

    // —— 蒸发 + 平流（半拉格朗日）——
    for cy in 0..ah {
        for cx in 0..aw {
            let i = cy * aw + cx;
            let (u, v) = wind_at(&c, cx, cy);
            let (water_frac, _) = cell_stats(w, h, cx, cy);
            let mut m = f32_at(OFF_ATMMOIST, i) as f64;
            if water_frac > 0.5 {
                let lat_a = (cy as f64 / (ah as f64 - 1.0) - c.itcz).abs() * 2.0;
                let mut evap = (if season == 1.0 { 0.028 } else if season == 3.0 { 0.012 } else { 0.02 })
                    * (1.0
                        + (if lat_a > 0.28 && lat_a < 0.4 { 0.3 } else { 0.0 })
                        + (if lat_a < 0.08 { 0.25 } else { 0.0 }));
                if f32_at(OFF_ATMSST, i) > 0.0 {
                    evap *= 1.15; // 暖流海面蒸发加成
                }
                m = js_min(1.0, m + evap);
            }
            let sx = js_min((aw - 1) as f64, js_max(0.0, js_round(cx as f64 - u * 1.6))) as usize;
            let sy = js_min((ah - 1) as f64, js_max(0.0, js_round(cy as f64 - v * 1.6))) as usize;
            m = m * 0.82 + f32_at(OFF_ATMMOIST, sy * aw + sx) as f64 * 0.18;
            set_f32_at(OFF_ATMSCR, i, m as f32);
        }
    }
    for i in 0..n {
        set_f32_at(OFF_ATMMOIST, i, f32_at(OFF_ATMSCR, i));
    }

    // —— 降雨（地形抬升 / ITCZ 深对流 / 气压调制）——
    for i in 0..n {
        set_u8_at(OFF_ATMRAIN, i, 0);
    }
    for cy in 0..ah {
        for cx in 0..aw {
            let i = cy * aw + cx;
            let (water_frac, elev) = cell_stats(w, h, cx, cy);
            if water_frac > 0.5 || f32_at(OFF_ATMMOIST, i) as f64 <= 0.55 {
                continue;
            }
            let (u, v) = wind_at(&c, cx, cy);
            let nx = js_min((aw - 1) as f64, js_max(0.0, cx as f64 + if u > 0.0 { 1.0 } else { -1.0 })) as usize;
            let ny = js_min((ah - 1) as f64, js_max(0.0, cy as f64 + if v > 0.15 { 1.0 } else if v < -0.15 { -1.0 } else { 0.0 })) as usize;
            let (_, elev_n) = cell_stats(w, h, nx, ny);
            let orographic = if elev_n > elev + 0.5 {
                1.7
            } else if elev_n < elev - 0.5 {
                0.55
            } else {
                1.0
            };
            let mut rain = (f32_at(OFF_ATMMOIST, i) as f64 - 0.55) * 0.5 * orographic;
            if season == 3.0 {
                rain *= 0.7; // 冬季干燥大陆气团
            }
            if (cy as f64 / (ah as f64 - 1.0) - c.itcz).abs() < 0.07 {
                rain += 0.045 + f32_at(OFF_ATMMOIST, i) as f64 * 0.05; // ITCZ 深对流带
            }
            for k in 0..c.ps_n {
                let px = f64_at(OFF_ATMPS, k * 4);
                let py = f64_at(OFF_ATMPS, k * 4 + 1);
                let kind = f64_at(OFF_ATMPS, k * 4 + 2);
                let str_ = f64_at(OFF_ATMPS, k * 4 + 3);
                if (cx as f64 - px / CELL).abs() < 4.0 && (cy as f64 - py / CELL).abs() < 4.0 {
                    let d = fd_hypot(cx as f64 - px / CELL, cy as f64 - py / CELL);
                    if d < 4.0 {
                        rain *= if kind == 0.0 {
                            1.0 + str_ * (1.0 - d / 4.0) * 0.9
                        } else {
                            1.0 - str_ * (1.0 - d / 4.0) * 0.55
                        };
                    }
                }
            }
            if rain > 0.0 {
                set_f32_at(OFF_ATMMOIST, i, (f32_at(OFF_ATMMOIST, i) as f64 - rain * 0.6) as f32);
                set_u8_at(OFF_ATMRAIN, i, js_min(255.0, js_round(rain * 420.0)) as u8);
            }
        }
    }

    // —— 洪水累计 + 效果格清单（r≥45 升序；r<45 衰减）——
    // 注：>1 触顶清零 + natureFlood 由 TS 效果回放按原序执行（保持 rng 消费序）。
    let mut eff_n = 0usize;
    for i in 0..n {
        let r = u8_at(OFF_ATMRAIN, i);
        if r < 45 {
            set_f32_at(OFF_ATMFLOOD, i, js_max(0.0, f32_at(OFF_ATMFLOOD, i) as f64 - 0.03) as f32);
            continue;
        }
        set_u32_at(OFF_ATMEFF, 1 + eff_n, i as u32);
        eff_n += 1;
        set_f32_at(OFF_ATMFLOOD, i, (f32_at(OFF_ATMFLOOD, i) as f64 + (r as f64 - 60.0) / 4200.0) as f32);
    }
    set_u32_at(OFF_ATMEFF, 0, eff_n as u32);
    eff_n as u32
}

// ---------------- A3：物理软分离内核 ----------------
/** 位移落地（nudgeUnit 位精确）：不可通行处贴边收缩（先 x 后 y），四面皆阻不动 */
fn phys_nudge(s: usize, dx: f64, dy: f64, w: usize, h: usize) {
    if dx == 0.0 && dy == 0.0 {
        return;
    }
    let ux = f64_at(OFF_UX, s);
    let uy = f64_at(OFF_UY, s);
    let nx = js_max(0.5, js_min(w as f64 - 0.5, ux + dx));
    let ny = js_max(0.5, js_min(h as f64 - 0.5, uy + dy));
    let ti = (ny.floor() as usize) * w + (nx.floor() as usize);
    let tt = u8_at(OFF_TERR, ti);
    // separable 已排除飞行/水生 → 陆行不可推入山/岩浆/水/深水
    if tt == TT_MOUNTAIN || tt == TT_LAVA || tt == TT_WATER || tt == TT_DEEP {
        let tix = (uy.floor() as usize) * w + (nx.floor() as usize);
        let ttx = u8_at(OFF_TERR, tix);
        if ttx != TT_MOUNTAIN && ttx != TT_LAVA && ttx != TT_WATER && ttx != TT_DEEP {
            set_f64_at(OFF_UX, s, nx);
            return;
        }
        let tiy = (ny.floor() as usize) * w + (ux.floor() as usize);
        let tty = u8_at(OFF_TERR, tiy);
        if tty != TT_MOUNTAIN && tty != TT_LAVA && tty != TT_WATER && tty != TT_DEEP {
            set_f64_at(OFF_UY, s, ny);
            return;
        }
        return; // 四面皆阻：不推（贴墙挤压感）
    }
    set_f64_at(OFF_UX, s, nx);
    set_f64_at(OFF_UY, s, ny);
}

/// 软分离一步（每 tick，unitsTickCore 之后）。成员 = pack 时网格（含死行、slot 稳定序 —— 与
/// JS 桶完全同构成）；距离 = 镜像现位（= JS 现位）。互推落点写回镜像 + 记入移动清单
/// （OFF_PHYLIST[0]=count；TS 按清单把 x/y 拷回 JS 单位）。返回互推对数。
#[no_mangle]
pub extern "C" fn wb_physics_tick() -> u32 {
    let st = state();
    let bw = st.bw as usize;
    let bh = st.bh as usize;
    let w = bw * 4;
    let h = bh * 4;
    let cells = bw * bh;
    let cap_list = MAX_PHY_LIST;
    let mut moved = 0u32;
    let mut pairs = 0u32;
    for ci in 0..cells {
        let s0 = u32_at(OFF_CELL_START, ci) as usize;
        let s1 = u32_at(OFF_CELL_START, ci + 1) as usize;
        let cn = s1 - s0;
        if cn < 2 {
            continue;
        }
        let cap = if cn < 24 { cn } else { 24 };
        // 可分离 = USEP（pack 时快照：飞行/水生/船/商队/抓取/掷出/睡眠/军团）+ UDEAD（批内死亡即时值 ——
        // 与 JS separable 的 u.dead 现查同口径）
        let sep = |s: usize| -> bool { u8_at(OFF_USEP, s) != 0 && u8_at(OFF_UDEAD, s) == 0 };
        for ai in 0..cap {
            let ua = u32_at(OFF_CELL_ITEMS, s0 + ai) as usize;
            if !sep(ua) {
                continue;
            }
            for bi in (ai + 1)..cap {
                let ub = u32_at(OFF_CELL_ITEMS, s0 + bi) as usize;
                if !sep(ub) {
                    continue;
                }
                let ra = f64_at(OFF_URAD, ua);
                let rb = f64_at(OFF_URAD, ub);
                let min_d = ra + rb;
                let mut dx = f64_at(OFF_UX, ub) - f64_at(OFF_UX, ua);
                let mut dy = f64_at(OFF_UY, ub) - f64_at(OFF_UY, ua);
                let d2 = dx * dx + dy * dy;
                if d2 >= min_d * min_d || d2 < 1e-6 {
                    continue;
                }
                let d = d2.sqrt();
                let overlap = (min_d - d) * 0.32; // 软推：每次只推开重叠量的 1/3
                dx /= d;
                dy /= d;
                let ha = {
                    let v = f64_at(OFF_UMAXHP, ua);
                    if v.is_finite() {
                        v
                    } else {
                        40.0
                    }
                };
                let hb = {
                    let v = f64_at(OFF_UMAXHP, ub);
                    if v.is_finite() {
                        v
                    } else {
                        40.0
                    }
                };
                let wa = hb / (ha + hb); // 质量加权：重者少动
                phys_nudge(ua, -dx * overlap * wa, -dy * overlap * wa, w, h);
                phys_nudge(ub, dx * overlap * (1.0 - wa), dy * overlap * (1.0 - wa), w, h);
                pairs += 1;
                if (moved as usize) < cap_list {
                    set_u32_at(OFF_PHYLIST, 1 + moved as usize, ua as u32);
                    moved += 1;
                }
                if (moved as usize) < cap_list {
                    set_u32_at(OFF_PHYLIST, 1 + moved as usize, ub as u32);
                    moved += 1;
                }
            }
        }
    }
    // 溢出标记（cap 打满 → TS 全量位置同步兜底；常态远达不到）
    set_u32_at(OFF_PHYLIST, 0, if (moved as usize) >= cap_list { u32::MAX } else { moved });
    pairs
}

// ---------------- v1.8.0 A4：受击击退内核（KB） ----------------
// JS physicsTick ②段位精确移植（击退段）：本 tick 新受重击（hurt ≥ 18 + kbCd 冷却完）且近旁有敌
// → 沿敌向位移。相位序与 JS 恒同：分离（wb_physics_tick）→ 收尸（JS unitsReap）→ 击退（wb_kb_tick）
// —— n 由 JS 传入收尸后的压缩长度（moveRow 后 slot 0..n 与 units 数组严格对齐，死行残影不进入）。
// 桶代际 = pack 时网格（tick 起点位，与 JS 桶同构）；候选位置 = UX/UY 现位（与 JS nearestFoe 列直读一致）。

/// JS u.boat getter 真值（UBOATR || (UBOAT && !虚拟船 && !商队)——maybeBoard/克拉肯倾覆的内核直写
/// UBOAT 同样浮出为真；虚拟船精灵 raceVirt 由 packTables TBF byte1 bit16 灌入）
#[inline(always)]
fn kb_boat_truth(s: usize) -> bool {
    if u8_at(OFF_UBOATR, s) == 1 {
        return true;
    }
    u8_at(OFF_UBOAT, s) == 1
        && !race_virt(u32_at(OFF_URACE, s) as usize)
        && !(f64_at(OFF_UCVN2, s) > 0.0)
}

/// JS nearestFoe 位精确：3×3 桶查（oy 外层 ox 内层；格内 slot 升序 = JS 桶插入序），
/// 严格更近者胜（d2 < bestD2 平局保先见），限 2.5 tile；敌意 is_enemy_slot 双向（= JS isEnemyFast LUT 同构）
fn kb_nearest_foe(s: usize, bw: usize, bh: usize) -> Option<usize> {
    let ux = f64_at(OFF_UX, s);
    let uy = f64_at(OFF_UY, s);
    // JS：cx = (ux / 4) | 0（截断——x ≥ 0.5 恒正，floor 同值）+ 边界钳
    let mut cx = (ux / 4.0) as i32;
    let mut cy = (uy / 4.0) as i32;
    if cx > bw as i32 - 1 {
        cx = bw as i32 - 1;
    } else if cx < 0 {
        cx = 0;
    }
    if cy > bh as i32 - 1 {
        cy = bh as i32 - 1;
    } else if cy < 0 {
        cy = 0;
    }
    let mut best: Option<usize> = None;
    let mut best_d2 = f64::INFINITY;
    for oy in -1i32..=1 {
        let yy = cy + oy;
        if yy < 0 || yy >= bh as i32 {
            continue;
        }
        for ox in -1i32..=1 {
            let xx = cx + ox;
            if xx < 0 || xx >= bw as i32 {
                continue;
            }
            let ci = (yy as usize) * bw + xx as usize;
            let s0 = u32_at(OFF_CELL_START, ci) as usize;
            let s1 = u32_at(OFF_CELL_START, ci + 1) as usize;
            for k in s0..s1 {
                let o = u32_at(OFF_CELL_ITEMS, k) as usize;
                // v1.8.0 重定向解析：网格持有 pack 时 slot——收尸换行后该 slot 的对象已迁新行
                // （JS 桶候选经对象 .slot 读新行；RIDX 镜像同一解析，候选读位与 JS 严格一致）
                let oe = u32_at(OFF_RIDX, o) as usize;
                if oe == s || u8_at(OFF_UDEAD, oe) != 0 {
                    continue;
                }
                // 双向敌意（受击者找「谁在打我」）—— 与 JS isEnemyFast(u, o) || isEnemyFast(o, u) 同构
                if !is_enemy_slot(s, oe) && !is_enemy_slot(oe, s) {
                    continue;
                }
                let dx = f64_at(OFF_UX, oe) - ux;
                let dy = f64_at(OFF_UY, oe) - uy;
                let d2 = dx * dx + dy * dy;
                if d2 < best_d2 && d2 < 6.25 {
                    best_d2 = d2;
                    best = Some(oe);
                }
            }
        }
    }
    best
}

/// JS nudgeUnit 全语义（KB 路径）：陆地行者受地形约束（山/岩浆/水/深水不可落 + 贴边收缩），
/// 飞行/水生（与 !def）直落 —— 与 JS `def && !def.flying && !def.aquatic` 门逐字对齐
/// （分离路径的 phys_nudge 无此门：separable 已排除飞行/水生，KB 路径水生可被击退故须显式判）
#[inline]
fn kb_nudge(s: usize, dx: f64, dy: f64, w: usize, h: usize, land: bool) {
    if dx == 0.0 && dy == 0.0 {
        return;
    }
    let ux = f64_at(OFF_UX, s);
    let uy = f64_at(OFF_UY, s);
    let nx = js_max(0.5, js_min(w as f64 - 0.5, ux + dx));
    let ny = js_max(0.5, js_min(h as f64 - 0.5, uy + dy));
    let ti = (ny.floor() as usize) * w + (nx.floor() as usize);
    let tt = u8_at(OFF_TERR, ti);
    if land && (tt == TT_MOUNTAIN || tt == TT_LAVA || tt == TT_WATER || tt == TT_DEEP) {
        let tix = (uy.floor() as usize) * w + (nx.floor() as usize);
        let ttx = u8_at(OFF_TERR, tix);
        if ttx != TT_MOUNTAIN && ttx != TT_LAVA && ttx != TT_WATER && ttx != TT_DEEP {
            set_f64_at(OFF_UX, s, nx);
            return;
        }
        let tiy = (ny.floor() as usize) * w + (ux.floor() as usize);
        let tty = u8_at(OFF_TERR, tiy);
        if tty != TT_MOUNTAIN && tty != TT_LAVA && tty != TT_WATER && tty != TT_DEEP {
            set_f64_at(OFF_UY, s, ny);
            return;
        }
        return; // 四面皆阻：不推（贴墙挤压感）
    }
    set_f64_at(OFF_UX, s, nx);
    set_f64_at(OFF_UY, s, ny);
}

/// 受击击退一步（收尸后调用）。n = 收尸后存活行数（JS 传入）。返回击退单位数。
#[no_mangle]
pub extern "C" fn wb_kb_tick(n: u32) -> u32 {
    let st = state();
    let bw = st.bw as usize;
    let bh = st.bh as usize;
    let w = bw * 4;
    let h = bh * 4;
    let n = (n as usize).min(MAX_UNITS);
    let mut knocked = 0u32;
    for s in 0..n {
        if u8_at(OFF_UDEAD, s) != 0 {
            continue;
        }
        // kbCd 冷却递减（活单位逐 tick 衰减 —— 与 JS 同序同值）
        let kb = i32_at(OFF_UKBCD, s);
        if kb > 0 {
            set_i32_at(OFF_UKBCD, s, kb - 1);
            continue;
        }
        // 新重击门（近战 20 / 犰砸 24；旧伤衰减到 18 以下不再击）
        if f64_at(OFF_UHURT, s) < 18.0 {
            continue;
        }
        let race = u32_at(OFF_URACE, s) as usize;
        // JS：!def || def.flying || u.boat || grab>0 || thrT>0（活单位种族恒已注册——!def 防御分支无对应态）
        if race_flying(race) || kb_boat_truth(s) {
            continue;
        }
        if f64_at(OFF_UGRABN, s) > 0.0 || f64_at(OFF_UTHRT, s) > 0.0 {
            continue; // NaN > 0 = false —— 与 (u.grab ?? 0) > 0 折叠语义一致
        }
        let Some(foe) = kb_nearest_foe(s, bw, bh) else {
            continue;
        };
        let mut dx = f64_at(OFF_UX, s) - f64_at(OFF_UX, foe);
        let mut dy = f64_at(OFF_UY, s) - f64_at(OFF_UY, foe);
        let d = fd_hypot(dx, dy);
        if d < 1e-4 {
            dx = 1.0;
            dy = 0.0;
        } else {
            dx /= d;
            dy /= d;
        }
        // 位移按体重：巨龙几乎不动、哥布林飞退（u.maxHp ?? 40 —— NaN 哨兵折叠）
        let mhp = {
            let v = f64_at(OFF_UMAXHP, s);
            if v.is_finite() {
                v
            } else {
                40.0
            }
        };
        let mass = js_max(0.25, js_min(1.0, 60.0 / js_max(20.0, mhp)));
        // 陆地行者受地形约束（JS nudgeUnit 的 def && !flying && !aquatic 门——飞行已在上文排除）
        kb_nudge(s, dx * 0.34 * mass, dy * 0.34 * mass, w, h, !race_aquatic(race));
        set_i32_at(OFF_UKBCD, s, 14); // 击退冷却（~0.35s）：连击不会连推
        knocked += 1;
    }
    knocked
}

// ============ v1.9.0 wb_beach_tick：水生搁浅通道内核化 ============
// engine.ts beachedAquaticTick()（引擎级通道——批内核路径下和平水生单位不经 updateUnit，
// 救援/猎游导向/游走采样必须在通道层）位精确移植。
// 位等铁律：rng 消费点与 JS 逐位一致（鲨群抽签 1 掷（cands>0 时）；游走 far 门 1 掷 +
// 候选 k 每轮 2 掷（break 止））；迭代序 = 槽位升序 = JS units 数组序；
// NaN 哨兵折叠（fleeT/beachT/beachTx/Ty）与 UnitShell 访问器同语义。
// 粘性目标经 OFF_UIDMAP（uid→slot 开放寻址，懒建）——与 JS unitById Map 同查找语义
//（含死行命中后 UDEAD 过滤 = JS `cd && !cd.dead` 折叠）。

/// ufl 生态位缓存位（engine.ts ufl()）——内核侧从种族表现算（表随种族集变化重灌，
/// JS 侧缓存按 u.race 变化失效——种化后裔生态位继承，两侧恒同值）
#[inline(always)]
fn beach_ufl(race: usize) -> u8 {
    let mut f = 0u8;
    let aq = race_aquatic(race);
    if aq && u8_at(OFF_TBF, race * 2 + 1) & 4 == 0 {
        f |= 1; // 水生非滩（bit0）
    }
    if aq {
        f |= 2; // 水生含滩（bit1）
    }
    if is_herbivore(race as u32) {
        f |= 4; // 猎物链底层（bit2）
    }
    let rf = u8_at(OFF_RACE_FLAGS, race);
    if rf & F_PREDATOR != 0 && rf & F_UNDEAD == 0 && rf & F_CIV == 0 {
        f |= 8; // 野生捕食者（bit3）
    }
    f
}

#[inline(always)]
fn beach_in_water(x: f64, y: f64) -> bool {
    let xi = x.floor() as i32;
    let yi = y.floor() as i32;
    if xi < 0 || yi < 0 || xi >= W || yi >= H {
        return false; // JS terrain[越界]=undefined → isWater false（防御同构）
    }
    let t = u8_at(OFF_TERR, (yi * W + xi) as usize);
    t == T_DEEP || t == T_WATER
}

/// uid→slot 开放寻址（容量 MAX_UNITS*2；key=uid+1，0=空；懒建——首个粘性查找时）
fn beach_uidmap_build(n: usize) {
    let st = state();
    let base = st.offs[OFF_UIDMAP as usize] as usize;
    let cap = MAX_UNITS * 2;
    unsafe {
        std::ptr::write_bytes(st.arena.as_mut_ptr().add(base), 0, cap * 2 * 4);
    }
    for s in 0..n {
        let uid = u32_at(OFF_UID, s);
        if uid == 0 {
            continue; // 未初始化行（uid 0 不存在——unitSeq 从 1 起）
        }
        let mut i = (uid as usize) % cap;
        loop {
            let k = u32_at(OFF_UIDMAP, i * 2);
            if k == 0 {
                set_u32_at(OFF_UIDMAP, i * 2, uid + 1);
                set_u32_at(OFF_UIDMAP, i * 2 + 1, s as u32);
                break;
            }
            if k == uid + 1 {
                set_u32_at(OFF_UIDMAP, i * 2 + 1, s as u32); // 重复 uid（不可能）：后者覆盖
                break;
            }
            i = (i + 1) % cap;
        }
    }
}

/// uid → slot（未找到/死行 → None；与 JS `unitById.get(tid)` + `!cd.dead` 折叠同构）
fn beach_uid_lookup(uid: u32, uidmap_built: &mut bool, n: usize) -> Option<usize> {
    if !*uidmap_built {
        beach_uidmap_build(n);
        *uidmap_built = true;
    }
    if uid == 0 {
        return None;
    }
    let st = state();
    let cap = MAX_UNITS * 2;
    let base = st.offs[OFF_UIDMAP as usize] as usize;
    let mut i = (uid as usize) % cap;
    loop {
        let k = unsafe {
            let p = st.arena.as_ptr().add(base + i * 8) as *const u32;
            p.read_unaligned()
        };
        if k == 0 {
            return None; // 空槽：链终止
        }
        if k == uid + 1 {
            let s = unsafe {
                let p = st.arena.as_ptr().add(base + i * 8 + 4) as *const u32;
                p.read_unaligned()
            } as usize;
            if s < MAX_UNITS && u32_at(OFF_UID, s) == uid && u8_at(OFF_UDEAD, s) == 0 {
                return Some(s);
            }
            return None; // 命中但死行/校验失败 = JS dead 折叠
        }
        i = (i + 1) % cap;
    }
}

/// JS findWaterNear(x, y, 16)（ring 螺旋；邻水计数不含中心——nx==0&&ny==0 continue）
fn beach_find_water_near(x: f64, y: f64, r: i32) -> Option<(f64, f64)> {
    let cx = x.floor() as i32;
    let cy = y.floor() as i32;
    for ring in 1..=r {
        let dy0 = -ring;
        let dy1 = ring;
        for dy in dy0..=dy1 {
            for dx in dy0..=dy1 {
                if dx.abs().max(dy.abs()) != ring {
                    continue; // 只看当前环
                }
                let xx = cx + dx;
                let yy = cy + dy;
                if xx < 1 || yy < 1 || xx >= W - 1 || yy >= H - 1 {
                    continue;
                }
                let i = (yy * W + xx) as usize;
                let t = u8_at(OFF_TERR, i);
                if !(t == T_DEEP || t == T_WATER) {
                    continue;
                }
                let mut water_n = 0i32;
                for ny in -1..=1i32 {
                    for nx in -1..=1i32 {
                        if nx == 0 && ny == 0 {
                            continue;
                        }
                        // 有符号邻域索引（xx∈[1,W-2]、yy∈[1,H-2] → 邻格恒在图内；
                        // 直译「i + (ny*W+nx) as usize」会负数回绕——溢出 panic/错格）
                        let t2 = u8_at(OFF_TERR, ((yy + ny) * W + (xx + nx)) as usize);
                        if t2 == T_DEEP || t2 == T_WATER {
                            water_n += 1;
                        }
                    }
                }
                if water_n >= 5 {
                    return Some((xx as f64 + 0.5, yy as f64 + 0.5));
                }
            }
        }
    }
    None
}

/// 水生搁浅通道一步（每 tick；n = 当前 units.length）。返回处理单位数（含跳过者——诊断口径）。
#[no_mangle]
pub extern "C" fn wb_beach_tick(n: u32) -> u32 {
    let st = state();
    let _ = st;
    let n = (n as usize).min(MAX_UNITS);
    let retarget = i32_at(OFF_TICK, 0) % 20 == 0; // 目标采样每 20 tick 一次
    // 猎物清单（懒建：本 tick 首次需要时——与 JS buildPreyList 同集合同序）。
    // v1.9.0 定长段内缓冲（BPREY/BCAND）——wasm 内核零动态分配铁律：Vec 增长触发
    // memory.grow → JS 侧 TypedArray 视图整体 detach（packTables 实测崩溃）。
    let mut prey_built = false;
    let mut uidmap_built = false;
    let mut processed = 0u32;
    for s in 0..n {
        processed += 1;
        if u8_at(OFF_UDEAD, s) != 0 {
            continue;
        }
        let race = u32_at(OFF_URACE, s) as usize;
        let fl = beach_ufl(race);
        if fl & 1 == 0 {
            continue; // 非水生（非滩）
        }
        let ux = f64_at(OFF_UX, s);
        let uy = f64_at(OFF_UY, s);
        if beach_in_water(ux, uy) {
            set_f64_at(OFF_UBEACHT, s, 0.0);
            if f64_at(OFF_UFLEET, s) > 0.0 {
                // 逃亡交给内核 AI（NaN > 0 = false —— 与 (u.fleeT ?? 0) > 0 折叠一致）
                set_f64_at(OFF_BEACHTX, s, f64::NAN);
                set_f64_at(OFF_BEACHTY, s, f64::NAN);
                continue;
            }
            let btx = f64_at(OFF_BEACHTX, s);
            let bty = f64_at(OFF_BEACHTY, s);
            if fl & 8 != 0 {
                // —— 饥饿猎游导向（Task 98 终版：任何食物水平都导向最近猎物——鲨群定居猎场）——
                if retarget || btx.is_nan() || bty.is_nan() {
                    let mut tgt: Option<usize> = None;
                    let tid = i32_at(OFF_BEACHTGT, s);
                    if tid >= 0 {
                        // 粘性目标（≤40 格 + 水中 + 非文明种族）
                        if let Some(c) = beach_uid_lookup(tid as u32, &mut uidmap_built, n) {
                            let crace = u32_at(OFF_URACE, c) as usize;
                            if u8_at(OFF_RACE_FLAGS, crace) & F_CIV == 0 {
                                // JS：!RACES[cand.race].isCiv（非文明种族才可作粘性猎物）
                                let cx = f64_at(OFF_UX, c);
                                let cy = f64_at(OFF_UY, c);
                                let dx = cx - ux;
                                let dy = cy - uy;
                                if beach_in_water(cx, cy) && dx * dx + dy * dy <= 1600.0 {
                                    tgt = Some(c);
                                }
                            }
                        }
                    }
                    if tgt.is_none() {
                        if !prey_built {
                            // 共享候选清单（同集合同序——位等）：ufl&4 + 活 + 水中 + ≥5 邻水的实心水体
                            let mut pn = 0u32;
                            for q in 0..n {
                                if u8_at(OFF_UDEAD, q) != 0 {
                                    continue;
                                }
                                let qrace = u32_at(OFF_URACE, q) as usize;
                                if beach_ufl(qrace) & 4 == 0 {
                                    continue;
                                }
                                if !beach_in_water(f64_at(OFF_UX, q), f64_at(OFF_UY, q)) {
                                    continue;
                                }
                                let qx = (f64_at(OFF_UX, q).floor()) as i32;
                                let qy = (f64_at(OFF_UY, q).floor()) as i32;
                                let mut wn = 0i32;
                                for ny in -1..=1 {
                                    for nx in -1..=1 {
                                        let xx = qx + nx;
                                        let yy = qy + ny;
                                        if xx < 0 || yy < 0 || xx >= W || yy >= H {
                                            continue;
                                        }
                                        let t = u8_at(OFF_TERR, (yy * W + xx) as usize);
                                        if t == T_DEEP || t == T_WATER {
                                            wn += 1;
                                        }
                                    }
                                }
                                if wn >= 6 && pn < MAX_UNITS as u32 {
                                    set_u32_at(OFF_BPREY, 1 + pn as usize, q as u32);
                                    pn += 1;
                                }
                            }
                            set_u32_at(OFF_BPREY, 0, pn);
                            prey_built = true;
                        }
                        // 候选对（d2, slot）入段内定长缓冲：[count][d2 ×NU][slot ×NU]
                        let prey_n = u32_at(OFF_BPREY, 0).min(MAX_UNITS as u32) as usize;
                        let mut cn = 0usize;
                        for pi in 0..prey_n {
                            let q = u32_at(OFF_BPREY, 1 + pi) as usize;
                            if u32_at(OFF_URACE, q) == race as u32 {
                                continue;
                            }
                            let dx = f64_at(OFF_UX, q) - ux;
                            let dy = f64_at(OFF_UY, q) - uy;
                            if cn < MAX_UNITS {
                                set_f64_at(OFF_BCAND, 1 + cn, dx * dx + dy * dy); // 字节偏移 8+cn*8
                                set_u32_at(OFF_BCAND, 2 + MAX_UNITS + cn, q as u32); // 字节偏移 8+NU*8+cn*4
                                cn += 1;
                            }
                        }
                        if cn > 0 {
                            // 稳定插入排序（JS Array.sort 稳定语义：d2 严格大于才后移——平局保持 prey 序）
                            for i in 1..cn {
                                let kd = f64_at(OFF_BCAND, 1 + i);
                                let ks = u32_at(OFF_BCAND, 2 + MAX_UNITS + i);
                                let mut j = i;
                                while j > 0 && f64_at(OFF_BCAND, 1 + j - 1) > kd {
                                    set_f64_at(OFF_BCAND, 1 + j, f64_at(OFF_BCAND, 1 + j - 1));
                                    set_u32_at(OFF_BCAND, 2 + MAX_UNITS + j, u32_at(OFF_BCAND, 2 + MAX_UNITS + j - 1));
                                    j -= 1;
                                }
                                set_f64_at(OFF_BCAND, 1 + j, kd);
                                set_u32_at(OFF_BCAND, 2 + MAX_UNITS + j, ks);
                            }
                            let top_n = if cn < 6 { cn } else { 6 };
                            let pick = (rng_next() * top_n as f64).floor() as usize;
                            let idx2 = if pick < top_n { pick } else { top_n - 1 };
                            tgt = Some(u32_at(OFF_BCAND, 2 + MAX_UNITS + idx2) as usize);
                        }
                    }
                    match tgt {
                        Some(t) => {
                            set_i32_at(OFF_BEACHTGT, s, u32_at(OFF_UID, t) as i32);
                            set_f64_at(OFF_BEACHTX, s, f64_at(OFF_UX, t));
                            set_f64_at(OFF_BEACHTY, s, f64_at(OFF_UY, t));
                        }
                        None => {
                            set_i32_at(OFF_BEACHTGT, s, -1);
                            set_f64_at(OFF_BEACHTX, s, f64::NAN);
                            set_f64_at(OFF_BEACHTY, s, f64::NAN);
                        }
                    }
                } else if i32_at(OFF_BEACHTGT, s) >= 0 {
                    // 粘性目标逐 tick 坐标刷新（目标在游——断言坐标必须跟随）
                    if let Some(t) = beach_uid_lookup(i32_at(OFF_BEACHTGT, s) as u32, &mut uidmap_built, n) {
                        set_f64_at(OFF_BEACHTX, s, f64_at(OFF_UX, t));
                        set_f64_at(OFF_BEACHTY, s, f64_at(OFF_UY, t));
                    }
                }
                let btx2 = f64_at(OFF_BEACHTX, s);
                let bty2 = f64_at(OFF_BEACHTY, s);
                if !btx2.is_nan() && !bty2.is_nan() {
                    set_f64_at(OFF_UTX, s, btx2);
                    set_f64_at(OFF_UTY, s, bty2);
                }
                continue;
            }
            // —— 水域内随机游走（非捕食者水生；采样 8 候选取首个实体水）——
            if retarget || btx.is_nan() || bty.is_nan() {
                let far = rng_next() < 0.25;
                let spread = if far { 14.0 } else { 6.0 };
                for _k in 0..8 {
                    let wx = js_max(1.0, js_min((W - 2) as f64, (ux + (rng_next() * 2.0 - 1.0) * spread).floor())) as i32;
                    let wy = js_max(1.0, js_min((H - 2) as f64, (uy + (rng_next() * 2.0 - 1.0) * spread).floor())) as i32;
                    let j = (wy * W + wx) as usize;
                    let t = u8_at(OFF_TERR, j);
                    if !(t == T_DEEP || t == T_WATER) {
                        continue;
                    }
                    let mut wn = 0i32;
                    for ny in -1..=1i32 {
                        for nx in -1..=1i32 {
                            // 有符号邻域索引（wx/wy∈[1,W-2]/[1,H-2] → 邻格恒在图内；负数回绕防）
                            let t2 = u8_at(OFF_TERR, ((wy + ny) * W + (wx + nx)) as usize);
                            if t2 == T_DEEP || t2 == T_WATER {
                                wn += 1;
                            }
                        }
                    }
                    if wn >= 6 {
                        set_f64_at(OFF_BEACHTX, s, wx as f64 + 0.5);
                        set_f64_at(OFF_BEACHTY, s, wy as f64 + 0.5);
                        break;
                    }
                }
            }
            let btx2 = f64_at(OFF_BEACHTX, s);
            let bty2 = f64_at(OFF_BEACHTY, s);
            if !btx2.is_nan() && !bty2.is_nan() {
                set_f64_at(OFF_UTX, s, btx2);
                set_f64_at(OFF_UTY, s, bty2);
            }
            continue;
        }
        // —— 搁浅：窒息 + 归海导向 ——
        let bt = {
            let v = f64_at(OFF_UBEACHT, s);
            if v.is_finite() {
                v
            } else {
                0.0
            } // (u.beachT ?? 0) NaN 折叠
        };
        let bt_next = bt + 1.0;
        set_f64_at(OFF_UBEACHT, s, bt_next);
        let hurt = f64_at(OFF_UHURT, s);
        set_f64_at(OFF_UHURT, s, if hurt > 2.0 { hurt } else { 2.0 });
        let btx = f64_at(OFF_BEACHTX, s);
        if retarget || btx.is_nan() {
            // JS 非对称判据（只查 Tx——原文 16956）
            if let Some((wx, wy)) = beach_find_water_near(ux, uy, 16) {
                set_f64_at(OFF_BEACHTX, s, wx);
                set_f64_at(OFF_BEACHTY, s, wy);
            }
        }
        let btx2 = f64_at(OFF_BEACHTX, s);
        let bty2 = f64_at(OFF_BEACHTY, s);
        if !btx2.is_nan() && !bty2.is_nan() {
            set_f64_at(OFF_UTX, s, btx2);
            set_f64_at(OFF_UTY, s, bty2);
        }
        if bt_next >= 15.0 {
            mark_dead(s); // 窒息终局：交还常规收尸（死亡门计数）
        }
    }
    processed
}
