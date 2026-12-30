// ============ 旧版地图存档迁移器（v1.16.2 世界扩容 256×160 → 512×320） ============
// 旧存档的网格长度是 40960（256×160）、单位/建筑/军团坐标按 256×160 标定；新引擎按 512×320 解码会直接
// 抛「长度不匹配」。本模块在 applySave 之前把旧档整体「就近放大 ×2」成新几何：
//   · 网格（terrain/owner/building/fire/radiate/river/road）：每格 → 2×2 同值块（海岸线/山脉/领地完整保留，仅变粗）
//   · 建筑网格：放大后按 buildings[] 重新盖章（与 buildBuilding 的网格状态一致——origin 格入 bIdx）
//   · 单位（v3 二进制 ub：列目录 1-4 = x/y/tx/ty；v1/v2 JSON 单位对象）：坐标 ×2
//   · 一切 tile 索引（首都/领土/边境/废墟/矿枯/战线/应力）与坐标（军团/物品/装饰/触发器/风暴/热点/板块质心/镜头）×2
// 纯函数、不触引擎；幂等：已是新尺寸的档原样返回（migrated=false）。
import { W, H, LEGACY_W, LEGACY_H } from './worldSize';
import { binRleDecode, binRleEncode } from './savebin';
import type { SaveData, SaveDataV1, SaveDataV2, SaveDataV3 } from './types';

const OLD_TILES = LEGACY_W * LEGACY_H;
const SX = W / LEGACY_W; // 线性放大倍率（整数）
const SY = H / LEGACY_H;

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
/** v2 存档 RLE（值-次数对交替的 Uint16Array base64）解码——与 engine.ts rleDecode 同算法 */
function rleDecodeV2(b64: string, expect: number): Uint8Array<ArrayBuffer> {
  const raw = b64ToBytes(b64);
  const aligned = new Uint16Array(Math.floor(raw.length / 2));
  for (let k = 0; k < aligned.length; k++) aligned[k] = raw[k * 2] | (raw[k * 2 + 1] << 8);
  const out = new Uint8Array(expect > 0 ? expect : OLD_TILES * 4);
  let pos = 0;
  for (let p = 0; p < aligned.length; p += 2) {
    const v = aligned[p];
    const run = aligned[p + 1];
    if (run === 0) throw new Error('存档 RLE 数据损坏（零游程）');
    if (expect > 0 && pos + run > expect) throw new Error('存档 RLE 数据损坏（游程超长）');
    out.fill(v, pos, pos + run);
    pos += run;
  }
  if (expect > 0 && pos !== expect) throw new Error(`存档 RLE 长度不匹配: 期望 ${expect}, 实际 ${pos}`);
  return out.subarray(0, pos);
}
function rleEncodeV2(arr: Uint8Array): string {
  const pairs: number[] = [];
  let i = 0;
  while (i < arr.length) {
    const v = arr[i];
    let run = 1;
    while (i + run < arr.length && arr[i + run] === v && run < 65535) run++;
    pairs.push(v, run);
    i += run;
  }
  const u16 = new Uint16Array(pairs);
  return bytesToB64(new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength));
}

type Grid = Uint8Array<ArrayBuffer> | Int16Array<ArrayBuffer>;

/** 网格就近放大：旧 (x,y) → 新 (SX·x + dx, SY·y + dy) 全部同值 */
function upscaleGrid<T extends Grid>(src: T, ow: number, oh: number): T {
  if (src.length !== ow * oh) throw new Error(`迁移网格长度异常: ${src.length} ≠ ${ow * oh}`);
  const out = (src instanceof Int16Array ? new Int16Array(W * H) : new Uint8Array(W * H)) as T;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const v = src[y * ow + x];
      for (let dy = 0; dy < SY; dy++) {
        const row = (y * SY + dy) * W + x * SX;
        for (let dx = 0; dx < SX; dx++) (out as unknown as ArrayLike<number> as { [k: number]: number })[row + dx] = v;
      }
    }
  }
  return out;
}

/** 旧 tile 索引 → 新 tile 索引（左上角映射：保持「首都仍在领土左上同一相对位置」） */
export function migrateTile(i: number): number {
  const x = i % LEGACY_W;
  const y = (i / LEGACY_W) | 0;
  return (y * SY) * W + x * SX;
}

/** v3 单位二进制：列目录内 colId 1-4（x/y/tx/ty）就地 ×S（含均匀列消歧的单值填充） */
function scaleUnitsBin(b64: string): string {
  const buf = b64ToBytes(b64);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!(buf[0] === 0x50 && buf[1] === 0x57 && buf[2] === 0x42 && buf[3] === 0x55)) throw new Error('存档单位二进制魔数不符');
  const n = dv.getUint32(8, true);
  const nCols = dv.getUint16(12, true);
  const W4 = { 0: 8, 1: 4, 2: 4, 3: 1 } as const;
  // 目录项 7 字节 ×nCols 紧跟数据；逐列按 kind/stride/elided 推进并就地改写位置列
  const dirs: { id: number; kind: number; stride: number; elided: boolean }[] = [];
  for (let c = 0; c < nCols; c++) {
    const p = 14 + c * 7;
    dirs.push({ id: dv.getUint16(p, true), kind: buf[p + 2], stride: dv.getUint16(p + 3, true), elided: buf[p + 5] === 1 });
  }
  let p = 14 + nCols * 7;
  for (const c of dirs) {
    const w = W4[c.kind as 0 | 1 | 2 | 3];
    const isPos = c.kind === 0 && c.id >= 1 && c.id <= 4;
    if (c.elided) {
      if (isPos) {
        const v = dv.getFloat64(p, true);
        if (Number.isFinite(v)) dv.setFloat64(p, v * (c.id === 1 || c.id === 3 ? SX : SY), true);
      }
      p += w * c.stride;
    } else {
      if (isPos) {
        for (let i = 0; i < n * c.stride; i++) {
          const off = p + i * w;
          const v = dv.getFloat64(off, true);
          if (Number.isFinite(v)) dv.setFloat64(off, v * (c.id === 1 || c.id === 3 ? SX : SY), true);
        }
      }
      p += n * c.stride * w;
    }
  }
  return bytesToB64(buf);
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** 主入口：旧档 → 新几何（已是新尺寸则原样返回）。任何结构异常原样抛出，由 applySave 的错误通道上屏。 */
export function migrateLegacyMap<T extends SaveData>(data: T): { data: T; migrated: boolean } {
  // —— 尺寸探测：按版本解一次地形网格，看解压长度 ——
  let legacy = false;
  if (data.v === 3) {
    const d3 = data as unknown as SaveDataV3;
    try { binRleDecode(d3.tB, OLD_TILES); legacy = true; } catch { legacy = false; }
  } else {
    const raw = data.v === 2 ? rleDecodeV2((data as unknown as SaveDataV2).terrain, 0) : b64ToBytes((data as unknown as SaveDataV1).terrain);
    legacy = raw.length === OLD_TILES;
  }
  if (!legacy) return { data, migrated: false };

  const out = JSON.parse(JSON.stringify(data)) as unknown as SaveData;
  const kx = (v: unknown): number => num(v) * SX;
  const ky = (v: unknown): number => num(v) * SY;

  // —— 网格 ——
  const v3 = out.v === 3;
  const o3 = out as SaveDataV3;
  const o12 = out as SaveDataV1 | SaveDataV2;
  // elemBytes：1 = Uint8 网格；2 = Int16 网格的字节视图（owner——v1 平铺 / v2 按字节 RLE，与 engine.applySave 同口径）
  const dec = (s: string | undefined, elemBytes: 1 | 2): Grid | null => {
    if (s == null) return null;
    if (v3) return binRleDecode(s, OLD_TILES);
    const bytes = out.v === 2 ? rleDecodeV2(s, OLD_TILES * elemBytes) : b64ToBytes(s);
    if (bytes.length !== OLD_TILES * elemBytes) throw new Error(`存档字节数不匹配: 期望 ${OLD_TILES * elemBytes}, 实际 ${bytes.length}`);
    return (elemBytes === 2 ? new Int16Array(bytes.buffer, bytes.byteOffset, OLD_TILES) : bytes) as Grid;
  };
  const encV3 = (g: Grid): string => binRleEncode(g);
  const encV2 = (g: Grid): string => (g instanceof Int16Array ? bytesToB64(new Uint8Array(g.buffer, g.byteOffset, g.byteLength)) : rleEncodeV2(g));
  const encV1 = (g: Grid): string => bytesToB64(new Uint8Array(g.buffer, g.byteOffset, g.byteLength));
  const enc = v3 ? encV3 : out.v === 2 ? encV2 : encV1;

  const terrain = upscaleGrid(dec(o3.tB ?? o12.terrain, 1)!, LEGACY_W, LEGACY_H);
  const owner = upscaleGrid(dec(o3.oB ?? o12.owner, 2)! as Int16Array<ArrayBuffer>, LEGACY_W, LEGACY_H);
  const building = upscaleGrid(dec(o3.bB ?? o12.building, 1)!, LEGACY_W, LEGACY_H);
  const fire = upscaleGrid(dec(o3.fB ?? o12.fire, 1)!, LEGACY_W, LEGACY_H);
  const radiate = upscaleGrid(dec(o3.rB ?? o12.radiate, 1)!, LEGACY_W, LEGACY_H);
  const riverSrc = v3 ? o3.rvB : o12.river;
  const roadSrc = v3 ? o3.rdB : (out as SaveDataV2).road;
  const river = riverSrc ? upscaleGrid(dec(riverSrc, 1)!, LEGACY_W, LEGACY_H) : null;
  const road = roadSrc ? upscaleGrid(dec(roadSrc, 1)!, LEGACY_W, LEGACY_H) : null;
  // v1 存 variant（v2/v3 读档按 seed 重算，不入档）
  const variant = out.v === 1 ? upscaleGrid(dec((out as SaveDataV1).variant, 1)!, LEGACY_W, LEGACY_H) : null;

  // —— 建筑：坐标/origin 索引 ×2；建筑网格按建筑表重新盖章（与 buildBuilding 状态一致）——
  const buildings = (out as SaveDataV2).buildings ?? [];
  building.fill(0);
  for (const b of buildings) {
    b.x = kx(b.x); b.y = ky(b.y);
    b.i = migrateTile(b.i);
    if (b.i >= 0 && b.i < W * H) (building as Uint8Array<ArrayBuffer>)[b.i] = b.kind;
  }
  if (v3) {
    o3.tB = encV3(terrain); o3.oB = encV3(owner); o3.bB = encV3(building); o3.fB = encV3(fire); o3.rB = encV3(radiate);
    if (river) o3.rvB = encV3(river);
    if (road) o3.rdB = encV3(road);
  } else {
    o12.terrain = enc(terrain); o12.owner = enc(owner); o12.building = enc(building); o12.fire = enc(fire); o12.radiate = enc(radiate);
    if (river) o12.river = enc(river);
    if (road && out.v === 2) (out as SaveDataV2).road = enc(road);
    if (variant && out.v === 1) (out as SaveDataV1).variant = enc(variant);
  }

  // —— 单位 ——
  if (v3) {
    o3.ub = scaleUnitsBin(o3.ub);
  } else {
    const uRows = (out as SaveDataV2).u;
    const savedUnits = out.v === 2 && Array.isArray(uRows) && uRows.length > 1 ? null : (out as SaveDataV1).units;
    if (savedUnits) {
      for (const u of savedUnits) { u.x *= SX; u.y *= SY; u.tx *= SX; u.ty *= SY; }
    } else {
      // v2 列式 u：[header 键名数组, ...行数组] —— 按 header 定位 x/y/tx/ty 列
      const rows = uRows!;
      const hdr = rows[0] as string[];
      const ix = hdr.indexOf('x'), iy = hdr.indexOf('y'), itx = hdr.indexOf('tx'), ity = hdr.indexOf('ty');
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r] ?? [];
        if (ix >= 0) row[ix] = num(row[ix]) * SX;
        if (iy >= 0) row[iy] = num(row[iy]) * SY;
        if (itx >= 0) row[itx] = num(row[itx]) * SX;
        if (ity >= 0) row[ity] = num(row[ity]) * SY;
      }
    }
  }

  // —— 文明：首都/领土/边境索引 ——
  for (const c of (out as SaveDataV2).civs ?? []) {
    if (typeof c.capital === 'number' && c.capital >= 0) c.capital = migrateTile(c.capital);
    if (Array.isArray(c.tiles)) c.tiles = c.tiles.map(migrateTile);
    if (Array.isArray(c.frontier)) c.frontier = c.frontier.map(migrateTile);
  }
  // —— tile 索引集合 ——
  const o2 = out as SaveDataV2;
  if (Array.isArray(o2.regrow)) o2.regrow = o2.regrow.map(([i, at]) => [migrateTile(i), at]);
  if (Array.isArray(o2.radDue)) o2.radDue = o2.radDue.map(([i, at]) => [migrateTile(i), at]);
  if (Array.isArray(o2.ruins)) o2.ruins = o2.ruins.map(([i, at]) => [migrateTile(i), at]);
  if (Array.isArray(o2.oreOut)) o2.oreOut = o2.oreOut.map(migrateTile);
  if (Array.isArray(o2.front)) o2.front = o2.front.map(([i, c, s]) => [migrateTile(i), c, s]);
  // —— 坐标实体 ——
  if (Array.isArray(o2.items)) o2.items = o2.items.map(([id, kind, x, y]) => [id, kind, kx(x), ky(y)]);
  if (Array.isArray(o2.decors)) for (const d of o2.decors) { d.x = kx(d.x); d.y = ky(d.y); }
  if (Array.isArray(o2.triggers)) for (const row of o2.triggers) { row[5] = kx(row[5]); row[6] = ky(row[6]); row[7] = num(row[7]) * SX; }
  if (Array.isArray(o2.armies)) {
    for (const a of o2.armies) {
      a.x = kx(a.x); a.y = ky(a.y); a.tx = kx(a.tx); a.ty = ky(a.ty);
      if (typeof a.lax === 'number') a.lax = kx(a.lax);
      if (typeof a.lay === 'number') a.lay = ky(a.lay);
      if (typeof a.ax === 'number') a.ax = kx(a.ax);
      if (typeof a.ay === 'number') a.ay = ky(a.ay);
    }
  }
  if (Array.isArray(o2.events)) for (const e of o2.events) { if (typeof e.x === 'number') e.x = kx(e.x); if (typeof e.y === 'number') e.y = ky(e.y); }
  if (o2.cam) { o2.cam = { x: kx(o2.cam.x), y: ky(o2.cam.y), zoom: o2.cam.zoom }; }
  // —— 自然引擎 ——
  const nat = o2.nat;
  if (nat && typeof nat === 'object') {
    if (Array.isArray(nat.stress)) nat.stress = nat.stress.map(([i, q]) => [migrateTile(i), q]);
    if (Array.isArray(nat.storms)) for (const s of nat.storms) { s[1] = kx(s[1]); s[2] = ky(s[2]); }
    if (Array.isArray(nat.hot)) for (const h of nat.hot) { h[0] = kx(h[0]); h[1] = ky(h[1]); }
    if (Array.isArray(nat.pcx)) nat.pcx = nat.pcx.map(kx);
    if (Array.isArray(nat.pcy)) nat.pcy = nat.pcy.map(ky);
    if (Array.isArray(nat.ashF)) {
      // 大气格：旧 AW×AH（32×20）→ 新 64×40；旧格 (cx,cy) 铺到新 (2cx..2cx+1, 2cy..2cy+1)
      const oaw = LEGACY_W / 8, naw = W / 8;
      const rows: [number, number][] = [];
      for (const [ci, q] of nat.ashF) {
        const cx = ci % oaw, cy = (ci / oaw) | 0;
        for (let dy = 0; dy < SY; dy++) for (let dx = 0; dx < SX; dx++) rows.push([(cy * SY + dy) * naw + cx * SX + dx, q]);
      }
      nat.ashF = rows;
    }
  }
  return { data: out as unknown as T, migrated: true };
}
