// ============ WbSpatial — Rust WASM 空间内核桥接（Task 45-a Stage 1） ============
// 位精确加速 engine.ts 的 9 桶敌我扫描（isEnemyFast 画像占 tick 的 ~20%，11M 次/tick）。
//
// 架构：raw C ABI（rust-core/ → public/wasm/wbcore.wasm）+ 单 arena TypedArray 视图直写。
//   · TS 永远是世界真态的唯一持有者；WASM 只持有扫描所需的 SoA 镜像
//   · pack（rebuildBuckets 内）→ scan（updateUnit 扫描环）→ sync（变异点回写）
//   · 位精确保证：迭代序 = JS 桶序（稳定 counting sort）；f64 逐运算对齐（Rust 侧 js_min
//     已实现 Math.min 的 NaN 传染语义）；扫描环零 RNG
//   · 任何异常 / 超限（种族≥512 / 桶格>4096 / 血仇>32 / 恐慌传染溢出）→ 回退 JS 原路径
//
// 内存布局与偏移编号必须与 rust-core/src/lib.rs 的 OFF_* 常量一一对齐。
import type { GameEngine } from '@/lib/game/engine';
import type { Effect } from '@/lib/game/types';
import { RACES } from '@/lib/game/types';
import { W, H } from '@/lib/game/constants';
import type { Unit } from '@/lib/game/types';
import { bindTacArena } from '@/lib/game/tac-core';

// wasm 资产地址（Task 78）：GitHub Pages 等子路径托管下必须带 basePath 前缀，
// 否则 fetch('/wasm/…') 会打到站点根而 404 → 批内核静默降级 JS 路径（性能腰斩）。
// NEXT_PUBLIC_BASE_PATH 由 next.config.ts 在静态导出时内联（dev/standalone 下为空）。
const WB_WASM_URL = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/wasm/wbcore.wasm`;

// arena 段编号（与 Rust OFF_* 一致；仅列出 TS 侧建视图需要的段）
const OFF_UX = 0;
const OFF_UY = 1;
const OFF_UPANIC = 2;
const OFF_GVALS = 3;
const OFF_UCIV = 4;
const OFF_URACE = 5;
const OFF_UID = 6;
const OFF_UCELL = 7;
const OFF_GIDS = 8;
const OFF_RACE_FLAGS = 11;
const OFF_DYN_PARENT = 12;
const OFF_ATWAR = 13;
const OFF_UDEAD = 14;
const OFF_UHASPANIC = 15;
const OFF_RESULT = 16;

const MAX_RACES = 512;
const MAX_CIVS = 64;
const GRUDGE_CAP = 32;
const RESULT_BYTES = 424; // repr(C)：40 + [u32;32]=128 → 168（8 对齐，无填充）+ [f64;32]=256

// ScanResult（#[repr(C)]）字段偏移
const R_ENEMY_I = 0; // i32 enemy_slot（溢出标志在 +4，仅 Rust 侧用）
const R_BEST_F = 8; // f64 best_d → enemy_d（连续两 f64）
const R_ALLIES_U = 24; // u32 allies → foes → panicN（连续三 u32）
const R_SLOTS_U = 40; // [u32; 32]（40+128=168，天然 8 对齐无填充）
const R_VALS_F = 168; // [f64; 32]

interface WbExports {
  memory: WebAssembly.Memory;
  wb_version(): number;
  wb_init(bw: number, bh: number, maxUnits: number): number;
  wb_reset(): void;
  wb_pack_end(n: number): void;
  wb_scan(slot: number, cx: number, cy: number, contagious: number, gLen: number): number;
  wb_sync_pos(slot: number, x: number, y: number): void;
  wb_sync_dead(slot: number, dead: number): void;
  wb_sync_panic(slot: number, has: number, val: number): void;
  wb_sync_full(slot: number, id: number, x: number, y: number, civ: number, race: number, dead: number, hasPanic: number, panic: number): void;
  wb_off(id: number): number;
  wb_arena_ptr(): number;
  wb_max_units(): number;
}

export interface ScanOut {
  enemySlot: number;
  bestD: number;
  enemyD: number;
  allies: number;
  foes: number;
  panicN: number;
  /** 传染目标（units 数组下标，与引擎 this.units[slot] 对应） */
  panicSlots: Uint32Array;
  panicVals: Float64Array;
}

/** 种族标志位（与 Rust F_* 一致） */
const F_HOSTILE = 1;
const F_CIV = 2;
const F_UNDEAD = 4;
const F_PREDATOR = 8;
const F_HERBIVORE = 16;

class WbSpatial {
  /** WASM 实例化 + 世界尺寸匹配完成 */
  ready = false;
  /** 加载失败（缺文件 / 实例化错误）→ 永久回退 JS */
  failed = false;
  /** 用户开关（wb_wasm，默认开） */
  enabled = typeof localStorage === 'undefined' ? true : localStorage.getItem('wb_wasm') !== '0';
  /** 运行统计（QA / 性能 HUD 用） */
  stats = { packMs: 0, packs: 0, scanCalls: 0, scanMs: 0, fallbacks: 0 };

  private ex: WbExports | null = null;
  private bootPromise: Promise<boolean> | null = null;
  private slots = new Map<Unit, number>();
  private bw = -1;
  private bh = -1;
  private raceCount = -1;
  private nu = 0;

  // arena 视图（worldInit 后有效）
  private vUx!: Float64Array;
  private vUy!: Float64Array;
  private vUPanic!: Float64Array;
  private vGVals!: Float64Array;
  private vUciv!: Int32Array;
  private vUrace!: Uint32Array;
  private vUid!: Uint32Array;
  private vUcell!: Uint32Array;
  private vGIds!: Int32Array;
  private vRaceFlags!: Uint8Array;
  private vDynParent!: Int32Array;
  private vAtWar!: Uint8Array;
  private vUdead!: Uint8Array;
  private vUHasPanic!: Uint8Array;
  // v1.10.0：桶快照双列（独立实例的自身 arena——wb_pack_end 网格构建读 BKLX/BKLY；
  //   Stage 1 扫描镜像模式在 pack 时点以现位填充，语义与旧版 live 网格零变化）
  private vBklx!: Float64Array;
  private vBkly!: Float64Array;
  private resI!: Int32Array;
  private resF!: Float64Array;
  private resU!: Uint32Array;
  private resSlots!: Uint32Array;
  private resVals!: Float64Array;

  /** 引擎每 tick 调用：WASM 路径是否可用 */
  active(): boolean {
    return this.enabled && this.ready && !this.failed;
  }

  setEnabled(v: boolean): void {
    this.enabled = v;
    if (typeof localStorage !== 'undefined') localStorage.setItem('wb_wasm', v ? '1' : '0');
  }

  /** 加载（幂等；bytes 供 bun 基准直灌，浏览器走 fetch；带 bytes 可救活失败态） */
  async boot(bytes?: Uint8Array): Promise<boolean> {
    if (this.ready) return true;
    if (!bytes && (this.bootPromise !== null || this.failed)) return this.bootPromise ?? false;
    this.failed = false;
    const p = (async () => {
      try {
        const buf = bytes ?? new Uint8Array(await (await fetch(WB_WASM_URL)).arrayBuffer());
        const result = (await WebAssembly.instantiate(buf, {})) as WebAssembly.Instance | { instance: WebAssembly.Instance };
        const inst: WebAssembly.Instance = result instanceof WebAssembly.Instance ? result : result.instance;
        const ex = inst.exports as unknown as WbExports;
        if (ex.wb_version() < 1) throw new Error(`wbcore version mismatch`); // v2 向后兼容（scan ABI 不变）
        this.ex = ex;
        this.ready = true;
      } catch (e) {
        this.failed = true;
        console.warn('[wbcore] WASM 空间内核加载失败，永久回退 JS 扫描路径', e);
      }
      return this.ready;
    })();
    this.bootPromise = p;
    return p;
  }

  /** 世界重置（generate / applySave）：LUT / 父种链 / 战争位图清空，种族标志缓存重建 */
  onWorldReset(engine: GameEngine): void {
    if (!this.active() || !this.ensureWorld(engine)) return;
    this.ex!.wb_reset();
    this.raceCount = -1; // 动态种族 ID 复用 → 标志缓存必须随世界重建
  }

  /** 造物工坊：种族定义原地编辑（hostile/isCiv/undead/predator 标志位变化）后强制重建标志缓存。
   *  raceCount 缓存只在 RACES 键数变化时重建——原地改标志位不会触发，必须显式失效。 */
  invalidateRaceFlags(): void {
    this.raceCount = -1;
  }


  private ensureWorld(engine: GameEngine): boolean {
    if (!this.active() || !this.ex) return false;
    if (this.bw === engine.bw && this.bh === engine.bh && this.nu > 0) return true;
    const ex = this.ex;
    if (engine.civs.length > MAX_CIVS) {
      this.failed = true;
      return false;
    }
    if (ex.wb_init(engine.bw, engine.bh, ex.wb_max_units()) !== 1) {
      this.failed = true;
      return false;
    }
    const mem = ex.memory.buffer;
    const base = ex.wb_arena_ptr();
    const at = (id: number) => base + ex.wb_off(id);
    const NU = ex.wb_max_units();
    this.nu = NU;
    this.vUx = new Float64Array(mem, at(OFF_UX), NU);
    this.vUy = new Float64Array(mem, at(OFF_UY), NU);
    this.vUPanic = new Float64Array(mem, at(OFF_UPANIC), NU);
    this.vGVals = new Float64Array(mem, at(OFF_GVALS), GRUDGE_CAP);
    this.vUciv = new Int32Array(mem, at(OFF_UCIV), NU);
    this.vUrace = new Uint32Array(mem, at(OFF_URACE), NU);
    this.vUid = new Uint32Array(mem, at(OFF_UID), NU);
    this.vUcell = new Uint32Array(mem, at(OFF_UCELL), NU);
    this.vGIds = new Int32Array(mem, at(OFF_GIDS), GRUDGE_CAP);
    this.vRaceFlags = new Uint8Array(mem, at(OFF_RACE_FLAGS), MAX_RACES);
    this.vDynParent = new Int32Array(mem, at(OFF_DYN_PARENT), MAX_RACES);
    this.vAtWar = new Uint8Array(mem, at(OFF_ATWAR), MAX_CIVS * MAX_CIVS);
    this.vUdead = new Uint8Array(mem, at(OFF_UDEAD), NU);
    this.vUHasPanic = new Uint8Array(mem, at(OFF_UHASPANIC), NU);
    this.vBklx = new Float64Array(mem, at(190), NU); // OFF_BKLX（v1.10.0）
    this.vBkly = new Float64Array(mem, at(191), NU); // OFF_BKLY（v1.10.0）
    const res = at(OFF_RESULT);
    this.resI = new Int32Array(mem, res + R_ENEMY_I, 1);
    this.resF = new Float64Array(mem, res + R_BEST_F, 2);
    this.resU = new Uint32Array(mem, res + R_ALLIES_U, 3);
    this.resSlots = new Uint32Array(mem, res + R_SLOTS_U, GRUDGE_CAP);
    this.resVals = new Float64Array(mem, res + R_VALS_F, GRUDGE_CAP);
    void RESULT_BYTES;
    this.bw = engine.bw;
    this.bh = engine.bh;
    return true;
  }

  /** 每 tick 打包（rebuildBuckets 尾部调用）：单位 SoA 镜像 + 网格 counting-sort */
  pack(engine: GameEngine): void {
    if (!this.ensureWorld(engine)) return;
    const t0 = performance.now();
    const ex = this.ex!;
    const units = engine.units;
    const n = units.length;
    if (n > this.nu) {
      this.failed = true; // 单位数超内核行位上限（v1.16.2：16384——引擎生态上限内不会发生）
      return;
    }
    // —— 种族标志缓存（RACES 仅在种化时增长；世界重置时重建） ——
    const raceKeys = Object.keys(RACES);
    if (raceKeys.length !== this.raceCount) {
      this.vRaceFlags.fill(0);
      for (const k of raceKeys) {
        const id = Number(k);
        if (id >= MAX_RACES) continue;
        const d = (RACES as Record<number, { hostile?: boolean; isCiv?: boolean; undead?: boolean; predator?: boolean; flying?: boolean }>)[id];
        if (!d) continue;
        let f = 0;
        if (d.hostile) f |= F_HOSTILE;
        if (d.isCiv) f |= F_CIV;
        if (d.undead) f |= F_UNDEAD;
        if (d.predator) f |= F_PREDATOR;
        // 【v1.5 parity 根因二号修复】草食位以引擎谓词为单一真相源 —— 旧硬编码列表缺 Apollo 全库食草层
        //   （牛44/鸭46/猴48/山羊49/象50/斑马52/袋鼠54/蛙58——17 新动物在内核里不是猎物，捕食链全面错位）
        if (engine.isHerbivoreRace(id)) f |= F_HERBIVORE;
        if (d.flying) f |= 32; // 飞行位：rust 地形伤害豁免读 f1 bit32（units.rs 水伤害检查）—— 之前漏写导致巨龙/天使在批内核下被“溺水”
        this.vRaceFlags[id] = f;
      }
      this.raceCount = raceKeys.length;
    }
    // —— 动态种族父链（每 tick 重镜；种化事件罕见但写入廉价） ——
    this.vDynParent.fill(-1);
    for (const [id, d] of engine.dynRaces) {
      if (id >= 0 && id < MAX_RACES) this.vDynParent[id] = d.parent;
    }
    // —— 战争位图（rel < -20 即交战；与 atWar() 同判据） ——
    this.vAtWar.fill(0);
    for (const [k, v] of engine.rel) {
      if (v >= -20) continue;
      const dash = k.indexOf('-');
      const a = +k.slice(0, dash);
      const b = +k.slice(dash + 1);
      if (a >= 0 && a < MAX_CIVS && b >= 0 && b < MAX_CIVS) {
        this.vAtWar[a * MAX_CIVS + b] = 1;
        this.vAtWar[b * MAX_CIVS + a] = 1;
      }
    }
    // —— 单位镜像（cell 公式与 rebuildBuckets 逐字符一致：|0 截断 + 双向 clamp） ——
    const slots = this.slots;
    slots.clear();
    const bw = engine.bw;
    const maxX = bw - 1;
    const maxY = engine.bh - 1;
    const vUx = this.vUx;
    const vUy = this.vUy;
    const vUciv = this.vUciv;
    const vUrace = this.vUrace;
    const vUid = this.vUid;
    const vUcell = this.vUcell;
    const vUdead = this.vUdead;
    const vUHasPanic = this.vUHasPanic;
    const vUPanic = this.vUPanic;
    const vBklx = this.vBklx;
    const vBkly = this.vBkly;
    for (let i = 0; i < n; i++) {
      const u = units[i];
      slots.set(u, i);
      vUx[i] = u.x;
      vUy[i] = u.y;
      vBklx[i] = u.x; // v1.10.0：wb_pack_end 网格构建改读 BKLX/BKLY——Stage 1 以现位填充（与旧版 live 网格零变化）
      vBkly[i] = u.y;
      vUciv[i] = u.civ;
      const rc = u.race;
      if (rc >= MAX_RACES) {
        this.failed = true; // 种族 ID 超界（动态种化远达不到）→ 永久回退
        return;
      }
      vUrace[i] = rc;
      vUid[i] = u.id;
      vUdead[i] = u.dead ? 1 : 0;
      const p = u.panic;
      if (p != null) {
        vUHasPanic[i] = 1;
        vUPanic[i] = p;
      } else {
        vUHasPanic[i] = 0;
        vUPanic[i] = 0;
      }
      let cx = (u.x / 4) | 0;
      let cy = (u.y / 4) | 0;
      if (cx > maxX) cx = maxX;
      else if (cx < 0) cx = 0;
      if (cy > maxY) cy = maxY;
      else if (cy < 0) cy = 0;
      vUcell[i] = cy * bw + cx;
    }
    ex.wb_pack_end(n);
    const t1 = performance.now();
    this.stats.packs++;
    this.stats.packMs = this.stats.packMs * 0.9 + (t1 - t0) * 0.1;
  }

  /**
   * 9 桶扫描（updateUnit 扫描环替代）。
   * 返回 null = 本次回退 JS 原路径（超限/溢出/未打包）。
   */
  scan(engine: GameEngine, u: Unit, contagious: boolean, cx: number, cy: number): ScanOut | null {
    void engine;
    const ex = this.ex;
    if (!ex) return null;
    const slot = this.slots.get(u);
    if (slot === undefined) return null;
    // 扫描者行自刷新：前导 panic 衰减 / 任何前段变异兜底（JS 读的是活对象）
    this.vUx[slot] = u.x;
    this.vUy[slot] = u.y;
    this.vUciv[slot] = u.civ;
    this.vUrace[slot] = u.race;
    this.vUid[slot] = u.id;
    this.vUdead[slot] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) {
      this.vUHasPanic[slot] = 1;
      this.vUPanic[slot] = p;
    } else {
      this.vUHasPanic[slot] = 0;
      this.vUPanic[slot] = 0;
    }
    // 血仇缓冲（扫描者的 gIds/gVal 活读；-1 = null/undefined 允许视野粗筛早跳）
    const g = u.gIds;
    let gLen = -1;
    if (g != null) {
      gLen = g.length;
      if (gLen > GRUDGE_CAP) {
        this.stats.fallbacks++;
        return null;
      }
      for (let i = 0; i < gLen; i++) {
        this.vGIds[i] = g[i];
        this.vGVals[i] = u.gVal?.[i] ?? 1;
      }
    }
    const t0 = performance.now();
    const rc = ex.wb_scan(slot, cx, cy, contagious ? 1 : 0, gLen);
    const t1 = performance.now();
    this.stats.scanCalls++;
    this.stats.scanMs = this.stats.scanMs * 0.9 + (t1 - t0) * 0.1;
    if (rc !== 1) {
      this.stats.fallbacks++;
      return null; // 0 参数非法 / 2 恐慌传染溢出 → JS 环重算保位精确
    }
    return {
      enemySlot: this.resI[0],
      bestD: this.resF[0],
      enemyD: this.resF[1],
      allies: this.resU[0],
      foes: this.resU[1],
      panicN: this.resU[2],
      panicSlots: this.resSlots,
      panicVals: this.resVals,
    };
  }

  /** unitsTick 每单位更新后收口：位置 / 死亡 / 恐恐慌回写镜像 */
  syncAfterUpdate(u: Unit): void {
    if (!this.ready) return;
    const slot = this.slots.get(u);
    if (slot === undefined) return;
    this.vUx[slot] = u.x;
    this.vUy[slot] = u.y;
    this.vUdead[slot] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) {
      this.vUHasPanic[slot] = 1;
      this.vUPanic[slot] = p;
    } else {
      this.vUHasPanic[slot] = 0;
      this.vUPanic[slot] = 0;
    }
  }

  /** 战斗中击杀敌人（enemy.dead = true 处调用） */
  syncDead(u: Unit): void {
    if (!this.ready) return;
    const slot = this.slots.get(u);
    if (slot === undefined) return;
    this.vUdead[slot] = u.dead ? 1 : 0;
  }

  /** 恐慌外源变异（witnessDeath 目击者） */
  syncPanic(u: Unit): void {
    if (!this.ready) return;
    const slot = this.slots.get(u);
    if (slot === undefined) return;
    const p = u.panic;
    if (p != null) {
      this.vUHasPanic[slot] = 1;
      this.vUPanic[slot] = p;
    } else {
      this.vUHasPanic[slot] = 0;
      this.vUPanic[slot] = 0;
    }
  }

  /** 复合变异全行同步（zombify 原地变种族/阵营） */
  syncFull(u: Unit): void {
    if (!this.ready) return;
    const slot = this.slots.get(u);
    if (slot === undefined) return;
    this.vUx[slot] = u.x;
    this.vUy[slot] = u.y;
    this.vUciv[slot] = u.civ;
    this.vUrace[slot] = u.race;
    this.vUid[slot] = u.id;
    this.vUdead[slot] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) {
      this.vUHasPanic[slot] = 1;
      this.vUPanic[slot] = p;
    } else {
      this.vUHasPanic[slot] = 0;
      this.vUPanic[slot] = 0;
    }
  }
}

export const WB = new WbSpatial();

// QA 调试钩子：window.__wb.wasm 读取器의数据源（gameStore __wb 消费）
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__wbWasmCore = WB;
}

// ════════════════════════════════════════════════════════════════════
// ═══ Stage 2：unitsTick 全量批处理桥接（wbbatch 协议） ═══
// ════════════════════════════════════════════════════════════════════
// Rust 侧执行 updateUnit/moveUnit/spawnUnit/updateBoat/战斗树/职业AI/繁衍/拾取，
// 视觉与播报以动作流回放，模拟态以镜像+动作双轨同步；稀疏复杂路径 bail 给 JS 接力。
// RNG（mulberry32）状态驻留 arena —— 双向同步保证流位精确。

import { ITEM_DEFS, SLOT_ORDER } from '@/lib/game/items';
import { JOBS, TRAITS, BUILDING_DEFS } from '@/lib/game/types';
import { FIRST } from '@/lib/game/names';
import { makeUnitShell, makeUnitShellNoRow } from '@/lib/game/unit-shell'; // v1.7.0：ACT_SPAWN 出生面（无行壳——内核行即真相）
import { collectDecision, collectFleeEnd, collectEnemyGone, collectKill, collectorStats } from '@/lib/game/online/collector';
import { neuroStats, neuroHeadsSnapshot } from '@/lib/game/neuro';
import { ep as getEp } from '@/lib/game/engineParams';
import * as USTORE from '@/lib/wasm/unit-store'; // v1.7.0 SoA：单位列存储（arena/JS 双模式；访问器真相层）
import { ensureJsRowColumns } from '@/lib/wasm/unit-store';
import { moveRow as storeMoveRow } from '@/lib/wasm/unit-store';
import { verifyActProtocol, ACT_SIZE } from '@/lib/wasm/act-protocol'; // v1.8.0 P2.1：事件流协议表（boot 校验 + 读方游标驱动）

// —— 区域 id（与 lib.rs 对齐；仅 v2 新增）——
const OFF_UTX = 18, OFF_UTY = 19, OFF_UHP = 20, OFF_UMAXHP = 21, OFF_UDMG = 22, OFF_USPEED = 23;
const OFF_UAGE = 24, OFF_UMAXAGE = 25, OFF_UKILLS = 26, OFF_UCD = 27, OFF_UFD = 28, OFF_UBREATH = 29;
const OFF_ULX = 30, OFF_ULY = 31, OFF_USXK = 32, OFF_USYK = 33, OFF_USTK = 34, OFF_UATK = 35;
const OFF_UCHILL = 36, OFF_UFLEET = 37, OFF_UBLESS = 38, OFF_UCURSE = 39, OFF_UFERT = 40, OFF_UDETOUR = 41, OFF_UHURT = 42;
const OFF_UJOB = 43, OFF_UTRAIT = 44, OFF_UINF = 45, OFF_UFLIP = 46, OFF_UPAR = 47, OFF_UBOAT = 48;
const OFF_UBTL = 49, OFF_UCVN = 50, OFF_UARMY = 51, OFF_UGEAR = 52, OFF_UGENE = 53, OFF_UFAM = 54, OFF_UFGN = 55;
const OFF_UNAME = 56, OFF_UGLN = 57, OFF_UGIDS = 58, OFF_UGVAL = 59;
const OFF_TERR = 60, OFF_FIREG = 61, OFF_RAD = 62, OFF_ROAD = 63, OFF_BLDK = 64, OFF_OWN = 65;
const OFF_CIVN = 67, OFF_CVPOP = 68, OFF_CVHOU = 69, OFF_CVGLD = 70, OFF_CVCAP = 71, OFF_CVAL = 72, OFF_CVGOV = 73;
const OFF_CVTECH = 74, OFF_CVDIR = 75, OFF_CVPC = 76, OFF_CVMKT = 77;
const OFF_FAMN = 78, OFF_FMID = 79, OFF_FMRACE = 80, OFF_FMNUM = 81, OFF_FMSEQ = 82, OFF_FMNAME = 83;
const OFF_BLDN = 84, OFF_BLDI = 85, OFF_BLDXY = 86, OFF_BLDC = 87, OFF_BLDHP = 88, OFF_BLDDMG = 89;
const OFF_ITMN = 90, OFF_ITMK = 91, OFF_ITMXY = 92;
const OFF_NEUW = 93, OFF_NCTL = 94;
const OFF_RNGS = 95, OFF_TICK = 96, OFF_FRAME = 97, OFF_PAR = 98, OFF_USEQ = 99;
const OFF_EPS = 100, OFF_LAWS = 101, OFF_FXP = 102, OFF_FXLEN = 103, OFF_FXMIN = 104, OFF_FXMINN = 105;
const OFF_WILD = 106, OFF_GRASS = 107, OFF_DAYPH = 108, OFF_REPRM = 109, OFF_PREY = 110;
const OFF_SPB = 111, OFF_SPBH = 112, OFF_TRN = 113, OFF_TRDMG = 114, OFF_TRHP = 115, OFF_TRSPD = 116, OFF_TRREG = 117, OFF_TRFL = 118;
const OFF_CNT = 119;
const OFF_ACT = 120, OFF_ACTN = 121, OFF_BAILK = 122, OFF_BAILS = 123, OFF_BAILL = 124, OFF_BAILP = 125;
const OFF_DIRTY = 126, OFF_DLIST = 127, OFF_DLISTN = 128, OFF_BATCHR = 129;
const OFF_TBR = 130, OFF_TBF = 131, OFF_TBJ = 132, OFF_TBI = 133, OFF_TBIN = 134;
const OFF_FRSTOFF = 135, OFF_FRSTN = 136, OFF_FRSTP = 137, OFF_FAMP = 138, OFF_TBT = 139, OFF_MLOOT = 140;
const OFF_NEUCALL = 141, OFF_COLEN = 142, OFF_DMGL = 143, OFF_DMGN = 144, OFF_FIREN = 145;
// v1.5.1 神力通道 + 睡眠链（wb_version 9 段表尾追加）
const OFF_USLEEP = 174, OFF_USTASIS = 175, OFF_UHASTE = 176, OFF_UGRAB = 177, OFF_DANGN = 178, OFF_DANG = 179;
// v1.13.0 emerge.rs：#111/#112 机制内核化 + 战术演化核（wb_version 15 段表尾追加）
const OFF_TDMG = 195, OFF_EMIN = 196, OFF_GOH = 197, OFF_BANDID = 198, OFF_BANDT = 199;
const OFF_TACW = 200, OFF_TACCTL = 201, OFF_USCAR = 202, OFF_UEXIL = 203, OFF_BANDSCR = 204;
const OFF_WILDCAP = 146, OFF_MONCAP = 147, OFF_MISC = 148, OFF_TBHP = 149, OFF_GUNBM = 150, OFF_BEAMBM = 151;
// —— v0.99 性能内核段（与 rust-core/src/lib.rs 末尾追加段一一对应；旧段偏移不变） ——
const OFF_USEP = 152, OFF_URAD = 153;
const OFF_ATMCTL = 154, OFF_ATMPS = 155, OFF_ATMST = 156;
const OFF_ATMMOIST = 157, OFF_ATMASH = 158, OFF_ATMSST = 159, OFF_ATMFLOOD = 160, OFF_ATMRAIN = 161, OFF_ATMSCR = 162, OFF_ATMEFF = 163;
const OFF_PHYLIST = 164;
// v1.3.2 Phase 2：列级脏位表（u64/行；位分配与 rust-core/src/lib.rs mark_col 位表一一对齐）
// 低 32 位热列：0=x 1=y 2=panic 3=dead 4=civ 5=race 6=tx 7=ty 8=hp 9=cd 10=age 11=maxHp 12=dmg
//   13=speed 14=kills 15=food 16=breath 17=lx 18=ly 19=hurt 20=inf 21=flip 22=chill 23=detour
//   24=sxk 25=syk 26=stk 27=atk 28=fleeT 29=bless 30=curse 31=fert
// 高 32 位 meta：32=job 33=trait 34=boat 35=army 36=gear 37=gene 38=fam 39=fgn 40=name 41=grudge 42=maxAge
const OFF_COLMASK = 165;
const MAX_ATM_CELLS = 4096;
const MAX_PHY_LIST = 8192;

const TILES = W * H; // v1.16.2：随世界尺寸（512×320 = 163840，与 rust-core TILES 成对）
const MAX_FAM = 4096, MAX_BLD = 4096, MAX_ITEMS2 = 256, MAX_TRAITS2 = 32, MAX_ITEMDEFS = 128; // v1.6.1：家族表 256→4096（与 rust MAX_FAM 成对；段尺寸随扩——boom 世界 9.4k tick 实测 512 不够）
/** 涌现特质注册预算：wasm 特质镜像表 MAX_TRAITS2(32) 槽 − 基础特质(types.ts 12 键)。
 *  历史上限 24 会让 TRAITS 总键数达 36 > 32 → packTables 溢出 → 批内核永久回退 JS 路径
 *  （实测 units 段 1.4ms → 6.2ms，吞吐 ×0.23 —— 长跑世界静默半速的根因）。
 *  引擎两处发明门 + applySave 老档调共用此常量；若 types.ts 增基础特质键须同步扣减。 */
export const WB_MAX_DYN_TRAITS = MAX_TRAITS2 - 12;

// —— Task 50：pack2 分段截面位（bail 分级重打包）——
// GRIDS=6 网格 bulk 拷贝 / WAR=战争位图+dynRaces / CIV=文明表 / FAM=家族表 / BLD=建筑表+damagedSet
// ITEM=物品表 / SCAL=标量+rng+eps+laws+fx 队列+wild+prey+speciesBase / HOT=单位热行+cell / META=单位 meta 行
export const WP_GRIDS = 1, WP_WAR = 2, WP_CIV = 4, WP_FAM = 8, WP_BLD = 16, WP_ITEM = 32;
export const WP_SCAL = 64, WP_HOT = 128, WP_META = 256;
export const WP_ALL = 511;

// —— 动作 opcode（与 units.rs 一致）——
const ACT_FX = 1, ACT_FX_EVICT = 2, ACT_SND = 3, ACT_EVT = 4, ACT_TOAST = 5, ACT_TERRAIN = 6;
const ACT_IGNITE = 7, ACT_FIRE_CLEAR = 8, ACT_BHP = 9, ACT_DMG_ADD = 10, ACT_DMG_DEL = 11, ACT_CIV = 12;
const ACT_SPAWN = 13, ACT_FAM_NEW = 14, ACT_FAM_MILE = 15, ACT_FAM_ONKILL = 16, ACT_BATTLE = 17;
const ACT_WARKILL = 18, ACT_ITEM_DEL = 19, ACT_CNT = 20, ACT_TELEM = 21, ACT_CORPSE = 22, ACT_BLOOD = 23; const ACT_WAKE = 24;

const FX_KINDS = ['', 'bless', 'curse', 'water', 'hammer', 'hit', 'spawn', 'skull', 'explosion', 'blood', 'dmg', 'heart', 'coin', 'dust', 'tsunami', 'fireball', 'arrow', 'bullet', 'laser', 'frost']; // v1.5.1 +frost（凝滞冻尘）
const TXTS = ['', '吞噬', '石化', '毒', '闪'];
const EVTS: Record<number, (p: ActReader) => void> = {};
const SNDS = ['', 'place', 'coin'];

// ep 键序（与 units.rs EP_* 一致）
const EP_KEYS = ['pop.reproMul', 'eco.regrowBase', 'eco.grazeRate', 'fire.spreadMul', 'fire.damage', 'war.declareRate', 'war.tensionDecay', 'war.milPressure', 'evo.mutationRate', 'social.panicDecay', 'social.panicRout', 'social.grudgeDecay', 'nature.quakeStress', 'nature.stormRate', 'nature.erosionRate'];

interface WbExports2 extends WbExports {
  wb_units_batch(from: number, limit: number): number;
  wb_grow(n: number): void;
  /** v0.99 A2：大气场一步（灰烬/蒸发/平流/降雨/洪水）→ 效果格数 */
  wb_atm_step(): number;
  /** v0.99 A3：软分离一步（镜像网格互推 + 移动清单）→ 互推对数 */
  wb_physics_tick(): number;
  /** v1.8.0 A4：受击击退一步（收尸后；n = 压缩后存活行数）→ 击退单位数 */
  wb_kb_tick(n: number): number;
  /** v1.9.0：水生搁浅通道一步（每 tick；n = 当前 units.length）→ 处理行数（含跳过） */
  wb_beach_tick(n: number): number;
  /** v1.13.0：个体盛衰一步（每 40 tick；n = 当前 units.length）→ 处理行数 */
  wb_senescence_tick(n: number): number;
  /** v1.13.0：聚落引力圈一步（每 30 tick；EMIN/GOH 已预打包）→ 牵引数 */
  wb_range_tick(n: number): number;
  /** v1.13.0：游群扫描（每 120 tick；零 rng）→ 游群者总数（产出 BANDID/BANDT） */
  wb_band_scan(n: number): number;
  /** v1.13.0：BANDSCR 段 i32 容量（TS 侧断言用） */
  wb_bandscr_i32(): number;
  /** v1.8.0：收尸换行重定向登记（WBB.moveRow 列搬移后调用——JS 侧 last.slot = i 的内核镜像） */
  wb_redirect(from: number, to: number): void;
  /** v1.8.0 ACT 事件流正式化：自描述协议表（boot/CI 漂移检测） */
  wb_act_proto(): number;
  wb_act_schema_len(): number;
  wb_act_schema(i: number): number;
}

class ActReader {
  constructor(private a: Uint8Array, private dv: DataView, private base: number, public cur: number) {}
  u8(): number { return this.a[this.cur++]; }
  i32(): number { const v = this.dv.getInt32(this.base + this.cur, true); this.cur += 4; return v; }
  u32(): number { const v = this.dv.getUint32(this.base + this.cur, true); this.cur += 4; return v; }
  f64(): number { const v = this.dv.getFloat64(this.base + this.cur, true); this.cur += 8; return v; }
  skip(n: number): void { this.cur += n; }
  bytes(n: number): Uint8Array { const out = this.a.slice(this.cur, this.cur + n); this.cur += n; return out; }
}

interface WbUnitRowViews {
  tx: Float64Array; ty: Float64Array; hp: Float64Array; maxHp: Float64Array; dmg: Float64Array; speed: Float64Array;
  age: Float64Array; maxAge: Float64Array; kills: Float64Array; cd: Float64Array; fd: Float64Array; breath: Float64Array;
  lx: Float64Array; ly: Float64Array; sxk: Float64Array; syk: Float64Array; stk: Int32Array; atk: Float64Array;
  chill: Float64Array; fleet: Float64Array; bless: Float64Array; curse: Float64Array; fert: Float64Array; detour: Float64Array; hurt: Float64Array;
  job: Int32Array; trait: Int32Array; inf: Uint8Array; flip: Uint8Array; par: Uint8Array; boat: Uint8Array;
  btl: Int32Array; cvn: Int32Array; army: Int32Array; gear: Int32Array; gene: Float64Array; fam: Int32Array; fgn: Int32Array;
  name: Uint8Array; gln: Int32Array; gids: Int32Array; gval: Float64Array;  stasis: Float64Array; haste: Float64Array;
}

export interface BatchResult {
  code: number; // 1 完成 / 2 bail / 3 动作溢出（JS 接管剩余）
  slot: number; // bail 单位下标
  kind: number; // bail 类型
  data: Float64Array; // BAILP 8×f64
}

/** 【性能 v75】fx 虚拟队列的轻量特效种类集（模块级驻留 —— 免每 tick 新建 Set） */
const FX_MINOR_KINDS = new Set(['dmg', 'hit', 'smoke', 'spawn', 'heart', 'skull', 'arrow', 'coin', 'blood', 'dust', 'bullet']);
export { FX_MINOR_KINDS }; // 【性能 v1.4】fx() 出生面 e.minor 定型引用（与扫描面同一集合 —— frost 不在内，位等）

/** Stage 2 批处理桥接（独立实例/独立内存；Stage 1 WB 保留为 JS 回退扫描） */
class WbBatch {
  ready = false;
  failed = false;
  batchReady = false; // 表格已灌 + 至少一次全量 pack 完成
  /** v1.10.0【跨路径根因十三】：本 tick 桶快照（BKLX/BKLY）已拍时点（tickCount；-1 = 未拍）。
   *  常规流：engine.tick() 顶拍摄（船预通道前——js 路径 L4104 桶重建同代际）；
   *  兵器冷启动/重试启动边角（tick 顶时 batchReady 尚 false）：pack2 首次进门补拍
   *  （拍在预通道后——仅首个批 tick 的过渡语义，下 tick 起恢复 tick 顶）。 */
  bkSnapTick = -1;
  /** v1.10.0：拍桶快照（幂等门：每 tick 至多一次；正常由 engine.tick() 顶调用） */
  snapBuckets(engine: GameEngine): void {
    if (this.bkSnapTick === engine.tickCount) return;
    this.bkSnapTick = engine.tickCount;
    USTORE.snapBucketSrc(engine.units.length);
  }
  /** 【性能修复 v74】bail 风暴自动恢复：旧版 guard 触发即 failed=true 永久回退 JS 路径
   *  （实测模拟吞吐直接砍半，且无任何自愈途径 —— 长会话带海军/商队的世界几乎必然触发）。
   *  现改为「冷却后重试 + 指数退避」：600 → 1200 → 2400 → 4800 tick 封顶；
   *  连续 1800 tick 稳定批处理则清零退避。结构性失败（镜像超限/表异常）仍保持永久回退。 */
  failStreak = 0;
  retryAtTick = -1;
  goodStreak = 0;
  /** guard 触发时登记冷却（由 unitsTick 调用；不直接改 failed —— 调用方已置位） */
  scheduleRetry(nowTick: number): void {
    this.retryAtTick = nowTick + Math.min(4800, 600 * (1 << Math.min(3, this.failStreak)));
    this.failStreak++;
    this.goodStreak = 0;
  }
  /** 到期重试：重置 failed 并强制全量 meta 重灌（镜像可能与 JS 态漂移了一整个冷却期）。
   *  返回 true 表示本次 unitsTick 应重新尝试批路径（pack2 会重建镜像）。 */
  retryDue(nowTick: number): boolean {
    if (!this.failed || !this.ready || !this.enabledCheck() || this.retryAtTick < 0 || nowTick < this.retryAtTick) return false;
    this.failed = false;
    this.retryAtTick = -1;
    // v1.7.0 SoA：metaDirty/rowDirty 漏斗已退役（访问器直写 arena，行永新鲜）
    return true;
  }
  /** 一轮完整批处理无 guard 触发 → 退避计数衰减（连续稳定 1800 tick ≈ 2 分钟游戏后彻底清零） */
  noteGood(): void {
    if (this.failStreak > 0 && ++this.goodStreak >= 1800) { this.failStreak = 0; this.goodStreak = 0; }
  }
  // ══ v1.7.0 SoA 终局：镜像机制退役 ══
  // 旧 metaDirty/wildDirty/spbDirty/rowDirty 四漏斗 + 哨兵抽样 + verifyTables 双向对账全部删除 ——
  // 单位热/meta 列由 UnitShell 访问器直写 arena（wasm 即真相，无回写相位）；
  // wild/spb 表改为「初灌一次 + JS 写点写透 + postBatchSync 反向重建 Map」单向流。
  /** 初灌窗口（ensureWorld/onWorldReset 后首次 packTables：JS Map → arena 全量上载） */
  private tablesFilled = false;
  /** v1.7.0：种族表版本戳（变化 → 派生列全表重算） */
  private lastRaceTableVer = -1;
  stats = { batchMs: 0, batches: 0, bails: 0, replayMs: 0, pack2Ms: 0, packs: 0, litePacks: 0, actions: 0, p2grid: 0, p2tab: 0, p2rows: 0, p2misc: 0, p2civ: 0, p2bld: 0, p2hot: 0, metaSkips: 0, metaHits: 0, sentryWarn: 0 };

  private ex: WbExports2 | null = null;
  private bootPromise: Promise<boolean> | null = null;
  private bw = -1; private bh = -1; private nu = 0;
  private tablesVersion = -1;
  /** v1.5：种族集签名（RACES 键数:dynRaces 数）—— 变化即重灌种族表（种化增量） */
  private raceSig = '';

  /** v1.5 parity：种族旗标失效（工坊原地编辑 / eco 改写后调用 —— 与 WB.invalidateRaceFlags 成对）。
   *  下次 packTables 强制重灌种族表 + 清敌意 LUT。 */
  invalidateRaceTables(): void {
    this.raceSig = '';
  }
  private weightsVersion = -1;
  private traitsKeyCache = '';
  private firstPoolVersion = -1;

  // 注册表
  private itemIdMap = new Map<string, number>();
  private itemIds: string[] = [];
  private traitIdMap = new Map<string, number>();
  private traitKeys: string[] = [];
  private dec = new TextDecoder('utf-8', { fatal: false });
  // v1.7.0：种族静态三表（flyAq/rad/virt）单一真相源迁至 unit-store（访问器派生列共表）；
  //  packTables 仅在签名变化时调 USTORE.buildRaceTables() 重算

  // 视图
  private mem!: ArrayBuffer;
  private at!: (id: number) => number;
  // 【性能 v1.4】arena 表段视图缓存：pack2/packSail/writeback 每 tick 重复 new TypedArray(m,A(id),len)
  // ≈ 20+ 次分配（GC 压力 + 包装开销）—— 偏移/长度对固定世界恒定，缓存即安全；ensureWorld 重建时失效。
  private tCache = new Map<string, ArrayBufferView>();
  private cU8(id: number, len: number): Uint8Array { const k = 'u' + id; let v = this.tCache.get(k) as Uint8Array | undefined; if (!v || v.length !== len) { v = new Uint8Array(this.mem, this.at(id), len); this.tCache.set(k, v); } return v; }
  private cI32(id: number, len: number): Int32Array { const k = 'i' + id; let v = this.tCache.get(k) as Int32Array | undefined; if (!v || v.length !== len) { v = new Int32Array(this.mem, this.at(id), len); this.tCache.set(k, v); } return v; }
  private cU32(id: number, len: number): Uint32Array { const k = 'U' + id; let v = this.tCache.get(k) as Uint32Array | undefined; if (!v || v.length !== len) { v = new Uint32Array(this.mem, this.at(id), len); this.tCache.set(k, v); } return v; }
  private cF64(id: number, len: number): Float64Array { const k = 'f' + id; let v = this.tCache.get(k) as Float64Array | undefined; if (!v || v.length !== len) { v = new Float64Array(this.mem, this.at(id), len); this.tCache.set(k, v); } return v; }
  private cU16(id: number, len: number): Uint16Array { const k = 's' + id; let v = this.tCache.get(k) as Uint16Array | undefined; if (!v || v.length !== len) { v = new Uint16Array(this.mem, this.at(id), len); this.tCache.set(k, v); } return v; }
  private row!: WbUnitRowViews;
  private gTerr!: Uint8Array<ArrayBuffer>; private gFire!: Uint8Array<ArrayBuffer>; private gRad!: Uint8Array<ArrayBuffer>; private gRoad!: Uint8Array<ArrayBuffer>; private gBldk!: Uint8Array<ArrayBuffer>; private gOwn!: Int16Array<ArrayBuffer>;
  // v1.7.0 SoA：wild/spb 写透视图 + 网格常驻标记（identity 自愈：engine 换新数组 → 内容上载 + 引用切换）
  private vWild!: Int32Array; private vSpb!: Float64Array; private vSpbh!: Uint8Array;
  private vAct!: Uint8Array; private actDv!: DataView; private actBase = 0;
  private vBailP!: Float64Array; private vDlist!: Uint32Array; private vRng!: Uint32Array;
  private vUx!: Float64Array; private vUy!: Float64Array; private vUciv!: Int32Array; private vUrace!: Uint32Array;
  private vUid!: Uint32Array; private vUcell!: Uint32Array; private vUdead!: Uint8Array; private vUHasPanic!: Uint8Array; private vUPanic!: Float64Array;
  // v0.99 内核视图
  private vUsep!: Uint8Array; private vUrad!: Float64Array;
  // v1.3.2 Phase 2：列脏位表视图（Uint32Array(2*NU)：[2i]=lo 热列 [2i+1]=hi meta 列）
  private vColmask!: Uint32Array;
  // v1.5 parity：搁浅计数热列视图
  private vBeachT!: Float64Array;
  // v1.5.1 神力通道 + 睡眠链热列视图
  private vUsleep!: Uint8Array; private vUgrab!: Uint8Array;
  // v1.8.0：内核击杀待收尸计数标量（KDEAD@185）
  private vKdead!: Uint32Array;
  private aCtl!: Float64Array; private aPs!: Float64Array; private aSt!: Float64Array;
  private aMoist!: Float32Array; private aAsh!: Float32Array; private aSst!: Float32Array; private aFlood!: Float32Array;
  private aRain!: Uint8Array; private aEff!: Uint32Array; private phyList!: Uint32Array;

  active(): boolean { return this.enabledCheck() && this.ready && !this.failed; }
  private enabledCheck(): boolean { return (WB as unknown as { enabled: boolean }).enabled; } // 与 Stage 1 共享开关

  async boot(bytes?: Uint8Array): Promise<boolean> {
    if (this.ready) return true;
    if (!bytes && (this.bootPromise !== null || this.failed)) return this.bootPromise ?? false;
    this.failed = false;
    const p = (async () => {
      try {
        const buf = bytes ?? new Uint8Array(await (await fetch(WB_WASM_URL)).arrayBuffer());
        const result = (await WebAssembly.instantiate(buf, {})) as WebAssembly.Instance | { instance: WebAssembly.Instance };
        const inst: WebAssembly.Instance = result instanceof WebAssembly.Instance ? result : result.instance;
        const ex = inst.exports as unknown as WbExports2;
        if (ex.wb_version() !== 17) throw new Error('wbcore v17 mismatch'); // v1.16.2：世界扩容 + 万单位容量（W/H·TILES·MAX_UNITS·MAX_BLD 成对） // v1.14.0：NeuroCore-2 双隐层（NEUW 段 2048→6144：ACC@0 STANCE@1408 FBC@2816 FRL@4096）；v1.13.0：emerge.rs 三通道（senescence/range/band_scan）+ TACW 战术演化核 + USCAR/UEXIL 真相列；v1.10.0：网格改读 BKLX/BKLY tick 顶快照 + 内核出生 NaN（跨路径根因十三）；v1.9.0：BEACHTX/BEACHTY/BEACHTGT @187-189 + BKLX/BKLY @190-191 + UIDMAP @192（wb_beach_tick + 桶懒重建）；is_enemy_slot 位置依赖对绕行 LUT
        // v1.8.0 P2.1：ACT 事件流自描述校验（内核表 vs TS act-protocol.ts —— 陈旧 wasm 零存活窗口）
        const actErr = verifyActProtocol(ex.wb_act_proto(), ex.wb_act_schema_len(), (i) => ex.wb_act_schema(i));
        if (actErr) throw new Error(`wbcore ACT 协议不匹配：${actErr}`);
        this.ex = ex;
        this.ready = true;
      } catch (e) {
        this.failed = true;
        console.warn('[wbbatch] Stage 2 批内核加载失败，回退 JS 路径', e);
      }
      return this.ready;
    })();
    this.bootPromise = p;
    return p;
  }

  onWorldReset(engine: GameEngine): void {
    if (!this.active() || !this.ensureWorld(engine)) return;
    this.ex!.wb_reset();
    this.resetKernelDead(); // v1.8.0 死亡门：旧世界内核击杀计数归零（arena 内容不随 wb_reset 清）
    this.tablesVersion = -1; // 表格重灌
    this.weightsVersion = -1;
    this.traitsKeyCache = '';
    this.batchReady = false;
    this.tablesFilled = false; // v1.7.0：wild/spb 初灌窗口重开（新世界 JS Map → arena 全量上载）
  }

  private ensureWorld(engine: GameEngine): boolean {
    if (!this.active() || !this.ex) return false;
    if (this.bw === engine.bw && this.bh === engine.bh && this.nu > 0) return true;
    const ex = this.ex;
    if (ex.wb_init(engine.bw, engine.bh, ex.wb_max_units()) !== 1) { this.failed = true; return false; }
    this.mem = ex.memory.buffer;
    this.tCache.clear(); // 【性能 v1.4】新 arena：表段视图缓存全部失效
    const base = ex.wb_arena_ptr();
    this.at = (id: number) => base + ex.wb_off(id);
    const NU = ex.wb_max_units();
    this.nu = NU;
    const m = this.mem;
    const A = this.at;
    this.row = {
      tx: new Float64Array(m, A(OFF_UTX), NU), ty: new Float64Array(m, A(OFF_UTY), NU),
      hp: new Float64Array(m, A(OFF_UHP), NU), maxHp: new Float64Array(m, A(OFF_UMAXHP), NU),
      dmg: new Float64Array(m, A(OFF_UDMG), NU), speed: new Float64Array(m, A(OFF_USPEED), NU),
      age: new Float64Array(m, A(OFF_UAGE), NU), maxAge: new Float64Array(m, A(OFF_UMAXAGE), NU),
      kills: new Float64Array(m, A(OFF_UKILLS), NU), cd: new Float64Array(m, A(OFF_UCD), NU),
      fd: new Float64Array(m, A(OFF_UFD), NU), breath: new Float64Array(m, A(OFF_UBREATH), NU),
      lx: new Float64Array(m, A(OFF_ULX), NU), ly: new Float64Array(m, A(OFF_ULY), NU),
      sxk: new Float64Array(m, A(OFF_USXK), NU), syk: new Float64Array(m, A(OFF_USYK), NU),
      stk: new Int32Array(m, A(OFF_USTK), NU), atk: new Float64Array(m, A(OFF_UATK), NU),
      chill: new Float64Array(m, A(OFF_UCHILL), NU), fleet: new Float64Array(m, A(OFF_UFLEET), NU),
      bless: new Float64Array(m, A(OFF_UBLESS), NU), curse: new Float64Array(m, A(OFF_UCURSE), NU),
      fert: new Float64Array(m, A(OFF_UFERT), NU), detour: new Float64Array(m, A(OFF_UDETOUR), NU),
      hurt: new Float64Array(m, A(OFF_UHURT), NU),
      job: new Int32Array(m, A(OFF_UJOB), NU), trait: new Int32Array(m, A(OFF_UTRAIT), NU),
      inf: new Uint8Array(m, A(OFF_UINF), NU), flip: new Uint8Array(m, A(OFF_UFLIP), NU),
      par: new Uint8Array(m, A(OFF_UPAR), NU), boat: new Uint8Array(m, A(OFF_UBOAT), NU),
      btl: new Int32Array(m, A(OFF_UBTL), NU), cvn: new Int32Array(m, A(OFF_UCVN), NU),
      army: new Int32Array(m, A(OFF_UARMY), NU), gear: new Int32Array(m, A(OFF_UGEAR), NU * 7),
      gene: new Float64Array(m, A(OFF_UGENE), NU * 4), fam: new Int32Array(m, A(OFF_UFAM), NU),
      fgn: new Int32Array(m, A(OFF_UFGN), NU), name: new Uint8Array(m, A(OFF_UNAME), NU * 32),
      gln: new Int32Array(m, A(OFF_UGLN), NU), gids: new Int32Array(m, A(OFF_UGIDS), NU * 8),
      gval: new Float64Array(m, A(OFF_UGVAL), NU * 8),
      stasis: new Float64Array(m, A(OFF_USTASIS), NU), // v1.5.1 神力通道（凝滞倒计时——内核自减写回）
      haste: new Float64Array(m, A(OFF_UHASTE), NU), // v1.5.1（奔流充能——批内双心跳）
    };
    this.vUsleep = new Uint8Array(m, A(OFF_USLEEP), NU);
    this.vUgrab = new Uint8Array(m, A(OFF_UGRAB), NU);
    this.gTerr = new Uint8Array(m, A(OFF_TERR), TILES);
    this.gFire = new Uint8Array(m, A(OFF_FIREG), TILES);
    this.gRad = new Uint8Array(m, A(OFF_RAD), TILES);
    this.gRoad = new Uint8Array(m, A(OFF_ROAD), TILES);
    this.gBldk = new Uint8Array(m, A(OFF_BLDK), TILES);
    this.gOwn = new Int16Array(m, A(OFF_OWN), TILES);
    // —— v0.99 内核视图（物理 hot 列 + 大气场段） ——
    this.vUsep = new Uint8Array(m, A(OFF_USEP), NU);
    this.vUrad = new Float64Array(m, A(OFF_URAD), NU);
    // v1.3.2 Phase 2：列脏位表视图
    this.vColmask = new Uint32Array(m, A(OFF_COLMASK), NU * 2);
    // v1.5 parity：搁浅计数列（OFF_UBEACHT=170）
    this.vBeachT = new Float64Array(m, A(170), NU);
    this.aCtl = new Float64Array(m, A(OFF_ATMCTL), 16);
    this.aPs = new Float64Array(m, A(OFF_ATMPS), 32);
    this.aSt = new Float64Array(m, A(OFF_ATMST), 24);
    this.aMoist = new Float32Array(m, A(OFF_ATMMOIST), MAX_ATM_CELLS);
    this.aAsh = new Float32Array(m, A(OFF_ATMASH), MAX_ATM_CELLS);
    this.aSst = new Float32Array(m, A(OFF_ATMSST), MAX_ATM_CELLS);
    this.aFlood = new Float32Array(m, A(OFF_ATMFLOOD), MAX_ATM_CELLS);
    this.aRain = new Uint8Array(m, A(OFF_ATMRAIN), MAX_ATM_CELLS);
    this.aEff = new Uint32Array(m, A(OFF_ATMEFF), MAX_ATM_CELLS + 1);
    this.phyList = new Uint32Array(m, A(OFF_PHYLIST), MAX_PHY_LIST + 1);
    this.vAct = new Uint8Array(m, A(OFF_ACT), 262144);
    this.actDv = new DataView(m, A(OFF_ACT), 262144);
    this.actBase = A(OFF_ACT);
    this.vBailP = new Float64Array(m, A(OFF_BAILP), 8);
    this.vDlist = new Uint32Array(m, A(OFF_DLIST), NU); // v1.16.2：随 MAX_UNITS（脏位清单 u32 × NU）
    this.vRng = new Uint32Array(m, A(OFF_RNGS), 1);
    this.vUx = new Float64Array(m, A(OFF_UX), NU);
    this.vUy = new Float64Array(m, A(OFF_UY), NU);
    this.vUciv = new Int32Array(m, A(OFF_UCIV), NU);
    this.vUrace = new Uint32Array(m, A(OFF_URACE), NU);
    this.vUid = new Uint32Array(m, A(OFF_UID), NU);
    this.vUcell = new Uint32Array(m, A(OFF_UCELL), NU);
    this.vUdead = new Uint8Array(m, A(OFF_UDEAD), NU);
    this.vUHasPanic = new Uint8Array(m, A(OFF_UHASPANIC), NU);
    this.vUPanic = new Float64Array(m, A(OFF_UPANIC), NU);
    // v1.7.0 SoA 真相列视图（180-183：纯 JS 读写，内核零逻辑）
    const vUboatR = new Uint8Array(m, A(180), NU);
    const vUgrabN = new Float64Array(m, A(181), NU);
    const vUthrT = new Float64Array(m, A(182), NU);
    const vUcvn2 = new Float64Array(m, A(183), NU);
    // v1.8.0：KB 击退冷却列（184）+ 内核击杀计数标量（185）
    const vUkbcd = new Int32Array(m, A(184), NU);
    this.vKdead = new Uint32Array(m, A(185), 1);
    this.vKdead[0] = 0;
    // v1.9.0：beach 通道三真相列（187-189）+ 桶懒重建快照双列（190-191）
    const vUbeachTx = new Float64Array(m, A(187), NU);
    const vUbeachTy = new Float64Array(m, A(188), NU);
    const vUbeachTgt = new Int32Array(m, A(189), NU);
    const vUbklx = new Float64Array(m, A(190), NU);
    const vUbkly = new Float64Array(m, A(191), NU);
    // v1.13 emerge 段：战创/流亡记忆两真相列（scarTick 引擎级写 + senescence 内核读/复健写）
    const vUscar = new Float64Array(m, A(202), NU);
    const vUexil = new Int32Array(m, A(203), NU);
    // v1.7.0 wild/spb 写透视图（初灌 + JS 写点直写）
    this.vWild = new Int32Array(m, A(OFF_WILD), 512);
    this.vSpb = new Float64Array(m, A(OFF_SPB), 512 * 4);
    this.vSpbh = new Uint8Array(m, A(OFF_SPBH), 512);
    // v1.13 战术演化核：TACW/TACCTL arena 视图绑定（JS 缓冲数据上载 + 后续直写）
    // 【v1.13.2 崩溃循环根治】① bw/bh 先于绑定推进——旧实现 bindArena 抛错时守卫条件
    //   未更新，ensureWorld 每帧 wb_init 重初始化巨量 arena 并重抛（线上「渲染循环错误」
    //   每帧刷屏 + sim 停摆 + 单位列反复清零的放大器）；② 绑定异常 → failed=true 一次性
    //   上屏，此后 active()=false 静默降级纯 JS 路径（引擎继续可玩），绝不留死循环。
    this.bw = engine.bw; this.bh = engine.bh;
    try {
      USTORE.bindArena({
        x: this.vUx, y: this.vUy, panic: this.vUPanic, hasPanic: this.vUHasPanic,
        civ: this.vUciv, race: this.vUrace, id: this.vUid, cell: this.vUcell, dead: this.vUdead,
        tx: this.row.tx, ty: this.row.ty, hp: this.row.hp, maxHp: this.row.maxHp,
        dmg: this.row.dmg, speed: this.row.speed, age: this.row.age, maxAge: this.row.maxAge,
        kills: this.row.kills, cd: this.row.cd, fd: this.row.fd, breath: this.row.breath,
        lx: this.row.lx, ly: this.row.ly, sxk: this.row.sxk, syk: this.row.syk,
        stk: this.row.stk, atk: this.row.atk, chill: this.row.chill, fleet: this.row.fleet,
        bless: this.row.bless, curse: this.row.curse, fert: this.row.fert, detour: this.row.detour,
        hurt: this.row.hurt, job: this.row.job, trait: this.row.trait, inf: this.row.inf, flip: this.row.flip,
        par: this.row.par, boat: this.row.boat, boatR: vUboatR, btl: this.row.btl, army: this.row.army,
        gear: this.row.gear, gene: this.row.gene, fam: this.row.fam, fgn: this.row.fgn,
        name: this.row.name, gln: this.row.gln, gids: this.row.gids, gval: this.row.gval,
        beachT: this.vBeachT, sleep: this.vUsleep, stasis: this.row.stasis, haste: this.row.haste,
        grab: this.vUgrab, grabN: vUgrabN, thrT: vUthrT, cvn2: vUcvn2,
        sep: this.vUsep, rad: this.vUrad, kbcd: vUkbcd,
        beachTx: vUbeachTx, beachTy: vUbeachTy, beachTgt: vUbeachTgt, bklx: vUbklx, bkly: vUbkly,
        scar: vUscar, exil: vUexil,
      });
      bindTacArena();
    } catch (bindErr) {
      this.failed = true;
      this.nu = 0;
      this.bw = 0; this.bh = 0;
      console.error('[WB] unit-store arena 绑定失败，本会话降级纯 JS 内核：', bindErr);
      throw bindErr; // 首错经 fault 通道上屏一次；此后 active()=false 不再重试
    }
    return true;
  }

  // ══════════ 引导表（boot / 变化时重灌）══════════
  private packTables(engine: GameEngine): void {
    const ex = this.ex!;
    const m = this.mem; const A = this.at;
    // —— v1.7.0 SoA：wild/spb 初灌（新世界/重置后首次 —— 此后 JS 写点写透 + postBatchSync 反向重建） ——
    if (!this.tablesFilled) {
      const wild = this.vWild;
      wild.fill(0);
      for (const [r, v] of engine.wildCount) { if (r >= 0 && r < 512) wild[r] = v; }
      const spb = this.vSpb; const spbh = this.vSpbh;
      spbh.fill(0);
      for (const [r, v] of engine.speciesBase) {
        if (r < 0 || r >= 512) continue;
        spb[r * 4] = v.gene.s; spb[r * 4 + 1] = v.gene.d; spb[r * 4 + 2] = v.gene.h; spb[r * 4 + 3] = v.gene.r;
        spbh[r] = 1;
      }
      this.tablesFilled = true;
    }
    // —— v0.99 A3 → v1.7.0：种族静态三表（flyAq/rad/virt）单一真相源 = unit-store（访问器派生列共表） ——
    USTORE.buildRaceTables(); // 每次重算（动态种后补不漏；~100 次迭代可忽略）
    // v1.7.0：表变化（种化/读档注册新种族）→ 既有行派生列全表重算（setter 维护只覆盖新写，
    // 旧全量 pack 的每拍自愈路径已退役——t612 race100 种化后 USEP 恒 0 的根因）
    if (USTORE.getRaceTablesVersion() !== this.lastRaceTableVer) {
      this.lastRaceTableVer = USTORE.getRaceTablesVersion();
      USTORE.recomputeAllDerived(engine.units.length);
    }
    // —— 物品注册表（ITEM_DEFS 静态：仅首灌）——
    if (this.itemIdMap.size === 0) {
      const keys = Object.keys(ITEM_DEFS);
      if (keys.length > MAX_ITEMDEFS) { this.failed = true; return; }
      keys.forEach((k, i) => { this.itemIdMap.set(k, i); this.itemIds[i] = k; });
      const tbi = new Float64Array(m, A(OFF_TBI), MAX_ITEMDEFS * 12);
      tbi.fill(0);
      const gunbm = new Uint32Array(m, A(OFF_GUNBM), 4);
      const beambm = new Uint32Array(m, A(OFF_BEAMBM), 4);
      keys.forEach((k, i) => {
        const d = (ITEM_DEFS as unknown as Record<string, Record<string, number>>)[k];
        tbi[i * 12 + 0] = d.armor ?? 0; tbi[i * 12 + 1] = d.crit ?? 0; tbi[i * 12 + 2] = d.lifesteal ?? 0;
        tbi[i * 12 + 3] = d.thorns ?? 0; tbi[i * 12 + 4] = d.regen ?? 0; tbi[i * 12 + 5] = d.ranged ?? 0;
        tbi[i * 12 + 6] = d.speedMul ?? 1; tbi[i * 12 + 7] = d.dmg ?? 0; tbi[i * 12 + 8] = d.hp ?? 0;
        tbi[i * 12 + 9] = d.rank ?? 0; tbi[i * 12 + 10] = d.rarity ?? 0; tbi[i * 12 + 11] = SLOT_ORDER.indexOf((d.slot ?? 'wep') as never);
        if (k === 'musket' || k === 'rifle') gunbm[i >> 5] |= 1 << (i & 31);
        if (k === 'laser_rifle') beambm[i >> 5] |= 1 << (i & 31);
      });
      // v1.5 parity 根因七号补齐：肉块伪物品注册（'meat' 不在 ITEM_DEFS——引擎直推裸 kind；
      //   旧镜像 itK=-1 使内核捡食分支永不可达。伪 id 进 itemIds/TBIN；槽位 -1 防御性跳过装备路径）
      if (!this.itemIdMap.has('meat') && keys.length < MAX_ITEMDEFS) {
        const meatIdx = keys.length;
        this.itemIdMap.set('meat', meatIdx);
        this.itemIds[meatIdx] = 'meat';
        tbi[meatIdx * 12 + 11] = -1; // 无槽：装备路径防御性跳过（肉块分支在其前）
      }
      new Int32Array(m, A(OFF_TBIN), 1)[0] = Math.min(MAX_ITEMDEFS, this.itemIdMap.size);
    }
    // —— FIRST 名池（静态：仅首灌；24B 定长条目 [len][bytes×23]）——
    if (this.firstPoolVersion !== 1) {
      const pool = new Uint8Array(m, A(OFF_FRSTP), 16384);
      const off = new Uint32Array(m, A(OFF_FRSTOFF), 512);
      const cnt = new Uint32Array(m, A(OFF_FRSTN), 512);
      let cur = 0;
      const enc = new TextEncoder();
      for (const k of Object.keys(FIRST)) {
        const race = Number(k);
        if (race < 0 || race >= 512) continue;
        const names = FIRST[race];
        if (!names || names.length === 0) continue;
        if (cur + names.length * 24 > 16384) continue;
        off[race] = cur; cnt[race] = names.length;
        for (const nm of names) {
          const b = enc.encode(nm).slice(0, 23);
          pool[cur] = b.length;
          pool.set(b, cur + 1);
          cur += 24;
        }
      }
      this.firstPoolVersion = 1;
    }
    // —— 家族词表（FAM_PRE/POST 静态：私有静态成员经括号访问）——
    // 【v1.5 parity】种族集签名门：种化/造物新增种族后 TBR/TBF/RACE_FLAGS/WILDCAP 增量重灌
    //   （旧版 tablesVersion 单门只在首灌执行 —— 中途种化的新种族在内核里 repro=0/TBF 全零，行为静默漂移）
    const raceSig = Object.keys(RACES).length + ':' + engine.dynRaces.size;
    const tableRefresh = this.tablesVersion !== 1 || this.raceSig !== raceSig;
    if (tableRefresh) {
      this.raceSig = raceSig;
      const GE = engine.constructor as unknown as Record<string, string[]>;
      const pre = GE['FAM_PRE'], post = GE['FAM_POST'];
      const famp = new Uint8Array(m, A(OFF_FAMP), 1024);
      const enc = new TextEncoder();
      pre.forEach((s, i) => { const b = enc.encode(s).slice(0, 23); famp[i * 24] = b.length; famp.set(b, i * 24 + 1); });
      post.forEach((s, i) => { const b = enc.encode(s).slice(0, 23); famp[384 + i * 24] = b.length; famp.set(b, 384 + i * 24 + 1); });
      // —— 种族表 TBR/TBF ——
      const tbr = new Float64Array(m, A(OFF_TBR), 512 * 12);
      const tbf = new Uint8Array(m, A(OFF_TBF), 512 * 2);
      const rf = new Uint8Array(m, A(11), 512); // OFF_RACE_FLAGS（与 Stage 1 语义一致）
      rf.fill(0);
      for (const k of Object.keys(RACES)) {
        const id = Number(k);
        if (id < 0 || id >= 512) continue;
        const d = RACES[id];
        tbr[id * 12 + 0] = d.hp; tbr[id * 12 + 1] = d.dmg; tbr[id * 12 + 2] = d.speed;
        tbr[id * 12 + 3] = d.maxAge; tbr[id * 12 + 4] = d.repro; tbr[id * 12 + 5] = d.reach ?? 0;
        tbr[id * 12 + 6] = d.growth ?? 0.5;
        tbr[id * 12 + 7] = d.ranged?.range ?? 0; tbr[id * 12 + 8] = d.ranged?.dmg ?? 0; tbr[id * 12 + 9] = d.ranged?.cd ?? 0;
        let f1 = 0;
        if (d.hostile) f1 |= 1;
        if (d.isCiv) f1 |= 2;
        if (d.undead) f1 |= 4;
        if (d.predator) f1 |= 8;
        // 【v1.5 parity 根因二号修复】同 Stage-1：引擎谓词单一真相源（含 Apollo 食草层 + dynRaces eco 链）
        if (engine.isHerbivoreRace(id)) f1 |= 16;
        // 飞行位：与 Stage-1 语义一致（rust 水伤害豁免读 f1 bit32）——
        // 水生单位同样置位（部署版 wasm 的水伤害豁免只认此位：鱼/龟/鲨在水中被内核 -4/tick 溺杀的根因；
        // 移动约束在 tbf byte0 —— 不给水生置位，游动仍受限水域）
        if (d.flying || d.aquatic) f1 |= 32;
        rf[id] = f1;
        let f2 = 0;
        if (d.lavaImmune) f2 |= 1;
        if (d.nightsight) f2 |= 2;
        if (d.flying) f2 |= 32;
        if (d.aquatic) f2 |= 64;
        if (d.sandswim) f2 |= 128;
        if (d.beach) f2 |= 4; // v1.5 parity：滩栖位（繁衍搁浅闸「非滩栖」判据——蟹 exempt）
        if (d.coldBlood) f2 |= 8; // v1.5 parity：冷血位（moveUnit 冬季减速 ×0.6——蝎/蛇/蜥蜴人等）
        if (USTORE.raceVirt[id] === 1) f2 |= 16; // v1.8.0：虚拟船位（KB 船门复刻 JS u.boat getter 全语义——kraken/plane/warship/carrier/bomber）
        tbf[id * 2 + 1] = f2;
        // 飞行移动位：rust moveUnit 的自由飞行分支读 TBF byte0 bit32（units.rs L1701）——
        // 之前漏写导致批内核下飞行单位（巨龙/天使）按"游泳 passTile"移动，与 JS 路径发散
        if (d.flying) tbf[id * 2] |= 32;
      }
      // —— 职业 TBJ ——
      const tbj = new Float64Array(m, A(OFF_TBJ), 9 * 5); // v1.5.1：9 职（贵族/国王入段——与内核 rollJob 0..9 同构）
      JOBS.forEach((j, i) => {
        tbj[i * 5 + 0] = j.hpMul; tbj[i * 5 + 1] = j.dmgMul; tbj[i * 5 + 2] = j.speedMul;
        tbj[i * 5 + 3] = j.weight; tbj[i * 5 + 4] = j.ranged ?? 0;
      });
      // —— 地形掩码 TBT ——
      // 【v1.5 parity 根因十号修复】SWAMP(11) 补注册——旧表只到 10，沼泽在内核里 bit0 未置
      //   （不可通行：羊 924 实证 js 走 x / wasm 拦 x）；沼泽：可走·非水·不可燃·不可建（与 js 判据一致）
      const tbt = new Uint8Array(m, A(OFF_TBT), 16);
      const TS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (const t of TS) {
        let bits = 0;
        const water = t === 0 || t === 1;
        if (!water && t !== 6 && t !== 8) bits |= 1; // walkable
        if (water) bits |= 2;
        if (t === 3 || t === 4) bits |= 4; // flammable
        if (t === 2 || t === 3 || t === 4 || t === 5 || t === 7 || t === 9) bits |= 8; // buildable
        tbt[t] = bits;
      }
      // —— 巨怪掉落 / 野怪上限 / 巨怪上限 / 建筑血量 ——
      const mloot = new Uint8Array(m, A(OFF_MLOOT), 512);
      const wildcap = new Uint32Array(m, A(OFF_WILDCAP), 512);
      const moncap = new Uint32Array(m, A(OFF_MONCAP), 512);
      const caps: Record<number, number> = { 6: 240, 7: 90, 10: 160, 11: 110, 12: 90, 13: 60, 14: 80, 15: 70 };
      for (const k of Object.keys(RACES)) {
        const id = Number(k);
        if (id < 0 || id >= 512) continue;
        // 缺省改以引擎 wildCapOf 为单一真相源 —— v0.49 八新动物（鱼/鸡/猪/兔/狐/蟹/龟/鲨）不在
        // caps 表内，曾全部落回缺省 40：内核侧繁衍被钉死（实测鱼/龟/蟹/鸡/猪/兔恒 = 40），
        // 鱼 280/兔 220 的设计承载形同虚设。经典 8 种与 wildCapOf 数值一致（保留为显式快路径）；
        // 巨怪上限仍由 moncap 单独管辖（wildCapOf 对巨怪返回 40，与旧缺省一致，零行为变化）。
        wildcap[id] = caps[id] ?? engine.wildCapOf(id);
      }
      const mcaps: Record<number, number> = { 9: 4, 17: 2, 21: 5, 22: 5, 23: 6, 24: 8, 25: 3, 26: 3, 27: 6 };
      for (const [k, v] of Object.entries(mcaps)) moncap[+k] = v;
      const ML = (engine.constructor as unknown as Record<string, Set<number>>)['MONSTER_LOOT'] ?? new Set<number>();
      for (const k of ML) mloot[k] = 1;
      const tbhp = new Float64Array(m, A(OFF_TBHP), 16);
      for (let k = 1; k <= 10; k++) tbhp[k] = BUILDING_DEFS[k]?.hp ?? 70;
      // —— MISC ——
      // misc[1] = 野生全局预算：同步三轨上界（陆 900 + 水生 520 = 1420）——
      // 若仍填 900，内核侧总预算会被羊群（陆生）先行占满，鱼群内核繁衍依旧被挤死
      // （实测 1220 时总单位顶格 1219：鱼 280 + 龟 90 + 蟹 90 已 460，陆生繁衍被挤到贴边）
      const misc = new Int32Array(m, A(OFF_MISC), 32);
      misc[0] = 2400; misc[1] = 900 + 520;
      misc[3] = this.itemIdMap.get('meat') ?? -1; // v1.5 parity：肉块物品 id（内核捡食分支）
      this.tablesVersion = 1;
      // 旗标可能变化（eco 编辑/新种族继承链）：敌意 LUT 陈旧条目清理（256KB memset，种族集变化时偶发）
      (this.ex as unknown as { wb_lut_clear?: () => void } | null)?.wb_lut_clear?.();
    }
    // 【用户钦定修复】野生生物繁殖倍率：种族表 repro 列每 tick 刷新（滑杆热生效）——
    // 非文明种族封顶 min(自身 repro, 倍率 × 繁殖基准数 civSlowestRepro())，文明种族原值直装。
    // 内核第一段繁衍骰（rng < repro）读 TBR[id*12+4]，在此封顶即免改 rust（约 45 写/ tick，可忽略）。
    if (!this.failed) {
      const tbr2 = new Float64Array(m, A(OFF_TBR), 512 * 12);
      const cap = engine.wildReproScale * engine.civSlowestRepro();
      for (const k of Object.keys(RACES)) {
        const id = Number(k);
        if (id < 0 || id >= 512) continue;
        const d = RACES[id];
        tbr2[id * 12 + 4] = d.isCiv ? d.repro : Math.min(d.repro, cap);
      }
    }
    void ex;
  }

  // ══════════ 每 tick pack（Task 50：sections 截面位 —— bail 分级轻重打包）══════════
  /** full：强制 meta 全行重灌（未知爆炸面保险）；sections：WP_* 截面位掩码（默认全量）。
   *  正确性约定：轻量截面只跳过「JS 接力段证明未触碰」的段；meta 行永远由 touchMeta/touchRow
   *  漏斗 + 抽样哨兵（轻量模式下 32 行）兑底 —— 漏检自愈，位等不破。 */
  pack2(engine: GameEngine, full = false, sections = WP_ALL): void {
    if (!this.ensureWorld(engine)) return;
    const t0 = performance.now();
    const ex = this.ex!;
    const m = this.mem; const A = this.at;
    this.packTables(engine);
    if (this.failed) return;

    const n = engine.units.length;
    // 【性能修复 v76】结构性失败须登记冷却重试（scheduleRetry 此前零调用者 —— failed=true 且
    // retryAtTick=-1 的死锁态：retryDue 永不触发，批内核一次溢出即永久回退 JS 慢路径）。
    // 瞬时单位峰（>4096）冷却后自愈；持续性溢出每次重试代价 ≈ 一次 packTables（~0.1ms/4800tick，可忽略）。
    if (n > this.nu) { this.failed = true; this.scheduleRetry(engine.tickCount); return; }

    // —— 网格（v1.7.0 SoA Stage C：arena 常驻 —— 首次/换数组时内容上载 + 引用切换，此后 JS 直写视图零拷贝） ——
    const g0 = performance.now();
    if (sections & WP_GRIDS) {
      if (engine.terrain !== this.gTerr) {
        // 新引擎实例 / generate / applySave 换了新数组：上载内容并把引擎引用切到 arena 视图
        // （后续 JS 读写即达内核；identity 检查 O(1) 幂等自愈）
        this.gTerr.set(engine.terrain);
        this.gFire.set(engine.fire);
        this.gRad.set(engine.radiate);
        this.gRoad.set(engine.road);
        this.gBldk.set(engine.building);
        this.gOwn.set(engine.owner);
        engine.terrain = this.gTerr;
        engine.fire = this.gFire;
        engine.radiate = this.gRad;
        engine.road = this.gRoad;
        engine.building = this.gBldk;
        engine.owner = this.gOwn;
      }
    }
    const g1 = performance.now();

    // —— 战争位图（atWar: rel<-20）——
    if (sections & WP_WAR) {
      const atw = this.cU8(13, 64 * 64);
      atw.fill(0);
      for (const [k, v] of engine.rel) {
        if (v >= -20) continue;
        const dash = k.indexOf('-');
        const a = +k.slice(0, dash); const b = +k.slice(dash + 1);
        if (a >= 0 && a < 64 && b >= 0 && b < 64) { atw[a * 64 + b] = 1; atw[b * 64 + a] = 1; }
      }
      // dynRaces 父链
      const dpar = this.cI32(12, 512); dpar.fill(-1);
      for (const [id, d] of engine.dynRaces) { if (id >= 0 && id < 512) dpar[id] = d.parent; }
    }

    // —— 文明（v1.9.0 签名记忆化：原始字段 + 派生输入版本进签名，行值未变 → 跳过重灌；
    //    派生输入的变异漏斗由引擎维护——techs/infEra/ideas 长度直入签名，旨意/生态账本用版本计数器）——
    const c0 = performance.now();
    if (sections & WP_CIV) {
      const civn = Math.min(engine.civs.length, 64);
      this.cI32(OFF_CIVN, 1)[0] = civn;
      const cvPop = this.cF64(OFF_CVPOP, 64);
      const cvHou = this.cF64(OFF_CVHOU, 64);
      const cvGld = this.cF64(OFF_CVGLD, 64);
      const cvCap = this.cI32(OFF_CVCAP, 64);
      const cvAl = this.cU8(OFF_CVAL, 64);
      const cvGov = this.cI32(OFF_CVGOV, 64);
      const cvTech = this.cF64(OFF_CVTECH, 64 * 24);
      const cvDir = this.cU8(OFF_CVDIR, 64);
      const cvPc = this.cF64(OFF_CVPC, 64);
      const cvMkt = this.cI32(OFF_CVMKT, 64);
      const memoOff = typeof process !== 'undefined' && process.env?.PWB_CIV_NOMEMO === '1';
      for (let c = 0; c < civn; c++) {
        const sig = engine.civPackSig(c);
        if (!memoOff && this.civSigMemo[c] === sig) continue; // 行值未变（含派生输入版本）——内核列即上拍真相
        this.civSigMemo[c] = memoOff ? '' : sig;
        const civ = engine.civs[c];
        cvPop[c] = civ.pop; cvHou[c] = civ.houses; cvGld[c] = civ.gold ?? 0;
        cvCap[c] = civ.capital; cvAl[c] = civ.alive ? 1 : 0; cvGov[c] = civ.gov ?? 0;
        const tm = engine.techModsOf(c);
        cvTech[c * 24 + 0] = tm.dmg; cvTech[c * 24 + 1] = tm.hp; cvTech[c * 24 + 2] = tm.bhp;
        cvTech[c * 24 + 3] = tm.cav; // v1.10.0 根因十四：骑兵科技（内核 spawn_unit 乘骑挪门）
        cvTech[c * 24 + 5] = tm.repro; cvTech[c * 24 + 9] = tm.repair;
        cvTech[c * 24 + 13] = tm.archer; cvTech[c * 24 + 14] = tm.plague; cvTech[c * 24 + 15] = tm.range;
        cvTech[c * 24 + 18] = engine.ideaModsOf(c).repro ?? 0;
        cvDir[c] = engine.activeDirective(c, 'populate') ? 1 : 0;
        cvPc[c] = engine.popCapOf(civ);
        cvMkt[c] = engine.marketIdx.get(c) ?? -1;
      }
    }

    // —— 家族（v1.9.0 版本门：家族账本无变异 → 整段跳过；变异漏斗 = 新建/修剪/出生/死亡/里程碑/复仇/读档）——
    if (sections & WP_FAM) {
      if (engine.famPackVer !== this.lastFamPackVer || (typeof process !== 'undefined' && process.env?.PWB_FAM_NOMEMO === '1')) {
        this.lastFamPackVer = engine.famPackVer;
        const fams = engine.families;
        const fn = Math.min(fams.size, MAX_FAM);
        this.cI32(OFF_FAMN, 1)[0] = fn;
        const fmId = this.cI32(OFF_FMID, MAX_FAM);
        const fmRace = this.cI32(OFF_FMRACE, MAX_FAM);
        const fmNum = this.cF64(OFF_FMNUM, MAX_FAM * 6);
        let fi = 0;
        for (const f of fams.values()) {
          if (fi >= MAX_FAM) break;
          fmId[fi] = f.id; fmRace[fi] = f.race;
          fmNum[fi * 6] = f.members; fmNum[fi * 6 + 1] = f.heroes; fmNum[fi * 6 + 2] = f.kills;
          fmNum[fi * 6 + 3] = f.peak; fmNum[fi * 6 + 4] = f.milestones; fmNum[fi * 6 + 5] = f.founded;
          fi++;
        }
        this.cI32(OFF_FMSEQ, 1)[0] = engine.familySeq;
      }
    }

    // —— 建筑（v1.9.0：per-civ bhp 提升——techModsOf 调用从每建筑一次降为每文明一次）——
    const c1 = performance.now();
    if (sections & WP_BLD) {
      const bl = engine.buildings;
      const bn = Math.min(bl.length, MAX_BLD);
      this.cI32(OFF_BLDN, 1)[0] = bn;
      const blI = this.cI32(OFF_BLDI, MAX_BLD);
      const blXY = this.cI32(OFF_BLDXY, MAX_BLD * 2);
      const blC = this.cI32(OFF_BLDC, MAX_BLD);
      const blHp = this.cF64(OFF_BLDHP, MAX_BLD);
      // per-civ bhp 缓存（本拍局部；techModsOf 有引擎级缓存——此处仅消除重复 Map.get + 属性链）
      const bhpArr = this.bhpScratch;
      const civN2 = Math.min(engine.civs.length, 64);
      for (let c = 0; c < civN2; c++) bhpArr[c] = engine.techModsOf(c).bhp;
      for (let b = 0; b < bn; b++) {
        const bd = bl[b];
        blI[b] = bd.i; blXY[b * 2] = bd.x; blXY[b * 2 + 1] = bd.y; blC[b] = bd.civ;
        const def = BUILDING_DEFS[bd.kind];
        const bhp = bd.civ >= 0 && bd.civ < civN2 ? bhpArr[bd.civ] : engine.techModsOf(bd.civ).bhp;
        blHp[b] = engine.bHp.get(bd.i) ?? Math.round((def?.hp ?? 70) * bhp);
      }
      // damagedSet 有序镜像
      const dn = Math.min(engine.damagedSet.size, MAX_BLD);
      const dml = this.cI32(OFF_DMGL, MAX_BLD);
      let di = 0;
      for (const t of engine.damagedSet) { if (di >= dn) break; dml[di++] = t; }
      this.cI32(OFF_DMGN, 1)[0] = dn;
    }
    const c2 = performance.now();

    // —— 物品 ——
    if (sections & WP_ITEM) {
      const its = engine.items;
      const in2 = Math.min(its.length, MAX_ITEMS2);
      this.cI32(OFF_ITMN, 1)[0] = in2;
      const itK = this.cI32(OFF_ITMK, MAX_ITEMS2);
      const itXY = this.cF64(OFF_ITMXY, MAX_ITEMS2 * 2);
      for (let i = 0; i < in2; i++) {
        itK[i] = this.itemIdMap.get(its[i].kind) ?? -1;
        itXY[i * 2] = its[i].x; itXY[i * 2 + 1] = its[i].y;
      }
    }

    // —— 特质表（TRAITS 键序变化时重灌）——
    const tk = Object.keys(TRAITS);
    const tkSig = tk.join('|');
    if (tkSig !== this.traitsKeyCache) {
      if (tk.length > MAX_TRAITS2) { this.failed = true; this.scheduleRetry(engine.tickCount); return; } // 表溢出：登记冷却重试（新世界上限门拦截；旧档由 applySave 调和化解 —— 不再永久死锁）
      this.traitKeys = tk;
      this.traitIdMap.clear();
      tk.forEach((k, i) => this.traitIdMap.set(k, i));
      const trDmg = new Float64Array(m, A(OFF_TRDMG), MAX_TRAITS2);
      const trHp = new Float64Array(m, A(OFF_TRHP), MAX_TRAITS2);
      const trSpd = new Float64Array(m, A(OFF_TRSPD), MAX_TRAITS2);
      const trReg = new Float64Array(m, A(OFF_TRREG), MAX_TRAITS2);
      const trFl = new Uint8Array(m, A(OFF_TRFL), MAX_TRAITS2);
      trDmg.fill(1); trHp.fill(1); trSpd.fill(1); trReg.fill(0);
      tk.forEach((k, i) => {
        const t = (TRAITS as unknown as Record<string, Record<string, number | boolean | undefined>>)[k];
        if (!t) return;
        if (t.dmgMul != null) trDmg[i] = t.dmgMul as number;
        if (t.hpMul != null) trHp[i] = t.hpMul as number;
        if (t.speedMul != null) trSpd[i] = t.speedMul as number;
        if (t.regen != null) trReg[i] = t.regen as number;
        if (t.giant) trFl[i] |= 1;
        if (t.tiny) trFl[i] |= 2;
        if (t.immune) trFl[i] |= 4;
        if (k === 'swift') trFl[i] |= 16;
        if (k === 'berserk') trFl[i] |= 64;
      });
      this.cI32(OFF_TRN, 1)[0] = tk.length;
      this.traitsKeyCache = tkSig;
    }

    // —— 神经权重（版本变化时重灌：NeuroCore-2 双隐层 ACC@0 STANCE@1408 FBC@2816 FRL@4096）——
    const heads = neuroHeadsSnapshot();
    if (heads.version !== this.weightsVersion) {
      const nw = this.cF64(OFF_NEUW, 6144);
      const put = (base: number, h: { nIn: number; nH1: number; nH2: number; nOut: number; w1: Float32Array; b1: Float32Array; w2: Float32Array; b2: Float32Array; w3: Float32Array; b3: Float32Array }) => {
        let k = 0;
        for (let i = 0; i < h.nIn * h.nH1; i++) nw[base + k++] = h.w1[i];
        for (let t = 0; t < h.nH1; t++) nw[base + k++] = h.b1[t];
        for (let i = 0; i < h.nH1 * h.nH2; i++) nw[base + k++] = h.w2[i];
        for (let t = 0; t < h.nH2; t++) nw[base + k++] = h.b2[t];
        for (let t = 0; t < h.nH2 * h.nOut; t++) nw[base + k++] = h.w3[t];
        for (let j = 0; j < h.nOut; j++) nw[base + k++] = h.b3[j];
      };
      put(0, heads.acc); put(1408, heads.stance); put(2816, heads.flight); put(4096, heads.rl);
      const ctl = this.cU8(OFF_NCTL, 1);
      ctl[0] = (neuroStats.enabled ? 1 : 0) | ((neuroStats.flightMode === 'rl' ? 1 : 0) << 1);
      this.weightsVersion = heads.version;
    }
    // NCTL 每次都刷（开关/模式可随时切）
    {
      const ctl = this.cU8(OFF_NCTL, 1);
      ctl[0] = (neuroStats.enabled ? 1 : 0) | ((neuroStats.flightMode === 'rl' ? 1 : 0) << 1);
    }

    // —— 标量（Task 50：WP_SCAL 截面 —— rng/tick/laws/fxp/fx 队列/wild/prey/speciesBase/计数）——
    if (sections & WP_SCAL) {
    this.vRng[0] = engine.rngA >>> 0;
    this.cI32(OFF_TICK, 1)[0] = engine.tickCount;
    this.cI32(OFF_FRAME, 1)[0] = engine.frameCount;
    this.cU8(OFF_PAR, 1)[0] = engine.tickCount % 2;
    this.cU32(OFF_USEQ, 1)[0] = engine.unitSeq;
    const eps = this.cF64(OFF_EPS, 16);
    EP_KEYS.forEach((k, i) => { eps[i] = getEp(k); });
    let laws = 0;
    const L = engine.laws;
    if (L.reproduction) laws |= 1; if (L.zombieInfect) laws |= 2; if (L.undeadRise) laws |= 4;
    this.cU8(OFF_LAWS, 1)[0] = laws;
    const F = engine.fxPrefs;
    // 【性能 v75】高速档特效分层（≥8×）：伤害数字/氛围粒子在高速下内眼不可追，Rust 侧停生
    // ——效果数组收缩，fx 队列打包与 replay 同步减压；低速档自动恢复（fxPrefs 用户设置不动）
    const fxTier = engine.speed >= 8 ? 0 : 1;
    let fxp = 0;
    if (F.dmgNumbers && fxTier) fxp |= 1; if (F.ambience && fxTier) fxp |= 2; if (F.blood) fxp |= 4; if (F.corpses) fxp |= 8;
    fxp |= (F.fxDensity ?? 1) << 4;
    this.cU8(OFF_FXP, 1)[0] = fxp;
    // fx 虚拟队列
    this.cI32(OFF_FXLEN, 1)[0] = engine.effects.length;
    {
      const fmin = this.cI32(OFF_FXMIN, 1600);
      let k = 0;
      // 【性能 v75】MINOR 集提升至模块级（旧版每 tick 新建 Set —— 纯分配浪费）
      // 【性能 v1.4】e.minor 出生即定型（fx()/回放两处出生面）—— 免 Set.has 字符串哈希查找，
      // 扫描得 monomorphic 属性读（战斗高峰 effects 数百条 × 每 tick × 多次重打包）
      const effs = engine.effects;
      for (let i = 0; i < effs.length && k < 1600; i++) {
        if (effs[i].minor) fmin[k++] = i;
      }
      this.cI32(OFF_FXMINN, 1)[0] = k;
    }
    // wildCount（v1.7.0 SoA：写透制 —— JS bumpWild 直写 arena + postBatchSync 反向重建 Map，
    // 初灌在 packTables tablesFilled 窗口；此处零工作）
    this.cF64(OFF_GRASS, 1)[0] = engine.grassTiles;
    this.cF64(173, 1)[0] = engine.nature.season; // v1.5 parity：季节（OFF_SEASON——冷血冬滞判据）
    this.cF64(OFF_DAYPH, 1)[0] = engine.dayPhase();
    this.cF64(OFF_REPRM, 1)[0] = engine.nature.reproMul();
    const prey = this.cU16(OFF_PREY, (W / 8) * (H / 8)); // v1.16.2：猎物密度场随世界尺寸（32×20 → 64×40）
    prey.set(engine.preyGrid);
    // speciesBase（v1.7.0 SoA：写透制 —— speciate/存档恢复直写 arena，初灌在 packTables；此处零工作）
    // 计数器
    const cnt = this.cF64(OFF_CNT, 16);
    cnt[0] = engine.firesOut; cnt[1] = engine.lastFireOutEventTick; cnt[2] = engine.repairsDone;
    cnt[3] = engine.lastRepairEventTick; cnt[4] = engine.statDragonsSlain; cnt[5] = engine.yearF;
    // 杂项
    const misc = this.cI32(OFF_MISC, 32);
    misc[2] = engine.dynTraits.size;
    this.cU8(OFF_COLEN, 1)[0] = collectorStats.enabled ? 1 : 0;
    // fireSet 计数
    this.cI32(OFF_FIREN, 1)[0] = engine.fireSet.size;
    } // WP_SCAL 结束
    const g2 = performance.now();

    // —— 单位行（v1.7.0 SoA：整段退役 —— UnitShell 访问器直写 arena，行永新鲜） ——
    // 旧 WP_HOT 全行灌装（~35 列 × n ≈0.17ms/tick）+ WP_META 脏行重灌 + rowDirty 行级增量 +
    // 哨兵抽样自检（sentryWarn）全部删除：JS 写点即 arena 写点，无镜像相位、无漏斗、无漂移面。
    // 派生列（USEP/URAD/UBOAT 内核视图/UGRAB 门）由各输入字段 setter 就地重算（unit-store.computeSepRad）。
    // v1.10.0【跨路径根因十三】：wb_pack_end 前保底拍桶快照（常规已由 engine.tick() 顶拍过——
    //   幂等门直跳；冷启动/重试启动的批首 tick 在此补拍——网格构建读 BKLX/BKLY，不拍则读到上拍陈值）
    this.snapBuckets(engine);
    ex.wb_pack_end(n);
    this.batchReady = true;
    this.lastPackTick = engine.tickCount; // v0.99 A3：镜像新鲜度戳（物理内核前置条件）
    const t1 = performance.now();
    this.stats.packs++;
    if (sections !== WP_ALL) this.stats.litePacks++; // Task 50：轻量重打包计数（E2E 验证用）
    this.stats.pack2Ms = this.stats.pack2Ms * 0.9 + (t1 - t0) * 0.1;
    this.stats.p2grid = this.stats.p2grid * 0.9 + (g1 - g0) * 0.1;
    this.stats.p2tab = this.stats.p2tab * 0.9 + (g2 - g1) * 0.1;
    this.stats.p2rows = this.stats.p2rows * 0.9 + (t1 - g2) * 0.1;
    this.stats.p2civ = this.stats.p2civ * 0.9 + (c1 - c0) * 0.1;
    this.stats.p2bld = this.stats.p2bld * 0.9 + (c2 - c1) * 0.1;
  }

  getRng(): number {
    // 【v1.5 parity 根因十二号修复】归一有符号：JS 路径的 rngA 经 |0 恒为 [-2^31, 2^31)，
    // 旧版直读 Uint32Array 得无符号值——同一位形不同数字表示（2944739406 vs -1350227890），
    // 官方 parity 门按字符串比对 rngA → 符号位一翻转即假阳性「分歧」（v0.98 台账首字节差实为表示差）
    return this.vRng[0] | 0;
  }

  // ═══════ v1.5 跨路径 parity 诊断仪器：逐 draw 追踪（生产恒关 —— 仅 diag-drawseq 使用）═══════
  /** 开启/关闭追踪（开启即清零；wbcore v6 导出） */
  traceCtrl(on: boolean): void {
    const ex = this.ex as unknown as { wb_trace_ctrl?: (v: number) => void } | null;
    ex?.wb_trace_ctrl?.(on ? 1 : 0);
  }
  /** 读取追踪流：draws=每 rng 推进后的状态 u32；marks=[slot, 起始状态, draw游标]×N；scans=敌扫描；posts=批后位置 */
  traceDump(): { draws: Uint32Array; marks: Uint32Array; scans: Uint32Array; posts: Uint32Array } {
    const ex = this.ex as unknown as {
      wb_trace_len?: () => number;
      wb_tracem_len?: () => number;
      wb_off?: (id: number) => number;
      wb_arena_ptr?: () => number;
      memory: { buffer: ArrayBuffer };
    } | null;
    if (!ex || !ex.wb_trace_len || !ex.wb_tracem_len) return { draws: new Uint32Array(0), marks: new Uint32Array(0), scans: new Uint32Array(0), posts: new Uint32Array(0) };
    const dn = ex.wb_trace_len();
    const mn = ex.wb_tracem_len();
    const base = ex.wb_arena_ptr!();
    const mem = ex.memory.buffer;
    const draws = new Uint32Array(mem, base + ex.wb_off!(168), dn).slice();
    const marks = new Uint32Array(mem, base + ex.wb_off!(169), mn * 3).slice();
    const scansLen = (ex as unknown as { wb_traces_len?: () => number }).wb_traces_len?.() ?? 0;
    const scans = new Uint32Array(mem, base + ex.wb_off!(171), scansLen * 4).slice();
    const postsLen = (ex as unknown as { wb_tracep_len?: () => number }).wb_tracep_len?.() ?? 0;
    const posts = new Uint32Array(mem, base + ex.wb_off!(172), postsLen * 5).slice();
    return { draws, marks, scans, posts };
  }

  // ══════════ v0.99 A3：物理软分离内核（镜像网格 → 移动清单回写）══════════
  /** 本 tick 镜像是否已 pack（物理内核前置条件 —— grid/热列新鲜度） */
  mirrorFresh(engine: GameEngine): boolean { return this.active() && this.batchReady && this.ensureWorld(engine) && this.lastPackTick === engine.tickCount; }
  private lastPackTick = -1;

  /** 软分离一步：Rust 桶式两两互推 → 移动清单 x/y 拷回 JS 单位（在 unitsReap 之前调用 —— 槽位与 pack 行对齐）。
   *  返回互推对数；-1 = 内核不可用（调用方走 JS 原路径）。 */
  /** v1.5.1 夜患名册灌包（sleepTick 每 4 tick 调用——白昼传空册即清零；内核睡眠门 dangerNear 读）。
   *  条目布局：4×f64 = [x, y, civId(-2=野性敌意), predFlag]（与 units.rs dang_near 同构）。 */
  packDang(dang: { x: number; y: number }[], dangCiv: number[], dangPred: boolean[]): void {
    if (!this.ready || this.failed || !this.ex) return;
    const n = Math.min(dang.length, 512);
    const dn = this.cU32(OFF_DANGN, 1);
    dn[0] = n;
    const d = this.cF64(OFF_DANG, 512 * 4);
    for (let k = 0; k < n; k++) {
      d[k * 4] = dang[k].x; d[k * 4 + 1] = dang[k].y;
      d[k * 4 + 2] = dangCiv[k] ?? -2; d[k * 4 + 3] = dangPred[k] ? 1 : 0;
    }
  }

  physicsTick(engine: GameEngine): number {
    if (!this.mirrorFresh(engine)) return -1;
    // v1.7.0 SoA：内核直写 arena（UX/UY）—— JS 侧拷回循环退役（旧版自赋值），
    // 移动清单 phyList 保留给诊断仪器读取
    return this.ex!.wb_physics_tick();
  }

  /** v1.8.0 A4：受击击退一步（收尸后第二相位调用——与 JS 路径「分离→收尸→击退」相位序恒同）。
   *  n = 收尸后压缩行数（moveRow 后 slot 0..n 与 units 数组严格对齐）。返回击退数；-1 = 内核不可用（JS 回退）。 */
  kbTick(engine: GameEngine, n: number): number {
    if (!this.mirrorFresh(engine)) return -1;
    return this.ex!.wb_kb_tick(n);
  }

  /** v1.9.0：水生搁浅通道一步（每 tick；beach 通道在 unitsTick 之后的引擎通道层）。
   *  rng 双向同步（atmTick 同款契约）：JS 侧自 postBatchSync 后的消耗接上，通道后回写。
   *  返回处理行数；-1 = 内核不可用（JS 回退参考实现）。 */
  beachTick(engine: GameEngine, n: number): number {
    if (!this.mirrorFresh(engine)) return -1;
    this.vRng[0] = engine.rngA >>> 0; // arena ← JS（接力段/后续通道的流位接续）
    const r = this.ex!.wb_beach_tick(n);
    engine.rngA = this.getRng(); // JS ← arena（通道消耗回写）
    return r;
  }

  // ══════════ v1.13.0 emerge.rs 三通道（#111/#112 机制内核化） ══════════

  /** v1.13.0：个体盛衰一步（每 40 tick = 1 年；纯列算术零 rng）。
   *  JS 预打包 TDMG 列（u.tDmg ?? 1）；USCAR 为 JS 真相列（视图即真相，免打包）。
   *  返回处理行数；-1 = 内核不可用（JS 回退参考实现）。 */
  senescenceTick(engine: GameEngine, n: number): number {
    if (!this.mirrorFresh(engine)) return -1;
    const td = this.cF64(OFF_TDMG, this.nu); // v1.16.2：随 MAX_UNITS（旧 4096 字面量截断万单位世界）
    for (let s = 0; s < n; s++) {
      const u = engine.units[s];
      td[s] = u.tDmg ?? 1;
    }
    return this.ex!.wb_senescence_tick(n);
  }

  /** v1.13.0：聚落引力圈一步（每 30 tick；rng 双向同步——每越界者恰 2 掷）。
   *  JS 预打包 EMIN 文明表（cx/cy/actR/war/alive）+ GOH 归途旗标。
   *  返回牵引数；-1 = 内核不可用（JS 回退参考实现）。 */
  rangeTick(engine: GameEngine, n: number, civs: { cx: number; cy: number; actR: number; war: boolean; alive: boolean }[]): number {
    if (!this.mirrorFresh(engine)) return -1;
    const em = this.cF64(OFF_EMIN, 64 * 5);
    const nc = Math.min(civs.length, 64);
    for (let c = 0; c < nc; c++) {
      const q = civs[c];
      em[c * 5] = q.alive ? q.cx : NaN;
      em[c * 5 + 1] = q.alive ? q.cy : NaN;
      em[c * 5 + 2] = q.actR;
      em[c * 5 + 3] = q.war ? 1 : 0;
      em[c * 5 + 4] = q.alive ? 1 : 0;
    }
    const gb = this.cU8(OFF_GOH, this.nu);
    for (let s = 0; s < n && s < this.nu; s++) gb[s] = engine.units[s].goHome != null ? 1 : 0;
    this.vRng[0] = engine.rngA >>> 0;
    const r = this.ex!.wb_range_tick(n);
    engine.rngA = this.getRng();
    return r;
  }

  /** v1.13.0：游群扫描（每 120 tick；零 rng 纯计算）→ 群表（TS 侧经 BANDID 列重建成员清单）。
   *  返回 null = 内核不可用（JS 回退 scanBands）；否则 { race, n, minority, cx, cy }[]（≤12 群，规模降序）。 */
  bandScan(engine: GameEngine, n: number): { race: number; n: number; minority: number; cx: number; cy: number }[] | null {
    if (!this.mirrorFresh(engine)) return null;
    this.ex!.wb_band_scan(n);
    const bt = new DataView(this.mem, this.at(OFF_BANDT), 8 + 12 * 48);
    const count = bt.getUint32(0, true);
    const out: { race: number; n: number; minority: number; cx: number; cy: number }[] = [];
    for (let r = 0; r < count && r < 12; r++) {
      const b = 8 + r * 48;
      out.push({
        race: bt.getUint32(b, true),
        n: bt.getUint32(b + 4, true),
        minority: bt.getUint32(b + 8, true),
        cx: bt.getFloat64(b + 16, true),
        cy: bt.getFloat64(b + 24, true),
      });
    }
    return out;
  }

  /** v1.13.0：BANDID 列视图（bandScan 后 TS 重建成员清单：slot → 群号 0..11，-1 = 无） */
  bandIdView(): Int32Array | null {
    if (!this.ready || this.failed || !this.ex) return null;
    return this.cI32(OFF_BANDID, this.nu);
  }

  /** v1.13.0：战术演化核视图（TACW f64×8×512 + TACCTL u32×1）——tac-core 双模式绑定入口。
 *  视图即真相：TS 学习写面直写 arena，内核 flight/stance 调制即时可读。 */
  tacwViews(): { w: Float64Array; ctl: Uint32Array } | null {
    if (!this.ready || this.failed || !this.ex) return null;
    return { w: this.cF64(OFF_TACW, 512 * 8), ctl: this.cU32(OFF_TACCTL, 1) };
  }

  /** v1.8.0 死亡门：内核击杀待收尸计数（mark_dead 0→1 跳变累计；reap 消费后归零） */
  kernelDeadPending(): number {
    if (!this.ready || this.failed || !this.ex) return 0;
    return this.vKdead[0];
  }

  // ══════════ v1.9.0 段打包记忆化（civ 签名 / fam 版本门 / bhp 提升）══════════
  /** civ 行签名缓存（engine.civPackSig 输出；行值未变 → pack2 跳过该行重灌） */
  private civSigMemo: string[] = [];
  /** fam 段版本门（engine.famPackVer —— 家族账本无变异 → 整段跳过） */
  private lastFamPackVer = -1;
  /** per-civ bhp 提升缓存（BLD 段局部使用） */
  private bhpScratch = new Float64Array(64);

  /** v1.8.0 死亡门：内核计数归零（unitsReap 消费后 / 世界重置时） */
  resetKernelDead(): void {
    if (!this.ready || this.failed || !this.ex) return;
    this.vKdead[0] = 0;
  }

  // ══════════ v0.99 A2：大气场内核（场计算一步 → 效果格清单回放）══════════
  /** 大气内核就绪（wasm v3 + worldInit 完成） */
  atmReady(engine: GameEngine): boolean { return this.active() && this.ensureWorld(engine); }

  /** 打包一步所需的输入（ctl/气压系统/风暴/四场 + 地形镜像补灌） */
  atmPack(engine: GameEngine, p: {
    season: number; itcz: number; jet: number; windPhase: number; seed: number;
    ps: { x: number; y: number; kind: number; str: number }[];
    storms: { x: number; y: number; strength: number }[];
    moist: Float32Array; ash: Float32Array; sst: Float32Array | null; flood: Float32Array;
    aw: number; ah: number;
  }): void {
    if (!this.atmReady(engine)) return;
    const C = this.aCtl;
    const psN = Math.min(8, p.ps.length);
    const stN = Math.min(8, p.storms.length);
    C[0] = p.season; C[1] = p.itcz; C[2] = p.jet; C[3] = p.windPhase; C[4] = p.seed;
    C[5] = psN; C[6] = stN; C[7] = 0; C[8] = p.aw; C[9] = p.ah;
    for (let k = 0; k < psN; k++) { const q = p.ps[k]; this.aPs[k * 4] = q.x; this.aPs[k * 4 + 1] = q.y; this.aPs[k * 4 + 2] = q.kind; this.aPs[k * 4 + 3] = q.str; }
    for (let k = 0; k < stN; k++) { const q = p.storms[k]; this.aSt[k * 3] = q.x; this.aSt[k * 3 + 1] = q.y; this.aSt[k * 3 + 2] = q.strength; }
    const n = p.aw * p.ah;
    this.aMoist.set(p.moist.subarray(0, n));
    this.aAsh.set(p.ash.subarray(0, n));
    if (p.sst) this.aSst.set(p.sst.subarray(0, n)); else this.aSst.fill(0, 0, n);
    this.aFlood.set(p.flood.subarray(0, n));
    // 地形镜像：批内核活跃时 pack2 本 tick 已灌（gTerr 新鲜）；仅大气模式自灌（40KB memcpy ≈ 0.01ms 可忽略，
    // 无条件灌零陈旧风险）
    if (!this.batchReady) this.gTerr.set(engine.terrain);
  }

  /** 场计算一步 → 效果格数（-1 = 内核不可用） */
  atmStep(): number { return this.ex ? this.ex.wb_atm_step() : -1; }

  /** 拷回四场 + 全局灰烬平均 */
  atmSync(p: { moist: Float32Array; ash: Float32Array; flood: Float32Array; rain: Uint8Array; n: number }): number {
    p.moist.set(this.aMoist.subarray(0, p.n));
    p.ash.set(this.aAsh.subarray(0, p.n));
    p.flood.set(this.aFlood.subarray(0, p.n));
    p.rain.set(this.aRain.subarray(0, p.n));
    return this.aCtl[7];
  }

  /** 效果格（降雨 ≥45，格下标升序 —— TS 按原序回放 rng 门控效果保持消费序位等） */
  atmEffCount(): number { return this.aEff[0]; }
  atmEffCell(k: number): number { return this.aEff[1 + k]; }

  /** v1.7.0 SoA：纯航行/神力 bail 专用超轻续批 —— 行已由访问器直写 arena（零行工作），
   *  仅同步标量（rng 流位 / fx 预算队列）+ wb_pack_end 计数重建。任何爆炸面（spawn 增行等）
   *  天然兼容：pack_end 以新 n 重建，无 lastPackN 一致性守卫需求。 */
  packSail(engine: GameEngine, slot: number): void {
    void slot; // v1.7.0：行状态已实时（访问器）；参数保留兼容 engine 调用面
    if (!this.ensureWorld(engine)) return;
    const t0 = performance.now();
    const n = engine.units.length;
    // —— rng 同步（JS 接力段消耗的流位 —— 内核续批必须接上）——
    this.vRng[0] = engine.rngA >>> 0;
    // —— fx 虚拟队列（回放/海难 fx 增长 —— Rust fx 预算依赖）——
    this.cI32(OFF_FXLEN, 1)[0] = engine.effects.length;
    {
      const fmin = this.cI32(OFF_FXMIN, 1600);
      let k = 0;
      // 【性能 v1.4】e.minor 出生即定型（与 pack2 同口径）
      const effs = engine.effects;
      for (let i = 0; i < effs.length && k < 1600; i++) {
        if (effs[i].minor) fmin[k++] = i;
      }
      this.cI32(OFF_FXMINN, 1)[0] = k;
    }
    this.ex!.wb_pack_end(n);
    this.batchReady = true;
    this.stats.packs++;
    this.stats.litePacks++;
    this.stats.pack2Ms = this.stats.pack2Ms * 0.9 + (performance.now() - t0) * 0.1;
  }

  // ══════════ v1.7.0 SoA：写透通道（替代旧 touchMeta/markWild/markSpb/touchRow 漏斗） ══════════
  // 旧漏斗语义「置脏标 → 下 tick 重灌」退役：JS 写点即刻直达 arena，无窗口期、无漏检面。
  // verifyTables/verifyMeta 双向对账随之退役——镜像唯一化后不存在「两侧不一致」的可表达状态。

  /** wild 表写透（engine.bumpWild 收口：传绝对值 SET —— 幂等；wasm 未激活时仅 Map） */
  writeWild(engine: GameEngine, r: number, v: number): void {
    if (r < 0 || r >= 512 || !this.ready || this.failed || !this.ensureWorld(engine)) return;
    this.vWild[r] = v;
  }

  /** 表初灌窗口重开（generate/applySave 清零收口：wild+spb 下次 packTables 从 JS Map 全量重灌） */
  resetArenaTables(engine: GameEngine): void {
    if (!this.ready || this.failed || !this.ensureWorld(engine)) return;
    this.tablesFilled = false;
  }

  /** v1.7.0 SoA 兼容存根：镜像唯一化后无「两侧不一致」可表达——恒 0（旧诊断脚本契约保留） */
  verifyMeta(engine: GameEngine): number {
    void engine;
    return 0;
  }

  /** spb 基因表写透（speciate/存档恢复收口：单种族 4×f64 + 旗标） */
  writeSpb(engine: GameEngine, r: number, g: { s: number; d: number; h: number; r: number } | null): void {
    if (r < 0 || r >= 512 || !this.ready || this.failed || !this.ensureWorld(engine)) return;
    if (g == null) { this.vSpbh[r] = 0; return; }
    this.vSpb[r * 4] = g.s; this.vSpb[r * 4 + 1] = g.d; this.vSpb[r * 4 + 2] = g.h; this.vSpb[r * 4 + 3] = g.r;
    this.vSpbh[r] = 1;
  }

  /** 收尸换行的 arena 侧原子搬移（engine unitsReap 收口：units[i]=last 后调用）。
 *  v1.8.0：同步登记 RIDX 重定向（内核 KB 网格候选解析到对象当前行——与 JS 桶候选读位严格一致） */
  moveRow(to: number, from: number): void {
    storeMoveRow(to, from);
    if (this.ready && !this.failed && this.ex) this.ex.wb_redirect(from, to);
  }

  getNeuroCalls(): [number, number, number] {
    const v = this.cU32(OFF_NEUCALL, 3);
    return [v[0], v[1], v[2]];
  }
  getActN(): number { return this.cI32(OFF_ACTN, 1)[0]; }
  getDlistN(): number { return this.cI32(OFF_DLISTN, 1)[0]; }
  getDlist(): Uint32Array { return this.vDlist; }
  getWildCounts(): Int32Array { return this.cI32(OFF_WILD, 512); }
  getCounters(): Float64Array { return this.cF64(OFF_CNT, 16); }
  getFamilyCount(): number { return this.cI32(OFF_FAMN, 1)[0]; }
  getFamilySeq(): number { return this.cI32(OFF_FMSEQ, 1)[0]; }
  getItemCount(): number { return this.cI32(OFF_ITMN, 1)[0]; }
  getFireCount(): number { return this.cI32(OFF_FIREN, 1)[0]; }

  // ══════════ 批处理调用 ══════════
  batch(engine: GameEngine, from: number, limit = 0): BatchResult {
    const ex = this.ex!;
    const t0 = performance.now();
    const rc = ex.wb_units_batch(from, limit);
    const t1 = performance.now();
    this.stats.batches++;
    this.stats.batchMs = this.stats.batchMs * 0.9 + (t1 - t0) * 0.1;
    const out: BatchResult = { code: rc, slot: 0, kind: 0, data: this.vBailP };
    if (rc === 2) {
      out.slot = this.cU32(OFF_BAILS, 1)[0];
      out.kind = this.cU32(OFF_BAILK, 1)[0];
      this.stats.bails++;
    }
    return out;
  }

  /** JS 接力 spawn 后通知 Rust 增长（新行已由 repackLite 写入） */
  grow(n: number): void { this.ex!.wb_grow(n); }

  // ══════════ 动作回放（显式偏移模式 —— 与 units.rs 写方布局逐字段对齐）══════════
  replayActions(engine: GameEngine): void {
    const t0 = performance.now();
    const n = this.getActN();
    const a = this.vAct;
    const dv = this.actDv;
    const base = this.actBase;
    const fxPrefs = engine.fxPrefs;
    let cur = 0;
    while (cur < n) {
      const p = cur; // 记录基
      const op = a[p];
      switch (op) {
        case ACT_FX: { // 76B: kind@1 quiet@2 textOp@3 textArg@4 src@8 ttl@16 x@24 y@32 r@40 x0@48 y0@56 dmg@64
          const kind = a[p + 1];
          const quiet = a[p + 2] !== 0;
          const textOp = a[p + 3];
          const textArg = dv.getUint32(p + 4, true);
          const srcCiv = dv.getInt32(p + 8, true);
          const ttl = dv.getFloat64(p + 16, true);
          const x = dv.getFloat64(p + 24, true);
          const y = dv.getFloat64(p + 32, true);
          const rr = dv.getFloat64(p + 40, true);
          const x0 = dv.getFloat64(p + 48, true);
          const y0 = dv.getFloat64(p + 56, true);
          const dmg = dv.getFloat64(p + 64, true);
          cur += ACT_SIZE.get(ACT_FX)!;
          const hasOpts = !Number.isNaN(x0);
          const opts: Record<string, unknown> = {};
          if (hasOpts) { opts.x0 = x0; opts.y0 = y0; }
          if (rr !== 1 || hasOpts) opts.r = rr;
          if (srcCiv >= 0) opts.src = srcCiv;
          if (!Number.isNaN(dmg)) opts.dmg = dmg;
          if (quiet) opts.quiet = true;
          if (textOp === 1) opts.text = '吞噬';
          else if (textOp === 2) opts.text = '石化';
          else if (textOp === 3) opts.text = '毒';
          else if (textOp === 4) opts.text = '闪';
          else if (textOp === 5) opts.text = (textArg ? '暴' : '') + '-' + Math.round(dmg);
          else if (textOp === 6) opts.text = this.itemIds[textArg] ?? '';
          else if (textOp === 7) opts.text = '饱'; // v1.5 parity：肉块捡食饱食提示
          { // 【性能 v1.4】minor 出生即定型（与 fx() 同集合 FX_MINOR_KINDS）
            const ek = FX_KINDS[kind] as never;
            const eff: Effect = { kind: ek, x, y, x0: hasOpts ? x0 : x, y0: hasOpts ? y0 : y, r: 1, age: 0, ttl, seed: 0, dir: 0, ...(opts as object) };
            eff.minor = FX_MINOR_KINDS.has(eff.kind as never);
            engine.effects.push(eff);
          }
          break;
        }
        case ACT_FX_EVICT: { // 8B: victim@4
          const victim = dv.getInt32(p + 4, true);
          cur += ACT_SIZE.get(ACT_FX_EVICT)!;
          if (victim >= 0 && victim < engine.effects.length) engine.effects.splice(victim, 1);
          break;
        }
        case ACT_SND: { // 8B: kind@1
          const k = a[p + 1];
          cur += ACT_SIZE.get(ACT_SND)!;
          engine.onSound?.(SNDS[k] as never);
          break;
        }
        case ACT_EVT: { // 48B: kind@1 a@4 b@8 f0@16 f1@24 x@32 y@40
          const kind = a[p + 1];
          const ea = dv.getInt32(p + 4, true);
          const eb = dv.getInt32(p + 8, true);
          const f0 = dv.getFloat64(p + 16, true);
          const x = dv.getFloat64(p + 32, true);
          const y = dv.getFloat64(p + 40, true);
          cur += ACT_SIZE.get(ACT_EVT)!;
          const byId = (id: number) => engine.unitById.get(id);
          const nm = (id: number) => byId(id)?.name ?? '?';
          const civN = (c: number) => engine.civs[c]?.name ?? '';
          switch (kind) {
            case 1: engine.addEvent('shipwreck', `「${nm(ea)}」的航船被克拉肯拖入了深渊`, { x, y }); break;
            case 2: engine.addEvent('petrify', `「${nm(ea)}」与蛇怪对视，化作了石像`, { x, y }); break;
            case 3: engine.addEvent('revenge', `「${nm(ea)}」手刃仇敌「${nm(eb)}」，血仇得报`, { x, y }); break;
            case 4: {
              const u = byId(ea);
              engine.addEvent('legend', `传奇武士 ${nm(ea)}（${u && u.civ >= 0 ? civN(u.civ) : '流浪'}）达成了 10 次击杀`, { x, y });
              break;
            }
            case 5: {
              const fam = engine.families.get(ea);
              const u = byId(eb);
              if (fam && u) engine.addEvent('lineage', `「${fam.name}」家族的 ${u.name} 阵斩十敌，成为家族英雄（先祖 ${fam.founder}）`, { x: u.x, y: u.y });
              break;
            }
            case 6: {
              const fam = engine.families.get(ea);
              // 深度打磨：只播文明种族的家族里程碑——野生动物家族静默成长（鸡窝添丁不上世界纪事）。
              // rust 内核侧 family_milestone 已做同一取舍；桥接端兜底判断，双保险防漏改一侧
              if (fam && RACES[fam.race]?.isCiv) engine.addEvent('lineage', `${RACES[fam.race]?.name ?? ''}「${fam.name}」家族枝繁叶茂 —— 族人已达 ${Math.round(f0)} 口（先祖 ${fam.founder}）`);
              break;
            }
            case 7: engine.addEvent('fireOut', `「${civN(ea)}」的国民提桶救火，扑灭了蔓延的火势`, { colorHex: engine.civs[ea]?.colorHex, x, y }); break;
            case 8: engine.addEvent('repair', `「${civN(ea)}」的工匠修复了受损的建筑，家园重焕生机`, { colorHex: engine.civs[ea]?.colorHex, x, y }); break;
            case 9: engine.addEvent('war', `「${civN(ea)}」的一支舰队（${Math.round(f0)} 艘战船）跨海远征`, { colorHex: engine.civs[ea]?.colorHex, x, y }); break;
            case 10: engine.addEvent('skeleton', '大地传来不祥的声响——一名死者化作了骷髅', { x, y }); break;
            case 11: {
              const u = byId(ea);
              const iname = this.itemIds[eb] ?? '神秘物品';
              engine.addEvent('loot', `${nm(ea)}（${u && u.civ >= 0 ? civN(u.civ) : RACES[u?.race ?? 0]?.name ?? '?'}）获得了传说之物「${iname}」`, { x, y });
              break;
            }
          }
          break;
        }
        case ACT_TOAST: { // 16B: kind@1 a@4 b@8
          const kind = a[p + 1];
          const ta = dv.getInt32(p + 4, true);
          const tb = dv.getInt32(p + 8, true);
          cur += ACT_SIZE.get(ACT_TOAST)!;
          if (kind === 1) engine.toast(`${engine.unitById.get(ta)?.name ?? '?'} 已斩获 10 次击杀`, 'info');
          else if (kind === 2) engine.toast(`${engine.unitById.get(ta)?.name ?? '?'} 拾取了${this.itemIds[tb] ?? ''}`, 'good');
          break;
        }
        case ACT_TERRAIN: { // 8B: i@1 t@5（写方 act_i32(p+1)+act_u8(p+5)）+ 边界护栏
          const i = dv.getInt32(p + 1, true);
          const t = a[p + 5];
          cur += ACT_SIZE.get(ACT_TERRAIN)!;
          if (i >= 0 && i < TILES) engine.setTerrain(i, t);
          break;
        }
        case ACT_IGNITE: { // 8B: i@1 val@5 + 边界护栏
          const i = dv.getInt32(p + 1, true);
          const v = a[p + 5];
          cur += ACT_SIZE.get(ACT_IGNITE)!;
          if (i >= 0 && i < TILES) {
            engine.fire[i] = v;
            engine.fireSet.add(i);
          }
          break;
        }
        case ACT_FIRE_CLEAR: { // 8B: i@1 —— v1.8.0 事件流正式化：双写方已统一 8B（白行者霜寒 5B 写方对齐），
          // 旧前瞻 opcode 消歧 hack 退役（其 validOp 1..23 未含 ACT_WAKE=24，霜寒灭火后接惊醒存在流错位隐患）
          const i = dv.getInt32(p + 1, true);
          const T = TILES; // W*H 世界格数（与 rust-core TILES 一致）
          cur += ACT_SIZE.get(ACT_FIRE_CLEAR)!;
          if (i >= 0 && i < T) {
            engine.fire[i] = 0;
            engine.fireSet.delete(i);
          }
          break;
        }
        case ACT_BHP: { // 16B: i@1 hp@8
          const i = dv.getInt32(p + 1, true);
          const hp = dv.getFloat64(p + 8, true);
          cur += ACT_SIZE.get(ACT_BHP)!;
          engine.bHp.set(i, hp);
          break;
        }
        case ACT_DMG_ADD: { // 8B: i@1（Task 50 字段偏移修复：写方 act_i32(p+1) —— 旧读方读 @4 拿到陈旧字节，
          // 每次建筑受损登记都把垃圾 tile 塞进 damagedSet → Rust damaged_near 读 BLDK[垃圾] → OOB）
          const i = dv.getInt32(p + 1, true);
          cur += ACT_SIZE.get(ACT_DMG_ADD)!;
          if (i >= 0 && i < TILES) engine.damagedSet.add(i);
          break;
        }
        case ACT_DMG_DEL: { // 8B: i@1（与写方对齐 + 边界护栏）
          const i = dv.getInt32(p + 1, true);
          cur += ACT_SIZE.get(ACT_DMG_DEL)!;
          if (i >= 0 && i < TILES) engine.damagedSet.delete(i);
          break;
        }
        case ACT_CIV: { // 16B: field@1 civ@4 d@8
          const field = a[p + 1];
          const c = dv.getInt32(p + 4, true);
          const d = dv.getFloat64(p + 8, true);
          cur += ACT_SIZE.get(ACT_CIV)!;
          const civ = engine.civs[c];
          if (civ) {
            if (field === 0) civ.pop += d;
            else if (field === 1) civ.houses += d;
            else if (field === 2) civ.gold = (civ.gold ?? 0) + d;
          }
          break;
        }
        case ACT_SPAWN: { // 256B: id@4 race@8 civ@12 x@16 y@24 maxHp@32 dmg@40 speed@48 maxAge@56 breath@64 trait@72 job@76 flip@80 parity@81 infected@82 fam@84 fgn@88 tDmg@96 tHp@104 gene@112..136 nameLen@144 name@145
          const id = dv.getUint32(p + 4, true);
          const race = dv.getUint32(p + 8, true);
          const civ = dv.getInt32(p + 12, true);
          const x = dv.getFloat64(p + 16, true);
          const y = dv.getFloat64(p + 24, true);
          const maxHp = dv.getFloat64(p + 32, true);
          const dmg = dv.getFloat64(p + 40, true);
          const speed = dv.getFloat64(p + 48, true);
          const maxAge = dv.getFloat64(p + 56, true);
          const breath = dv.getFloat64(p + 64, true);
          const trait = dv.getInt32(p + 72, true);
          const job = dv.getInt32(p + 76, true);
          const flip = a[p + 80] !== 0;
          const parity = a[p + 81];
          const infected = a[p + 82] !== 0;
          const mount = a[p + 83] !== 0; // v1.10.0 根因十四：乘骑位（内核已乘 speed×1.45/dmg×1.2 于列——壳仅取旗）
          const fam = dv.getInt32(p + 84, true);
          const fgn = dv.getInt32(p + 88, true);
          const tDmg = dv.getFloat64(p + 96, true);
          const tHp = dv.getFloat64(p + 104, true);
          const gs = dv.getFloat64(p + 112, true);
          const gd = dv.getFloat64(p + 120, true);
          const gh = dv.getFloat64(p + 128, true);
          const gr = dv.getFloat64(p + 136, true);
          const nameLen = a[p + 144];
          const nameBytes = a.slice(p + 145, p + 145 + 32);
          cur += ACT_SIZE.get(ACT_SPAWN)!;
          // 【性能 v1.4】shell 定型出生：与 spawnUnit 同一形状（90 槽）—— 否则内核繁衍的后代
          // 形状与 JS 出生单位分裂（58/61/90 三族实测），热列打包/写回全部 megamorphic。
          // v1.7.0 SoA：无行壳 —— 内核 spawn_unit 已写 arena 行（出生值），且批循环 live_len 动态上限
          // 会让同 tick 新生被立即处理（年龄/位移/消耗抽签）；旧序靠 replay→writeback 意外复原后态，
          // 现列即真相：回放只建壳 + 瞬态字段（tDmg/tHp 不入列，动作携带）+ 渲染锚点，不触碰任何列。
          const u = makeUnitShellNoRow(engine.units.length);
          u.tDmg = tDmg; u.tHp = tHp;
          if (mount) u.mount = 1; // 乘骑旗（渲染骑兵精灵/存档 mount 稀疏对/军团冲锋计数）
          u.rx = u.x; u.ry = u.y; // 渲染锚点（读列现值——若已被批处理则为处理后位）
          ensureJsRowColumns(engine.units.length); // JS 真相列 + 派生列兜底（内核不写——脏行残留会污染分离/繁衍闸）
          engine.units.push(u);
          engine.unitById.set(id, u);
          break;
        }
        case ACT_FAM_NEW: { // 32B: id@4 race@8 preIdx@12 postIdx@13 founded@16 founderSlot@24
          const id = dv.getInt32(p + 4, true);
          const race = dv.getInt32(p + 8, true);
          const preIdx = a[p + 12];
          const postIdx = a[p + 13];
          const founded = dv.getFloat64(p + 16, true);
          const founderSlot = dv.getInt32(p + 24, true);
          cur += ACT_SIZE.get(ACT_FAM_NEW)!;
          const GE = engine.constructor as unknown as Record<string, string[]>;
          const founder = engine.units[founderSlot];
          engine.families.set(id, {
            id, name: (GE['FAM_PRE'] ?? [])[preIdx] + (GE['FAM_POST'] ?? [])[postIdx],
            race, founded: Math.floor(founded), founder: founder?.name ?? '?',
            members: 1, heroes: 0, kills: 0, peak: 1, milestones: 0,
          });
          // v1.6.1 parity 修复：js newFamily 尾部 pruneFamilies LRU 同口径（>240 时清 20 家绝嗣无战功）。
          //   旧重放缺此步 → wasm 路径家族 Map 只涨不修 → 涨过 256 → 内核 new_family 失败 →
          //   出生 6% 分支多耗 1 draw（t633 狼群猎杀首裂链）
          engine.pruneFamilies();
          break;
        }
        case ACT_FAM_MILE: { // 16B: famId@4
          const famId = dv.getInt32(p + 4, true);
          cur += ACT_SIZE.get(ACT_FAM_MILE)!;
          const f = engine.families.get(famId);
          if (f) {
            f.members++;
            (engine as unknown as { familyMilestone: (f: unknown) => void }).familyMilestone(f);
          }
          break;
        }
        case ACT_FAM_ONKILL: { // 16B: famId@4 uId@8 killsNow@12
          const famId = dv.getInt32(p + 4, true);
          const uId = dv.getInt32(p + 8, true);
          const killsNow = dv.getInt32(p + 12, true);
          cur += ACT_SIZE.get(ACT_FAM_ONKILL)!;
          const f = engine.families.get(famId);
          if (f) {
            f.kills++;
            if (killsNow === 10) f.heroes++;
          }
          break;
        }
        case ACT_BATTLE: { // 16B: bi@4 exp@8
          const bi = dv.getInt32(p + 4, true);
          const exp = dv.getInt32(p + 8, true);
          cur += ACT_SIZE.get(ACT_BATTLE)!;
          engine.activeBattles.set(bi, exp);
          if (engine.activeBattles.size > 64) {
            for (const [k, e2] of engine.activeBattles) {
              if (e2 <= engine.tickCount) engine.activeBattles.delete(k);
            }
          }
          break;
        }
        case ACT_WARKILL: { // 16B: a@4 b@8
          const wa = dv.getInt32(p + 4, true);
          const wb = dv.getInt32(p + 8, true);
          cur += ACT_SIZE.get(ACT_WARKILL)!;
          const killer = engine.unitById.get(wa);
          const victim = engine.unitById.get(wb);
          if (killer && victim) (engine as unknown as { onWarKill: (a: Unit, b: Unit) => void }).onWarKill(killer, victim);
          break;
        }
        case ACT_ITEM_DEL: { // 16B: i@4
          const i = dv.getInt32(p + 4, true);
          cur += ACT_SIZE.get(ACT_ITEM_DEL)!;
          if (i >= 0 && i < engine.items.length) engine.items.splice(i, 1);
          break;
        }
        case ACT_CNT: { // 16B: idx@1 d@8
          const idx = a[p + 1];
          const d = dv.getFloat64(p + 8, true);
          cur += ACT_SIZE.get(ACT_CNT)!;
          if (idx === 0) engine.firesOut += d;
          else if (idx === 4) engine.statDragonsSlain += d;
          break;
        }
        case ACT_TELEM: { // 变长
          const kind = a[p + 1];
          if (kind === 2) { // decision 104B: uId@4 tick@8 f[9]@16 act@88 logp@96
            const uId = dv.getInt32(p + 4, true);
            const tick = dv.getInt32(p + 8, true);
            const f = new Array(9);
            for (let k = 0; k < 9; k++) f[k] = dv.getFloat64(p + 16 + k * 8, true);
            const act = a[p + 88];
            cur += 104;
            collectDecision(uId, tick, false, f, act);
          } else { // 变长（Task 50 尺寸对齐）：flee_end(16B: uId@4 tick@8) / enemy_gone(12B: uId@4 tick@8 —— 写方 act_reserve(12)) / kill(16B: uId@4 maxHp@8)
            const uId = dv.getInt32(p + 4, true);
            if (kind === 1) { cur += 16; collectFleeEnd(uId, dv.getInt32(p + 8, true)); }
            else if (kind === 3) { cur += 12; collectEnemyGone(uId, dv.getInt32(p + 8, true)); }
            else if (kind === 4) { cur += 16; collectKill(uId, dv.getFloat64(p + 8, true)); }
            else cur += 16;
          }
          break;
        }
        case ACT_CORPSE: { // 20B（Task 50 尺寸对齐：Rust 写方 act_reserve(20) —— 注意写方 y@16 自溢出 4 字节，
          // 读者游标必须匹配写方游标 20 而非字段布局 24，否则每次尸体动作流错位 4 字节）: stone@4 undead@5 x@8 y@16
          const stone = a[p + 4] !== 0;
          const undead = a[p + 5] !== 0;
          const x = dv.getFloat64(p + 8, true);
          const y = dv.getFloat64(p + 16, true);
          cur += ACT_SIZE.get(ACT_CORPSE)!;
          if (fxPrefs.corpses) (engine as unknown as { addCorpse: (x: number, y: number, s: boolean, u: boolean) => void }).addCorpse(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, stone, undead);
          break;
        }
        case ACT_BLOOD: { // 24B: big@1 x@8 y@16
          const big = a[p + 1] !== 0;
          const x = dv.getFloat64(p + 8, true);
          const y = dv.getFloat64(p + 16, true);
          cur += ACT_SIZE.get(ACT_BLOOD)!;
          if (fxPrefs.blood) {
            const bld = (engine as unknown as { blood: { x: number; y: number; age: number; seed: number; big: boolean }[] }).blood;
            bld.push({ x, y, age: 0, seed: 0, big });
            const BM = (engine.constructor as unknown as Record<string, number>)['BLOOD_MAX'] ?? 400;
            if (bld.length > BM) bld.splice(0, bld.length - BM);
          }
          break;
        }
        case ACT_WAKE: { // 8B: uId@4 —— 睡眠门内核侧惊醒（v1.5.1）：JS 清 sleep/goHome/goHomeAt
          const uId = dv.getInt32(p + 4, true);
          cur += ACT_SIZE.get(ACT_WAKE)!;
          const wu = engine.unitById.get(uId);
          if (wu) { wu.sleep = undefined; wu.goHome = undefined; wu.goHomeAt = undefined; }
          break;
        }
        default:
          cur = n; // 未知动作：防御性终止
          break;
      }
    }
    const t1 = performance.now();
    this.stats.replayMs = this.stats.replayMs * 0.9 + (t1 - t0) * 0.1;
    this.stats.actions = n;
    new Int32Array(this.mem, this.at(OFF_ACTN), 1)[0] = 0;
  }

  // ══════════ v1.7.0 SoA：批后同步（原 writeback 退役——行数据已实时，仅余内核权威标量） ══════════
  // 旧 writeback 逐脏行拷贝 ~60 列（COLMASK 门控 ≈0.21ms/tick）整体退役：UnitShell 访问器下
  // arena 即真相、内核写即刻可见。本方法仅回写「内核为权威」的全局标量：
  // wild 计数（bump_wild 直写 arena）/ 计数器 / 序列号 / 神经调用统计。
  postBatchSync(engine: GameEngine): void {
    // —— 血仇列反向同步（gIds/gVal 是 JS 数组态——内核 add_grudge 直写列；旧 writeback 的唯一残留职责） ——
    // 脏行门控：colmask hi bit9（gln/gids/gval 写位）；bail 接力前调用 → 接力段读到新鲜血仇（与旧序一致）
    {
      const dn = this.getDlistN();
      const dlist = this.vDlist;
      const cm = this.vColmask;
      const R = this.row;
      const units = engine.units;
      for (let k = 0; k < dn; k++) {
        const i = dlist[k];
        if (i >= units.length) continue;
        if ((cm[i * 2 + 1] & 512) === 0) continue;
        const gl = R.gln[i];
        if (gl >= 0) {
          const gLen = gl < 8 ? gl : 8; // 与旧版一致：镜像槽上限 8（gln 可存 >8，只镜像前 8）
          const ids: number[] = []; const vals: number[] = [];
          for (let g = 0; g < gLen; g++) { ids.push(R.gids[i * 8 + g]); vals.push(R.gval[i * 8 + g]); }
          units[i].gIds = ids; units[i].gVal = vals;
        } else { units[i].gIds = undefined; units[i].gVal = undefined; }
      }
    }
    // wildCount 反向重建（JS Map 是派生缓存 —— 内核 spawn/饿毙直写 arena）
    const wild = this.getWildCounts();
    engine.wildCount.clear();
    for (let r = 0; r < 512; r++) if (wild[r] > 0) engine.wildCount.set(r, wild[r]);
    // 计数器回写
    const cnt = this.getCounters();
    engine.firesOut = cnt[0]; engine.lastFireOutEventTick = cnt[1];
    engine.repairsDone = cnt[2]; engine.lastRepairEventTick = cnt[3];
    engine.statDragonsSlain = cnt[4];
    // 序列号同步（Rust 侧 spawn/newFamily 递增）
    engine.unitSeq = new Uint32Array(this.mem, this.at(OFF_USEQ), 1)[0];
    engine.familySeq = new Int32Array(this.mem, this.at(OFF_FMSEQ), 1)[0];
    // 神经调用计数（面板统计）
    const nc = this.getNeuroCalls();
    neuroStats.calls[0] += nc[0]; neuroStats.calls[1] += nc[1]; neuroStats.calls[2] += nc[2];
    new Uint32Array(this.mem, this.at(OFF_NEUCALL), 3).fill(0);
  }
}

export const WBB = new WbBatch();
// bun 基准直灌支持（与 Stage 1 相同协议）
if (typeof window === 'undefined' && typeof globalThis !== 'undefined') {
  (globalThis as unknown as Record<string, unknown>).__wbbatchBootBytes = (bytes: Uint8Array) => WBB.boot(bytes);
}

// Stage 2 批内核 QA 钩子（必须在 WBB 声明之后 —— TDZ）
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__wbBatchCore = WBB;
  // v1.8.0 死亡门 QA 探针：agent-browser / 控制台核对「实际死行数 == 双侧计数」不变量
  (window as unknown as Record<string, unknown>).__pwbUstoreProbe = USTORE;
}
