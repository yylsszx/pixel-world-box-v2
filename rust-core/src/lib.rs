// ============ wbcore — 像素世界盒子 WASM 模拟内核 v2 ============
// Stage 1（Task 45-a）：9 桶敌我扫描（位精确，已验证）
// Stage 2（本版）：unitsTick 全量批处理移植 —— updateUnit/moveUnit/spawnUnit/
//   updateBoat/战斗树/职业 AI/繁衍/拾取 + mulberry32 RNG 位精确推进 +
//   fx 虚拟队列 + 动作回放协议 + 稀疏路径 bail（JS 接力）
//
// 设计铁律：
//   1. RNG：mulberry32 状态驻留 arena —— Rust 消耗后写回，TS 流无缝续接（位精确）
//   2. 超越函数：自带 fdlibm（jsmath.rs，已对 netlib 参考实现 200000 样本 0 位差）
//      → WASM 路径跨平台确定性（不再依赖浏览器 libm）
//   3. 副作用：视觉/播报/遥测 → 动作缓冲（TS 按序回放）；
//      模拟态（地形/火/建筑血量/感染/恐慌）→ Rust 镜像即刻生效 + 动作同步 TS
//   4. 稀疏复杂路径（建筑摧毁级联/涌现特质/商队结算/殖民建城/船单位）→ bail：
//      停批 → TS 回放已有动作 + 写回脏行 + 同步 RNG → JS 接力该单位 → 全量重打包 → 续批
//   5. 迭代序 = JS for-of 活数组语义（含批内 push 的新生单位）
//
// ABI：raw C（无 wasm-bindgen）——TS 侧 glue 见 src/lib/wasm/wbspatial.ts

#![allow(clippy::missing_safety_doc)]
#![allow(clippy::too_many_arguments)]

pub mod emerge;
pub mod jsmath;
pub mod kernel;
pub mod units;

// ---------------- 常量 ----------------
pub const MAX_RACES: usize = 512;
pub const MAX_CIVS: usize = 64;
pub const PANIC_CAP: usize = 32;
pub const GRUDGE_CAP: usize = 32;
pub const MAX_UNITS: usize = 16384; // v1.16.2：4096 → 16384（文明 10000 + 野生 2000 + 水生 1000 的行位上限）
pub const TILES: usize = W as usize * H as usize; // v1.16.2：随 W×H（512×320 = 163840）
pub const MAX_FAM: usize = 4096;
pub const MAX_BLD: usize = 4096; // v1.16.2：万人口世界房屋可达 2500+（10000/4）
pub const MAX_ITEMS: usize = 256;
pub const MAX_TRAITS: usize = 32;
pub const MAX_ITEMDEFS: usize = 128;
pub const ACT_CAP: usize = 262144;
pub const FXMIN_CAP: usize = 1600;
pub const UG_CAP: usize = 8; // JS gIds 实际上限 4，取 8 冗余

// 种族标志位（pack 时由 TS RACES 表写入；Stage 1 兼容）
pub const F_HOSTILE: u8 = 1;
pub const F_CIV: u8 = 2;
pub const F_UNDEAD: u8 = 4;
pub const F_PREDATOR: u8 = 8;
pub const F_HERBIVORE: u8 = 16;

// R 常量（types.ts 对齐）
pub const R_ZOMBIE: usize = 5;
pub const R_BEAR: usize = 8;
pub const R_DRAGON: usize = 9;
pub const R_SCORPION: usize = 13;
pub const R_SNAKE: usize = 14;
pub const R_SKELETON: usize = 16;
pub const R_DEMON: usize = 17;
pub const R_MAGE: usize = 18;
pub const R_WHITEWALKER: usize = 23;
pub const R_VAMPIRE: usize = 24;
pub const R_KRAKEN: usize = 25;
pub const R_SANDWORM: usize = 26;
pub const R_BASILISK: usize = 27;
pub const R_BANDIT: usize = 4;
pub const R_SHEEP: usize = 6;
// v1.5 跨路径 parity 补齐：鱼群结队/蟹滩涂/水生重绘（engine.ts L3024-3100 位精确）
pub const R_FISH: usize = 37;
pub const R_CRAB: usize = 38;
// v1.5 parity 补齐：#96 Apollo 动物捕食特判所需常量（JS isEnemy L3590-3601 位精确）
pub const R_EAGLE: usize = 42;
pub const R_CAT: usize = 45;
pub const R_DUCK: usize = 46;
pub const R_CROCODILE: usize = 47;
pub const R_SHARK: usize = 40;
pub const R_POLAR_BEAR: usize = 53;
pub const R_OWL: usize = 55;
pub const R_FROG: usize = 57;
pub const R_RABBIT2: usize = 35;
pub const R_CHICKEN: usize = 33;

// 地形枚举（constants.ts T）
pub const T_DEEP: u8 = 0;
pub const T_WATER: u8 = 1;
pub const T_SAND: u8 = 2;
pub const T_GRASS: u8 = 3;
pub const T_FOREST: u8 = 4;
pub const T_HILL: u8 = 5;
pub const T_MOUNTAIN: u8 = 6;
pub const T_SNOW: u8 = 7;
pub const T_LAVA: u8 = 8;
pub const T_BURNT: u8 = 9;
pub const T_ICE: u8 = 10;
pub const T_SWAMP: u8 = 11; // v1.5 parity 根因十号：沼泽（types.ts T.SWAMP——旧 TBT 表漏注册）

pub const W: i32 = 512; // v1.16.2：世界扩容 256×160 → 512×320（与 constants.ts 成对）
pub const H: i32 = 320;

// ---------------- Stage 1 结果结构（兼容保留） ----------------
#[repr(C)]
pub struct ScanResult {
    pub enemy_slot: i32,
    pub overflow: i32,
    pub best_d: f64,
    pub enemy_d: f64,
    pub allies: u32,
    pub foes: u32,
    pub panic_n: u32,
    pub _pad: u32,
    pub panic_slots: [u32; PANIC_CAP],
    pub panic_vals: [f64; PANIC_CAP],
}
const RESULT_BYTES: usize = core::mem::size_of::<ScanResult>();

// ---------------- arena 区域 id（u32；offs 表索引） ----------------
// Stage 1（0-17 保留不动）
pub const OFF_UX: u32 = 0;
pub const OFF_UY: u32 = 1;
pub const OFF_UPANIC: u32 = 2;
pub const OFF_GVALS: u32 = 3;
pub const OFF_UCIV: u32 = 4;
pub const OFF_URACE: u32 = 5;
pub const OFF_UID: u32 = 6;
pub const OFF_UCELL: u32 = 7;
pub const OFF_GIDS: u32 = 8;
pub const OFF_CELL_START: u32 = 9;
pub const OFF_CELL_ITEMS: u32 = 10;
pub const OFF_RACE_FLAGS: u32 = 11;
pub const OFF_DYN_PARENT: u32 = 12;
pub const OFF_ATWAR: u32 = 13;
pub const OFF_UDEAD: u32 = 14;
pub const OFF_UHASPANIC: u32 = 15;
pub const OFF_RESULT: u32 = 16;
pub const OFF_CELL_CURSOR: u32 = 17;
// Stage 2 单位列
pub const OFF_UTX: u32 = 18;
pub const OFF_UTY: u32 = 19;
pub const OFF_UHP: u32 = 20;
pub const OFF_UMAXHP: u32 = 21;
pub const OFF_UDMG: u32 = 22;
pub const OFF_USPEED: u32 = 23;
pub const OFF_UAGE: u32 = 24;
pub const OFF_UMAXAGE: u32 = 25;
pub const OFF_UKILLS: u32 = 26;
pub const OFF_UCD: u32 = 27;
pub const OFF_UFD: u32 = 28;
pub const OFF_UBREATH: u32 = 29;
pub const OFF_ULX: u32 = 30;
pub const OFF_ULY: u32 = 31;
pub const OFF_USXK: u32 = 32;
pub const OFF_USYK: u32 = 33;
pub const OFF_USTK: u32 = 34;
pub const OFF_UATK: u32 = 35;
pub const OFF_UCHILL: u32 = 36;
pub const OFF_UFLEET: u32 = 37;
pub const OFF_UBLESS: u32 = 38;
pub const OFF_UCURSE: u32 = 39;
pub const OFF_UFERT: u32 = 40;
pub const OFF_UDETOUR: u32 = 41;
pub const OFF_UHURT: u32 = 42;
pub const OFF_UJOB: u32 = 43;
pub const OFF_UTRAIT: u32 = 44;
pub const OFF_UINF: u32 = 45;
pub const OFF_UFLIP: u32 = 46;
pub const OFF_UPAR: u32 = 47;
pub const OFF_UBOAT: u32 = 48;
pub const OFF_UBTL: u32 = 49;
pub const OFF_UCVN: u32 = 50;
pub const OFF_UARMY: u32 = 51;
pub const OFF_UGEAR: u32 = 52; // i32 × 7/单位（wep arm hlm shd bts rng amu，-1 无）
pub const OFF_UGENE: u32 = 53; // f64 × 4/单位
pub const OFF_UFAM: u32 = 54;
pub const OFF_UFGN: u32 = 55;
pub const OFF_UNAME: u32 = 56; // u8 × 32/单位
pub const OFF_UGLN: u32 = 57;
pub const OFF_UGIDS: u32 = 58; // i32 × 8/单位
pub const OFF_UGVAL: u32 = 59; // f64 × 8/单位
// 世界网格
pub const OFF_TERR: u32 = 60;
pub const OFF_FIREG: u32 = 61;
pub const OFF_RAD: u32 = 62;
pub const OFF_ROAD: u32 = 63;
pub const OFF_BLDK: u32 = 64;
pub const OFF_OWN: u32 = 65;
pub const OFF_BIDX: u32 = 66; // i32 × TILES（tile→building 行号，-1；pack 后 Rust 重建）
// 文明
pub const OFF_CIVN: u32 = 67;
pub const OFF_CVPOP: u32 = 68;
pub const OFF_CVHOU: u32 = 69;
pub const OFF_CVGLD: u32 = 70;
pub const OFF_CVCAP: u32 = 71;
pub const OFF_CVAL: u32 = 72;
pub const OFF_CVGOV: u32 = 73;
pub const OFF_CVTECH: u32 = 74; // f64 × 24/civ
pub const OFF_CVDIR: u32 = 75; // bit0 populate
pub const OFF_CVPC: u32 = 76; // popCapOf 预算
pub const OFF_CVMKT: u32 = 77; // marketIdx
// 家族
pub const OFF_FAMN: u32 = 78;
pub const OFF_FMID: u32 = 79;
pub const OFF_FMRACE: u32 = 80;
pub const OFF_FMNUM: u32 = 81; // f64 × 5（members kills peak milestones founded）
pub const OFF_FMSEQ: u32 = 82;
pub const OFF_FMNAME: u32 = 83; // u16 × 2（pre/post 词表索引）
// 建筑
pub const OFF_BLDN: u32 = 84;
pub const OFF_BLDI: u32 = 85;
pub const OFF_BLDXY: u32 = 86; // i32 × 2
pub const OFF_BLDC: u32 = 87;
pub const OFF_BLDHP: u32 = 88;
pub const OFF_BLDDMG: u32 = 89;
// 物品
pub const OFF_ITMN: u32 = 90;
pub const OFF_ITMK: u32 = 91;
pub const OFF_ITMXY: u32 = 92; // f64 × 2
// 神经
pub const OFF_NEUW: u32 = 93; // f64 × 6144（NeuroCore-2 双隐层：ACC@0 STANCE@1408 FBC@2816 FRL@4096）
pub const OFF_NCTL: u32 = 94; // bit0 enabled; bits1-2 flightMode(0=bc 1=rl)
// 标量
pub const OFF_RNGS: u32 = 95;
pub const OFF_TICK: u32 = 96;
pub const OFF_FRAME: u32 = 97;
pub const OFF_PAR: u32 = 98;
pub const OFF_USEQ: u32 = 99;
pub const OFF_EPS: u32 = 100; // f64 × 16
pub const OFF_LAWS: u32 = 101;
pub const OFF_FXP: u32 = 102;
pub const OFF_FXLEN: u32 = 103;
pub const OFF_FXMIN: u32 = 104; // i32 × 1600（有序次要特效索引）
pub const OFF_FXMINN: u32 = 105;
pub const OFF_WILD: u32 = 106;
pub const OFF_GRASS: u32 = 107;
pub const OFF_DAYPH: u32 = 108;
pub const OFF_REPRM: u32 = 109;
pub const OFF_PREY: u32 = 110; // u16 × (W/8)×(H/8)（v1.16.2：640 → 2560，随世界尺寸）
pub const PREY_W: i32 = W / 8;
pub const PREY_H: i32 = H / 8;
pub const OFF_SPB: u32 = 111; // f64 × 4/race
pub const OFF_SPBH: u32 = 112;
pub const OFF_TRN: u32 = 113;
pub const OFF_TRDMG: u32 = 114;
pub const OFF_TRHP: u32 = 115;
pub const OFF_TRSPD: u32 = 116;
pub const OFF_TRREG: u32 = 117;
pub const OFF_TRFL: u32 = 118; // bit0 giant bit1 tiny bit2 immune
pub const OFF_CNT: u32 = 119; // f64 × 16 计数器
// 动作 / bail / 脏行
pub const OFF_ACT: u32 = 120;
pub const OFF_ACTN: u32 = 121;
pub const OFF_BAILK: u32 = 122;
pub const OFF_BAILS: u32 = 123;
pub const OFF_BAILL: u32 = 124;
pub const OFF_BAILP: u32 = 125; // f64 × 8
pub const OFF_DIRTY: u32 = 126;
pub const OFF_DLIST: u32 = 127; // u32 × MAX_UNITS
pub const OFF_DLISTN: u32 = 128;
pub const OFF_BATCHR: u32 = 129; // u32 × 8
// 引导表（boot 时 TS 灌入；FIRST 名池 / 家族词表 / 物品 / 种族 / 职业 / 地形掩码）
pub const OFF_TBR: u32 = 130; // f64 × 12/race
pub const OFF_TBF: u32 = 131; // u8 × 2/race（flags2）
pub const OFF_TBJ: u32 = 132; // f64 × 5/job
pub const OFF_TBI: u32 = 133; // f64 × 12/itemdef
pub const OFF_TBIN: u32 = 134;
pub const OFF_FRSTOFF: u32 = 135;
pub const OFF_FRSTN: u32 = 136;
pub const OFF_FRSTP: u32 = 137; // u8 × 16384 名字字节池
pub const OFF_FAMP: u32 = 138; // u8 × 1024（pre[i]@i*24 post[i]@384+i*24）
pub const OFF_TBT: u32 = 139; // u8 × 16（地形掩码：[t]=bit0 walkable bit1 water bit2 flammable bit3 buildable）
pub const OFF_MLOOT: u32 = 140;
pub const OFF_NEUCALL: u32 = 141; // u32 × 3
pub const OFF_COLEN: u32 = 142; // 采集器开关
pub const OFF_DMGL: u32 = 143; // i32 × 1024 damagedSet 有序镜像
pub const OFF_DMGN: u32 = 144;
pub const OFF_FIREN: u32 = 145; // fireSet 计数
pub const OFF_WILDCAP: u32 = 146; // u32/race
pub const OFF_MONCAP: u32 = 147; // u32/race（巨怪上限）
pub const OFF_MISC: u32 = 148; // i32 × 8（[0]MAX_UNITS [1]MAX_WILDLIFE）
pub const OFF_TBHP: u32 = 149; // f64 × 16（BUILDING_DEFS hp/kind 索引）
pub const OFF_GUNBM: u32 = 150; // u32 × 4（物品 gun 位图 128 位）
pub const OFF_BEAMBM: u32 = 151; // u32 × 4（物品 beam 位图）

// v1.5 跨路径 parity 专项：逐 draw 追踪段（诊断仪器 —— wb_trace_ctrl(1) 开启后
// rng_next 每次把推进后的 mulberry32 状态 u32 追加进 TRACE；批驱动每单位起点写 TRACEM 标记
// （slot, state 双 u32）。生产路径恒关（TRACE_ON=0 单分支预测零成本），仅供 diag-drawseq 诊断）。
pub const OFF_TRACE: u32 = 168; // u32 × TRACE_CAP（draw 状态流）
pub const OFF_TRACEM: u32 = 169; // u32 × 3 × TRACEM_CAP（单位起点标记流）
// v1.5 parity 根因四号：搁浅计数列（beachedAquaticTick 每拍维护；繁衍门「搁浅水生不产卵」闸的内核侧输入）
pub const OFF_UBEACHT: u32 = 170; // f64 × MAX_UNITS
// v1.5 诊断仪器 2：扫描结果流（每桶扫描记 [slot, enemy_slot, d_lo, d_hi]——diag 索敌对比）
pub const OFF_TRACES: u32 = 171; // u32 × 4 × TRACES_CAP
// v1.5 诊断仪器 3：post-update 位置流（批驱动每单位 update 后记 [slot, x, y] 双 f64）
pub const OFF_TRACEP: u32 = 172; // u32 × 5 × TRACEP_CAP（slot + x(2) + y(2)）
// v1.5 parity 根因十号：季节标量（冷血冬滞判据——moveUnit 的 coldBlood && season===3 → ×0.6）
pub const OFF_SEASON: u32 = 173; // f64 × 1
// v1.5.1 神力通道贯通 + 睡眠链内核化（js updateUnit 早退门位等移植）
pub const OFF_USLEEP: u32 = 174; // u8 × MAX_UNITS（熟睡门输入——sleepTick 每 4 tick 维护）
pub const OFF_USTASIS: u32 = 175; // f64 × MAX_UNITS（时之凝滞倒计时——内核自减写回，colmask bit43）
pub const OFF_UHASTE: u32 = 176; // f64 × MAX_UNITS（时之奔流充能——内核自减写回 + 批内双心跳，colmask bit44）
pub const OFF_UGRAB: u32 = 177; // u8 × MAX_UNITS（神之手指抓取/掷飞/眩晕——bail 让位 JS 完整飞行状态机）
pub const OFF_DANGN: u32 = 178; // u32 × 1（夜患名册计数）
pub const OFF_DANG: u32 = 179; // f64 × 4 × 512（夜患名册：x/y/civ/pred——sleepTick 每 4 tick 重灌，两侧同 stale 窗口）
// v1.7.0 SoA 终局：单位热/meta 列 Rust 常驻——JS 访问器直读写 arena，以下四列为「JS 真相列」
//（内核不读，仅为 JS 侧字段落位 wasm 内存；pack2 热列/meta 段与 writeback 随之整体退役）
pub const OFF_UBOATR: u32 = 180; // u8 × MAX_UNITS（真实船旗标——JS u.boat 真相；内核视图 OFF_UBOAT=真||虚拟船 由 setter 维护）
pub const OFF_UGRABN: u32 = 181; // f64 × MAX_UNITS（抓取/掷飞倒计时——JS u.grab 真相；内核门 OFF_UGRAB u8 由 setter 派生）
pub const OFF_UTHRT: u32 = 182; // f64 × MAX_UNITS（投掷飞行态倒计时——JS u.thrT 真相；软分离 USEP 派生输入）
pub const OFF_UCVN2: u32 = 183; // f64 × MAX_UNITS（商队身份——JS u.caravan 真相；软分离 USEP 派生输入）
// v1.8.0 热循环第二刀：KB 击退内核化 + 收尸死亡门
pub const OFF_UKBCD: u32 = 184; // i32 × MAX_UNITS（击退冷却——JS u.kbCd 真相；wb_kb_tick 内核主路径 + JS 回退路径同列）
pub const OFF_KDEAD: u32 = 185; // u32 × 1（内核击杀待收尸计数——mark_dead 0→1 跳变时 +1；JS reap 消费后归零）
pub const OFF_RIDX: u32 = 186; // u32 × MAX_UNITS（收尸换行重定向表：pack_end 恒等初始化，wb_redirect(from,to) 登记；
                                // KB 网格候选是 pack 时 slot——JS 桶候选经对象 .slot 读新行，内核经本表读同一行）
// v1.9.0 终极扫尾：水生搁浅通道内核化（wb_beach_tick）+ 桶懒重建快照
pub const OFF_BEACHTX: u32 = 187; // f64 × MAX_UNITS（JS u.beachTx 真相——NaN=undefined；内核读写同列）
pub const OFF_BEACHTY: u32 = 188; // f64 × MAX_UNITS（JS u.beachTy 真相——NaN=undefined）
pub const OFF_BEACHTGT: u32 = 189; // i32 × MAX_UNITS（JS u.beachTargetId 真相——-1=undefined；粘性目标稳定 id）
pub const OFF_BKLX: u32 = 190; // f64 × MAX_UNITS（桶懒重建 tick 起点位快照——纯 JS 读写，内核零逻辑；NaN=本 tick 新生行不入桶）
pub const OFF_BKLY: u32 = 191; // f64 × MAX_UNITS（同上 y）
pub const OFF_UIDMAP: u32 = 192; // u8 × MAX_UNITS × 16（beach 粘性目标 uid→slot 开放寻址表：8192 对 × (key u32 + value u32)——每次 wb_beach_tick 按需重建）
pub const OFF_BPREY: u32 = 193; // u32 × 1（count）+ u32 × MAX_UNITS（beach 猎物清单 slot——定长段内缓冲，零动态分配）
pub const OFF_BCAND: u32 = 194; // u32 × 1（count）+ f64 × MAX_UNITS（候选 d2）+ u32 × MAX_UNITS（候选 slot——稳定插入排序原地）
// v1.13.0 emerge.rs：#111/#112 机制内核化 + 战术演化核（段尾追加——旧段偏移不变）
pub const OFF_TDMG: u32 = 195; // f64 × MAX_UNITS（JS 真相：u.tDmg ?? 1 —— senescence 拍前 JS 灌装，内核只读）
pub const OFF_EMIN: u32 = 196; // f64 × 5 × MAX_CIVS（range 拍 JS 预打包文明表：cx/cy/actR/war/alive）
pub const OFF_GOH: u32 = 197; // u8 × MAX_UNITS（JS 真相：goHome != null 旗标 —— range 拍前灌装）
pub const OFF_BANDID: u32 = 198; // i32 × MAX_UNITS（band_scan 输出：槽位 → 群号 0..11，-1 = 无）
pub const OFF_BANDT: u32 = 199; // 592B 群表：[count u32][pad u32] + 12 × 48B(race/n/minority/pad/cx/cy)
pub const OFF_TACW: u32 = 200; // f64 × 8 × 512（战术演化核 JS 真相：[0]pursue [1]caution [2]exp [3]lastK [4]lastD [5]vigor [6..8]备用）
pub const OFF_TACCTL: u32 = 201; // u32 × 1（bit0 = 战术演化开关——世界法则）
pub const OFF_USCAR: u32 = 202; // f64 × MAX_UNITS（战创 0..1，0 = 无；scarTick 引擎级写 + senescence 内核读/复健写）
pub const OFF_UEXIL: u32 = 203; // i32 × MAX_UNITS（流亡记忆：出发文明 id，-1 = 无；出走叙事用）
pub const OFF_BANDSCR: u32 = 204; // i32 × 79361（band_scan 草稿区：桶/并查集/分组/直方图/计数桶——见 emerge.rs 段布局）
pub const TRACEP_CAP: usize = 16384;
static mut TRACEP_N: usize = 0;
pub fn trace_push_post(slot: u32, x: f64, y: f64) {
    let st = state();
    let n = unsafe { let p = &raw const TRACEP_N; *p };
    if n >= TRACEP_CAP { return; }
    let off = st.offs[OFF_TRACEP as usize] as usize + n * 20;
    unsafe {
        let p = st.arena.as_mut_ptr().add(off) as *mut u32;
        p.write_unaligned(slot);
        let xb = x.to_bits();
        let q = p.add(1);
        q.write_unaligned(xb as u32);
        let r = p.add(2);
        r.write_unaligned((xb >> 32) as u32);
        let yb = y.to_bits();
        let s2 = p.add(3);
        s2.write_unaligned(yb as u32);
        let t = p.add(4);
        t.write_unaligned((yb >> 32) as u32);
        let w = &raw mut TRACEP_N;
        *w = n + 1;
    }
}
pub const TRACES_CAP: usize = 16384;
static mut TRACES_N: usize = 0;
pub fn trace_push_scan(slot: u32, enemy: i32, d: f64) {
    let st = state();
    let n = unsafe { let p = &raw const TRACES_N; *p };
    if n >= TRACES_CAP { return; }
    let off = st.offs[OFF_TRACES as usize] as usize + n * 16;
    unsafe {
        let p = st.arena.as_mut_ptr().add(off) as *mut u32;
        p.write_unaligned(slot);
        let q = p.add(1);
        q.write_unaligned(enemy as u32);
        let db = d.to_bits();
        let r = p.add(2);
        r.write_unaligned(db as u32);
        let t = p.add(3);
        t.write_unaligned((db >> 32) as u32);
        let w = &raw mut TRACES_N;
        *w = n + 1;
    }
}

pub const N_REGIONS: usize = 205; // v0.99：152+ 物理大气段；v1.4 +166/167；v1.5 +168-173 追踪/搁浅/季节；v1.5.1 +174-179 神力通道+睡眠链；v1.7.0 +180-183 SoA 真相列；v1.8.0 +184-186 UKBCD/KDEAD/RIDX；v1.9.0 +187-192 beach 三真相列+桶快照双列+UIDMAP；v1.13.0 +195-204 emerge 机制内核化段（末尾追加，旧偏移不变）

// —— v0.99 A3 物理内核段 ——
pub const OFF_USEP: u32 = 152; // u8 × MAX_UNITS（可分离标志，hot）
pub const OFF_URAD: u32 = 153; // f64 × MAX_UNITS（碰撞半径，hot）
// —— v0.99 A2 大气场内核段 ——
pub const OFF_ATMCTL: u32 = 154; // f64 × 16 控制块（season/itcz/jet/windPhase/seed/psN/stN/ashOut/aw/ah）
pub const OFF_ATMPS: u32 = 155; // f64 × 4 × 8 气压系统（x/y/kind/str）
pub const OFF_ATMST: u32 = 156; // f64 × 3 × 8 风暴（x/y/strength）
pub const OFF_ATMMOIST: u32 = 157; // f32 × MAX_ATM_CELLS
pub const OFF_ATMASH: u32 = 158; // f32 × MAX_ATM_CELLS
pub const OFF_ATMSST: u32 = 159; // f32 × MAX_ATM_CELLS（sstAnom 镜像）
pub const OFF_ATMFLOOD: u32 = 160; // f32 × MAX_ATM_CELLS（洪水累计）
pub const OFF_ATMRAIN: u32 = 161; // u8 × MAX_ATM_CELLS（降雨强度出）
pub const OFF_ATMSCR: u32 = 162; // f32 × MAX_ATM_CELLS（双缓冲草稿）
pub const OFF_ATMEFF: u32 = 163; // u32 × (MAX_ATM_CELLS + 1)（效果格清单：[0]=count）
pub const OFF_PHYLIST: u32 = 164; // u32 × (MAX_PHY_LIST + 1)（软分离移动清单：[0]=count/溢出標记）
// v1.3.2 Phase 2：写回列级脏位表（u64/行 —— 位分配见下方 mark_col 位表；
// 与 OFF_DIRTY 同生命周期：wb_pack_end 起点 清零，Rust 写入点经 set_*_at 拦截打位，TS writeback 按位门控拷贝）
pub const OFF_COLMASK: u32 = 165;
// v1.4 Phase 2 续：pack_end 稀疏清零的脏格清单（u32 × cells —— 本 tick 计数非零的格位清单；
// 下次 pack_end 只清这些格的计数，替代全格网清零；前缀和仍全量（cell_start 每格必须有效））
pub const OFF_CELLDIRTY: u32 = 166;
// v1.4：计数草稿段（u32 × cells —— 与 cell_start 分离：cell_start 被前缀和全量覆写后非脏格残留前缀值，
// 稀疏不变量只能建立在纯计数段上；前缀和每 tick 读 CELLCNT 全量写 cell_start，输出与旧版逐字节一致）
pub const OFF_CELLCNT: u32 = 167;

/** 大气格上限（AW×AH = 32×20 = 640；留裕量） */
pub const MAX_ATM_CELLS: usize = 4096;
/** 软分离移动清单容量（互推对数远小于单位数；溢出退化全量同步） */
pub const MAX_PHY_LIST: usize = 16384; // v1.16.2：万单位密集阵的软分离移动清单容量
/** 追踪容量：draw 流 128K / 标记流 16K（诊断小世界一 tick 足量；满则停记 —— 容量护栏） */
pub const TRACE_CAP: usize = 131072;
pub const TRACEM_CAP: usize = 16384;

// ---------------- 逐 draw 追踪（v1.5 跨路径 parity 诊断仪器） ----------------
static mut TRACE_ON: u32 = 0;
static mut TRACE_N: usize = 0;
static mut TRACEM_N: usize = 0;

#[inline]
pub fn trace_enabled() -> bool {
    unsafe {
        let p = &raw const TRACE_ON;
        *p != 0
    }
}
/// 追加一次 draw（rng_next 内部调用 —— 推进后的状态 u32）
pub fn trace_push_draw(state_v: u32) {
    let st = state();
    let n = unsafe {
        let p = &raw const TRACE_N;
        *p
    };
    if n >= TRACE_CAP {
        return;
    }
    let off = st.offs[OFF_TRACE as usize] as usize + n * 4;
    unsafe {
        let p = st.arena.as_mut_ptr().add(off) as *mut u32;
        p.write_unaligned(state_v);
        let q = &raw mut TRACE_N;
        *q = n + 1;
    }
}
/// 追加一个单位起点标记（wb_units_batch 每单位调用）—— [slot, rng_state, draw_cursor] 三字
pub fn trace_push_mark(slot: u32, state_v: u32) {
    let st = state();
    let n = unsafe {
        let p = &raw const TRACEM_N;
        *p
    };
    if n >= TRACEM_CAP {
        return;
    }
    let draw_n = unsafe {
        let p = &raw const TRACE_N;
        *p as u32
    };
    let off = st.offs[OFF_TRACEM as usize] as usize + n * 12;
    unsafe {
        let p = st.arena.as_mut_ptr().add(off) as *mut u32;
        p.write_unaligned(slot);
        let q = p.add(1);
        q.write_unaligned(state_v);
        let r = p.add(2);
        r.write_unaligned(draw_n);
        let t = &raw mut TRACEM_N;
        *t = n + 1;
    }
}

/// 读取当前 RNG 状态（标记用 —— 不推进）
#[inline]
pub fn rng_state_now() -> u32 {
    u32_at(OFF_RNGS, 0)
}

// ---------------- 状态 ----------------
pub struct State {
    pub bw: u32,
    pub bh: u32,
    pub cells: u32,
    pub n: u32,
    pub arena: Vec<u8>,
    pub offs: [u32; N_REGIONS],
    pub inited: bool,
    // 批处理瞬态
    pub live_len: u32, // 批内活长度（含 Rust 追加）
    pub pack_len: u32, // 本次 pack 时的 n（TS 数组长度）
    // v1.4 pack_end 增量状态：脏格清单长度（上 tick 计数非零的格数）+ BIDX 建筑表指纹（BLDN+BLDI 的 FNV-1a；
    // 指纹不变 → 建筑表未变 → 跳过全量重建；wb_init 重置为 0/false 强制首建）
    pub dirty_n: u32,
    pub bidx_fp: u64,
    pub bidx_ok: bool,
}

static mut STATE: Option<State> = None;

#[inline]
pub fn state() -> &'static mut State {
    unsafe {
        let ptr = &raw mut STATE;
        (*ptr).as_mut().expect("wbcore: init first")
    }
}

// ---------------- 列级脏位（v1.3.2 Phase 2：writeback 列级脏位） ----------------
/// 单位列写入打位表 —— id 是调用点字面量（#[inline(always)] 单态化后 常量折叠，零分支成本）。
/// 位分配（与 wbspatial.ts writeback 门控位一一对齐，两侧必须成对更新）：
///   低 32 位（热列，TS lo 字）：
///     0=X 1=Y 2=panic(hasPanic+panic 共位) 3=dead 4=civ 5=race 6=tx 7=ty 8=hp 9=cd
///     10=age 11=maxHp 12=dmg 13=speed 14=kills 15=food(fd) 16=breath 17=lx 18=ly
///     19=hurt 20=infected 21=flip 22=chill 23=detour 24=sxk 25=syk 26=stk 27=atk
///     28=fleeT(fleet) 29=bless 30=curse 31=fert
///   高 32 位（meta 列，TS hi 字）：
///     32=job 33=trait 34=boat(boat+btl 共位) 35=army 36=gear(idx/7) 37=gene(idx/4)
///     38=fam 39=fgn 40=name(idx/32) 41=grudge(gln+gids/gval idx/8) 42=maxAge
/// 未映射列（uid/ucvn/usep/urad/upar…）writeback 本就不拷贝 —— 不打位。
#[inline(always)]
pub fn mark_col(id: u32, idx: usize) {
    let (row, bit): (usize, u64) = match id {
        OFF_UX => (idx, 1 << 0),
        OFF_UY => (idx, 1 << 1),
        OFF_UHASPANIC | OFF_UPANIC => (idx, 1 << 2),
        OFF_UDEAD => (idx, 1 << 3),
        OFF_UCIV => (idx, 1 << 4),
        OFF_URACE => (idx, 1 << 5),
        OFF_UTX => (idx, 1 << 6),
        OFF_UTY => (idx, 1 << 7),
        OFF_UHP => (idx, 1 << 8),
        OFF_UCD => (idx, 1 << 9),
        OFF_UAGE => (idx, 1 << 10),
        OFF_UMAXHP => (idx, 1 << 11),
        OFF_UDMG => (idx, 1 << 12),
        OFF_USPEED => (idx, 1 << 13),
        OFF_UKILLS => (idx, 1 << 14),
        OFF_UFD => (idx, 1 << 15),
        OFF_UBREATH => (idx, 1 << 16),
        OFF_ULX => (idx, 1 << 17),
        OFF_ULY => (idx, 1 << 18),
        OFF_UHURT => (idx, 1 << 19),
        OFF_UINF => (idx, 1 << 20),
        OFF_UFLIP => (idx, 1 << 21),
        OFF_UCHILL => (idx, 1 << 22),
        OFF_UDETOUR => (idx, 1 << 23),
        OFF_USXK => (idx, 1 << 24),
        OFF_USYK => (idx, 1 << 25),
        OFF_USTK => (idx, 1 << 26),
        OFF_UATK => (idx, 1 << 27),
        OFF_UFLEET => (idx, 1 << 28),
        OFF_UBLESS => (idx, 1 << 29),
        OFF_UCURSE => (idx, 1 << 30),
        OFF_UFERT => (idx, 1 << 31),
        OFF_UJOB => (idx, 1 << 32),
        OFF_UTRAIT => (idx, 1 << 33),
        OFF_UBOAT | OFF_UBTL => (idx, 1 << 34),
        OFF_UARMY => (idx, 1 << 35),
        OFF_UGEAR => (idx / 7, 1 << 36),
        OFF_UGENE => (idx / 4, 1 << 37),
        OFF_UFAM => (idx, 1 << 38),
        OFF_UFGN => (idx, 1 << 39),
        OFF_UNAME => (idx / 32, 1 << 40),
        OFF_UGLN => (idx, 1 << 41),
        OFF_UGIDS | OFF_UGVAL => (idx / 8, 1 << 41),
        OFF_UMAXAGE => (idx, 1 << 42),
        OFF_USTASIS => (idx, 1 << 43), // v1.5.1：凝滞倒计时（内核自减——写回同步）
        OFF_UHASTE => (idx, 1 << 44), // v1.5.1：奔流充能（内核自减——写回同步）
        _ => return,
    };
    let off = off_of(OFF_COLMASK) + row * 8;
    unsafe {
        let p = state().arena.as_mut_ptr().add(off) as *mut u64;
        p.write_unaligned(p.read_unaligned() | bit);
    }
}

// ---------------- arena 视图帮助（Stage 1 兼容 + 泛化） ----------------
#[inline(always)]
pub fn off_of(id: u32) -> usize {
    let st = state();
    st.offs[id as usize] as usize
}
#[inline(always)]
pub fn u64_at(id: u32, idx: usize) -> u64 {
    let off = off_of(id);
    unsafe { let p = state().arena.as_ptr().add(off + idx * 8) as *const u64; p.read_unaligned() }
}
#[inline(always)]
pub fn set_u64_at(id: u32, idx: usize, v: u64) {
    let off = off_of(id);
    unsafe { let p = state().arena.as_mut_ptr().add(off + idx * 8) as *mut u64; p.write_unaligned(v); }
    mark_col(id, idx);
}
#[inline(always)]
pub fn u32_at(id: u32, idx: usize) -> u32 {
    let off = off_of(id);
    unsafe { let p = state().arena.as_ptr().add(off + idx * 4) as *const u32; p.read_unaligned() }
}
#[inline(always)]
pub fn set_u32_at(id: u32, idx: usize, v: u32) {
    let off = off_of(id);
    unsafe { let p = state().arena.as_mut_ptr().add(off + idx * 4) as *mut u32; p.write_unaligned(v); }
    mark_col(id, idx);
}
#[inline(always)]
pub fn i32_at(id: u32, idx: usize) -> i32 {
    u32_at(id, idx) as i32
}
#[inline(always)]
pub fn set_i32_at(id: u32, idx: usize, v: i32) {
    set_u32_at(id, idx, v as u32)
}
#[inline(always)]
pub fn u16_at(id: u32, idx: usize) -> u16 {
    let off = off_of(id);
    unsafe { let p = state().arena.as_ptr().add(off + idx * 2) as *const u16; p.read_unaligned() }
}
#[inline(always)]
pub fn set_u16_at(id: u32, idx: usize, v: u16) {
    let off = off_of(id);
    unsafe { let p = state().arena.as_mut_ptr().add(off + idx * 2) as *mut u16; p.write_unaligned(v); }
}
#[inline(always)]
pub fn u8_at(id: u32, idx: usize) -> u8 {
    state().arena[off_of(id) + idx]
}
#[inline(always)]
pub fn set_u8_at(id: u32, idx: usize, v: u8) {
    let off = off_of(id);
    state().arena[off + idx] = v;
    mark_col(id, idx);
}
#[inline(always)]
pub fn f64_at(id: u32, idx: usize) -> f64 {
    f64::from_bits(u64_at(id, idx))
}
#[inline(always)]
pub fn set_f64_at(id: u32, idx: usize, v: f64) {
    set_u64_at(id, idx, v.to_bits());
}
#[inline(always)]
pub fn i16_at(id: u32, idx: usize) -> i16 {
    u16_at(id, idx) as i16
}

// ---------------- 敌意判定（Stage 1 原样，改为新访问器） ----------------
pub fn is_herbivore(r: u32) -> bool {
    // 【v1.5 parity 根因二号修复】flag-only 直读：TS 侧以 engine.isHerbivoreRace(id) 解析全链
    //   （含 Apollo 食草层 + dynRaces eco 语义：eco='carn' 的草食母种后裔不是猎物——父链遍历无法表达）
    //   后灌 RACE_FLAGS——此位即完全真相，无需内核再走父链。种族集变化时 TS 重灌 + 清 LUT。
    u8_at(OFF_RACE_FLAGS, r as usize) & F_HERBIVORE != 0
}

/// v1.5：清敌意 LUT（种族旗标变化后陈旧条目防护 —— TS 在种族表重灌时调用）
#[no_mangle]
pub extern "C" fn wb_lut_clear() {
    let st = state();
    let lut;
    unsafe {
        lut = *(&raw const LUT_OFF);
    }
    for i in 0..MAX_RACES * MAX_RACES {
        st.arena[lut + i] = 0;
    }
}

/// TBF byte1 位：水生（64）/ 飞行（32）—— 真实种族旗标（区别于 f1 bit32 的「飞行|水生」水域豁免合成位）
#[inline(always)]
pub fn race_aquatic(r: usize) -> bool {
    u8_at(OFF_TBF, r * 2 + 1) & 64 != 0
}
#[inline(always)]
pub fn race_flying(r: usize) -> bool {
    u8_at(OFF_TBF, r * 2 + 1) & 32 != 0
}
/// 单位当前脚下是否水域（JS isEnemy 鲨/鳄分支：isWater(terrain[idx(floor(b.x), floor(b.y)))——越界按 undefined→false）
#[inline(always)]
pub fn slot_in_water(b: usize) -> bool {
    let x = f64_at(OFF_UX, b).floor() as i32;
    let y = f64_at(OFF_UY, b).floor() as i32;
    if x < 0 || y < 0 || x >= W || y >= H {
        return false;
    }
    let t = u8_at(OFF_TERR, (y * W + x) as usize);
    t == T_DEEP || t == T_WATER
}

pub fn is_enemy_full(a: usize, b: usize) -> bool {
    let ra = u32_at(OFF_URACE, a) as usize;
    let rb = u32_at(OFF_URACE, b) as usize;
    let fa = u8_at(OFF_RACE_FLAGS, ra);
    let fb = u8_at(OFF_RACE_FLAGS, rb);
    if fa & F_UNDEAD != 0 && fb & F_UNDEAD != 0 {
        return false;
    }
    if ra == R_ZOMBIE || rb == R_ZOMBIE {
        return ra != rb;
    }
    if ra == R_SKELETON || rb == R_SKELETON {
        return ra != rb;
    }
    if ra == R_WHITEWALKER || rb == R_WHITEWALKER {
        return ra != rb;
    }
    if ra == R_DRAGON || rb == R_DRAGON {
        return ra != rb;
    }
    if ra == R_DEMON || rb == R_DEMON {
        return ra != rb;
    }
    if ra == R_KRAKEN || rb == R_KRAKEN {
        return ra != rb;
    }
    if ra == R_SANDWORM || rb == R_SANDWORM {
        return ra != rb;
    }
    if ra == R_BASILISK || rb == R_BASILISK {
        return ra != rb;
    }
    if fa & F_HOSTILE != 0 && fb & F_CIV != 0 {
        return true;
    }
    if fb & F_HOSTILE != 0 && fa & F_CIV != 0 {
        return true;
    }
    if fa & F_PREDATOR != 0 && is_herbivore(rb as u32) {
        return true;
    }
    if fa & F_PREDATOR != 0 && ra == R_BEAR && fb & F_CIV != 0 {
        return true;
    }
    if ra == R_SCORPION && is_herbivore(rb as u32) {
        return true;
    }
    if ra == R_SNAKE && (is_herbivore(rb as u32) || rb == R_SCORPION) {
        return true;
    }
    // —— v1.5 parity 补齐：#96 Apollo 动物捕食特判（JS isEnemy L3590-3601 位精确；顺序一致）——
    // 鲨鱼：捕食鱼群（isHerbivoreRace 含鱼）与落水的游泳单位（陆行种族在水里就是猎物）
    if ra == R_SHARK && (rb == R_FISH || (!race_aquatic(rb) && !race_flying(rb) && slot_in_water(b))) {
        return true;
    }
    // 北极熊与熊同权：饥饿时也会袭击文明生物（雪原霸主的威慑）
    if fa & F_PREDATOR != 0 && ra == R_POLAR_BEAR && fb & F_CIV != 0 {
        return true;
    }
    // 鳄：水域伏击者——猎物链食草层 + 涉水的文明生物都是它的菜单
    if ra == R_CROCODILE && (is_herbivore(rb as u32) || (!race_aquatic(rb) && !race_flying(rb) && slot_in_water(b))) {
        return true;
    }
    // 猫：只猎小型猎物（兔/鸡/鸭/蛙/鱼），不碰牛象等大块头
    if ra == R_CAT && matches!(rb, R_RABBIT2 | R_CHICKEN | R_DUCK | R_FROG | R_FISH) {
        return true;
    }
    // 猫头鹰：夜行猛禽菜单（兔/蛙/鸭/鸡）
    if ra == R_OWL && matches!(rb, R_RABBIT2 | R_FROG | R_DUCK | R_CHICKEN) {
        return true;
    }
    // 鹰菜单扩容：Apollo 小型猎物入谱（鸭/蛙）
    if ra == R_EAGLE && matches!(rb, R_DUCK | R_FROG) {
        return true;
    }
    let ca = i32_at(OFF_UCIV, a);
    let cb = i32_at(OFF_UCIV, b);
    if ca >= 0 && cb >= 0 && ca != cb {
        return u8_at(OFF_ATWAR, (ca as usize) * MAX_CIVS + cb as usize) != 0;
    }
    false
}

pub fn is_enemy_slot(a: usize, b: usize) -> bool {
    // v1.16.2 万单位快路：同国同种族邻里（村落中的绝大多数邻候选）—— 与 is_enemy_full 逐分支等价：
    // 同种族 ⇒ 亡灵/僵尸/骷髅/巨龙…「ra != rb」分支恒 false、鲨/鳄/猫头鹰等菜单分支恒 false；
    // 无敌对/捕食旗 ⇒ HOSTILE×CIV 与捕食链分支恒 false；同国 ⇒ 战争位图分支不触发 → 恒 false。
    // 旧版每对候选走完 ~15 次种族比较才落到「同国 → false」（万单位压测 is_enemy_full 占内核 14%）。
    let ca0 = i32_at(OFF_UCIV, a);
    let cb0 = i32_at(OFF_UCIV, b);
    if ca0 >= 0 && ca0 == cb0 {
        let ra0 = u32_at(OFF_URACE, a);
        if ra0 == u32_at(OFF_URACE, b) && u8_at(OFF_RACE_FLAGS, ra0 as usize) & (F_HOSTILE | F_PREDATOR) == 0 {
            return false;
        }
    }
    if ca0 < 0 && cb0 < 0 {
        let ra = u32_at(OFF_URACE, a) as usize;
        let rb = u32_at(OFF_URACE, b) as usize;
        // v1.9.0：位置依赖对不进 LUT——鲨/鳄对「陆行非飞行」的敌意取决于 b 是否落水
        //（slot_in_water），首评位置会冻结缓存值（陈旧语义）；此类对绕行直评。
        // 更早的位置无关分支（亡灵/巨龙等）即便命中也由 is_enemy_full 现算——结果恒同，仅少缓存。
        if lut_pos_dep(ra, rb) {
            return is_enemy_full(a, b);
        }
        let key = ra * MAX_RACES + rb;
        match lut_get(key) {
            1 => false,
            2 => true,
            _ => {
                let r = is_enemy_full(a, b);
                lut_set(key, if r { 2 } else { 1 });
                r
            }
        }
    } else {
        is_enemy_full(a, b)
    }
}

/// 位置依赖对判定（与 TS isEnemyFast 的 enemyLutPosDep 成对——两侧读同一套种族表，判定恒同）
#[inline(always)]
pub fn lut_pos_dep(ra: usize, rb: usize) -> bool {
    // 鲨：鱼群/水生/飞行位位置无关；其余陆行 → 落水与否决定敌意
    if ra == R_SHARK && rb != R_FISH && !race_aquatic(rb) && !race_flying(rb) {
        return true;
    }
    // 鳄：食草层（is_herbivore 位独立）位置无关；其余陆行非飞行 → 落水与否
    if ra == R_CROCODILE && !race_aquatic(rb) && !race_flying(rb) && !is_herbivore(rb as u32) {
        return true;
    }
    false
}

static mut LUT_OFF: usize = 0;

fn lut_get(key: usize) -> u8 {
    unsafe {
        let p = &raw const LUT_OFF;
        state().arena[*p + key]
    }
}
fn lut_set(key: usize, v: u8) {
    unsafe {
        let p = &raw mut LUT_OFF;
        let off = *p;
        state().arena[off + key] = v;
    }
}

// ---------------- 导出 ABI ----------------

#[no_mangle]
pub extern "C" fn wb_version() -> u32 {
    17 // v1.16.2【世界扩容 + 万单位容量】：W/H 512×320、TILES 随 W×H、MAX_UNITS 16384、MAX_BLD 4096、MAX_PHY_LIST 16384
       // v1.14.0【神经智能体超级升级】：NeuroCore-2 双隐层——NEUW 段 2048→6144 f64
    //        （ACC@0 STANCE@1408 FBC@2816 FRL@4096；units.rs fwd2 双隐层前向与 neuro.ts fwd2 位等）。
    // v1.13.0【机制内核化 + 战术演化核】：emerge.rs 三通道（wb_senescence_tick / wb_range_tick /
    //        wb_band_scan）+ TACW 战术权重段（flight/stance 头输入调制）+ USCAR/UEXIL 真相列。
    //        段尾追加 195-204（旧段偏移不变）；TS 侧 wb_version 校验与 pack 辅助同步成对更新。
    // v1.10.0【跨路径根因十三】：wb_pack_end 网格改读 BKLX/BKLY tick 顶快照（NaN=新生行不入网格）；
    //        内核 spawn_unit 新行 BKLX/BKLY=NaN（与 TS allocRow 对偶）——网格/桶代际双侧恒 tick 顶
    // v1.9.0：BEACHTX/BEACHTY/BEACHTGT @187-189 + BKLX/BKLY @190-191 + UIDMAP @192 段尾追加
    //        （wb_beach_tick 水生搁浅通道内核化 + 桶懒重建 tick 起点位快照）；
    //        is_enemy_slot 位置依赖对（鲨/鳄 × 陆行非飞行）改绕行 LUT 直评（陈旧缓存语义根除——TS isEnemyFast 成对）
}

// ---------------- v1.8.0 收尸死亡门：内核击杀计数 ----------------
/// 击杀写点统一收口：UDEAD 0→1 跳变时 KDEAD +1（JS unitsReap 读总计数门控全量扫描，
/// 消费后归零；重复置死/行初始化不计 —— 与 JS UnitShell dead setter 的计数语义成对）
#[inline(always)]
pub fn mark_dead(s: usize) {
    if u8_at(OFF_UDEAD, s) == 0 {
        set_u8_at(OFF_UDEAD, s, 1);
        let c = u32_at(OFF_KDEAD, 0);
        set_u32_at(OFF_KDEAD, 0, c.wrapping_add(1));
    }
}

// ---------------- v1.8.0 ACT 事件流正式化：自描述协议表 ----------------
/// 事件协议版本（事件布局变更时 +1；TS act-protocol.ts 成对更新 + boot 校验 + CI ABI 门）
pub const ACT_PROTO_VER: u32 = 1;
/// 全事件表（id, 槽位字节数）——与 units.rs 写方 act_reserve 字节数、wbspatial.ts replayActions
/// 读方偏移严格三方一致。TS 侧 boot 时经 wb_act_schema_* 自描述读出并逐一比对（陈旧 wasm
/// /手改单侧零存活窗口）。字段内布局仍以两侧代码注释为准（协议演进：新事件尾追加 + 版本 +1）。
pub const ACT_SCHEMA: &[(u8, u16)] = &[
    (units::ACT_FX, 76),
    (units::ACT_FX_EVICT, 8),
    (units::ACT_SND, 8),
    (units::ACT_EVT, 48),
    (units::ACT_TOAST, 16),
    (units::ACT_TERRAIN, 8),
    (units::ACT_IGNITE, 8),
    (units::ACT_FIRE_CLEAR, 8),
    (units::ACT_BHP, 16),
    (units::ACT_DMG_ADD, 8),
    (units::ACT_DMG_DEL, 8),
    (units::ACT_CIV, 16),
    (units::ACT_SPAWN, 256),
    (units::ACT_FAM_NEW, 32),
    (units::ACT_FAM_MILE, 16),
    (units::ACT_FAM_ONKILL, 16),
    (units::ACT_BATTLE, 16),
    (units::ACT_WARKILL, 16),
    (units::ACT_ITEM_DEL, 16),
    (units::ACT_CNT, 16),
    (units::ACT_TELEM, 0), // 0 = 变长（kind 子类型决定：decision 104 / flee_end 16 / enemy_gone 12 / kill 16 —— 读方按 kind 切换）
    (units::ACT_CORPSE, 20),
    (units::ACT_BLOOD, 24),
    (units::ACT_WAKE, 8),
];

/// 事件协议版本（TS 侧 boot 与 ACT_PROTO_VER 常量比对）
#[no_mangle]
pub extern "C" fn wb_act_proto() -> u32 {
    ACT_PROTO_VER
}

/// 事件表长度
#[no_mangle]
pub extern "C" fn wb_act_schema_len() -> u32 {
    ACT_SCHEMA.len() as u32
}

/// 第 i 项事件描述：(id << 16) | size —— 自描述读出（TS 零手抄对齐）
#[no_mangle]
pub extern "C" fn wb_act_schema(i: u32) -> u64 {
    let idx = i as usize;
    if idx >= ACT_SCHEMA.len() {
        return u64::MAX;
    }
    ((ACT_SCHEMA[idx].0 as u64) << 16) | ACT_SCHEMA[idx].1 as u64
}

/// v1.8.0：虚拟船位（TBF byte1 bit16 —— packTables 从 raceVirt 表灌入；
/// KB 船门复刻 JS u.boat getter 全语义：UBOATR || (UBOAT && !virt && !cvn2)）
#[inline(always)]
pub fn race_virt(r: usize) -> bool {
    u8_at(OFF_TBF, r * 2 + 1) & 16 != 0
}

/// v1.8.0：收尸换行重定向登记（WBB.moveRow 在列搬移后调用——JS 侧 last.slot = i 的内核镜像；
/// KB 网格候选经 RIDX 解析到对象当前行，与 JS 桶候选读位严格一致）
#[no_mangle]
pub extern "C" fn wb_redirect(from: u32, to: u32) {
    let f = from as usize;
    if f >= MAX_UNITS {
        return;
    }
    set_u32_at(OFF_RIDX, f, to);
}

/// v1.5 诊断仪器：开启/关闭逐 draw 追踪（开启时清零两流计数；关闭保留数据供读取）
#[no_mangle]
pub extern "C" fn wb_trace_ctrl(on: u32) {
    unsafe {
        let p = &raw mut TRACE_ON;
        *p = on;
        if on != 0 {
            let a = &raw mut TRACE_N;
            *a = 0;
            let b = &raw mut TRACEM_N;
            *b = 0;
            let c = &raw mut TRACES_N;
            *c = 0;
            let d = &raw mut TRACEP_N;
            *d = 0;
        }
    }
}

#[no_mangle]
pub extern "C" fn wb_trace_len() -> u32 {
    unsafe {
        let p = &raw const TRACE_N;
        *p as u32
    }
}

#[no_mangle]
pub extern "C" fn wb_tracem_len() -> u32 {
    unsafe {
        let p = &raw const TRACEM_N;
        *p as u32
    }
}

#[no_mangle]
pub extern "C" fn wb_traces_len() -> u32 {
    unsafe {
        let p = &raw const TRACES_N;
        *p as u32
    }
}

#[no_mangle]
pub extern "C" fn wb_tracep_len() -> u32 {
    unsafe {
        let p = &raw const TRACEP_N;
        *p as u32
    }
}

#[no_mangle]
pub extern "C" fn wb_init(bw: u32, bh: u32, max_units: u32) -> u32 {
    if bw == 0 || bh == 0 || bw > 4096 || bh > 4096 || max_units == 0 || max_units as usize > MAX_UNITS {
        return 0;
    }
    let cells = bw as usize * bh as usize;
    let nu = MAX_UNITS;
    let mut off = 0usize;
    let mut offs = [0u32; N_REGIONS];
    macro_rules! place {
        ($id:expr, $bytes:expr) => {{
            offs[$id as usize] = off as u32;
            off += $bytes;
        }};
    }
    // —— 8 字节对齐辅助 ——
    macro_rules! align8 {
        () => {{
            off = (off + 7) & !7;
        }};
    }
    // Stage 1
    align8!();
    place!(OFF_UX, nu * 8);
    place!(OFF_UY, nu * 8);
    place!(OFF_UPANIC, nu * 8);
    place!(OFF_GVALS, GRUDGE_CAP * 8);
    place!(OFF_UCIV, nu * 4);
    place!(OFF_URACE, nu * 4);
    place!(OFF_UID, nu * 4);
    place!(OFF_UCELL, nu * 4);
    place!(OFF_GIDS, GRUDGE_CAP * 4);
    place!(OFF_CELL_START, (cells + 1) * 4);
    place!(OFF_CELL_ITEMS, nu * 4);
    place!(OFF_RACE_FLAGS, MAX_RACES);
    let lut_off = (off + 7) & !7;
    unsafe {
        let p = &raw mut LUT_OFF;
        *p = lut_off;
    }
    off = lut_off + MAX_RACES * MAX_RACES;
    place!(OFF_DYN_PARENT, MAX_RACES * 4);
    place!(OFF_ATWAR, MAX_CIVS * MAX_CIVS);
    place!(OFF_UDEAD, nu);
    place!(OFF_UHASPANIC, nu);
    align8!();
    let res_off = off;
    offs[OFF_RESULT as usize] = res_off as u32;
    off += RESULT_BYTES;
    place!(OFF_CELL_CURSOR, (cells + 1) * 4);
    // Stage 2 单位列
    align8!();
    align8!();
    place!(OFF_UTX, nu * 8);
    align8!();
    place!(OFF_UTY, nu * 8);
    align8!();
    place!(OFF_UHP, nu * 8);
    align8!();
    place!(OFF_UMAXHP, nu * 8);
    align8!();
    place!(OFF_UDMG, nu * 8);
    align8!();
    place!(OFF_USPEED, nu * 8);
    align8!();
    place!(OFF_UAGE, nu * 8);
    align8!();
    place!(OFF_UMAXAGE, nu * 8);
    align8!();
    place!(OFF_UKILLS, nu * 8);
    align8!();
    place!(OFF_UCD, nu * 8);
    align8!();
    place!(OFF_UFD, nu * 8);
    align8!();
    place!(OFF_UBREATH, nu * 8);
    align8!();
    place!(OFF_ULX, nu * 8);
    align8!();
    place!(OFF_ULY, nu * 8);
    align8!();
    place!(OFF_USXK, nu * 8);
    align8!();
    place!(OFF_USYK, nu * 8);
    align8!();
    place!(OFF_USTK, nu * 4);
    align8!();
    place!(OFF_UATK, nu * 8);
    align8!();
    place!(OFF_UCHILL, nu * 8);
    align8!();
    place!(OFF_UFLEET, nu * 8);
    align8!();
    place!(OFF_UBLESS, nu * 8);
    align8!();
    place!(OFF_UCURSE, nu * 8);
    align8!();
    place!(OFF_UFERT, nu * 8);
    align8!();
    place!(OFF_UDETOUR, nu * 8);
    align8!();
    place!(OFF_UHURT, nu * 8);
    align8!();
    place!(OFF_UJOB, nu * 4);
    align8!();
    place!(OFF_UTRAIT, nu * 4);
    align8!();
    place!(OFF_UINF, nu);
    align8!();
    place!(OFF_UFLIP, nu);
    align8!();
    place!(OFF_UPAR, nu);
    align8!();
    place!(OFF_UBOAT, nu);
    align8!();
    place!(OFF_UBTL, nu * 4);
    align8!();
    place!(OFF_UCVN, nu * 4);
    align8!();
    place!(OFF_UARMY, nu * 4);
    align8!();
    place!(OFF_UGEAR, nu * 7 * 4);
    align8!();
    place!(OFF_UGENE, nu * 4 * 8);
    align8!();
    place!(OFF_UFAM, nu * 4);
    align8!();
    place!(OFF_UFGN, nu * 4);
    align8!();
    place!(OFF_UNAME, nu * 32);
    align8!();
    place!(OFF_UGLN, nu * 4);
    align8!();
    place!(OFF_UGIDS, nu * UG_CAP * 4);
    align8!();
    place!(OFF_UGVAL, nu * UG_CAP * 8);
    // 世界网格
    align8!();
    place!(OFF_TERR, TILES);
    align8!();
    place!(OFF_FIREG, TILES);
    align8!();
    place!(OFF_RAD, TILES);
    align8!();
    place!(OFF_ROAD, TILES);
    align8!();
    place!(OFF_BLDK, TILES);
    align8!();
    align8!();
    place!(OFF_OWN, TILES * 2);
    align8!();
    place!(OFF_BIDX, TILES * 4);
    // 文明
    align8!();
    place!(OFF_CIVN, 4);
    align8!();
    place!(OFF_CVPOP, MAX_CIVS * 8);
    align8!();
    place!(OFF_CVHOU, MAX_CIVS * 8);
    align8!();
    place!(OFF_CVGLD, MAX_CIVS * 8);
    align8!();
    place!(OFF_CVCAP, MAX_CIVS * 4);
    align8!();
    place!(OFF_CVAL, MAX_CIVS);
    align8!();
    place!(OFF_CVGOV, MAX_CIVS * 4);
    align8!();
    place!(OFF_CVTECH, MAX_CIVS * 24 * 8);
    align8!();
    place!(OFF_CVDIR, MAX_CIVS);
    align8!();
    place!(OFF_CVPC, MAX_CIVS * 8);
    align8!();
    place!(OFF_CVMKT, MAX_CIVS * 4);
    // 家族
    align8!();
    place!(OFF_FAMN, 4);
    align8!();
    place!(OFF_FMID, MAX_FAM * 4);
    align8!();
    place!(OFF_FMRACE, MAX_FAM * 4);
    align8!();
    place!(OFF_FMNUM, MAX_FAM * 6 * 8);
    align8!();
    place!(OFF_FMSEQ, 4);
    align8!();
    place!(OFF_FMNAME, MAX_FAM * 2 * 2);
    // 建筑
    align8!();
    place!(OFF_BLDN, 4);
    align8!();
    place!(OFF_BLDI, MAX_BLD * 4);
    align8!();
    place!(OFF_BLDXY, MAX_BLD * 2 * 4);
    align8!();
    place!(OFF_BLDC, MAX_BLD * 4);
    align8!();
    place!(OFF_BLDHP, MAX_BLD * 8);
    align8!();
    place!(OFF_BLDDMG, MAX_BLD);
    // 物品
    align8!();
    place!(OFF_ITMN, 4);
    align8!();
    place!(OFF_ITMK, MAX_ITEMS * 4);
    align8!();
    place!(OFF_ITMXY, MAX_ITEMS * 2 * 8);
    // 神经
    align8!();
    place!(OFF_NEUW, 6144 * 8);
    align8!();
    place!(OFF_NCTL, 1);
    // 标量
    align8!();
    place!(OFF_RNGS, 4);
    align8!();
    place!(OFF_TICK, 4);
    align8!();
    place!(OFF_FRAME, 4);
    align8!();
    place!(OFF_PAR, 1);
    align8!();
    place!(OFF_USEQ, 4);
    align8!();
    place!(OFF_EPS, 16 * 8);
    align8!();
    place!(OFF_LAWS, 1);
    align8!();
    place!(OFF_FXP, 1);
    align8!();
    place!(OFF_FXLEN, 4);
    align8!();
    place!(OFF_FXMIN, FXMIN_CAP * 4);
    align8!();
    place!(OFF_FXMINN, 4);
    align8!();
    place!(OFF_WILD, MAX_RACES * 4);
    align8!();
    place!(OFF_GRASS, 8);
    align8!();
    place!(OFF_DAYPH, 8);
    align8!();
    place!(OFF_REPRM, 8);
    align8!();
    place!(OFF_PREY, (PREY_W * PREY_H * 2) as usize);
    align8!();
    place!(OFF_SPB, MAX_RACES * 4 * 8);
    align8!();
    place!(OFF_SPBH, MAX_RACES);
    align8!();
    place!(OFF_TRN, 4);
    align8!();
    place!(OFF_TRDMG, MAX_TRAITS * 8);
    align8!();
    place!(OFF_TRHP, MAX_TRAITS * 8);
    align8!();
    place!(OFF_TRSPD, MAX_TRAITS * 8);
    align8!();
    place!(OFF_TRREG, MAX_TRAITS * 8);
    align8!();
    place!(OFF_TRFL, MAX_TRAITS);
    align8!();
    place!(OFF_CNT, 16 * 8);
    // 动作 / bail / 脏行
    align8!();
    place!(OFF_ACT, ACT_CAP);
    align8!();
    place!(OFF_ACTN, 4);
    align8!();
    place!(OFF_BAILK, 4);
    align8!();
    place!(OFF_BAILS, 4);
    align8!();
    place!(OFF_BAILL, 4);
    align8!();
    place!(OFF_BAILP, 8 * 8);
    align8!();
    place!(OFF_DIRTY, (MAX_UNITS + 7) / 8);
    align8!();
    place!(OFF_DLIST, MAX_UNITS * 4);
    align8!();
    place!(OFF_DLISTN, 4);
    align8!();
    place!(OFF_BATCHR, 8 * 4);
    // 引导表
    align8!();
    place!(OFF_TBR, MAX_RACES * 12 * 8);
    align8!();
    place!(OFF_TBF, MAX_RACES * 2);
    align8!();
    place!(OFF_TBJ, 9 * 5 * 8); // v1.5.1：9 职（+贵族/国王——旧 7 职段使内核 rollJob 掷出分裂）
    align8!();
    place!(OFF_TBI, MAX_ITEMDEFS * 12 * 8);
    align8!();
    place!(OFF_TBIN, 4);
    align8!();
    place!(OFF_FRSTOFF, MAX_RACES * 4);
    align8!();
    place!(OFF_FRSTN, MAX_RACES * 4);
    align8!();
    place!(OFF_FRSTP, 16384);
    align8!();
    place!(OFF_FAMP, 1024);
    align8!();
    place!(OFF_TBT, 16);
    align8!();
    place!(OFF_MLOOT, MAX_RACES);
    align8!();
    place!(OFF_NEUCALL, 3 * 4);
    align8!();
    place!(OFF_COLEN, 1);
    align8!();
    place!(OFF_DMGL, MAX_BLD * 4);
    align8!();
    place!(OFF_DMGN, 4);
    align8!();
    place!(OFF_FIREN, 4);
    align8!();
    place!(OFF_WILDCAP, MAX_RACES * 4);
    align8!();
    place!(OFF_MONCAP, MAX_RACES * 4);
    align8!();
    place!(OFF_MISC, 32 * 4);
    align8!();
    place!(OFF_GUNBM, 4 * 4);
    align8!();
    place!(OFF_BEAMBM, 4 * 4);
    align8!();
    place!(OFF_TBHP, 16 * 8);
    // —— v0.99：物理/大气内核段（末尾追加 —— 旧段偏移全部不变，向后兼容） ——
    place!(OFF_USEP, nu);
    align8!();
    place!(OFF_URAD, nu * 8);
    align8!();
    place!(OFF_ATMCTL, 16 * 8);
    align8!();
    place!(OFF_ATMPS, 8 * 4 * 8);
    align8!();
    place!(OFF_ATMST, 8 * 3 * 8);
    align8!();
    place!(OFF_ATMMOIST, MAX_ATM_CELLS * 4);
    align8!();
    place!(OFF_ATMASH, MAX_ATM_CELLS * 4);
    align8!();
    place!(OFF_ATMSST, MAX_ATM_CELLS * 4);
    align8!();
    place!(OFF_ATMFLOOD, MAX_ATM_CELLS * 4);
    align8!();
    place!(OFF_ATMRAIN, MAX_ATM_CELLS);
    align8!();
    place!(OFF_ATMSCR, MAX_ATM_CELLS * 4);
    align8!();
    place!(OFF_ATMEFF, (MAX_ATM_CELLS + 1) * 4);
    align8!();
    place!(OFF_PHYLIST, (MAX_PHY_LIST + 1) * 4);
    // v1.3.2 Phase 2：列脏位表（u64 × MAX_UNITS）
    align8!();
    place!(OFF_COLMASK, nu * 8);
    // v1.4 Phase 2 续：脏格清单（u32 × cells —— 容量取全格数，永不溢出）+ 计数草稿（u32 × cells）
    align8!();
    place!(OFF_CELLDIRTY, cells * 4);
    align8!();
    place!(OFF_CELLCNT, cells * 4);
    // v1.5：逐 draw 追踪段（诊断仪器 —— 生产恒关；wb_init 只置偏移不初始化内容）
    align8!();
    place!(OFF_TRACE, TRACE_CAP * 4);
    align8!();
    place!(OFF_TRACEM, TRACEM_CAP * 12);
    // v1.5 parity：搁浅计数列（繁衍闸输入；beachedAquaticTick 每拍灌入）
    align8!();
    place!(OFF_UBEACHT, nu * 8);
    // v1.5：扫描结果流（诊断仪器）
    align8!();
    place!(OFF_TRACES, TRACES_CAP * 16);
    // v1.5：post-update 位置流（诊断仪器）
    align8!();
    place!(OFF_TRACEP, TRACEP_CAP * 20);
    // v1.5 parity：季节标量
    align8!();
    place!(OFF_SEASON, 8);
    align8!();
    // v1.5.1 神力通道 + 睡眠链
    place!(OFF_USLEEP, MAX_UNITS as usize);
    align8!();
    place!(OFF_USTASIS, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UHASTE, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UGRAB, MAX_UNITS as usize);
    align8!();
    place!(OFF_DANGN, 4);
    align8!();
    place!(OFF_DANG, 512 * 4 * 8);
    align8!();
    // v1.7.0 SoA 真相列（纯 JS 读写，内核零逻辑——段注册即全部）
    place!(OFF_UBOATR, MAX_UNITS as usize);
    align8!();
    place!(OFF_UGRABN, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UTHRT, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UCVN2, MAX_UNITS as usize * 8);
    // v1.8.0：KB 击退列 + 死亡门标量 + 重定向表（尾追加——旧段偏移不变）
    align8!();
    place!(OFF_UKBCD, MAX_UNITS as usize * 4);
    align8!();
    place!(OFF_KDEAD, 4);
    align8!();
    place!(OFF_RIDX, MAX_UNITS as usize * 4);
    // v1.9.0：beach 通道三真相列 + 桶快照双列 + uid 映射表（尾追加——旧段偏移不变）
    align8!();
    place!(OFF_BEACHTX, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_BEACHTY, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_BEACHTGT, MAX_UNITS as usize * 4);
    align8!();
    place!(OFF_BKLX, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_BKLY, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UIDMAP, MAX_UNITS as usize * 16); // 8192 对 × 8B（key u32 + value u32——开放寻址容量 2×NU，装载因子 ≤50%）
    // v1.9.0：beach 猎物/候选定长缓冲（wasm 内核零动态分配铁律——Vec 增长会 memory.grow → JS 视图 detach）
    align8!();
    place!(OFF_BPREY, 4 + MAX_UNITS as usize * 4);
    align8!();
    place!(OFF_BCAND, 4 + MAX_UNITS as usize * 8 + MAX_UNITS as usize * 4);
    // v1.13.0 emerge.rs：机制内核化段（尾追加——旧段偏移不变）
    align8!();
    place!(OFF_TDMG, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_EMIN, MAX_CIVS * 5 * 8);
    place!(OFF_GOH, MAX_UNITS as usize);
    align8!();
    place!(OFF_BANDID, MAX_UNITS as usize * 4);
    align8!();
    place!(OFF_BANDT, 592);
    align8!();
    place!(OFF_TACW, 512 * 8 * 8);
    align8!();
    place!(OFF_TACCTL, 4);
    align8!();
    place!(OFF_USCAR, MAX_UNITS as usize * 8);
    align8!();
    place!(OFF_UEXIL, MAX_UNITS as usize * 4);
    align8!();
    place!(OFF_BANDSCR, emerge::SCR_I32_TOTAL * 4);

    let mut arena = vec![0u8; off];
    // dyn_parent 全 -1
    let dp = offs[OFF_DYN_PARENT as usize] as usize;
    unsafe {
        for i in 0..MAX_RACES {
            let p = arena.as_mut_ptr().add(dp + i * 4) as *mut i32;
            p.write_unaligned(-1);
        }
    }
    // BIDX 全 -1
    let bi = offs[OFF_BIDX as usize] as usize;
    unsafe {
        for i in 0..TILES {
            let p = arena.as_mut_ptr().add(bi + i * 4) as *mut i32;
            p.write_unaligned(-1);
        }
    }
    // UGEAR 全 -1（Rust 侧默认；pack 会覆盖）
    let ug = offs[OFF_UGEAR as usize] as usize;
    unsafe {
        for i in 0..nu * 7 {
            let p = arena.as_mut_ptr().add(ug + i * 4) as *mut i32;
            p.write_unaligned(-1);
        }
    }

    let st = State {
        bw,
        bh,
        cells: cells as u32,
        n: 0,
        arena,
        offs,
        inited: true,
        live_len: 0,
        pack_len: 0,
        dirty_n: 0,
        bidx_fp: 0,
        bidx_ok: false,
    };
    unsafe {
        let ptr = &raw mut STATE;
        *ptr = Some(st);
    }
    1
}

#[no_mangle]
pub extern "C" fn wb_reset() {
    let st = state();
    st.n = 0;
    let dp = st.offs[OFF_DYN_PARENT as usize] as usize;
    let lut;
    unsafe {
        for i in 0..MAX_RACES {
            let p = st.arena.as_mut_ptr().add(dp + i * 4) as *mut i32;
            p.write_unaligned(-1);
        }
        lut = *(&raw const LUT_OFF);
    }
    for i in 0..MAX_RACES * MAX_RACES {
        st.arena[lut + i] = 0;
    }
    let aw = st.offs[OFF_ATWAR as usize] as usize;
    for i in 0..MAX_CIVS * MAX_CIVS {
        st.arena[aw + i] = 0;
    }
    let cs = st.offs[OFF_CELL_START as usize] as usize;
    unsafe {
        for i in 0..(st.cells as usize + 1) {
            let p = st.arena.as_mut_ptr().add(cs + i * 4) as *mut u32;
            p.write_unaligned(0);
        }
    }
    // v1.4：计数草稿段同步全量清零（cell_start 已清；CELLCNT 若残留计数而脏格清单被清空 → 不变量破）
    {
        let cc0 = st.offs[OFF_CELLCNT as usize] as usize;
        unsafe {
            for i in 0..(st.cells as usize) {
                let p = st.arena.as_mut_ptr().add(cc0 + i * 4) as *mut u32;
                p.write_unaligned(0);
            }
        }
    }
    // Stage 2：批处理相关区域清零（脏表/动作/家族/建筑等由 pack 重建）
    set_i32_at(OFF_ACTN, 0, 0);
    set_i32_at(OFF_DLISTN, 0, 0);
    set_i32_at(OFF_BAILK, 0, 0);
    set_u32_at(OFF_FAMN, 0, 0);
    set_u32_at(OFF_BLDN, 0, 0);
    set_u32_at(OFF_ITMN, 0, 0);
    set_u32_at(OFF_DMGN, 0, 0);
    set_u32_at(OFF_FIREN, 0, 0);
    // v1.4：cell_start 已全量清零 → 脏格清单同步清空（增量状态复位；几余清零不破坏不变量，但复位更干净）
    state().dirty_n = 0;
}

/// pack 完成（Stage 1 兼容）：构建 counting-sort 网格
#[no_mangle]
pub extern "C" fn wb_pack_end(n: u32) {
    let st = state();
    let n = (n as usize).min(MAX_UNITS);
    st.n = n as u32;
    st.pack_len = n as u32;
    st.live_len = n as u32;
    let cells = st.cells as usize;
    let cs = st.offs[OFF_CELL_START as usize] as usize;
    // v1.3（Phase 1 镜像税首刀）：cell 不再由 JS 逐单位灌包——核内现算
    //   （calc_cell 与 JS pack2 旧代码 trunc+clamp 逐字一致，位等不破坏；JS 侧热循环省 1 写 + 分支链）
    // v1.4 Phase 2 续：计数清零稀疏化——上 tick 脏格清单替代全格网清零
    //   （cells = bw×bh 全格网 40960 → 脏格数 ≈ 有效占据格 ~ 数百；不变量建立在纯计数段 CELLCNT 上：
    //    任意格要么恒 0（从未脏过），要么在脏格清单里（下次起点清零）；cell_start 不参与不变量
    //    ——它被前缀和每 tick 全量覆写。清零+计数+前缀结果与旧版全量清零逐字节一致）
    // v1.10.0【跨路径根因十三：网格代际 = tick 起点位】：网格改读 BKLX/BKLY tick 顶快照
    //   （NaN = 快照后出生的新生行——跳过，与 JS 路径「桶建后出生不入桶」语义一致），不再读
    //   UX/UY 现位。病灶：批内核网格在 pack 时点（船预通道后）构建——预通道内 TS 繁衍出生的
    //   新生儿进入网格（js 桶在 tick 顶重建、不含它们）→ wb_physics_tick 同拍分离新生儿而 js
    //   不分离（t144 双胞胎首裂：商队母亲预通道产子 + 弓手兄长 0.032 格对顶推开）；同时预通道
    //   船移使船的格位与 js 桶错位，bail 重打包的网格随批内位移漂移。修复后：网格成员资格恒
    //   tick 顶（与 js 桶恒同），距离仍读 UX/UY 现位（与 js 分离/KB/扫描的现位判定同构）。
    let (bwi, bhi) = (st.bw as i32, st.bh as i32);
    let bkx = st.offs[OFF_BKLX as usize] as usize;
    let bky = st.offs[OFF_BKLY as usize] as usize;
    let cdl = st.offs[OFF_CELLDIRTY as usize] as usize;
    let cc0 = st.offs[OFF_CELLCNT as usize] as usize;
    unsafe {
        for i in 0..st.dirty_n as usize {
            let dc = (st.arena.as_ptr().add(cdl + i * 4) as *const u32).read_unaligned() as usize;
            let p = st.arena.as_mut_ptr().add(cc0 + dc * 4) as *mut u32;
            p.write_unaligned(0);
        }
    }
    let mut ndirty: u32 = 0;
    // v1.8.0：KB 重定向表恒等初始化（网格候选域 0..n；收尸 moveRow 经 wb_redirect 登记 from→to）
    let ridx = st.offs[OFF_RIDX as usize] as usize;
    unsafe {
        for s in 0..n {
            let p = st.arena.as_mut_ptr().add(ridx + s * 4) as *mut u32;
            p.write_unaligned(s as u32);
        }
    }
    for s in 0..n {
        let bx = f64_at(OFF_BKLX, s);
        let by = f64_at(OFF_BKLY, s);
        if bx.is_nan() || by.is_nan() {
            continue; // 本 tick 新生行（快照后出生）——不入网格（js 桶同语义）
        }
        let c = units::calc_cell(bx, by, bwi, bhi) as usize;
        if c >= cells {
            continue;
        }
        unsafe {
            let p = st.arena.as_mut_ptr().add(cc0 + c * 4) as *mut u32;
            let v = p.read_unaligned();
            if v == 0 {
                // 格位由 0 变非零：记入新脏格清单（清单与旧表同段原位重建——读旧阶段已结束；容量 = cells 永不溢出）
                let q = st.arena.as_mut_ptr().add(cdl + ndirty as usize * 4) as *mut u32;
                q.write_unaligned(c as u32);
                ndirty += 1;
            }
            p.write_unaligned(v + 1);
        }
    }
    st.dirty_n = ndirty;
    // 前缀和：读 CELLCNT 全量、写 cell_start（每格无条件覆写——旧版就地变换的同值输出）
    let mut acc = 0u32;
    for i in 0..cells {
        unsafe {
            let cnt_p = st.arena.as_ptr().add(cc0 + i * 4) as *const u32;
            let v = cnt_p.read_unaligned();
            let p = st.arena.as_mut_ptr().add(cs + i * 4) as *mut u32;
            p.write_unaligned(acc);
            acc += v;
        }
    }
    unsafe {
        let p = st.arena.as_mut_ptr().add(cs + cells * 4) as *mut u32;
        p.write_unaligned(acc);
    }
    let cc = st.offs[OFF_CELL_CURSOR as usize] as usize;
    unsafe {
        let src = st.arena.as_ptr().add(cs) as *const u32;
        let dst = st.arena.as_mut_ptr().add(cc) as *mut u32;
        std::ptr::copy_nonoverlapping(src, dst, cells + 1);
    }
    let ci = st.offs[OFF_CELL_ITEMS as usize] as usize;
    let _ = (bkx, bky); // 段基址仅作文档锚点（f64_at 宏内部自取）
    for s in 0..n {
        let bx = f64_at(OFF_BKLX, s);
        let by = f64_at(OFF_BKLY, s);
        if bx.is_nan() || by.is_nan() {
            continue; // 与计数相位同语义：新生行不入网格
        }
        let c = units::calc_cell(bx, by, bwi, bhi) as usize;
        if c >= cells {
            continue;
        }
        unsafe {
            let p = st.arena.as_mut_ptr().add(cc + c * 4) as *mut u32;
            let dst = p.read_unaligned();
            p.write_unaligned(dst + 1);
            let q = st.arena.as_mut_ptr().add(ci + dst as usize * 4) as *mut u32;
            q.write_unaligned(s as u32);
        }
    }
    // Stage 2 pack 尾工：BIDX 重建（tile→建筑行号）
    // v1.4 增量：建筑表指纹（BLDN + BLDI[0..bn] 的 FNV-1a）与上次一致 → 表未变，
    // BIDX 仍正确 → 跳过全量重建（40960 格 -1 填充 + bn 回填 → 摊销 O(bn) 指纹对账）。
    // 建筑表唯一写入面 = TS pack2 灌包（每次 pack_end 前完成）+ reset 清零（BLDN=0 → 指纹必变）。
    let bn = i32_at(OFF_BLDN, 0).max(0) as usize;
    {
        let bldi = st.offs[OFF_BLDI as usize] as usize;
        let mut fp: u64 = 1469598103934665603;
        fp ^= (bn as u64).wrapping_mul(1099511628211);
        unsafe {
            let src = st.arena.as_ptr().add(bldi) as *const i32;
            for r in 0..bn.min(MAX_BLD) {
                fp ^= (src.add(r).read_unaligned() as u32) as u64;
                fp = fp.wrapping_mul(1099511628211);
            }
        }
        if !st.bidx_ok || st.bidx_fp != fp {
            st.bidx_ok = true;
            st.bidx_fp = fp;
            let bidx = st.offs[OFF_BIDX as usize] as usize;
            unsafe {
                for i in 0..TILES {
                    let p = st.arena.as_mut_ptr().add(bidx + i * 4) as *mut i32;
                    p.write_unaligned(-1);
                }
                for r in 0..bn.min(MAX_BLD) {
                    let t = i32_at(OFF_BLDI, r);
                    if t >= 0 && (t as usize) < TILES {
                        let p = st.arena.as_mut_ptr().add(bidx + t as usize * 4) as *mut i32;
                        p.write_unaligned(r as i32);
                    }
                }
            }
        }
    }
    // 脏表 / 动作清零（新 tick 开始）
    set_i32_at(OFF_ACTN, 0, 0);
    set_i32_at(OFF_DLISTN, 0, 0);
    set_i32_at(OFF_BAILK, 0, 0);
    let dirty = st.offs[OFF_DIRTY as usize] as usize;
    for i in 0..(MAX_UNITS + 7) / 8 {
        st.arena[dirty + i] = 0;
    }
    // v1.3.2 Phase 2：列脏位表清零（与 DIRTY 同生命周期；全表清——旧 live_len 可能大于新 n
    // （reap 收缩后），残留位在下次写入前不会被读（dlist 同步清零），但全清免手推零成本）
    let cm = st.offs[OFF_COLMASK as usize] as usize;
    unsafe {
        let p = st.arena.as_mut_ptr().add(cm) as *mut u64;
        for i in 0..MAX_UNITS {
            p.add(i).write_unaligned(0);
        }
    }
}

/// Stage 1 兼容：9 桶扫描（单单位模式——JS 回退路径使用）
#[no_mangle]
pub extern "C" fn wb_scan(slot: u32, cx: i32, cy: i32, contagious: u32, g_len: i32) -> u32 {
    let st = state();
    let s = slot as usize;
    if s >= st.n as usize {
        return 0;
    }
    let bw = st.bw as i32;
    let bh = st.bh as i32;

    let uxx = f64_at(OFF_UX, s);
    let uyy = f64_at(OFF_UY, s);
    let u_civ = i32_at(OFF_UCIV, s);
    let u_race = u32_at(OFF_URACE, s);
    let u_has_panic = u8_at(OFF_UHASPANIC, s);
    let u_panic = f64_at(OFF_UPANIC, s);
    let upanic0 = if u_has_panic != 0 { u_panic } else { 0.0 };
    let has_g = g_len >= 0;
    let gn = if g_len > 0 { g_len as usize } else { 0 };

    let mut enemy: i32 = -1;
    let mut best_d = 7f64;
    let mut enemy_d = 7f64;
    let mut allies = 0u32;
    let mut foes = 0u32;
    let mut panic_n = 0u32;
    let mut overflow = 0i32;
    let mut panic_slots = [0u32; PANIC_CAP];
    let mut panic_vals = [0f64; PANIC_CAP];

    let cs = st.offs[OFF_CELL_START as usize] as usize;
    let ci = st.offs[OFF_CELL_ITEMS as usize] as usize;

    let mut by = cy - 1;
    while by <= cy + 1 {
        if by < 0 || by >= bh {
            by += 1;
            continue;
        }
        let mut bx = cx - 1;
        while bx <= cx + 1 {
            if bx < 0 || bx >= bw {
                bx += 1;
                continue;
            }
            let cell = (by * bw + bx) as usize;
            let (start, end) = unsafe {
                let p1 = st.arena.as_ptr().add(cs + cell * 4) as *const u32;
                let p2 = st.arena.as_ptr().add(cs + (cell + 1) * 4) as *const u32;
                (p1.read_unaligned(), p2.read_unaligned())
            };
            let mut k = start;
            while k < end {
                let o = unsafe {
                    let p = st.arena.as_ptr().add(ci + k as usize * 4) as *const u32;
                    p.read_unaligned()
                } as usize;
                k += 1;
                if u8_at(OFF_UDEAD, o) != 0 || o == s {
                    continue;
                }
                let ddx = f64_at(OFF_UX, o) - uxx;
                let ddy = f64_at(OFF_UY, o) - uyy;
                if is_enemy_slot(s, o) {
                    foes += 1;
                    let d2 = ddx * ddx + ddy * ddy;
                    if !has_g && d2 >= best_d * best_d {
                        continue;
                    }
                    let d = d2.sqrt();
                    let mut wd = d;
                    if has_g {
                        let oid = u32_at(OFF_UID, o);
                        let mut gi: i32 = -1;
                        for t in 0..gn {
                            if i32_at(OFF_GIDS, t) as u32 == oid {
                                gi = t as i32;
                                break;
                            }
                        }
                        if gi >= 0 {
                            let gv = f64_at(OFF_GVALS, gi as usize);
                            wd = d * (1.0 - 0.42 * jsmath::js_min(1.0, gv / 2.0));
                        }
                    }
                    if wd < best_d {
                        best_d = wd;
                        enemy = o as i32;
                        enemy_d = d;
                    }
                } else if if u_civ >= 0 {
                    i32_at(OFF_UCIV, o) == u_civ
                } else {
                    u32_at(OFF_URACE, o) == u_race
                } {
                    allies += 1;
                    if contagious != 0 {
                        let o_has = u8_at(OFF_UHASPANIC, o);
                        let o_panic = if o_has != 0 { f64_at(OFF_UPANIC, o) } else { 0.0 };
                        if o_panic < upanic0 - 0.15 && ddx * ddx + ddy * ddy < 16.0 {
                            let np = jsmath::js_min(1.0, o_panic + upanic0 * 0.4);
                            set_u8_at(OFF_UHASPANIC, o, 1);
                            set_f64_at(OFF_UPANIC, o, np);
                            if (panic_n as usize) < PANIC_CAP {
                                panic_slots[panic_n as usize] = o as u32;
                                panic_vals[panic_n as usize] = np;
                                panic_n += 1;
                            } else {
                                overflow = 1;
                            }
                        }
                    }
                }
            }
            bx += 1;
        }
        by += 1;
    }

    let ro = st.offs[OFF_RESULT as usize] as usize;
    unsafe {
        let rp = st.arena.as_mut_ptr().add(ro) as *mut ScanResult;
        (*rp).enemy_slot = enemy;
        (*rp).overflow = overflow;
        (*rp).best_d = best_d;
        (*rp).enemy_d = enemy_d;
        (*rp).allies = allies;
        (*rp).foes = foes;
        (*rp).panic_n = panic_n;
        (*rp)._pad = 0;
        (*rp).panic_slots = panic_slots;
        (*rp).panic_vals = panic_vals;
    }
    if overflow != 0 {
        return 2;
    }
    1
}

// ---------------- 变异同步（Stage 1 兼容，TS 在变异点调用） ----------------

#[no_mangle]
pub extern "C" fn wb_sync_pos(slot: u32, x: f64, y: f64) {
    let st = state();
    if slot as usize >= st.n as usize {
        return;
    }
    set_f64_at(OFF_UX, slot as usize, x);
    set_f64_at(OFF_UY, slot as usize, y);
}

#[no_mangle]
pub extern "C" fn wb_sync_dead(slot: u32, dead: u32) {
    let st = state();
    if slot as usize >= st.n as usize {
        return;
    }
    set_u8_at(OFF_UDEAD, slot as usize, dead as u8);
}

#[no_mangle]
pub extern "C" fn wb_sync_panic(slot: u32, has: u32, val: f64) {
    let st = state();
    if slot as usize >= st.n as usize {
        return;
    }
    set_u8_at(OFF_UHASPANIC, slot as usize, has as u8);
    set_f64_at(OFF_UPANIC, slot as usize, val);
}

#[no_mangle]
pub extern "C" fn wb_sync_full(slot: u32, id: u32, x: f64, y: f64, civ: i32, race: u32, dead: u32, has_panic: u32, panic: f64) {
    let st = state();
    if slot as usize >= st.n as usize {
        return;
    }
    let s = slot as usize;
    set_u32_at(OFF_UID, s, id);
    set_f64_at(OFF_UX, s, x);
    set_f64_at(OFF_UY, s, y);
    set_i32_at(OFF_UCIV, s, civ);
    set_u32_at(OFF_URACE, s, race);
    set_u8_at(OFF_UDEAD, s, dead as u8);
    set_u8_at(OFF_UHASPANIC, s, has_panic as u8);
    set_f64_at(OFF_UPANIC, s, panic);
}

#[no_mangle]
pub extern "C" fn wb_off(id: u32) -> u32 {
    let st = state();
    st.offs[id as usize]
}

#[no_mangle]
pub extern "C" fn wb_arena_ptr() -> *const u8 {
    let st = state();
    st.arena.as_ptr()
}

#[no_mangle]
pub extern "C" fn wb_max_units() -> u32 {
    MAX_UNITS as u32
}

// ---------------- v1.13.0 诊断仪器：超越函数位等抽查面（CI/开发用） ----------------
/// fd_atan2 直通（诊断：与 V8 Math.atan2 位等性抽查——parity 根因定位用）
#[no_mangle]
pub extern "C" fn wb_test_atan2(y: f64, x: f64) -> f64 {
    jsmath::fd_atan2(y, x)
}
/// fd_sin 直通
#[no_mangle]
pub extern "C" fn wb_test_sin(x: f64) -> f64 {
    jsmath::fd_sin(x)
}
/// fd_cos 直通
#[no_mangle]
pub extern "C" fn wb_test_cos(x: f64) -> f64 {
    jsmath::fd_cos(x)
}
