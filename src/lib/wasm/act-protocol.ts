// ════════════════════════════════════════════════════════════════════
// 【v1.8.0 P2.1】ACT 事件流正式化 —— 协议表单一真相源（TS 侧）
// ────────────────────────────────────────────────────────────────────
// 事件流 = Rust 批内核 → JS 回放（单向；wbspatial.replayActions 消费）。
// 本表与 rust-core/src/lib.rs 的 ACT_SCHEMA 常量表成对存在：
//   · boot 时经 wb_act_proto()/wb_act_schema() 自描述读出内核侧表并逐一比对
//     （陈旧 wasm / 手改单侧 → boot 即刻拒绝激活，零存活窗口）；
//   · CI 的 check-wasm-abi 门再做一次离线全量比对。
// 协议演进：新事件两侧尾追加 + ACT_PROTO_VER +1 + wb_version +1。
//
// 事件槽布局（写方 units.rs act_reserve / 读方 wbspatial.replayActions 的字段偏移）
// 仍以两侧代码注释为准——本表登记的是「事件 id → 槽位字节数」，驱动读方游标推进
// 与协议漂移检测；变长事件（size=0）由读方按子类型切换。
// ════════════════════════════════════════════════════════════════════

/** 协议版本（与 rust-core ACT_PROTO_VER 成对；变更布局/增删事件时两侧同步 +1） */
export const ACT_PROTO_VER = 1;

export interface ActProtoEntry {
  /** 事件 id（Rust 写方 act_u8(p, ACT_*) 首字节） */
  id: number;
  /** 事件名（诊断输出用） */
  name: string;
  /** 槽位字节数；0 = 变长（读方按子类型切换：TELEM 按 kind） */
  size: number;
}

/** 全事件表（与 lib.rs ACT_SCHEMA 逐项成对——顺序即内核表序） */
export const ACT_PROTOCOL: readonly ActProtoEntry[] = [
  { id: 1, name: 'FX', size: 76 }, // kind@1 quiet@2 textOp@3 textArg@4 src@8 ttl@16 x@24 y@32 r@40 x0@48 y0@56 dmg@64
  { id: 2, name: 'FX_EVICT', size: 8 }, // victim@4
  { id: 3, name: 'SND', size: 8 }, // kind@1
  { id: 4, name: 'EVT', size: 48 }, // kind@1 a@4 b@8 f0@16 f1@24 x@32 y@40
  { id: 5, name: 'TOAST', size: 16 }, // kind@1 a@4 b@8
  { id: 6, name: 'TERRAIN', size: 8 }, // i@1 t@5
  { id: 7, name: 'IGNITE', size: 8 }, // i@1 val@5
  { id: 8, name: 'FIRE_CLEAR', size: 8 }, // i@1（v1.8.0 统一 8B——旧 5B 白行者写方已对齐，双尺寸消歧 hack 退役）
  { id: 9, name: 'BHP', size: 16 }, // i@1 hp@8
  { id: 10, name: 'DMG_ADD', size: 8 }, // i@1
  { id: 11, name: 'DMG_DEL', size: 8 }, // i@1
  { id: 12, name: 'CIV', size: 16 }, // field@1 civ@4 d@8
  { id: 13, name: 'SPAWN', size: 256 }, // 新生行全字段（id..name@145）
  { id: 14, name: 'FAM_NEW', size: 32 }, // id@4 race@8 preIdx@12 postIdx@13 founded@16 founderSlot@24
  { id: 15, name: 'FAM_MILE', size: 16 }, // famId@4
  { id: 16, name: 'FAM_ONKILL', size: 16 }, // famId@4 uId@8 killsNow@12
  { id: 17, name: 'BATTLE', size: 16 }, // bi@4 exp@8
  { id: 18, name: 'WARKILL', size: 16 }, // a@4 b@8
  { id: 19, name: 'ITEM_DEL', size: 16 }, // i@4
  { id: 20, name: 'CNT', size: 16 }, // idx@1 d@8
  { id: 21, name: 'TELEM', size: 0 }, // 变长：decision 104 / flee_end 16 / enemy_gone 12 / kill 16（kind@1 切换）
  { id: 22, name: 'CORPSE', size: 20 }, // stone@4 undead@5 x@8 y@16（写方游标 20——y 自溢出 4B 不计入）
  { id: 23, name: 'BLOOD', size: 24 }, // big@1 x@8 y@16
  { id: 24, name: 'WAKE', size: 8 }, // uId@4
] as const;

/** id → 槽位字节数（0 = 变长）；replayActions 游标推进 + 协议漂移检测共用 */
export const ACT_SIZE: ReadonlyMap<number, number> = new Map(ACT_PROTOCOL.map((e) => [e.id, e.size]));

/** id → 事件名（诊断输出） */
export const ACT_NAME: ReadonlyMap<number, string> = new Map(ACT_PROTOCOL.map((e) => [e.id, e.name]));

/** 合法 opcode 集（取代旧 validOp 手写范围 1..23 —— ACT_WAKE=24 漏登的流错位隐患根除） */
export const ACT_IDS: ReadonlySet<number> = new Set(ACT_PROTOCOL.map((e) => e.id));

/** 与内核自描述表比对（boot/CI 各调用一次）。
 *  @param proto 内核 wb_act_proto() 读数
 *  @param schemaLen 内核 wb_act_schema_len() 读数
 *  @param readSchema 第 i 项 → (id << 16) | size（内核 wb_act_schema(i)）
 *  @returns null = 一致；否则为首个差异描述（拒绝激活 wasm 的依据） */
export function verifyActProtocol(
  proto: number,
  schemaLen: number,
  readSchema: (i: number) => number,
): string | null {
  if (proto !== ACT_PROTO_VER) {
    return `ACT 协议版本不一致：内核 ${proto} vs TS ${ACT_PROTO_VER}（rust-core 与 TS act-protocol.ts 须成对更新）`;
  }
  if (schemaLen !== ACT_PROTOCOL.length) {
    return `ACT 事件表长度不一致：内核 ${schemaLen} vs TS ${ACT_PROTOCOL.length}`;
  }
  for (let i = 0; i < ACT_PROTOCOL.length; i++) {
    const v = Number(readSchema(i)); // wasm i64 导出为 BigInt —— 统一转 Number（值域 ≤ 2^24 安全）
    const kid = Math.floor(v / 65536);
    const ksz = v % 65536;
    const e = ACT_PROTOCOL[i];
    if (kid !== e.id || ksz !== e.size) {
      return `ACT 事件表第 ${i} 项不一致：内核 (id=${kid}, size=${ksz}) vs TS (id=${e.id}, size=${e.size}）`;
    }
  }
  return null;
}
