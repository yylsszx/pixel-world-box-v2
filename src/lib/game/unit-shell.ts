// ════════════════════════════════════════════════════════════════════
// 【性能 v1.4 · Phase 1 第二刀：单位形状稳定化（monomorphic 化）】
// 【v1.7.0 SoA 终局：镜像字段 → 原型访问器（arena 列即真相）】
// ────────────────────────────────────────────────────────────────────
// v1.4：所有单位经 makeUnitShell() 出生 —— 一次定型全部 90 槽（缺省 undefined 占位），
//   此后一切赋值都命中既有槽位，形状永不分裂。
// v1.7.0：镜像字段（原 pack2 热列/meta 列 + writeback 回写列）改为原型访问器 ——
//   直读直写 unit-store 的 typed array 视图（arena 或 JS 缓冲，同一份代码）。
//   · 读写语义与旧 pack2/writeback 往返逐字段对齐（NaN/MIN/-1/-2 哨兵三态保真）；
//   · 派生列（USEP/URAD/UBOAT 视图/UGRAB 门）由输入字段 setter 就地重算；
//   · 三态哨兵契约：food/detour/chill/bless/curse/fert/stasis/haste/atk/fleeT/
//     lx/ly/sxk/syk/caravan/grabN/thrT ↔ NaN；stk ↔ i32::MIN；job/fam/fgn/army ↔ -1；
//     trait ↔ -2（null 与未知键同折叠 —— 与旧 wasm 路径 writeback 语义一致）；
//   · 基因为稳定身份缓存对象（wholesale 赋值；读时列比对自愈内核 spawn 写入）；
//     就地变异（gene.s = x）不被拦截 —— 唯一写面 engine L15111 已改 wholesale 赋值。
// 位等保证：纯存储层变化，字段值与 RNG 调用序逐字不变。
// ════════════════════════════════════════════════════════════════════
import type { Unit, Gene, ItemKind } from '@/lib/game/types';
import {
  UX, UY, UPANIC, UHASPANIC, UCIV, URACE, UID, UDEAD, UTX, UTY, UHP, UMAXHP,
  UDMG, USPEED, UAGE, UMAXAGE, UKILLS, UCD, UFD, UBREATH, ULX, ULY, USXK, USYK,
  USTK, UATK, UCHILL, UFLEET, UBLESS, UCURSE, UFERT, UDETOUR, UHURT, UJOB, UTRAIT,
  UINF, UFLIP, UPAR, UBOAT, UBOATR, UBTL, UARMY, UGEAR, UFAM, UFGN, UBEACHT,
  USLEEP, USTASIS, UHASTE, UGRAB, UGRABN, UTHRT, UCVN2, UKBCD, raceVirt,
  UBEACHTX, UBEACHTY, UBEACHTGT, USCAR, UEXIL,
  traitKeys, traitIdMap, gearIds, gearIdMap, syncTraitTable,
  allocRow, computeSepRad, computeBoatView, encodeName, decodeName, getGene, setGene, syncGrudge, bumpDeadPending,
} from '@/lib/wasm/unit-store';

/** SoA 访问器单位壳（槽位 + 镜像字段访问器 + 瞬态自有字段） */
export class UnitShell implements Unit {
  /** arena 槽位（= engine.units 数组下标；出生分配，收尸换行时随行搬移） */
  slot: number;

  // ─── 瞬态/非镜像字段（自有属性 —— 单态形状；顺序即 types.ts 接口序，永不变更） ───
  // （v1.8.0：kbCd 迁入 UKBCD@184 列——wb_kb_tick 内核主路径与 JS 回退路径同列真相）
  rx: number | undefined;
  ry: number | undefined;
  dpx: number | undefined;
  dpy: number | undefined;
  wps: number[] | undefined;
  mount: number | undefined;
  trk: ItemKind | null | undefined;
  goHome: number | undefined;
  goHomeAt: number | undefined;
  rebirths: number | undefined;
  gen: number | undefined;
  // （v1.9.0：beachTx/beachTy/beachTargetId 迁入 BEACHTX@187/BEACHTY@188/BEACHTGT@189 列
  //  —— wb_beach_tick 内核主路径与 JS 回退路径同列真相）
  ammo: number | undefined;
  airCd: number | undefined;
  homeCarrier: number | undefined;
  shellCd: number | undefined;
  shipState: number | undefined;
  shipTargetId: number | undefined;
  diveT: number | undefined;
  umbrellaT: number | undefined;
  tDmg: number | undefined;
  tHp: number | undefined;
  _ufl: number | undefined;
  _uflRace: number | undefined;
  gIds: number[] | undefined;
  gVal: number[] | undefined;
  king: boolean | undefined;
  thrVx: number | undefined;
  thrVy: number | undefined;
  thrX0: number | undefined;
  thrY0: number | undefined;

  constructor(slot: number) {
    this.slot = slot;
    allocRow(slot);
  }

  // ─── 镜像字段访问器（热列） ───
  get x(): number { return UX[this.slot]; }
  set x(v: number) { UX[this.slot] = v; }
  get y(): number { return UY[this.slot]; }
  set y(v: number) { UY[this.slot] = v; }
  get tx(): number { return UTX[this.slot]; }
  set tx(v: number) { UTX[this.slot] = v; }
  get ty(): number { return UTY[this.slot]; }
  set ty(v: number) { UTY[this.slot] = v; }
  get hp(): number { return UHP[this.slot]; }
  set hp(v: number) { UHP[this.slot] = v; }
  get cd(): number { return UCD[this.slot]; }
  set cd(v: number) { UCD[this.slot] = v; }
  get age(): number { return UAGE[this.slot]; }
  set age(v: number) { UAGE[this.slot] = v; }
  get hurt(): number { return UHURT[this.slot]; }
  set hurt(v: number) { UHURT[this.slot] = v; }
  get breath(): number { return UBREATH[this.slot]; }
  set breath(v: number) { UBREATH[this.slot] = v; }
  get dead(): boolean { return UDEAD[this.slot] !== 0; }
  set dead(v: boolean) {
    // v1.8.0 死亡门：0↔1 跳变计数（unitsReap 消费后归零——全量扫描死亡门控）
    const s = this.slot;
    const nv = v ? 1 : 0;
    if (nv !== UDEAD[s]) {
      UDEAD[s] = nv;
      bumpDeadPending(nv ? 1 : -1);
    }
    computeSepRad(s);
  }
  get infected(): boolean { return UINF[this.slot] !== 0; }
  set infected(v: boolean) { UINF[this.slot] = v ? 1 : 0; }
  get flip(): boolean { return UFLIP[this.slot] !== 0; }
  set flip(v: boolean) { UFLIP[this.slot] = v ? 1 : 0; }
  get panic(): number | undefined { return UHASPANIC[this.slot] === 1 ? UPANIC[this.slot] : undefined; }
  set panic(v: number | undefined) {
    const s = this.slot;
    if (v != null) { UHASPANIC[s] = 1; UPANIC[s] = v; } else { UHASPANIC[s] = 0; UPANIC[s] = 0; }
  }
  get food(): number | undefined { const v = UFD[this.slot]; return v === v ? v : undefined; }
  set food(v: number | undefined) { UFD[this.slot] = v == null ? NaN : v; }
  get lx(): number | undefined { const v = ULX[this.slot]; return v === v ? v : undefined; }
  set lx(v: number | undefined) { ULX[this.slot] = v == null ? NaN : v; }
  get ly(): number | undefined { const v = ULY[this.slot]; return v === v ? v : undefined; }
  set ly(v: number | undefined) { ULY[this.slot] = v == null ? NaN : v; }
  get beachT(): number { return UBEACHT[this.slot]; }
  set beachT(v: number | undefined) { UBEACHT[this.slot] = v == null ? 0 : v; }
  // v1.9.0：beach 通道三真相列（NaN=undefined / -1=undefined 哨兵折叠 —— 与内核同列读写）
  get beachTx(): number | undefined { const v = UBEACHTX[this.slot]; return v === v ? v : undefined; }
  set beachTx(v: number | undefined) { UBEACHTX[this.slot] = v == null ? NaN : v; }
  get beachTy(): number | undefined { const v = UBEACHTY[this.slot]; return v === v ? v : undefined; }
  set beachTy(v: number | undefined) { UBEACHTY[this.slot] = v == null ? NaN : v; }
  get beachTargetId(): number | undefined { const v = UBEACHTGT[this.slot]; return v >= 0 ? v : undefined; }
  set beachTargetId(v: number | undefined) { UBEACHTGT[this.slot] = v == null || v < 0 ? -1 : v; }
  get sleep(): number | undefined { return USLEEP[this.slot] === 1 ? 1 : undefined; }
  set sleep(v: number | undefined) { USLEEP[this.slot] = v ? 1 : 0; computeSepRad(this.slot); }
  get stasis(): number | undefined { const v = USTASIS[this.slot]; return v === v ? v : undefined; }
  set stasis(v: number | undefined) { USTASIS[this.slot] = v == null ? NaN : v; }
  get haste(): number | undefined { const v = UHASTE[this.slot]; return v === v ? v : undefined; }
  set haste(v: number | undefined) { UHASTE[this.slot] = v == null ? NaN : v; }
  get grab(): number | undefined { const v = UGRABN[this.slot]; return v === v ? v : undefined; }
  set grab(v: number | undefined) {
    const s = this.slot;
    UGRABN[s] = v == null ? NaN : v;
    UGRAB[s] = v != null && v > 0 ? 1 : 0;
    computeSepRad(s);
  }
  get thrT(): number | undefined { const v = UTHRT[this.slot]; return v === v ? v : undefined; }
  set thrT(v: number | undefined) { UTHRT[this.slot] = v == null ? NaN : v; computeSepRad(this.slot); }
  get kbCd(): number | undefined { const v = UKBCD[this.slot]; return v > 0 ? v : undefined; }
  set kbCd(v: number | undefined) { UKBCD[this.slot] = v == null ? 0 : v; }
  // —— v1.13 战创/流亡记忆（真相列 202/203）——
  /** 战创 0..1（0 = 无：重创幸存者的永久伤痕——力量/速度地板折减，岁月疗伤极慢） */
  get scar(): number | undefined { const v = USCAR[this.slot]; return v > 0 ? v : undefined; }
  set scar(v: number | undefined) { USCAR[this.slot] = v == null || v <= 0 ? 0 : v; }
  /** 流亡记忆：出发文明 id（undefined = 无——出走叙事用：流亡者融入新聚落时带出后事） */
  get exileFrom(): number | undefined { const v = UEXIL[this.slot]; return v >= 0 ? v : undefined; }
  set exileFrom(v: number | undefined) { UEXIL[this.slot] = v == null || v < 0 ? -1 : v; }

  // ─── 镜像字段访问器（meta 列） ───
  get id(): number { return UID[this.slot]; }
  set id(v: number) { UID[this.slot] = v; }
  get race(): number { return URACE[this.slot]; }
  set race(v: number) { URACE[this.slot] = v; computeBoatView(this.slot); computeSepRad(this.slot); }
  get civ(): number { return UCIV[this.slot]; }
  set civ(v: number) { UCIV[this.slot] = v; }
  get maxHp(): number { return UMAXHP[this.slot]; }
  set maxHp(v: number) { UMAXHP[this.slot] = v; computeSepRad(this.slot); }
  get dmg(): number { return UDMG[this.slot]; }
  set dmg(v: number) { UDMG[this.slot] = v; }
  get speed(): number { return USPEED[this.slot]; }
  set speed(v: number) { USPEED[this.slot] = v; }
  get maxAge(): number { return UMAXAGE[this.slot]; }
  set maxAge(v: number) { UMAXAGE[this.slot] = v; }
  get kills(): number { return UKILLS[this.slot]; }
  set kills(v: number) { UKILLS[this.slot] = v; }
  get parity(): number { return UPAR[this.slot]; }
  set parity(v: number) { UPAR[this.slot] = v; }
  get job(): number | undefined { const v = UJOB[this.slot]; return v >= 0 ? v : undefined; }
  set job(v: number | undefined) { UJOB[this.slot] = v == null ? -1 : v; }
  get trait(): string | null {
    const t = UTRAIT[this.slot];
    return t >= 0 ? (traitKeys[t] ?? null) : null;
  }
  set trait(v: string | null | undefined) {
    syncTraitTable(); // dynTraits 运行时注入 → 签名门重灌（~100ns，写点稀疏）
    UTRAIT[this.slot] = v != null ? (traitIdMap.get(v) ?? -2) : -2;
    computeSepRad(this.slot);
  }
  get army(): number | undefined { const v = UARMY[this.slot]; return v >= 0 ? v : undefined; }
  set army(v: number | undefined) { UARMY[this.slot] = v == null ? -1 : v; computeSepRad(this.slot); }
  get fam(): number | undefined { const v = UFAM[this.slot]; return v >= 0 ? v : undefined; }
  set fam(v: number | undefined) { UFAM[this.slot] = v == null ? -1 : v; }
  get fgn(): number | undefined { const v = UFGN[this.slot]; return v >= 0 ? v : undefined; }
  set fgn(v: number | undefined) { UFGN[this.slot] = v == null ? -1 : v; }
  /** 真船旗标（JS 真相 UBOATR）+ 内核视图 UBOAT 双读（内核 maybeBoard 直写 UBOAT；
   *  虚拟船行（商队/克拉肯/战机/战舰/航母/轰炸机）恒不出真值 —— 与旧 writeback 语义一致） */
  get boat(): number | undefined {
    const s = this.slot;
    if (UBOATR[s] === 1) return 1;
    return UBOAT[s] === 1 && raceVirt[URACE[s]] === 0 && !(UCVN2[s] > 0) ? 1 : undefined;
  }
  set boat(v: number | undefined) {
    const s = this.slot;
    UBOATR[s] = v ? 1 : 0;
    computeBoatView(s);
    computeSepRad(s);
  }
  get boatTTL(): number | undefined { const v = UBTL[this.slot]; return v > 0 ? v : undefined; }
  set boatTTL(v: number | undefined) { UBTL[this.slot] = v == null ? 0 : v; }
  get caravan(): number | undefined { const v = UCVN2[this.slot]; return v === v ? v : undefined; }
  set caravan(v: number | undefined) { UCVN2[this.slot] = v == null ? NaN : v; computeBoatView(this.slot); computeSepRad(this.slot); }
  get sxk(): number | undefined { const v = USXK[this.slot]; return v === v ? v : undefined; }
  set sxk(v: number | undefined) { USXK[this.slot] = v == null ? NaN : v; }
  get syk(): number | undefined { const v = USYK[this.slot]; return v === v ? v : undefined; }
  set syk(v: number | undefined) { USYK[this.slot] = v == null ? NaN : v; }
  get stk(): number | undefined { const v = USTK[this.slot]; return v === -2147483648 ? undefined : v; }
  set stk(v: number | undefined) { USTK[this.slot] = v == null ? -2147483648 : v; }
  get atk(): number | undefined { const v = UATK[this.slot]; return v === v ? v : undefined; }
  set atk(v: number | undefined) { UATK[this.slot] = v == null ? NaN : v; }
  get chill(): number | undefined { const v = UCHILL[this.slot]; return v === v ? v : undefined; }
  set chill(v: number | undefined) { UCHILL[this.slot] = v == null ? NaN : v; }
  get fleeT(): number | undefined { const v = UFLEET[this.slot]; return v === v ? v : undefined; }
  set fleeT(v: number | undefined) { UFLEET[this.slot] = v == null ? NaN : v; }
  get bless(): number | undefined { const v = UBLESS[this.slot]; return v === v ? v : undefined; }
  set bless(v: number | undefined) { UBLESS[this.slot] = v == null ? NaN : v; }
  get curse(): number | undefined { const v = UCURSE[this.slot]; return v === v ? v : undefined; }
  set curse(v: number | undefined) { UCURSE[this.slot] = v == null ? NaN : v; }
  get fert(): number | undefined { const v = UFERT[this.slot]; return v === v ? v : undefined; }
  set fert(v: number | undefined) { UFERT[this.slot] = v == null ? NaN : v; }
  get detour(): number | undefined { const v = UDETOUR[this.slot]; return v === v ? v : undefined; }
  set detour(v: number | undefined) { UDETOUR[this.slot] = v == null ? NaN : v; }
  get gene(): Gene | undefined { return getGene(this.slot); }
  set gene(g: Gene | undefined) { setGene(this.slot, g); }
  get name(): string { return decodeName(this.slot); }
  set name(v: string) { encodeName(this.slot, v ?? ''); }

  // ─── 装备七槽（id ↔ 字符串；-1 = 空槽 → null —— 与旧 writeback 折叠语义一致） ───
  get wep(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set wep(v: ItemKind | null | undefined) { UGEAR[this.slot * 7] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get arm(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 1]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set arm(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 1] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get hlm(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 2]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set hlm(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 2] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get shd(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 3]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set shd(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 3] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get bts(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 4]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set bts(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 4] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get rng(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 5]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set rng(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 5] = v ? (gearIdMap.get(v) ?? -1) : -1; }
  get amu(): ItemKind | null | undefined { const g = UGEAR[this.slot * 7 + 6]; return g >= 0 ? (gearIds[g] as ItemKind | undefined) ?? null : null; }
  set amu(v: ItemKind | null | undefined) { UGEAR[this.slot * 7 + 6] = v ? (gearIdMap.get(v) ?? -1) : -1; }
}

/** 全槽位单位壳出生（slot = engine.units 目标下标；arena 行同步初始化） */
export function makeUnitShell(slot: number): Unit {
  return new UnitShell(slot);
}

/** v1.7.0 SoA：无行壳（ACT_SPAWN 回放专用 —— 内核 spawn_unit 已写 arena 行且可能已被批循环
 *  同 tick 处理过（年龄/位移/抽签）；allocRow 会清掉该后态。回放只建壳 + 瞬态字段，列即真相。 */
export function makeUnitShellNoRow(slot: number): Unit {
  const u = new UnitShell(-1);
  u.slot = slot;
  return u;
}

/** shell 的键集（读档白名单过滤用；显式全列 —— 访问器字段不在 Object.keys 中） */
export const UNIT_SHELL_KEYS = [
  'id', 'race', 'civ', 'x', 'y', 'tx', 'ty', 'hp', 'maxHp', 'dmg', 'speed', 'age',
  'maxAge', 'kills', 'cd', 'trait', 'infected', 'flip', 'name', 'hurt', 'kbCd',
  'breath', 'fleeT', 'parity', 'dead', 'lx', 'ly', 'rx', 'ry', 'dpx', 'dpy',
  'boat', 'boatTTL', 'caravan', 'wps', 'job', 'wep', 'mount', 'arm', 'hlm', 'shd',
  'bts', 'rng', 'amu', 'trk', 'atk', 'sleep', 'goHome', 'goHomeAt', 'rebirths',
  'gen', 'beachT', 'beachTx', 'beachTy', 'beachTargetId', 'ammo', 'airCd',
  'homeCarrier', 'shellCd', 'shipState', 'shipTargetId', 'diveT', 'tDmg', 'tHp',
  'chill', 'army', '_ufl', '_uflRace', 'bless', 'curse', 'stasis', 'haste', 'food', 'stk',
  'sxk', 'syk', 'detour', 'fert', 'gene', 'panic', 'gIds', 'gVal', 'fam', 'fgn',
  'king', 'grab', 'thrT', 'thrVx', 'thrVy', 'thrX0', 'thrY0', 'umbrellaT',
] as (keyof Unit)[];

/** 读档归一：shell 定型 + 白名单拷贝 + 旧版默认值 —— 与旧 spread 行为等价（boat/boatTTL 补 0），未知字段剔除 */
export function normalizeUnitShell(raw: unknown, slot: number): Unit {
  const u = makeUnitShell(slot);
  const src = raw as Record<string, unknown>;
  for (const k of UNIT_SHELL_KEYS) {
    const v = src[k as string];
    if (v !== undefined) (u as unknown as Record<string, unknown>)[k as string] = v;
  }
  u.boat = (src.boat as number | undefined) ?? 0; // 旧行为保持：读档 boat 补 0（falsy 语义与 undefined 等价）
  u.boatTTL = (src.boatTTL as number | undefined) ?? 0;
  syncGrudgeOf(u); // v1.7.0 SoA：读档血仇列上载（gIds/gVal 保持 JS 数组，列同步显式收口）
  return u;
}

/** v1.7.0 SoA：血仇列同步（gIds/gVal 是 JS 数组语义——push/splice 原地变异无法被 setter 拦截；
 *  变异点显式收口：addGrudge / 年度衰减 / 复仇手刃 / normalizeUnitShell。唯一窄漏斗，全库 4 处） */
export function syncGrudgeOf(u: Unit): void {
  if (u.slot == null) return;
  syncGrudge(u.slot, u.gIds, u.gVal);
}

/** 单位快照 POJO（{...u} spread 的等价物 —— 访问器字段不在 own keys 中，getUnitInfo 等用） */
export function unitSnapshot(u: Unit): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of UNIT_SHELL_KEYS) out[k as string] = (u as unknown as Record<string, unknown>)[k as string];
  out.slot = u.slot;
  return out;
}
