// ════════════════════════════════════════════════════════════════════
// 【v1.8.0 P2.2】版本化二进制世界快照 —— 单位列直转（savebin）
// ────────────────────────────────────────────────────────────────────
// SaveDataV3 的单位载荷 `ub`：unit-store 列存储的列主序二进制转储 + 稀疏段 + 字符串驻留表。
//   · encode：typed 列整段拷贝（替代 V2 逐单位 44 getter 行走）—— 存档路径 O(n) memcpy；
//   · decode：整列回灌 + 无行壳出生（makeUnitShellNoRow）—— 读档路径免 90 键白名单拷贝；
//   · 特质/装备以「驻留字符串」横跨会话（dynTraits 读档后才注册——延迟解析根治 V2 顺序缺陷）；
//   · 血仇（gIds/gVal 稀疏 ≤4 条/单位）与 king 位图 / mount 对走稀疏段；
//   · 均匀列消歧（elide + 填充值）：和平世界的全 NaN/全 -1 列只存 8 字节。
// 网格二进制 RLE（tB/oB/...）：[解压长 u32][值宽 u8][对数 u32] + [值][游程 u32] 交替 —— 替代
// V2 的 JSON 数字对数组（体积 ~1/3 + 零 JSON 解析）。
// 版本演进：列目录尾追加 + UB_VER +1；旧档由旧版本解码路径继续可读（保留 V2 迁移器）。
// ════════════════════════════════════════════════════════════════════
import * as U from '@/lib/wasm/unit-store';
import { makeUnitShellNoRow, syncGrudgeOf } from './unit-shell';
import type { Unit } from './types';

/** 单位二进制快照版本（列布局/稀疏段变更时 +1）。v2 = v1 + 36/USCAR + 37/UEXIL（尾追加）。
 *  旧档 v1 可读：目录无新列 → 解码前预填缺省（战创 0 / 流亡 -1）。 */
export const UB_VER = 2;
const UB_VER_MIN = 1;

// ─── base64（分块避免 String.fromCharCode 参数上限；与 engine.ts 同实现——模块自包含） ───
function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ─── 网格二进制 RLE ───
/** Uint8Array/Int16Array → 二进制 RLE base64：[len u32][valW u8][pairN u32] + [值][游程 u32]×N */
export function binRleEncode(arr: Uint8Array | Int16Array): string {
  const n = arr.length;
  const valW = arr instanceof Int16Array ? 2 : 1;
  // 先数对数（两遍扫描：免动态扩容）
  let pairs = 0;
  for (let i = 0; i < n; ) {
    const v = arr[i];
    let run = 1;
    while (i + run < n && arr[i + run] === v) run++;
    pairs++;
    i += run;
  }
  const buf = new Uint8Array(9 + pairs * (4 + valW));
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, n, true);
  buf[4] = valW;
  dv.setUint32(5, pairs, true);
  let p = 9;
  for (let i = 0; i < n; ) {
    const v = arr[i];
    let run = 1;
    while (i + run < n && arr[i + run] === v) run++;
    if (valW === 1) buf[p] = v as number;
    else dv.setInt16(p, v as number, true);
    p += valW;
    dv.setUint32(p, run, true);
    p += 4;
    i += run;
  }
  return bytesToB64(buf);
}

/** 二进制 RLE base64 → 数组；expect 为解压后应有长度（校验总游程） */
export function binRleDecode(b64: string, expect: number): Uint8Array<ArrayBuffer> | Int16Array<ArrayBuffer> {
  const buf = b64ToBytes(b64);
  if (buf.length < 9) throw new Error('存档网格 RLE 数据损坏（头截断）');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const len = dv.getUint32(0, true);
  const valW = buf[4];
  const pairs = dv.getUint32(5, true);
  if (len !== expect) throw new Error(`存档网格 RLE 长度不匹配: 期望 ${expect}, 实际 ${len}`);
  if (valW !== 1 && valW !== 2) throw new Error(`存档网格 RLE 值宽损坏: ${valW}`);
  if (9 + pairs * (4 + valW) !== buf.length) throw new Error('存档网格 RLE 尺寸不匹配');
  const out: Uint8Array<ArrayBuffer> | Int16Array<ArrayBuffer> = valW === 2 ? new Int16Array(len) : new Uint8Array(len);
  let p = 9;
  let pos = 0;
  for (let k = 0; k < pairs; k++) {
    const v = valW === 1 ? buf[p] : dv.getInt16(p, true);
    p += valW;
    const run = dv.getUint32(p, true);
    p += 4;
    if (run === 0 || pos + run > len) throw new Error('存档网格 RLE 游程越界');
    if (valW === 2) (out as Int16Array<ArrayBuffer>).fill(v, pos, pos + run);
    else (out as Uint8Array<ArrayBuffer>).fill(v, pos, pos + run);
    pos += run;
  }
  if (pos !== len) throw new Error(`存档网格 RLE 游程总长不匹配: ${pos}/${len}`);
  return out;
}

// ─── 单位二进制快照 ───
// 列目录（kind：0=f64 1=i32 2=u32 3=u8；stride：每行元素数）
// colId 是目录内稳定序号（尾追加演进；与 unit-store 的 OFF 常量无耦合——编解码两侧同表）
const K_F64 = 0, K_I32 = 1, K_U32 = 2, K_U8 = 3;
const W = { 0: 8, 1: 4, 2: 4, 3: 1 } as const;

interface ColDef { id: number; kind: 0 | 1 | 2 | 3; stride: number; get: () => ArrayLike<number> }

/** 原生列（unit-store 直读——encode 时取视图，decode 时按 kind 回灌） */
const RAW_COLS: ColDef[] = [
  { id: 1, kind: K_F64, stride: 1, get: () => U.UX },
  { id: 2, kind: K_F64, stride: 1, get: () => U.UY },
  { id: 3, kind: K_F64, stride: 1, get: () => U.UTX },
  { id: 4, kind: K_F64, stride: 1, get: () => U.UTY },
  { id: 5, kind: K_F64, stride: 1, get: () => U.UHP },
  { id: 6, kind: K_F64, stride: 1, get: () => U.UMAXHP },
  { id: 7, kind: K_F64, stride: 1, get: () => U.UDMG },
  { id: 8, kind: K_F64, stride: 1, get: () => U.USPEED },
  { id: 9, kind: K_F64, stride: 1, get: () => U.UAGE },
  { id: 10, kind: K_F64, stride: 1, get: () => U.UMAXAGE },
  { id: 11, kind: K_F64, stride: 1, get: () => U.UKILLS },
  { id: 12, kind: K_F64, stride: 1, get: () => U.UCD },
  { id: 13, kind: K_F64, stride: 1, get: () => U.UFD }, // NaN 三态保真（位模式直转）
  { id: 14, kind: K_F64, stride: 1, get: () => U.UBREATH },
  { id: 15, kind: K_F64, stride: 1, get: () => U.UHURT },
  { id: 16, kind: K_F64, stride: 1, get: () => U.UBEACHT },
  { id: 17, kind: K_F64, stride: 1, get: () => U.UCVN2 }, // caravan（NaN 三态）
  { id: 18, kind: K_U32, stride: 1, get: () => U.URACE },
  { id: 19, kind: K_U32, stride: 1, get: () => U.UID },
  { id: 20, kind: K_I32, stride: 1, get: () => U.UCIV },
  { id: 21, kind: K_I32, stride: 1, get: () => U.UJOB }, // -1 = undefined
  { id: 22, kind: K_I32, stride: 1, get: () => U.UARMY }, // -1 = undefined
  { id: 23, kind: K_I32, stride: 1, get: () => U.UFAM }, // -1 = undefined
  { id: 24, kind: K_I32, stride: 1, get: () => U.UFGN }, // -1 = undefined
  { id: 25, kind: K_I32, stride: 1, get: () => U.UBTL }, // 0 = undefined
  { id: 26, kind: K_I32, stride: 1, get: () => U.UGLN }, // -1 = undefined（血仇长，稀疏段用）
  { id: 27, kind: K_U8, stride: 1, get: () => U.UINF },
  { id: 28, kind: K_U8, stride: 1, get: () => U.UFLIP },
  { id: 29, kind: K_U8, stride: 1, get: () => U.UPAR },
  { id: 30, kind: K_U8, stride: 1, get: () => U.UDEAD },
  { id: 31, kind: K_U8, stride: 1, get: () => U.UBOATR },
  { id: 32, kind: K_F64, stride: 4, get: () => U.UGENE },
  { id: 33, kind: K_U8, stride: 32, get: () => U.UNAME },
  { id: 34, kind: K_F64, stride: 8, get: () => U.UGVAL },
  { id: 35, kind: K_I32, stride: 8, get: () => U.UGIDS },
  // v1.13：战创（USCAR；0 = 无）+ 流亡记忆（UEXIL；-1 = 无）——末尾追加（旧档 v1 目录无此列 → 缺省 0/-1）
  { id: 36, kind: K_F64, stride: 1, get: () => U.USCAR },
  { id: 37, kind: K_I32, stride: 1, get: () => U.UEXIL },
];
/** 合成列 id（特质/装备 → 驻留字符串索引：0 = 空；dynTraits 读档后才注册——decode 延迟解析） */
const CID_TRAIT_SIDX = 90;
const CID_GEAR_SIDX = 91;

/** GEAR_SIDX 的临时缓冲（encode 侧填充；decode 侧由目录指示） */
function colWidth(kind: 0 | 1 | 2 | 3): number { return W[kind]; }

/** f64 NaN 填充位模式（均匀列消歧的填充值） */
const F64_NAN_B64 = new Uint8Array(8);
new DataView(F64_NAN_B64.buffer).setFloat64(0, NaN, true);

/**
 * 单位二进制快照编码（serialize 调用；列直转）。
 * 布局（小端）：
 *   [magic 'PWBU'][ver u16][flags u16=0][n u32][nCols u16]
 *   目录项 [colId u16][kind u8][stride u16][elided u8] ×nCols（elided=1 → 随后 [stride×width 填充字节]）
 *   列数据（目录序，非消歧列）：[n×stride×width]
 *   [strN u32] + 每串 [len u16][utf8]（驻留表：特质/装备字符串）
 *   [grudgeN u32] + 每条 [slot u32][len u8][ids i32×len][vals f64×len]
 *   [kingBytes u32=⌈n/8⌉] + 位图（bit(slot) = king）
 *   [mountN u32] + 每条 [slot u32][val f64]
 */
export function encodeUnitsBin(units: Unit[]): string {
  const n = units.length;
  // —— 驻留表预扫（slot 序 = 确定性）——
  const strIdx = new Map<string, number>();
  const strs: string[] = [];
  const intern = (s: string): number => {
    let i = strIdx.get(s);
    if (i === undefined) { i = strs.length + 1; strIdx.set(s, i); strs.push(s); }
    return i;
  };
  U.syncTraitTable();
  const traitSidx = new Int32Array(n);
  const gearSidx = new Int32Array(n * 7);
  for (let s = 0; s < n; s++) {
    const tid = U.UTRAIT[s];
    traitSidx[s] = tid >= 0 ? intern(U.traitKeys[tid] ?? '') : 0;
    for (let k = 0; k < 7; k++) {
      const gid = U.UGEAR[s * 7 + k];
      gearSidx[s * 7 + k] = gid >= 0 ? intern(U.gearIds[gid] ?? '') : 0;
    }
  }
  // —— 稀疏段预扫 ——
  const grudgeRows: { s: number; len: number }[] = [];
  for (let s = 0; s < n; s++) {
    const len = U.UGLN[s];
    if (len > 0) {
      if (len > 8) throw new Error(`[savebin] 血仇长度 ${len} 超列镜像上限 8（savebin 稀疏段不支持——数据不变量被破坏）`);
      grudgeRows.push({ s, len });
    }
  }
  const kingBits = new Uint8Array(Math.max(1, (n + 7) >> 3));
  const mountRows: { s: number; v: number }[] = [];
  for (let s = 0; s < n; s++) {
    const u = units[s];
    if (u.king) kingBits[s >> 3] |= 1 << (s & 7);
    if (u.mount !== undefined && u.mount !== null) mountRows.push({ s, v: u.mount });
  }
  // —— 尺寸预算（精确分配）——
  const synthCols: { id: number; kind: 0 | 1; stride: number; data: Int32Array }[] = [
    { id: CID_GEAR_SIDX, kind: K_I32, stride: 7, data: gearSidx },
    { id: CID_TRAIT_SIDX, kind: K_I32, stride: 1, data: traitSidx },
  ];
  // 均匀列检测（typed 逐元素比对——全同值 → 消歧只存填充；NaN 列同值判定用 Object.is）
  const elide: (Uint8Array | null)[] = RAW_COLS.map((c) => {
    const v = c.get();
    const total = n * c.stride;
    if (total === 0) return new Uint8Array(colWidth(c.kind) * c.stride);
    const first = v[0];
    for (let i = 1; i < total; i++) if (!Object.is(v[i], first)) return null;
    const fill = new Uint8Array(colWidth(c.kind) * c.stride);
    if (c.kind === K_F64) new DataView(fill.buffer).setFloat64(0, first, true);
    else if (c.kind === K_I32) new DataView(fill.buffer).setInt32(0, first, true);
    else if (c.kind === K_U32) new DataView(fill.buffer).setUint32(0, first, true);
    else fill[0] = first;
    return fill;
  });
  let size = 14 + RAW_COLS.length * 7 + synthCols.length * 7;
  for (let ci = 0; ci < RAW_COLS.length; ci++) {
    const c = RAW_COLS[ci];
    size += elide[ci] ? elide[ci]!.length : n * c.stride * colWidth(c.kind);
  }
  for (const c of synthCols) size += n * c.stride * colWidth(c.kind);
  let strSec = 4;
  for (const s of strs) strSec += 2 + new TextEncoder().encode(s).length;
  size += strSec;
  size += 4;
  for (const g of grudgeRows) size += 4 + 1 + g.len * 4 + g.len * 8;
  size += 4 + kingBits.length;
  size += 4 + mountRows.length * 12;
  // —— 填充 ——
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x50; buf[1] = 0x57; buf[2] = 0x42; buf[3] = 0x55; // 'PWBU'
  dv.setUint16(4, UB_VER, true);
  dv.setUint16(6, 0, true);
  dv.setUint32(8, n, true);
  dv.setUint16(12, RAW_COLS.length + synthCols.length, true);
  let p = 14;
  const wOf = (kind: 0 | 1 | 2 | 3) => colWidth(kind);
  for (let ci = 0; ci < RAW_COLS.length; ci++) {
    const c = RAW_COLS[ci];
    dv.setUint16(p, c.id, true); buf[p + 2] = c.kind; dv.setUint16(p + 3, c.stride, true); buf[p + 5] = elide[ci] ? 1 : 0;
    p += 7;
    if (elide[ci]) { buf.set(elide[ci]!, p); p += elide[ci]!.length; }
    else {
      const src = c.get();
      const w = wOf(c.kind);
      for (let i = 0; i < n * c.stride; i++) {
        const off = p + i * w;
        if (c.kind === K_F64) dv.setFloat64(off, src[i], true);
        else if (c.kind === K_I32) dv.setInt32(off, src[i] as number, true);
        else if (c.kind === K_U32) dv.setUint32(off, src[i] as number, true);
        else buf[off] = src[i] as number;
      }
      p += n * c.stride * w;
    }
  }
  for (const c of synthCols) {
    dv.setUint16(p, c.id, true); buf[p + 2] = c.kind; dv.setUint16(p + 3, c.stride, true); buf[p + 5] = 0;
    p += 7;
    for (let i = 0; i < n * c.stride; i++) { dv.setInt32(p, c.data[i], true); p += 4; }
  }
  // 字符串驻留表
  dv.setUint32(p, strs.length, true); p += 4;
  const te = new TextEncoder();
  for (const s of strs) {
    const b = te.encode(s);
    dv.setUint16(p, b.length, true); p += 2;
    buf.set(b, p); p += b.length;
  }
  // 血仇稀疏段
  dv.setUint32(p, grudgeRows.length, true); p += 4;
  for (const g of grudgeRows) {
    dv.setUint32(p, g.s, true); p += 4;
    buf[p] = g.len; p += 1;
    for (let k = 0; k < g.len; k++) { dv.setInt32(p, U.UGIDS[g.s * 8 + k], true); p += 4; }
    for (let k = 0; k < g.len; k++) { dv.setFloat64(p, U.UGVAL[g.s * 8 + k], true); p += 8; }
  }
  // king 位图
  dv.setUint32(p, kingBits.length, true); p += 4;
  buf.set(kingBits, p); p += kingBits.length;
  // mount 稀疏对
  dv.setUint32(p, mountRows.length, true); p += 4;
  for (const m of mountRows) { dv.setUint32(p, m.s, true); p += 4; dv.setFloat64(p, m.v, true); p += 8; }
  if (p !== size) throw new Error(`[savebin] 尺寸预算不符：${p} ≠ ${size}`);
  return bytesToB64(buf);
}

export interface UnitsBinDecode {
  /** 已出生的单位壳（slot = 数组下标；列已直灌） */
  units: Unit[];
  /** 延迟解析（dyn 特质注册后调用）：特质/装备驻留字符串 → 列 + 派生列全表重算 + 待收尸计数回填 */
  resolve: () => void;
}

/** 单位二进制快照解码（applySave 调用；列直灌 + 无行壳出生）。 */
export function decodeUnitsBin(b64: string): UnitsBinDecode {
  const buf = b64ToBytes(b64);
  if (buf.length < 14) throw new Error('存档单位二进制数据损坏（头截断）');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!(buf[0] === 0x50 && buf[1] === 0x57 && buf[2] === 0x42 && buf[3] === 0x55)) throw new Error('存档单位二进制魔数不符');
  const ver = dv.getUint16(4, true);
  if (ver < UB_VER_MIN || ver > UB_VER) throw new Error(`存档单位二进制版本不符: ${ver}（本构建 ${UB_VER}）`);
  const n = dv.getUint32(8, true);
  const nCols = dv.getUint16(12, true);
  if (n > U.UNIT_STORE_NU) throw new Error(`存档单位数 ${n} 超本构建上限 ${U.UNIT_STORE_NU}`);
  // v1 → v2 迁移：旧目录无 36/37 列 → 预填缺省（战创 0 / 流亡 -1；新列写入面会随后覆盖）
  if (ver < 2) {
    U.USCAR.fill(0, 0, n);
    U.UEXIL.fill(-1, 0, n);
  }
  let p = 14;
  const strTab: string[] = [];
  let traitSidx: Int32Array | null = null;
  let gearSidx: Int32Array | null = null;
  const td = new TextDecoder();
  for (let ci = 0; ci < nCols; ci++) {
    if (p + 7 > buf.length) throw new Error('存档单位二进制目录截断');
    const id = dv.getUint16(p, true);
    const kind = buf[p + 2] as 0 | 1 | 2 | 3;
    const stride = dv.getUint16(p + 3, true);
    const elided = buf[p + 5] !== 0;
    p += 7;
    const w = colWidth(kind);
    const total = n * stride;
    if (elided) {
      // 均匀列：读填充值 → 整列灌
      if (p + w * stride > buf.length) throw new Error('存档单位二进制填充截断');
      if (kind === K_F64) {
        const v = dv.getFloat64(p, true);
        const dst = new Float64Array(w * stride / 8);
        dst.fill(v);
        // 按 stride 拆多列视图（UGENE×4 等不参与消歧——单 stride>1 的 f64 原生列不会均匀，防御性支持）
        fillRaw(id, dst, stride, n);
      } else if (kind === K_I32 || kind === K_U32) {
        const v = kind === K_I32 ? dv.getInt32(p, true) : dv.getUint32(p, true);
        const dst = new Int32Array(w * stride / 4);
        dst.fill(v);
        fillRaw(id, dst, stride, n);
      } else {
        const v = buf[p];
        const dst = new Uint8Array(w * stride);
        dst.fill(v);
        fillRaw(id, dst, stride, n);
      }
      p += w * stride;
      continue;
    }
    if (p + total * w > buf.length) throw new Error('存档单位二进制列数据截断');
    if (id === CID_TRAIT_SIDX) {
      traitSidx = new Int32Array(n);
      for (let i = 0; i < n; i++) traitSidx[i] = dv.getInt32(p + i * 4, true);
    } else if (id === CID_GEAR_SIDX) {
      gearSidx = new Int32Array(n * 7);
      for (let i = 0; i < n * 7; i++) gearSidx[i] = dv.getInt32(p + i * 4, true);
    } else {
      const c = RAW_COLS.find((x) => x.id === id);
      if (!c) throw new Error(`存档单位二进制列 id=${id} 未知（版本不符）`);
      if (c.kind !== kind || c.stride !== stride) throw new Error(`存档单位二进制列 id=${id} 布局不符`);
      const dst = c.get() as unknown as { [k: number]: number; length: number };
      if (kind === K_F64) for (let i = 0; i < total; i++) dst[i] = dv.getFloat64(p + i * 8, true);
      else if (kind === K_I32) for (let i = 0; i < total; i++) dst[i] = dv.getInt32(p + i * 4, true);
      else if (kind === K_U32) for (let i = 0; i < total; i++) dst[i] = dv.getUint32(p + i * 4, true);
      else for (let i = 0; i < total; i++) dst[i] = buf[p + i];
    }
    p += total * w;
  }
  // 字符串驻留表
  if (p + 4 > buf.length) throw new Error('存档单位二进制字符串表截断');
  const strN = dv.getUint32(p, true); p += 4;
  for (let k = 0; k < strN; k++) {
    if (p + 2 > buf.length) throw new Error('存档单位二进制字符串表截断');
    const len = dv.getUint16(p, true); p += 2;
    if (p + len > buf.length) throw new Error('存档单位二进制字符串表截断');
    strTab.push(td.decode(buf.subarray(p, p + len)));
    p += len;
  }
  // 血仇稀疏段
  if (p + 4 > buf.length) throw new Error('存档单位二进制血仇段截断');
  const grudgeN = dv.getUint32(p, true); p += 4;
  const grudge: { s: number; ids: number[]; vals: number[] }[] = [];
  for (let k = 0; k < grudgeN; k++) {
    const s = dv.getUint32(p, true); p += 4;
    const len = buf[p]; p += 1;
    const ids: number[] = []; const vals: number[] = [];
    for (let j = 0; j < len; j++) { ids.push(dv.getInt32(p, true)); p += 4; }
    for (let j = 0; j < len; j++) { vals.push(dv.getFloat64(p, true)); p += 8; }
    grudge.push({ s, ids, vals });
  }
  // king 位图
  if (p + 4 > buf.length) throw new Error('存档单位二进制 king 段截断');
  const kingBytes = dv.getUint32(p, true); p += 4;
  if (p + kingBytes > buf.length) throw new Error('存档单位二进制 king 段截断');
  const kingBits = buf.subarray(p, p + kingBytes); p += kingBytes;
  // mount 稀疏对
  if (p + 4 > buf.length) throw new Error('存档单位二进制 mount 段截断');
  const mountN = dv.getUint32(p, true); p += 4;
  const mounts: { s: number; v: number }[] = [];
  for (let k = 0; k < mountN; k++) {
    const s = dv.getUint32(p, true); p += 4;
    const v = dv.getFloat64(p, true); p += 8;
    mounts.push({ s, v });
  }
  // —— 出生壳（无行壳：列已直灌；allocRow 会清列） ——
  const units: Unit[] = [];
  for (let s = 0; s < n; s++) units.push(makeUnitShellNoRow(s));
  for (const g of grudge) {
    if (g.s >= n) continue;
    const u = units[g.s];
    u.gIds = g.ids;
    u.gVal = g.vals;
    U.UGLN[g.s] = g.ids.length;
    syncGrudgeOf(u); // 列同步（幂等——列即来源）
  }
  for (let s = 0; s < n; s++) if (kingBits[s >> 3] & (1 << (s & 7))) (units[s] as { king?: boolean }).king = true;
  for (const m of mounts) if (m.s < n) (units[m.s] as { mount?: number }).mount = m.v;
  const traitS = traitSidx;
  const gearS = gearSidx;
  const strT = strTab;
  return {
    units,
    resolve: () => {
      // dyn 特质已注册 → 驻留字符串解析回列（未知串退 -2/-1 与 V2 语义一致）
      U.syncTraitTable();
      if (traitS) {
        for (let s = 0; s < n; s++) {
          const si = traitS[s];
          U.UTRAIT[s] = si > 0 ? (U.traitIdMap.get(strT[si - 1]) ?? -2) : -2;
        }
      }
      if (gearS) {
        for (let i = 0; i < n * 7; i++) {
          const si = gearS[i];
          U.UGEAR[i] = si > 0 ? (U.gearIdMap.get(strT[si - 1]) ?? -1) : -1;
        }
      }
      U.recomputeAllDerived(n);
      U.recountDeadPending(n);
    },
  };
}

/** 消歧列填充分发（按 colId 找原生列并整段灌） */
function fillRaw(id: number, src: ArrayLike<number>, stride: number, n: number): void {
  const c = RAW_COLS.find((x) => x.id === id);
  if (!c) throw new Error(`存档单位二进制列 id=${id} 未知（消歧填充）`);
  const dst = c.get() as unknown as { [k: number]: number; length: number };
  for (let i = 0; i < n * stride; i++) dst[i] = src[i % src.length];
}
