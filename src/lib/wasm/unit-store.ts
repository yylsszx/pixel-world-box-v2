// ════════════════════════════════════════════════════════════════════
// 【v1.7.0 SoA 终局】单位列存储（UnitStore）—— 单位热/meta 列 Rust 常驻
// ════════════════════════════════════════════════════════════════════
// 病灶（#103 遗留池）：JS 单位对象是唯一真相 —— 每 tick 双向镜像搬运
//   pack2 WP_HOT（JS→arena ~35 列全行灌装 ≈0.17ms）+ writeback（arena→JS
//   COLMASK 脏行拷回 ≈0.21ms）+ metaDirty/touchMeta 漏斗（50+ 写点收口）+
//   rowDirty 行级重灌 + 哨兵抽样 + verifyTables 双向对账 —— 合计 ~25% tick
//   预算花在「把同一份数据在两堆内存间搬来搬去」。
// 处方：arena 列即真相。UnitShell（unit-shell.ts）的镜像字段全部改为
//   原型访问器，直读本 store 的 typed array 视图 ——
//   ① wasm 激活：视图绑定在 Rust 线性内存上（读写即达内核，pack2 行段与
//     writeback 整体退役；内核写即刻对 JS 可见，无回写相位）；
//   ② wasm 未激活/回退：同样的列布局落在独立 JS ArrayBuffer 上（访问器
//     代码零分支 —— 两条路径的字段语义由同一份代码保证，parity 由构造成立）。
// 槽位契约：units[i].slot === i（出生分配；reap 换行时 moveRow 原子搬移）。
// 派生列（USEP/URAD/UBOAT 内核视图/UGRAB 门）由各输入字段的 setter 就地
//   重算（写点稀疏；免每 tick 全表扫描）。内核批内写 UDEAD 不回算 USEP——
//   物理内核直读 UDEAD 过滤（v0.99 A3 既有契约，位等不变）。
// ════════════════════════════════════════════════════════════════════
import { RACES, TRAITS } from '@/lib/game/types';
import { ITEM_DEFS } from '@/lib/game/items';

/** 槽位容量（与 rust-core MAX_UNITS 恒等；bindArena 时断言核验） */
export const UNIT_STORE_NU = 4096;

// ─── 列视图（模块级 live binding —— 访问器热路径零间接） ───
export let UX: Float64Array; // OFF_UX=0 x
export let UY: Float64Array; // OFF_UY=1 y
export let UPANIC: Float64Array; // OFF_UPANIC=2 panic 值（配 UHASPANIC 三态）
export let UHASPANIC: Uint8Array; // OFF_UHASPANIC=15
export let UCIV: Int32Array; // OFF_UCIV=4
export let URACE: Uint32Array; // OFF_URACE=5
export let UID: Uint32Array; // OFF_UID=6
export let UCELL: Uint32Array; // OFF_UCELL=7（内核 pack_end 现算）
export let UDEAD: Uint8Array; // OFF_UDEAD=14
export let UTX: Float64Array; // OFF_UTX=18
export let UTY: Float64Array; // OFF_UTY=19
export let UHP: Float64Array; // OFF_UHP=20
export let UMAXHP: Float64Array; // OFF_UMAXHP=21
export let UDMG: Float64Array; // OFF_UDMG=22
export let USPEED: Float64Array; // OFF_USPEED=23
export let UAGE: Float64Array; // OFF_UAGE=24
export let UMAXAGE: Float64Array; // OFF_UMAXAGE=25
export let UKILLS: Float64Array; // OFF_UKILLS=26
export let UCD: Float64Array; // OFF_UCD=27
export let UFD: Float64Array; // OFF_UFD=28 food（NaN=undefined 三态）
export let UBREATH: Float64Array; // OFF_UBREATH=29
export let ULX: Float64Array; // OFF_ULX=30（NaN=undefined）
export let ULY: Float64Array; // OFF_ULY=31
export let USXK: Float64Array; // OFF_USXK=32（NaN=undefined）
export let USYK: Float64Array; // OFF_USYK=33
export let USTK: Int32Array; // OFF_USTK=34（i32::MIN=undefined 哨兵，真 0 保留）
export let UATK: Float64Array; // OFF_UATK=35（NaN=undefined）
export let UCHILL: Float64Array; // OFF_UCHILL=36（NaN=undefined）
export let UFLEET: Float64Array; // OFF_UFLEET=37（NaN=undefined）
export let UBLESS: Float64Array; // OFF_UBLESS=38（NaN=undefined）
export let UCURSE: Float64Array; // OFF_UCURSE=39（NaN=undefined）
export let UFERT: Float64Array; // OFF_UFERT=40（NaN=undefined）
export let UDETOUR: Float64Array; // OFF_UDETOUR=41（NaN=undefined）
export let UHURT: Float64Array; // OFF_UHURT=42（0 默认）
export let UJOB: Int32Array; // OFF_UJOB=43（-1=undefined）
export let UTRAIT: Int32Array; // OFF_UTRAIT=44（-2=null/未知；-1=显式 null 保留区分）
export let UINF: Uint8Array; // OFF_UINF=45
export let UFLIP: Uint8Array; // OFF_UFLIP=46
export let UPAR: Uint8Array; // OFF_UPAR=47
export let UBOAT: Uint8Array; // OFF_UBOAT=48（内核视图 = 真船||虚拟船；内核 maybeBoard/克拉肯倾覆直写）
export let UBOATR: Uint8Array; // OFF_UBOATR=180（真船旗标 —— JS u.boat 真相）
export let UBTL: Int32Array; // OFF_UBTL=49（0=undefined）
export let UARMY: Int32Array; // OFF_UARMY=51（-1=undefined）
export let UGEAR: Int32Array; // OFF_UGEAR=52 ×7（-1=空槽）
export let UGENE: Float64Array; // OFF_UGENE=53 ×4（NaN=undefined）
export let UFAM: Int32Array; // OFF_UFAM=54（-1=undefined）
export let UFGN: Int32Array; // OFF_UFGN=55（-1=undefined）
export let UNAME: Uint8Array; // OFF_UNAME=56 ×32（[31]=字节数）
export let UGLN: Int32Array; // OFF_UGLN=57（-1=undefined；>8 只镜像前 8）
export let UGIDS: Int32Array; // OFF_UGIDS=58 ×8
export let UGVAL: Float64Array; // OFF_UGVAL=59 ×8
export let UBEACHT: Float64Array; // OFF_UBEACHT=170（0 默认）
export let USLEEP: Uint8Array; // OFF_USLEEP=174（0=undefined/falsy）
export let USTASIS: Float64Array; // OFF_USTASIS=175（NaN=undefined）
export let UHASTE: Float64Array; // OFF_UHASTE=176（NaN=undefined）
export let UGRAB: Uint8Array; // OFF_UGRAB=177（>0 门 —— UGRABN 派生）
export let UGRABN: Float64Array; // OFF_UGRABN=181（NaN=undefined —— JS u.grab 真相）
export let UTHRT: Float64Array; // OFF_UTHRT=182（NaN=undefined —— JS u.thrT 真相）
export let UCVN2: Float64Array; // OFF_UCVN2=183（NaN=undefined —— JS u.caravan 真相）
export let UKBCD: Int32Array; // OFF_UKBCD=184（击退冷却；0=无冷却 —— JS u.kbCd 真相；wb_kb_tick 内核主路径 + JS 回退路径同列）
export let UBEACHTX: Float64Array; // OFF_BEACHTX=187（猎游/游走目标 x——NaN=undefined；wb_beach_tick 内核主路径 + JS 回退同列）
export let UBEACHTY: Float64Array; // OFF_BEACHTY=188（同上 y）
export let UBEACHTGT: Int32Array; // OFF_BEACHTGT=189（粘性目标稳定 id；-1=undefined）
export let UBKLX: Float64Array; // OFF_BKLX=190（桶懒重建 tick 起点位快照 x——纯 JS 读写；NaN=本 tick 新生行不入桶）
export let UBKLY: Float64Array; // OFF_BKLY=191（同上 y）
export let USCAR: Float64Array; // OFF_USCAR=202（v1.13 战创 0..1，0 = 无——scarTick 引擎级写 + senescence 内核读/复健写）
export let UEXIL: Int32Array; // OFF_UEXIL=203（v1.13 流亡记忆：出发文明 id，-1 = 无）
export let USEP: Uint8Array; // OFF_USEP=152（可分离 —— setter 派生）
export let URAD: Float64Array; // OFF_URAD=153（碰撞半径 —— setter 派生）

/** 全部按行视图（moveRow 搬移面 + link 拷贝面；顺序无关） */
type RowView = { v: Float64Array | Int32Array | Uint32Array | Uint8Array; stride: number };
let ROW_VIEWS: RowView[] = [];

// ─── 引导表（单一真相源：wbspatial packTables 复用本表，不再各建一份） ───
/** 种族静态三表：flyAq（飞行/水生 → 不可分离）/ rad（碰撞半径）/ virt（虚拟船精灵） */
export let raceFlyAq = new Uint8Array(512);
export let raceRad = new Float64Array(512);
export let raceVirt = new Uint8Array(512);

/** 特质表（TRAITS 键序 → id；dynTraits 运行时注入 → 签名门重灌） */
export let traitKeys: string[] = [];
export const traitIdMap = new Map<string, number>();
let traitSig = '';
/** 装备表（ITEM_DEFS 键序 → id；静态仅首灌） */
export let gearIds: string[] = [];
export const gearIdMap = new Map<string, number>();

export function syncTraitTable(): void {
  const keys = Object.keys(TRAITS);
  const sig = keys.join('|');
  if (sig === traitSig) return;
  traitSig = sig;
  traitKeys = keys;
  traitIdMap.clear();
  keys.forEach((k, i) => traitIdMap.set(k, i));
  // 巨人特质 id 缓存重置（URAD 派生读）
  giantTraitId = traitIdMap.get('giant') ?? -1;
}
let giantTraitId = -1;

function buildGearTable(): void {
  const keys = Object.keys(ITEM_DEFS);
  gearIds = keys;
  keys.forEach((k, i) => gearIdMap.set(k, i));
}

/** 种族静态表版本（任一字节变化递增 —— 派生列全表重算的触发器） */
export let raceTablesVersion = 0;
export function getRaceTablesVersion(): number { return raceTablesVersion; }

/** 种族静态表重建（RACES 键集/精灵变化时；wbspatial packTables 与世界重置调用）。
 *  表变化后既有行的派生列（USEP/URAD/UBOAT 视图）不会自愈（setter 维护只覆盖新写）——
 *  调用方须在版本变化时 recomputeAllDerived() 全表重算（种化/读档是稀疏事件，O(n) 一次性）。 */
export function buildRaceTables(): void {
  const prevFly = raceFlyAq.slice();
  const prevRad = raceRad.slice();
  const prevVirt = raceVirt.slice();
  raceFlyAq.fill(1); // 未知种族 → 不可分离（与 separable 的 !def 分支一致）
  raceRad.fill(0.38);
  raceVirt.fill(0);
  for (const k of Object.keys(RACES)) {
    const id = Number(k);
    if (id < 0 || id >= 512) continue;
    const d = RACES[id];
    if (!d) continue;
    raceFlyAq[id] = d.flying || d.aquatic ? 1 : 0;
    const s = d.sprite;
    raceRad[id] = (s === 'bear' || s === 'camel' || s === 'horse' || s === 'troll' || s === 'ogre' || s === 'kraken' || s === 'sandworm' || s === 'dragon' || s === 'hydra' || s === 'basilisk') ? 0.5
      : s === 'person' ? 0.42
      : (s === 'chicken' || s === 'rabbit' || s === 'fish' || s === 'penguin' || s === 'snake' || s === 'scorpion' || s === 'crab') ? 0.3
      : 0.38;
    if (s === 'kraken' || s === 'plane' || s === 'warship' || s === 'carrier' || s === 'bomber') raceVirt[id] = 1;
  }
  // 变化检测（切片逐字节比对——512×3 字节，~µs 级）
  let changed = false;
  for (let i = 0; i < 512; i++) {
    if (raceFlyAq[i] !== prevFly[i] || raceRad[i] !== prevRad[i] || raceVirt[i] !== prevVirt[i]) { changed = true; break; }
  }
  if (changed) raceTablesVersion++;
}

/** 派生列全表重算（种族表版本变化 / 表初灌后调用；liveN = 当前行数） */
export function recomputeAllDerived(liveN: number): void {
  const n = Math.min(liveN, UNIT_STORE_NU);
  for (let s = 0; s < n; s++) {
    computeBoatView(s);
    computeSepRad(s);
  }
}

// ─── 名字缓存（slot 级；setter 编码 + 内核 spawn 字节变化时 getter 解码） ───
const nameCacheStr: (string | undefined)[] = [];
const nameCacheBytes: (Uint8Array | undefined)[] = [];
const nameEnc = new TextEncoder();
const nameDec = new TextDecoder();

function virtOfSlot(s: number): boolean {
  return raceVirt[URACE[s]] === 1 || UCVN2[s] > 0;
}

/** 内核视图 UBOAT = 真船 || 虚拟船（真船旗标 UBOATR 由 boat setter 维护；unit-shell 访问器调用） */
export function computeBoatView(s: number): void {
  UBOAT[s] = (UBOATR[s] === 1 || virtOfSlot(s)) ? 1 : 0;
}

/** 派生列重算（软分离标志 + 碰撞半径）—— 输入字段 setter 就地调用（v1.3 pack2 逐字对齐） */
export function computeSepRad(s: number): void {
  USEP[s] = (raceFlyAq[URACE[s]] === 0 && UDEAD[s] === 0 && UBOATR[s] === 0
    && !(UCVN2[s] > 0) && !(UGRABN[s] > 0) && !(UTHRT[s] > 0)
    && USLEEP[s] === 0 && UARMY[s] < 0) ? 1 : 0;
  URAD[s] = (UTRAIT[s] >= 0 && UTRAIT[s] === giantTraitId) ? 0.62
    : UMAXHP[s] >= 300 ? 0.62
    : raceRad[URACE[s]];
}

// ─── 双模式绑定 ───
let bound = false;
let arena = false;

export function isArenaBound(): boolean { return bound && arena; }

export interface ArenaViews {
  x: Float64Array; y: Float64Array; panic: Float64Array; hasPanic: Uint8Array;
  civ: Int32Array; race: Uint32Array; id: Uint32Array; cell: Uint32Array; dead: Uint8Array;
  tx: Float64Array; ty: Float64Array; hp: Float64Array; maxHp: Float64Array;
  dmg: Float64Array; speed: Float64Array; age: Float64Array; maxAge: Float64Array;
  kills: Float64Array; cd: Float64Array; fd: Float64Array; breath: Float64Array;
  lx: Float64Array; ly: Float64Array; sxk: Float64Array; syk: Float64Array;
  stk: Int32Array; atk: Float64Array; chill: Float64Array; fleet: Float64Array;
  bless: Float64Array; curse: Float64Array; fert: Float64Array; detour: Float64Array;
  hurt: Float64Array; job: Int32Array; trait: Int32Array; inf: Uint8Array; flip: Uint8Array;
  par: Uint8Array; boat: Uint8Array; boatR: Uint8Array; btl: Int32Array; army: Int32Array;
  gear: Int32Array; gene: Float64Array; fam: Int32Array; fgn: Int32Array;
  name: Uint8Array; gln: Int32Array; gids: Int32Array; gval: Float64Array;
  beachT: Float64Array; sleep: Uint8Array; stasis: Float64Array; haste: Float64Array;
  grab: Uint8Array; grabN: Float64Array; thrT: Float64Array; cvn2: Float64Array;
  sep: Uint8Array; rad: Float64Array; kbcd: Int32Array;
  beachTx: Float64Array; beachTy: Float64Array; beachTgt: Int32Array; bklx: Float64Array; bkly: Float64Array;
  scar: Float64Array; exil: Int32Array;
}

function bindAll(a: ArenaViews, isArena: boolean): void {
  UX = a.x; UY = a.y; UPANIC = a.panic; UHASPANIC = a.hasPanic;
  UCIV = a.civ; URACE = a.race; UID = a.id; UCELL = a.cell; UDEAD = a.dead;
  UTX = a.tx; UTY = a.ty; UHP = a.hp; UMAXHP = a.maxHp; UDMG = a.dmg; USPEED = a.speed;
  UAGE = a.age; UMAXAGE = a.maxAge; UKILLS = a.kills; UCD = a.cd; UFD = a.fd; UBREATH = a.breath;
  ULX = a.lx; ULY = a.ly; USXK = a.sxk; USYK = a.syk; USTK = a.stk; UATK = a.atk;
  UCHILL = a.chill; UFLEET = a.fleet; UBLESS = a.bless; UCURSE = a.curse; UFERT = a.fert;
  UDETOUR = a.detour; UHURT = a.hurt; UJOB = a.job; UTRAIT = a.trait; UINF = a.inf; UFLIP = a.flip;
  UPAR = a.par; UBOAT = a.boat; UBOATR = a.boatR; UBTL = a.btl; UARMY = a.army;
  UGEAR = a.gear; UGENE = a.gene; UFAM = a.fam; UFGN = a.fgn; UNAME = a.name;
  UGLN = a.gln; UGIDS = a.gids; UGVAL = a.gval; UBEACHT = a.beachT; USLEEP = a.sleep;
  USTASIS = a.stasis; UHASTE = a.haste; UGRAB = a.grab; UGRABN = a.grabN; UTHRT = a.thrT; UCVN2 = a.cvn2;
  USEP = a.sep; URAD = a.rad; UKBCD = a.kbcd;
  UBEACHTX = a.beachTx; UBEACHTY = a.beachTy; UBEACHTGT = a.beachTgt; UBKLX = a.bklx; UBKLY = a.bkly;
  USCAR = a.scar; UEXIL = a.exil;
  ROW_VIEWS = [
    { v: UX, stride: 1 }, { v: UY, stride: 1 }, { v: UPANIC, stride: 1 }, { v: UHASPANIC, stride: 1 },
    { v: UCIV, stride: 1 }, { v: URACE, stride: 1 }, { v: UID, stride: 1 }, { v: UCELL, stride: 1 },
    { v: UDEAD, stride: 1 }, { v: UTX, stride: 1 }, { v: UTY, stride: 1 }, { v: UHP, stride: 1 },
    { v: UMAXHP, stride: 1 }, { v: UDMG, stride: 1 }, { v: USPEED, stride: 1 }, { v: UAGE, stride: 1 },
    { v: UMAXAGE, stride: 1 }, { v: UKILLS, stride: 1 }, { v: UCD, stride: 1 }, { v: UFD, stride: 1 },
    { v: UBREATH, stride: 1 }, { v: ULX, stride: 1 }, { v: ULY, stride: 1 }, { v: USXK, stride: 1 },
    { v: USYK, stride: 1 }, { v: USTK, stride: 1 }, { v: UATK, stride: 1 }, { v: UCHILL, stride: 1 },
    { v: UFLEET, stride: 1 }, { v: UBLESS, stride: 1 }, { v: UCURSE, stride: 1 }, { v: UFERT, stride: 1 },
    { v: UDETOUR, stride: 1 }, { v: UHURT, stride: 1 }, { v: UJOB, stride: 1 }, { v: UTRAIT, stride: 1 },
    { v: UINF, stride: 1 }, { v: UFLIP, stride: 1 }, { v: UPAR, stride: 1 }, { v: UBOAT, stride: 1 },
    { v: UBOATR, stride: 1 }, { v: UBTL, stride: 1 }, { v: UARMY, stride: 1 },
    { v: UGEAR, stride: 7 }, { v: UGENE, stride: 4 }, { v: UFAM, stride: 1 }, { v: UFGN, stride: 1 },
    { v: UNAME, stride: 32 }, { v: UGLN, stride: 1 }, { v: UGIDS, stride: 8 }, { v: UGVAL, stride: 8 },
    { v: UBEACHT, stride: 1 }, { v: USLEEP, stride: 1 }, { v: USTASIS, stride: 1 }, { v: UHASTE, stride: 1 },
    { v: UGRAB, stride: 1 }, { v: UGRABN, stride: 1 }, { v: UTHRT, stride: 1 }, { v: UCVN2, stride: 1 },
    { v: USEP, stride: 1 }, { v: URAD, stride: 1 }, { v: UKBCD, stride: 1 },
    { v: UBEACHTX, stride: 1 }, { v: UBEACHTY, stride: 1 }, { v: UBEACHTGT, stride: 1 },
    { v: UBKLX, stride: 1 }, { v: UBKLY, stride: 1 },
    { v: USCAR, stride: 1 }, { v: UEXIL, stride: 1 },
  ];
  bound = true;
  arena = isArena;
}

/** 绑定到 Rust arena（wbspatial.ensureWorld 在 wb_init 后调用；此前若已绑 JS 缓冲则整列上载） */
export function bindArena(a: ArenaViews): void {
  if (a.x.length !== UNIT_STORE_NU) {
    throw new Error(`[unit-store] arena NU=${a.x.length} ≠ TS UNIT_STORE_NU=${UNIT_STORE_NU}（TS/Rust 成对更新契约被破坏）`);
  }
  const hadJs = bound && !arena;
  const src = hadJs ? { x: UX, y: UY, panic: UPANIC, hasPanic: UHASPANIC, civ: UCIV, race: URACE, id: UID, cell: UCELL, dead: UDEAD, tx: UTX, ty: UTY, hp: UHP, maxHp: UMAXHP, dmg: UDMG, speed: USPEED, age: UAGE, maxAge: UMAXAGE, kills: UKILLS, cd: UCD, fd: UFD, breath: UBREATH, lx: ULX, ly: ULY, sxk: USXK, syk: USYK, stk: USTK, atk: UATK, chill: UCHILL, fleet: UFLEET, bless: UBLESS, curse: UCURSE, fert: UFERT, detour: UDETOUR, hurt: UHURT, job: UJOB, trait: UTRAIT, inf: UINF, flip: UFLIP, par: UPAR, boat: UBOAT, boatR: UBOATR, btl: UBTL, army: UARMY, gear: UGEAR, gene: UGENE, fam: UFAM, fgn: UFGN, name: UNAME, gln: UGLN, gids: UGIDS, gval: UGVAL, beachT: UBEACHT, sleep: USLEEP, stasis: USTASIS, haste: UHASTE, grab: UGRAB, grabN: UGRABN, thrT: UTHRT, cvn2: UCVN2, sep: USEP, rad: URAD, kbcd: UKBCD, beachTx: UBEACHTX, beachTy: UBEACHTY, beachTgt: UBEACHTGT, bklx: UBKLX, bkly: UBKLY } as ArenaViews : null;
  bindAll(a, true);
  if (src) {
    // 整列上载（~2MB 一次性 memcpy；此后 JS 缓冲让渡 GC）
    const dst = a;
    (Object.keys(dst) as (keyof ArenaViews)[]).forEach((k) => {
      (dst[k] as Float64Array).set(src[k] as Float64Array);
    });
  }
}

/** 回退绑定：独立 JS ArrayBuffer（与 arena 同布局 —— 访问器代码零分支） */
export function bindJs(): void {
  if (bound && !arena) return; // 已是 JS 模式
  const NU = UNIT_STORE_NU;
  const f64 = (n: number) => new Float64Array(n);
  const i32 = (n: number) => new Int32Array(n);
  const u32 = (n: number) => new Uint32Array(n);
  const u8 = (n: number) => new Uint8Array(n);
  const a: ArenaViews = {
    x: f64(NU), y: f64(NU), panic: f64(NU), hasPanic: u8(NU),
    civ: i32(NU), race: u32(NU), id: u32(NU), cell: u32(NU), dead: u8(NU),
    tx: f64(NU), ty: f64(NU), hp: f64(NU), maxHp: f64(NU), dmg: f64(NU), speed: f64(NU),
    age: f64(NU), maxAge: f64(NU), kills: f64(NU), cd: f64(NU), fd: f64(NU), breath: f64(NU),
    lx: f64(NU), ly: f64(NU), sxk: f64(NU), syk: f64(NU), stk: i32(NU), atk: f64(NU),
    chill: f64(NU), fleet: f64(NU), bless: f64(NU), curse: f64(NU), fert: f64(NU), detour: f64(NU),
    hurt: f64(NU), job: i32(NU), trait: i32(NU), inf: u8(NU), flip: u8(NU),
    par: u8(NU), boat: u8(NU), boatR: u8(NU), btl: i32(NU), army: i32(NU),
    gear: i32(NU * 7), gene: f64(NU * 4), fam: i32(NU), fgn: i32(NU),
    name: u8(NU * 32), gln: i32(NU), gids: i32(NU * 8), gval: f64(NU * 8),
    beachT: f64(NU), sleep: u8(NU), stasis: f64(NU), haste: f64(NU),
    grab: u8(NU), grabN: f64(NU), thrT: f64(NU), cvn2: f64(NU),
    sep: u8(NU), rad: f64(NU), kbcd: i32(NU),
    beachTx: f64(NU), beachTy: f64(NU), beachTgt: i32(NU), bklx: f64(NU), bkly: f64(NU),
    scar: f64(NU), exil: i32(NU),
  };
  bindAll(a, false);
}

function ensureBound(): void {
  if (!bound) bindJs();
}

// ─── 行生命周期 ───

/** 新行初始化（三出生面统一：spawnUnit / ACT_SPAWN 回放 / applySave）——
 *  与 rust spawn_unit 的行复位逐字段对齐（行可能残留上一世界数据） */
export function allocRow(s: number): void {
  ensureBound();
  UID[s] = 0; URACE[s] = 0; UCIV[s] = -1;
  UX[s] = 0; UY[s] = 0; ULX[s] = NaN; ULY[s] = NaN; UTX[s] = 0; UTY[s] = 0;
  UHP[s] = 1; UMAXHP[s] = 1; UDMG[s] = 1; USPEED[s] = 1; UAGE[s] = 0; UMAXAGE[s] = 1;
  UKILLS[s] = 0; UCD[s] = 0; UTRAIT[s] = -2; UJOB[s] = -1; UINF[s] = 0; UFLIP[s] = 0;
  UHURT[s] = 0; UBREATH[s] = 0; UFLEET[s] = NaN; UPAR[s] = 0; UDEAD[s] = 0;
  UFD[s] = NaN; UATK[s] = NaN; UCHILL[s] = NaN; UBLESS[s] = NaN; UCURSE[s] = NaN;
  UFERT[s] = NaN; UDETOUR[s] = NaN; USXK[s] = NaN; USYK[s] = NaN; USTK[s] = -2147483648;
  UBOATR[s] = 0; UBTL[s] = 0; UARMY[s] = -1; UCVN2[s] = NaN; UGRABN[s] = NaN; UTHRT[s] = NaN;
  UHASPANIC[s] = 0; UPANIC[s] = 0; USLEEP[s] = 0; USTASIS[s] = NaN; UHASTE[s] = NaN;
  UBEACHT[s] = 0; UGRAB[s] = 0; UFAM[s] = -1; UFGN[s] = -1; UGLN[s] = -1;
  UKBCD[s] = 0; // v1.8.0：击退冷却归零（新行无冷却）
  UBEACHTX[s] = NaN; UBEACHTY[s] = NaN; UBEACHTGT[s] = -1; // v1.9.0：beach 通道三真相列（新行无目标）
  UBKLX[s] = NaN; UBKLY[s] = NaN; // v1.9.0：桶快照（新行本 tick 不入桶）
  USCAR[s] = 0; UEXIL[s] = -1; // v1.13：战创/流亡记忆（新行无伤痕无流亡）
  UGENE[s * 4] = NaN; UGENE[s * 4 + 1] = NaN; UGENE[s * 4 + 2] = NaN; UGENE[s * 4 + 3] = NaN;
  for (let k = 0; k < 7; k++) UGEAR[s * 7 + k] = -1;
  UNAME[s * 32 + 31] = 0;
  nameCacheStr[s] = undefined;
  nameCacheBytes[s] = undefined;
  geneCache[s] = undefined;
  computeBoatView(s);
  computeSepRad(s);
}

/** v1.7.0 SoA：内核出生行的 JS 列兜底（ACT_SPAWN 回放收口）。
 *  内核 spawn_unit 只写模拟列（位置/属性/基因/名…），不写 JS 真相列（sleep/stasis/haste/
 *  grabN/thrT/cvn2/boatR/beachT）与派生列（USEP/URAD/UBOAT 视图）——旧行残留会污染
 *  （stale USEP=0 → 新生不参与软分离；stale beachT/cvn2 → 繁衍闸/商队语义漂移）。
 *  这些列内核只读不写 → 兜底初始化不会覆盖任何内核后态（若批循环已同 tick 处理过该行）。 */
export function ensureJsRowColumns(s: number): void {
  USLEEP[s] = 0;
  USTASIS[s] = NaN; UHASTE[s] = NaN;
  UGRABN[s] = NaN; UGRAB[s] = 0;
  UTHRT[s] = NaN; UCVN2[s] = NaN;
  UBOATR[s] = 0; UBTL[s] = 0;
  UBEACHT[s] = 0;
  UBEACHTX[s] = NaN; UBEACHTY[s] = NaN; UBEACHTGT[s] = -1; // v1.9.0：beach 真相列同步兜底
  UBKLX[s] = NaN; UBKLY[s] = NaN; // v1.10.0 根因十三：内核出生行同拍不入桶/网格（与内核 spawn_unit 对偶——防御旧档行残留）
  USCAR[s] = 0; UEXIL[s] = -1; // v1.13：战创/流亡记忆兜底（内核出生行不带伤痕与流亡）
  UHASPANIC[s] = 0; UPANIC[s] = 0;
  computeBoatView(s);
  computeSepRad(s);
}

/** 收尸换行（units.pop + units[i] = last 的 arena 侧原子搬移；缓存随行） */
export function moveRow(to: number, from: number): void {
  if (to === from) return;
  const views = ROW_VIEWS;
  for (let c = 0; c < views.length; c++) {
    const { v, stride } = views[c];
    const t = to * stride; const f = from * stride;
    for (let k = 0; k < stride; k++) v[t + k] = v[f + k];
  }
  nameCacheStr[to] = nameCacheStr[from];
  nameCacheBytes[to] = nameCacheBytes[from];
  geneCache[to] = geneCache[from];
}

/** tick 起点 lx/ly 快照（列直读直写 —— 免 n×4 访问器调用） */
export function snapLxly(n: number): void {
  const m = Math.min(n, UNIT_STORE_NU);
  for (let i = 0; i < m; i++) { ULX[i] = UX[i]; ULY[i] = UY[i]; }
}

/** tick 起点桶快照（v1.9.0 桶懒重建源——批内核路径下首个消费者读 tick 起点位桶，
 *  与 JS 路径「主循环首单位时点」代际恒同；NaN 行 = 本 tick 新生，不入桶） */
export function snapBucketSrc(n: number): void {
  const m = Math.min(n, UNIT_STORE_NU);
  for (let i = 0; i < m; i++) { UBKLX[i] = UX[i]; UBKLY[i] = UY[i]; }
}

/** 世界重置：清残留行（新世界 units 全量重灌前，arena 不得带旧数据） */
export function resetRows(n: number): void {
  ensureBound();
  deadPending = 0; // v1.8.0 死亡门：旧世界待收尸计数随行清零
  const m = Math.min(Math.max(n, 1), UNIT_STORE_NU);
  for (let s = 0; s < m; s++) {
    UDEAD[s] = 0; UID[s] = 0; UGLN[s] = -1; UKBCD[s] = 0;
    USCAR[s] = 0; UEXIL[s] = -1; // v1.13：战创/流亡记忆随世界重置
    nameCacheStr[s] = undefined; nameCacheBytes[s] = undefined; geneCache[s] = undefined;
  }
}

// ─── v1.8.0 收尸死亡门：JS 侧待收尸计数（与内核 KDEAD 标量成对；unitsReap 读总量门控全量扫描） ───
let deadPending = 0;
/** JS 侧死亡待收尸计数（dead setter 0→1 跳变 +1 / 1→0 复活 -1） */
export function getDeadPending(): number { return deadPending; }
export function bumpDeadPending(d: number): void { deadPending += d; }
/** 计数归零（unitsReap 消费后 / 世界重置 / 读档重建） */
export function resetDeadPending(): void { deadPending = 0; }
/** 读档重建（V3 二进制列直灌后：按 UDEAD 列实测回填——存档中夹带的待收尸死行） */
export function recountDeadPending(n: number): void {
  let c = 0;
  const m = Math.min(n, UNIT_STORE_NU);
  for (let s = 0; s < m; s++) if (UDEAD[s] !== 0) c++;
  deadPending = c;
}

// ─── 血仇列同步（gIds/gVal 保持 JS 数组语义；变异点显式收口 —— 唯一窄漏斗） ───
export function syncGrudge(s: number, ids: number[] | undefined, vals: number[] | undefined): void {
  if (ids == null || ids.length <= 0) {
    UGLN[s] = -1;
    return;
  }
  const len = ids.length;
  UGLN[s] = len;
  const cap = len < 8 ? len : 8;
  for (let k = 0; k < cap; k++) {
    UGIDS[s * 8 + k] = ids[k];
    UGVAL[s * 8 + k] = vals?.[k] ?? 1;
  }
}

// ─── 名字编解码（slot 级缓存；内核 spawn 写字节 → getter 字节比对检出） ───
export function encodeName(s: number, str: string): void {
  const b = nameEnc.encode(str);
  const len = b.length < 31 ? b.length : 31;
  UNAME.set(b.subarray(0, len), s * 32);
  UNAME[s * 32 + 31] = len;
  nameCacheStr[s] = str;
  nameCacheBytes[s] = b;
}

export function decodeName(s: number): string {
  const len = UNAME[s * 32 + 31];
  if (len <= 0) return nameCacheStr[s] ?? '';
  const base = s * 32;
  // 快路径：缓存命中（字节比对 ≤31 —— 内核 spawn 写名是唯一的非 setter 写面）
  const cached = nameCacheBytes[s];
  if (cached !== undefined && cached.length === len) {
    let hit = true;
    for (let k = 0; k < len; k++) {
      if (UNAME[base + k] !== cached[k]) { hit = false; break; }
    }
    if (hit) return nameCacheStr[s] as string;
  }
  const str = nameDec.decode(UNAME.subarray(base, base + len));
  nameCacheStr[s] = str;
  nameCacheBytes[s] = UNAME.slice(base, base + len);
  return str;
}

// ─── 基因缓存（稳定对象身份；wholesale 赋值走 setGene，读时列比对自愈） ───
export interface Gene { s: number; d: number; h: number; r: number }
const geneCache: (Gene | undefined)[] = [];

export function getGene(s: number): Gene | undefined {
  const b = s * 4;
  const gs = UGENE[b];
  if (Number.isNaN(gs)) return undefined;
  let g = geneCache[s];
  if (g === undefined || g.s !== gs || g.d !== UGENE[b + 1] || g.h !== UGENE[b + 2] || g.r !== UGENE[b + 3]) {
    g = { s: gs, d: UGENE[b + 1], h: UGENE[b + 2], r: UGENE[b + 3] };
    geneCache[s] = g;
  }
  return g;
}

export function setGene(s: number, g: Gene | undefined): void {
  const b = s * 4;
  if (g == null) {
    UGENE[b] = NaN; UGENE[b + 1] = NaN; UGENE[b + 2] = NaN; UGENE[b + 3] = NaN;
    geneCache[s] = undefined;
    return;
  }
  UGENE[b] = g.s; UGENE[b + 1] = g.d; UGENE[b + 2] = g.h; UGENE[b + 3] = g.r;
  geneCache[s] = { s: g.s, d: g.d, h: g.h, r: g.r };
}

// ─── 模块初始化（表构建 + JS 模式惰性绑定） ───
buildRaceTables();
buildGearTable();
syncTraitTable();
