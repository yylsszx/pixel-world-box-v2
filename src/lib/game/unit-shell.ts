// ════════════════════════════════════════════════════════════════════
// 【性能 v1.4 · Phase 1 第二刀：单位形状稳定化（monomorphic 化）】
// 病灶：单位对象按运行时分支「事后添加」可选字段（food/panic/boat/fam/mount…）→
// V8 hidden class 分裂成多条转移链（实测同屏 3 族形状：58/61/90 槽）→ pack2 热列
// 循环 / writeback / syncAfterUpdate / render 对 u.* 的读写落入 megamorphic
// 内联缓存（字典级速度，热列打包 0.46ms/tick@1200 单位）。
// 处方：所有单位经 makeUnitShell() 出生 —— 一次定型全部 90 槽（缺省 undefined 占位），
// 此后一切赋值（含 writeback 的 undefined 回写）都命中既有槽位，形状永不分裂。
// 三个出生面统一走本模块：engine.spawnUnit / wbspatial ACT_SPAWN 回放 / applySave 归一。
// 位等保证：纯内存布局变化，字段值与 RNG 调用序逐字不变；undefined 槽位的读写语义与
// 「属性缺失」在全部消费点（?? / == null / truthy / in）下等价。
// ════════════════════════════════════════════════════════════════════
import type { Unit } from '@/lib/game/types';

/** 全槽位单位壳（90 字段定型；字段序 = types.ts Unit 接口序，永不变更 —— 形状契约） */
export function makeUnitShell(): Unit {
  return {
    id: 0,
    race: 0,
    civ: -1,
    x: 0, y: 0,
    tx: 0, ty: 0,
    hp: 1,
    maxHp: 1,
    dmg: 1,
    speed: 1,
    age: 0,
    maxAge: 1,
    kills: 0,
    cd: 0,
    trait: null,
    infected: false,
    flip: false,
    name: '',
    hurt: 0,
    kbCd: undefined,
    breath: 0,
    fleeT: undefined,
    parity: 0,
    dead: false,
    lx: undefined, ly: undefined,
    rx: undefined, ry: undefined,
    dpx: undefined, dpy: undefined,
    boat: undefined,
    boatTTL: undefined,
    caravan: undefined,
    wps: undefined,
    job: undefined,
    wep: undefined, mount: undefined, arm: undefined, hlm: undefined, shd: undefined,
    bts: undefined, rng: undefined, amu: undefined, trk: undefined,
    atk: undefined,
    sleep: undefined,
    goHome: undefined,
    goHomeAt: undefined,
    rebirths: undefined,
    gen: undefined,
    beachT: undefined,
    beachTx: undefined, beachTy: undefined,
    beachTargetId: undefined,
    ammo: undefined,
    airCd: undefined,
    homeCarrier: undefined,
    shellCd: undefined,
    shipState: undefined,
    shipTargetId: undefined,
    diveT: undefined,
    tDmg: undefined, tHp: undefined,
    chill: undefined,
    army: undefined,
    _ufl: undefined,
    bless: undefined,
    curse: undefined,
    stasis: undefined,
    haste: undefined,
    food: undefined,
    stk: undefined,
    sxk: undefined, syk: undefined,
    detour: undefined,
    fert: undefined,
    gene: undefined,
    panic: undefined,
    gIds: undefined,
    gVal: undefined,
    fam: undefined,
    fgn: undefined,
    king: undefined,
    grab: undefined,
    thrT: undefined,
    thrVx: undefined, thrVy: undefined,
    thrX0: undefined, thrY0: undefined,
  };
}

/** shell 的键集（读档白名单过滤用；模块加载时定型一次） */
export const UNIT_SHELL_KEYS = Object.keys(makeUnitShell()) as (keyof Unit)[];

/** 读档归一：shell 定型 + 白名单拷贝 + 旧版默认值 —— 与旧 spread 行为等价（boat/boatTTL 补 0），未知字段剔除 */
export function normalizeUnitShell(raw: unknown): Unit {
  const u = makeUnitShell();
  const src = raw as Record<string, unknown>;
  for (const k of UNIT_SHELL_KEYS) {
    const v = src[k as string];
    if (v !== undefined) (u as unknown as Record<string, unknown>)[k as string] = v;
  }
  u.boat = (src.boat as number | undefined) ?? 0; // 旧行为保持：读档 boat 补 0（falsy 语义与 undefined 等价）
  u.boatTTL = (src.boatTTL as number | undefined) ?? 0;
  return u;
}
