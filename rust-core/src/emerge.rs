// ============ v1.13.0 emerge.rs —— #111/#112 机制内核化 + 战术演化核 ============
// 「前面刚加的机制用 Rust 重构」三通道（位精确移植 engine.ts 引擎级通道——
//  批内核路径下这些通道的 O(N) 主循环下沉内核；JS 回退路径同列真相位等）：
//   · wb_senescence_tick ：个体盛衰曲线（#112；纯列算术零 rng——含战创地板）
//   · wb_range_tick      ：聚落引力圈牵引（#111；rng 双向同步——2 掷/越界者）
//   · wb_band_scan       ：游群扫描（#111；开地址桶 + 并查集 O(N) 零 rng——多种族混居）
//   · TACW 战术演化核    ：种族级在线战术权重（涌现式自主强化学习 L1）
//     —— flight/stance 神经头输入调制（units.rs 调用点；两侧同式位等）
//
// 位等铁律（与前代内核化同款）：
//   · 迭代序 = 槽位升序 = JS units 数组序；NaN 哨兵折叠与 UnitShell 访问器同语义；
//   · rng 消费点与 JS 逐位一致（range_tick：每越界者恰 2 掷，序 = 单位序）；
//   · 超越函数走 jsmath（fd_atan2/fd_cos/fd_sin —— 与浏览器 Math 位级一致）；
//   · wasm 内核零动态分配（BANDSCR 段内定长表族——见下）。
//
// BANDSCR 段布局（i32 单元；游群扫描专用草稿区，每次调用全量重建）：
//   hashKeys[16384]   桶键+1（0 = 空 —— 开放寻址）
//   hashHeads[16384]  桶首 wanderer 下标（-1 = 空）
//   next[4096]        桶链 next（-1 = 链尾）
//   parent[4096]      并查集 parent
//   wslot[4096]       wanderer 下标 → 槽位
//   groupOfRoot[4096] 根 wi → 组号（-1 = 未见；首见序）
//   gCount[4096]      组 → 成员数
//   gStart[4097]      组 → order 段起点前缀
//   gCursor[4096]     组 → order 写游标
//   order[4096]       成员按组归位（组内 wi 升序 —— 稳定）
//   gRace[4096]       组 → 多数种族（-1 = 无效组 <3 人）
//   gMinor[4096]      组 → 少数族裔数
//   gRank[4096]       组 → 最终群号（-1 = 未入前 12）
//   bandGroup[12]     群号 → 组号
//   raceCnt[512]      种族直方图（touched 清零法）
//   raceFirst[512]    种族首见成员序
//   touched[512]      本组触及种族清单
//   cntBucket[4097]   按规模计数桶（稳定降序排序）

#![allow(clippy::missing_safety_doc)]
#![allow(non_snake_case)]

use crate::jsmath::{fd_atan2, fd_cos, fd_sin, js_max, js_min};
use crate::units::{rng_next, RB_DMG, RB_HP, RB_SPEED};
use crate::*;

pub const WF: f64 = W as f64; // v1.17.0：随世界尺寸（旧 256/160 字面量——扩容后右/下半图的越界回拉被错误钳制，JS 孪生用 W/H → 跨路径分歧）
pub const HF: f64 = H as f64;

const SCR_HASH: usize = 16384;
const SCR_CAP: usize = 4096; // = MAX_UNITS
const OFF_KEYS: usize = 0;
const OFF_HEADS: usize = OFF_KEYS + SCR_HASH;
const OFF_NEXT: usize = OFF_HEADS + SCR_HASH;
const OFF_PAR: usize = OFF_NEXT + SCR_CAP;
const OFF_WSLOT: usize = OFF_PAR + SCR_CAP;
const OFF_GOR: usize = OFF_WSLOT + SCR_CAP;
const OFF_GCNT: usize = OFF_GOR + SCR_CAP;
const OFF_GSTART: usize = OFF_GCNT + SCR_CAP;
const OFF_GCUR: usize = OFF_GSTART + SCR_CAP + 1;
const OFF_ORDER: usize = OFF_GCUR + SCR_CAP;
const OFF_GRACE: usize = OFF_ORDER + SCR_CAP;
const OFF_GMINOR: usize = OFF_GRACE + SCR_CAP;
const OFF_GRANK: usize = OFF_GMINOR + SCR_CAP;
const OFF_BANDGRP: usize = OFF_GRANK + SCR_CAP;
const OFF_RC: usize = OFF_BANDGRP + 12;
const OFF_RFIRST: usize = OFF_RC + 512;
const OFF_TOUCH: usize = OFF_RFIRST + 512;
const OFF_CBUCKET: usize = OFF_TOUCH + 512;
pub const SCR_I32_TOTAL: usize = OFF_CBUCKET + SCR_CAP + 1;

#[inline(always)]
fn race_def_ok(race: usize) -> bool {
    // JS `RACES[u.race]` 存在性：TBR 由 packTables 从 RACES 全量灌装（hp 恒 > 0）；
    // 未知种族行残留 0 —— 与 JS `if (!def) continue` 折叠同构。
    f64_at(OFF_TBR, race * 12 + RB_HP) != 0.0
}

#[inline(always)]
fn u_boat_truth(s: usize) -> bool {
    // JS u.boat getter：UBOATR==1 || (UBOAT==1 && !virt && !(UCVN2>0))
    if u8_at(OFF_UBOATR, s) == 1 {
        return true;
    }
    if u8_at(OFF_UBOAT, s) != 1 {
        return false;
    }
    if race_virt(u32_at(OFF_URACE, s) as usize) {
        return false;
    }
    let cv = f64_at(OFF_UCVN2, s);
    !(cv == cv && cv > 0.0)
}

#[inline(always)]
fn u_caravan_truth(s: usize) -> bool {
    // JS u.caravan：NaN→undefined 折叠；任意非零数真值
    let v = f64_at(OFF_UCVN2, s);
    v == v && v != 0.0
}

#[inline(always)]
fn scr_i32(off_id: u32, idx: usize) -> i32 {
    let st = state();
    let base = st.offs[off_id as usize] as usize + idx * 4;
    unsafe { (st.arena.as_ptr().add(base) as *const i32).read_unaligned() }
}

#[inline(always)]
fn set_scr_i32(off_id: u32, idx: usize, v: i32) {
    let st = state();
    let base = st.offs[off_id as usize] as usize + idx * 4;
    unsafe { (st.arena.as_mut_ptr().add(base) as *mut i32).write_unaligned(v) }
}

/// 并查集 find（路径减半 —— JS scanBands 逐字同构）
#[inline(always)]
fn uf_find(wi: usize) -> usize {
    let st = state();
    let par = st.offs[OFF_BANDSCR as usize] as usize + OFF_PAR * 4;
    let mut i = wi;
    loop {
        let pi = unsafe { (st.arena.as_ptr().add(par + i * 4) as *const i32).read_unaligned() } as usize;
        if pi == i {
            return i;
        }
        let gp = unsafe { (st.arena.as_ptr().add(par + pi * 4) as *const i32).read_unaligned() } as usize;
        unsafe { (st.arena.as_mut_ptr().add(par + i * 4) as *mut i32).write_unaligned(gp as i32) };
        i = gp;
    }
}

// ---------------- ① 个体盛衰曲线（#112 内核化 + 战创地板） ----------------
// engine.ts senescenceTick() 位精确移植（每 40 tick = 1 年，无 rng 纯确定性）：
//   幼年（age/maxAge < 0.15）柔弱 ×0.95/年 · 壮年（0.15-0.65）低于基线者复原 ×1.05/年
//   · 老年（> 0.65）衰退 ×0.93/年（不可逆）
// v1.13.0 新增：战创（USCAR 列 0..1）折减三阶段地板 + 壮年缓慢复健（×0.985/年）。
// USCAR 为 JS 真相列（scarTick 引擎级写入；本内核读写同列——两侧唯一写面互斥）。
#[no_mangle]
pub extern "C" fn wb_senescence_tick(n: u32) -> u32 {
    let n = (n as usize).min(MAX_UNITS);
    let mut touched = 0u32;
    for s in 0..n {
        if u8_at(OFF_UDEAD, s) != 0 {
            continue;
        }
        if u_boat_truth(s) {
            continue;
        }
        let stasis = f64_at(OFF_USTASIS, s);
        if stasis > 0.0 {
            continue; // NaN > 0 = false —— 与 (u.stasis ?? 0) > 0 折叠
        }
        let max_age = f64_at(OFF_UMAXAGE, s);
        if max_age > 500.0 {
            continue; // 不朽造物/亡灵不老
        }
        let race = u32_at(OFF_URACE, s) as usize;
        if !race_def_ok(race) {
            continue;
        }
        let r = f64_at(OFF_UAGE, s) / max_age;
        let td = f64_at(OFF_TDMG, s); // JS 打包（u.tDmg ?? 1）
        let base_dmg = f64_at(OFF_TBR, race * 12 + RB_DMG);
        let base_spd = f64_at(OFF_TBR, race * 12 + RB_SPEED);
        let scar = f64_at(OFF_USCAR, s); // 0 = 无战创
        let mut dmg = f64_at(OFF_UDMG, s);
        let mut spd = f64_at(OFF_USPEED, s);
        if r > 0.65 {
            // 老年衰退：向物种半力地板滑落（战创进一步折减地板——旧伤在暮年加倍作痛）
            let fd = base_dmg * td * 0.5 * (1.0 - 0.35 * scar);
            let fs = base_spd * 0.55 * (1.0 - 0.30 * scar);
            if dmg > fd {
                dmg = js_max(fd, dmg * 0.93);
            }
            if spd > fs {
                spd = js_max(fs, spd * 0.95);
            }
        } else if r < 0.15 {
            // 幼年柔弱
            let fd = base_dmg * td * 0.6 * (1.0 - 0.20 * scar);
            let fs = base_spd * 0.75 * (1.0 - 0.15 * scar);
            if dmg > fd {
                dmg = js_max(fd, dmg * 0.95);
            }
            if spd > fs {
                spd = js_max(fs, spd * 0.96);
            }
        } else {
            // 壮年恢复：只托举低于种族基线者；战创折减基线（伤愈不复全勇）+ 缓慢复健
            let fd = base_dmg * td * (1.0 - 0.25 * scar);
            if dmg < fd {
                dmg = js_min(fd, dmg * 1.05);
            }
            if spd < base_spd {
                spd = js_min(base_spd, spd * 1.04);
            }
            if scar > 0.0 {
                set_f64_at(OFF_USCAR, s, scar * 0.985);
            }
        }
        set_f64_at(OFF_UDMG, s, dmg);
        set_f64_at(OFF_USPEED, s, spd);
        touched += 1;
    }
    touched
}

// ---------------- ② 聚落引力圈（#111 内核化） ----------------
// engine.ts rangeTick() 位精确移植（每 30 tick；JS 预打包 EMIN 文明表 + GOH 旗标）：
//   超出活动半径的国民被软牵引拉回（战时战士/商队/船员/军团/归途就寝者免检）。
// EMIN 布局（f64 × 5/civ）：[cx, cy, actR, warFlag, alive]（alive=0 或 cx=NaN → 跳过）。
#[no_mangle]
pub extern "C" fn wb_range_tick(n: u32) -> u32 {
    let n = (n as usize).min(MAX_UNITS);
    let mut pulled = 0u32;
    for s in 0..n {
        if u8_at(OFF_UDEAD, s) != 0 {
            continue;
        }
        let civ = i32_at(OFF_UCIV, s);
        if civ < 0 || civ as usize >= MAX_CIVS {
            continue;
        }
        if u_boat_truth(s) || u_caravan_truth(s) {
            continue;
        }
        if i32_at(OFF_UARMY, s) >= 0 {
            continue; // 军团在编
        }
        if u8_at(OFF_USLEEP, s) == 1 {
            continue;
        }
        if u8_at(OFF_GOH, s) != 0 {
            continue; // 归途就寝者
        }
        let e = civ as usize * 5;
        if f64_at(OFF_EMIN, e + 4) == 0.0 {
            continue;
        }
        let cx = f64_at(OFF_EMIN, e);
        let cy = f64_at(OFF_EMIN, e + 1);
        if !(cx == cx) || !(cy == cy) {
            continue; // 无中心（JS null）
        }
        let job = {
            let j = i32_at(OFF_UJOB, s);
            if j < 0 { 0 } else { j }
        };
        if f64_at(OFF_EMIN, e + 3) != 0.0 && (job == 2 || job == 3) {
            continue; // 战时战士免检
        }
        let dx = f64_at(OFF_UX, s) - cx;
        let dy = f64_at(OFF_UY, s) - cy;
        let rr = f64_at(OFF_EMIN, e + 2);
        if dx * dx + dy * dy <= rr * rr {
            continue;
        }
        // rng 消费与 JS 逐位一致（每越界者恰 2 掷，序 = 单位序）
        let ang = fd_atan2(-dy, -dx) + (rng_next() - 0.5) * 0.8;
        let rd = rr * (0.35 + rng_next() * 0.3);
        set_f64_at(OFF_UTX, s, js_max(0.5, js_min(WF - 0.5, cx + fd_cos(ang) * rd)));
        set_f64_at(OFF_UTY, s, js_max(0.5, js_min(HF - 0.5, cy + fd_sin(ang) * rd)));
        pulled += 1;
    }
    pulled
}

// ---------------- ③ 游群扫描（#111 内核化 · 多种族混居） ----------------
// engine.ts scanBands() 位精确移植（每 120 tick；零 rng 纯计算）：
//   无主文明生物按邻近度（d²≤85 传递闭包）聚簇 —— 开地址桶 + 并查集。
// v1.13.0 多种族混居：不再按种族分裂 —— 任何文明种族可同群漂泊；
//   band.race = 多数种族（平局取成员序先见者）；少数族裔随群扎营成为国民。
// 输出（TS 重建成员清单）：BANDID 列（槽位 → 群号 0..11，-1 = 无）+ BANDT 表
//   （[count u32][pad u32] + 每群 48B：[race u32][n u32][minorityN u32][pad u32][cx f64][cy f64]）。
// 群序 = JS 版语义：首见槽位插入序 → 按规模降序稳定排序 → 截前 12（<3 人群不入表）。
const BAND_CELL: f64 = 9.0;
const BAND_MAX: usize = 12;

#[no_mangle]
pub extern "C" fn wb_band_scan(n: u32) -> u32 {
    let n = (n as usize).min(MAX_UNITS);
    // —— BANDID/BANDT 先全清（空世界短路语义一致）——
    let bandid = off_of(OFF_BANDID);
    let bandt = off_of(OFF_BANDT);
    {
        let st = state();
        for s in 0..n {
            unsafe {
                (st.arena.as_mut_ptr().add(bandid + s * 4) as *mut i32).write_unaligned(-1);
            }
        }
        unsafe {
            (st.arena.as_mut_ptr().add(bandt) as *mut u32).write_unaligned(0);
        }
    }
    // —— 收集游群者（槽位升序）+ 桶建 ——
    {
        let st = state();
        let scr = st.offs[OFF_BANDSCR as usize] as usize;
        unsafe {
            // 【v1.13.2 修复】arena 是 Vec<u8>——write_bytes 计数按字节：旧代码只清 SCR_HASH 字节
            // （= 4096 个 i32 槽），hashKeys 后 12288 槽残留上轮垃圾键 → 开放寻址插入/探测错位 →
            // 并查集联结失败 → 游群全成单身组（<3 剔除）→ BANDT 恒 0——线上「文明自然涌现完全损坏」根因。
            std::ptr::write_bytes(st.arena.as_mut_ptr().add(scr + OFF_KEYS * 4), 0, SCR_HASH * 4);
            let hh = st.arena.as_mut_ptr().add(scr + OFF_HEADS * 4) as *mut i32;
            for i in 0..SCR_HASH {
                hh.add(i).write_unaligned(-1);
            }
            // 【v1.13.2 修复·主根因】GOR（groupOfRoot：根 wi → 组号，-1 = 未见）此前从未清 -1：
            //   新 arena 全零 → 分组循环的 `g < 0`（首见建组）分支永不可达 → ng 恒 0 →
            //   BANDT 恒空——wb_band_scan 对任何游群都返回 0 群（kernel 路径下文明涌现全灭）。
            //   跨调用 GCNT 累计 10→20 的实测证明分组段亦无重置；GOR 清 -1 后分组段全部由
            //   ng 界定重写（GCNT 首见赋值 / GSTART·GCUR 前缀 / ORDER 全量 / GRACE·GMINOR·GRANK 双分支）。
            let gor = st.arena.as_mut_ptr().add(scr + OFF_GOR * 4) as *mut i32;
            for i in 0..SCR_CAP {
                gor.add(i).write_unaligned(-1);
            }
        }
    }
    let mut m = 0usize;
    for s in 0..n {
        if u8_at(OFF_UDEAD, s) != 0 || i32_at(OFF_UCIV, s) >= 0 || u_boat_truth(s) {
            continue;
        }
        if u8_at(OFF_RACE_FLAGS, u32_at(OFF_URACE, s) as usize) & F_CIV == 0 {
            continue; // 非文明生物
        }
        let wi = m;
        m += 1;
        set_scr_i32(OFF_BANDSCR, OFF_PAR + wi, wi as i32);
        set_scr_i32(OFF_BANDSCR, OFF_WSLOT + wi, s as i32);
        let k = ((f64_at(OFF_UY, s) / BAND_CELL) as i32) * 4096 + ((f64_at(OFF_UX, s) / BAND_CELL) as i32);
        // 开放寻址插桶（头插链）
        let st = state();
        let scr = st.offs[OFF_BANDSCR as usize] as usize;
        let mut i = (k as usize) % SCR_HASH;
        loop {
            let cur = unsafe { (st.arena.as_ptr().add(scr + (OFF_KEYS + i) * 4) as *const i32).read_unaligned() };
            if cur == 0 {
                unsafe {
                    (st.arena.as_mut_ptr().add(scr + (OFF_KEYS + i) * 4) as *mut i32).write_unaligned(k.wrapping_add(1));
                }
            } else if cur != k.wrapping_add(1) {
                i = (i + 1) % SCR_HASH;
                continue;
            }
            unsafe {
                let q = st.arena.as_mut_ptr().add(scr + (OFF_HEADS + i) * 4) as *mut i32;
                let head = q.read_unaligned();
                (st.arena.as_mut_ptr().add(scr + (OFF_NEXT + wi) * 4) as *mut i32).write_unaligned(head);
                q.write_unaligned(wi as i32);
            }
            break;
        }
    }
    if m == 0 {
        return 0;
    }
    // —— 联合（wi 升序 × 9 邻桶 × 桶链；d²≤85 联结 —— 多种族同群。
    //    桶链序与 JS 数组序不同 —— 并查集分划与遍历序无关，产出恒同）——
    {
        let st = state();
        let scr = st.offs[OFF_BANDSCR as usize] as usize;
        for wi in 0..m {
            let si = unsafe { (st.arena.as_ptr().add(scr + (OFF_WSLOT + wi) * 4) as *const i32).read_unaligned() } as usize;
            let ux = f64_at(OFF_UX, si);
            let uy = f64_at(OFF_UY, si);
            let bky = (uy / BAND_CELL) as i32;
            let bkx = (ux / BAND_CELL) as i32;
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let kk = (bky + dy) * 4096 + (bkx + dx);
                    let mut i = (kk as usize) % SCR_HASH;
                    let head = loop {
                        let cur = unsafe { (st.arena.as_ptr().add(scr + (OFF_KEYS + i) * 4) as *const i32).read_unaligned() };
                        if cur == 0 {
                            break -1i32;
                        }
                        if cur == kk.wrapping_add(1) {
                            break unsafe { (st.arena.as_ptr().add(scr + (OFF_HEADS + i) * 4) as *const i32).read_unaligned() };
                        }
                        i = (i + 1) % SCR_HASH;
                    };
                    if head < 0 {
                        continue;
                    }
                    let mut j = head as usize;
                    loop {
                        let sj = unsafe { (st.arena.as_ptr().add(scr + (OFF_WSLOT + j) * 4) as *const i32).read_unaligned() } as usize;
                        let ddx = f64_at(OFF_UX, sj) - ux;
                        let ddy = f64_at(OFF_UY, sj) - uy;
                        // v1.13 多种族混居：同种族凝聚力半径 9.2 格（d²≤85），异族同伴半径收紧 4 格（d²≤16——同途而不同心）
                        let lim = if u32_at(OFF_URACE, sj) == u32_at(OFF_URACE, si) { 85.0 } else { 16.0 };
                        if ddx * ddx + ddy * ddy <= lim {
                            let ri = uf_find(wi);
                            let rj = uf_find(j);
                            if ri != rj {
                                let st2 = state();
                                let p2 = st2.offs[OFF_BANDSCR as usize] as usize + (OFF_PAR + rj) * 4;
                                unsafe {
                                    (st2.arena.as_mut_ptr().add(p2) as *mut i32).write_unaligned(ri as i32);
                                }
                            }
                        }
                        let nx = unsafe { (st.arena.as_ptr().add(scr + (OFF_NEXT + j) * 4) as *const i32).read_unaligned() };
                        if nx < 0 {
                            break;
                        }
                        j = nx as usize;
                    }
                }
            }
        }
    }
    // —— 分组（首见序 = JS comps Map 插入序同构）+ 计数 ——
    let mut ng = 0usize;
    for wi in 0..m {
        let root = uf_find(wi);
        let g = scr_i32(OFF_BANDSCR, OFF_GOR + root);
        if g < 0 {
            set_scr_i32(OFF_BANDSCR, OFF_GOR + root, ng as i32);
            set_scr_i32(OFF_BANDSCR, OFF_GCNT + ng, 1);
            ng += 1;
        } else {
            let c = scr_i32(OFF_BANDSCR, OFF_GCNT + g as usize);
            set_scr_i32(OFF_BANDSCR, OFF_GCNT + g as usize, c + 1);
        }
    }
    // 前缀 + 游标
    {
        let mut acc = 0i32;
        for g in 0..ng {
            set_scr_i32(OFF_BANDSCR, OFF_GSTART + g, acc);
            set_scr_i32(OFF_BANDSCR, OFF_GCUR + g, acc);
            acc += scr_i32(OFF_BANDSCR, OFF_GCNT + g);
        }
        set_scr_i32(OFF_BANDSCR, OFF_GSTART + ng, acc);
    }
    // 成员归位（稳定：组内 wi 升序）
    for wi in 0..m {
        let root = uf_find(wi);
        let g = scr_i32(OFF_BANDSCR, OFF_GOR + root) as usize;
        let c = scr_i32(OFF_BANDSCR, OFF_GCUR + g);
        set_scr_i32(OFF_BANDSCR, OFF_ORDER + c as usize, wi as i32);
        set_scr_i32(OFF_BANDSCR, OFF_GCUR + g, c + 1);
    }
    // —— 每组：多种族多数（平局首见）+ 质心 + <3 剔除 ——
    for g in 0..ng {
        let cnt = scr_i32(OFF_BANDSCR, OFF_GCNT + g) as usize;
        let st0 = scr_i32(OFF_BANDSCR, OFF_GSTART + g) as usize;
        if cnt < 3 {
            set_scr_i32(OFF_BANDSCR, OFF_GRACE + g, -1);
            continue;
        }
        let mut tn = 0usize;
        let mut sx = 0f64;
        let mut sy = 0f64;
        for k in 0..cnt {
            let wi = scr_i32(OFF_BANDSCR, OFF_ORDER + st0 + k) as usize;
            let sj = scr_i32(OFF_BANDSCR, OFF_WSLOT + wi) as usize;
            sx += f64_at(OFF_UX, sj);
            sy += f64_at(OFF_UY, sj);
            let r = u32_at(OFF_URACE, sj) as usize;
            let c = scr_i32(OFF_BANDSCR, OFF_RC + r);
            if c == 0 {
                set_scr_i32(OFF_BANDSCR, OFF_RC + r, 1);
                set_scr_i32(OFF_BANDSCR, OFF_RFIRST + r, k as i32);
                set_scr_i32(OFF_BANDSCR, OFF_TOUCH + tn, r as i32);
                tn += 1;
            } else {
                set_scr_i32(OFF_BANDSCR, OFF_RC + r, c + 1);
            }
        }
        // 多数：计数最大；平局 → 首见成员序最小
        let mut best = 0usize;
        let mut bestN = -1i32;
        let mut bestFirst = i32::MAX;
        for t in 0..tn {
            let r = scr_i32(OFF_BANDSCR, OFF_TOUCH + t) as usize;
            let cn = scr_i32(OFF_BANDSCR, OFF_RC + r);
            let fs = scr_i32(OFF_BANDSCR, OFF_RFIRST + r);
            if cn > bestN || (cn == bestN && fs < bestFirst) {
                best = r;
                bestN = cn;
                bestFirst = fs;
            }
        }
        for t in 0..tn {
            let r = scr_i32(OFF_BANDSCR, OFF_TOUCH + t) as usize;
            set_scr_i32(OFF_BANDSCR, OFF_RC + r, 0);
        }
        set_scr_i32(OFF_BANDSCR, OFF_GRACE + g, best as i32);
        set_scr_i32(OFF_BANDSCR, OFF_GMINOR + g, (cnt - bestN as usize) as i32);
        // 质心存 gCursor 段（该段使命已完成——组游标已消费完）
        let st = state();
        let scr = st.offs[OFF_BANDSCR as usize] as usize;
        unsafe {
            let p = scr + (OFF_GCUR + g) * 4;
            let cx = sx / cnt as f64;
            let cy = sy / cnt as f64;
            (st.arena.as_mut_ptr().add(p) as *mut i32).write_unaligned(cx.to_bits() as i32);
            (st.arena.as_mut_ptr().add(p + 4) as *mut i32).write_unaligned((cx.to_bits() >> 32) as i32);
            (st.arena.as_mut_ptr().add(p + 8) as *mut i32).write_unaligned(cy.to_bits() as i32);
            (st.arena.as_mut_ptr().add(p + 12) as *mut i32).write_unaligned((cy.to_bits() >> 32) as i32);
        }
    }
    // —— 按规模稳定排序（计数桶降序 + 组号升序保稳定）→ 截前 12 ——
    {
        let st = state();
        let scr = st.offs[OFF_BANDSCR as usize] as usize;
        unsafe {
            // 【v1.13.2 修复】同上：按 i32 槽数 ×4 字节清零（旧代码只清 4097 字节 = 1024 槽）。
            std::ptr::write_bytes(st.arena.as_mut_ptr().add(scr + OFF_CBUCKET * 4), 0, (SCR_CAP + 1) * 4);
        }
        for g in 0..ng {
            if scr_i32(OFF_BANDSCR, OFF_GRACE + g) < 0 {
                set_scr_i32(OFF_BANDSCR, OFF_GRANK + g, -1);
                continue;
            }
            let c = scr_i32(OFF_BANDSCR, OFF_GCNT + g);
            let cur = scr_i32(OFF_BANDSCR, OFF_CBUCKET + c as usize);
            set_scr_i32(OFF_BANDSCR, OFF_CBUCKET + c as usize, cur + 1);
        }
        // 降序前缀（规模大者位次靠前；同规模组号升序 —— 稳定）
        let mut acc = 0i32;
        for c in (0..=SCR_CAP).rev() {
            let v = scr_i32(OFF_BANDSCR, OFF_CBUCKET + c);
            set_scr_i32(OFF_BANDSCR, OFF_CBUCKET + c, acc);
            acc += v;
        }
        let mut outN = 0usize;
        for g in 0..ng {
            if scr_i32(OFF_BANDSCR, OFF_GRACE + g) < 0 {
                continue;
            }
            let c = scr_i32(OFF_BANDSCR, OFF_GCNT + g) as usize;
            let rank = scr_i32(OFF_BANDSCR, OFF_CBUCKET + c);
            set_scr_i32(OFF_BANDSCR, OFF_CBUCKET + c, rank + 1);
            if (rank as usize) < BAND_MAX {
                set_scr_i32(OFF_BANDSCR, OFF_GRANK + g, rank);
                set_scr_i32(OFF_BANDSCR, OFF_BANDGRP + rank as usize, g as i32);
                outN += 1;
            } else {
                set_scr_i32(OFF_BANDSCR, OFF_GRANK + g, -1);
            }
        }
        // —— 产出 BANDT ——
        let bt = off_of(OFF_BANDT);
        unsafe {
            (st.arena.as_mut_ptr().add(bt) as *mut u32).write_unaligned(outN as u32);
            for r in 0..outN {
                let g = scr_i32(OFF_BANDSCR, OFF_BANDGRP + r) as usize;
                let base = bt + 8 + r * 48;
                let p = st.arena.as_mut_ptr().add(base);
                (p as *mut u32).write_unaligned(scr_i32(OFF_BANDSCR, OFF_GRACE + g) as u32);
                (p.add(4) as *mut u32).write_unaligned(scr_i32(OFF_BANDSCR, OFF_GCNT + g) as u32);
                (p.add(8) as *mut u32).write_unaligned(scr_i32(OFF_BANDSCR, OFF_GMINOR + g) as u32);
                (p.add(12) as *mut u32).write_unaligned(0);
                let scr2 = st.offs[OFF_BANDSCR as usize] as usize + (OFF_GCUR + g) * 4;
                let cxb = {
                    let lo = (st.arena.as_ptr().add(scr2) as *const i32).read_unaligned() as u32;
                    let hi = (st.arena.as_ptr().add(scr2 + 4) as *const i32).read_unaligned() as u32;
                    ((hi as u64) << 32) | lo as u64
                };
                let cyb = {
                    let lo = (st.arena.as_ptr().add(scr2 + 8) as *const i32).read_unaligned() as u32;
                    let hi = (st.arena.as_ptr().add(scr2 + 12) as *const i32).read_unaligned() as u32;
                    ((hi as u64) << 32) | lo as u64
                };
                (p.add(16) as *mut u64).write_unaligned(cxb);
                (p.add(24) as *mut u64).write_unaligned(cyb);
            }
        }
    }
    // —— 产出 BANDID（终局：游群者槽位 → 群号）——
    for wi in 0..m {
        let root = uf_find(wi);
        let g = scr_i32(OFF_BANDSCR, OFF_GOR + root);
        if g < 0 {
            continue;
        }
        let rank = scr_i32(OFF_BANDSCR, OFF_GRANK + g as usize);
        if rank < 0 {
            continue;
        }
        let slot = scr_i32(OFF_BANDSCR, OFF_WSLOT + wi) as usize;
        set_i32_at(OFF_BANDID, slot, rank);
    }
    m as u32
}

// ---------------- ④ TACW 战术演化核（L1：种族级在线战术权重） ----------------
// 战斗文化调制 flight/stance 神经头输入（两侧同式位等；权重初值 0 = 基线行为不变）：
//   wPursue  ∈ [-1,1]：勇武 —— 高估己力（power 比值上抬），追击更笃定
//   wCaution ∈ [-1,1]：谨慎 —— 低估己方血量（hpFrac 下压），脱离更早
// 学习更新在 engine.ts tacLearnTick（引擎级通道，确定性 K/D 差分）——TACW 为
// JS 真相列（本内核只读；TS 侧学习写面经 unit-store 视图直写 arena/JS 缓冲）。

#[inline(always)]
pub fn tac_enabled() -> bool {
    u32_at(OFF_TACCTL, 0) & 1 != 0
}

/// flight 头输入调制（units.rs 战或逃段调用；TS 孪生 engine.ts L6079 前调用）
#[inline(always)]
pub fn tac_mod_flight(race: usize, f: &mut [f64; 9]) {
    if !tac_enabled() {
        return;
    }
    let pu = f64_at(OFF_TACW, race * 8);
    let ca = f64_at(OFF_TACW, race * 8 + 1);
    f[0] = js_max(0.0, js_min(1.0, f[0] - ca * 0.18));
    f[2] = js_max(0.0, js_min(1.0, f[2] + pu * 0.10 - ca * 0.10));
}

/// stance 头输入调制（units.rs 姿态网络段调用；TS 孪生 engine.ts L6117 前调用）
#[inline(always)]
pub fn tac_mod_stance(race: usize, fs: &mut [f64; 12]) {
    if !tac_enabled() {
        return;
    }
    let pu = f64_at(OFF_TACW, race * 8);
    let ca = f64_at(OFF_TACW, race * 8 + 1);
    fs[1] = js_max(0.0, js_min(1.0, fs[1] - ca * 0.15));
    fs[7] = js_max(0.0, js_min(1.0, fs[7] + pu * 0.12 - ca * 0.08));
}

/// BANDSCR 段 i32 容量（wb_init place! 与 TS 侧断言共用的常量面）
#[no_mangle]
pub extern "C" fn wb_bandscr_i32() -> u32 {
    SCR_I32_TOTAL as u32
}
