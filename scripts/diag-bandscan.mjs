// #v1.13.2 游群扫描内核路径诊断：RACE_FLAGS F_CIV 位核对
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop, strokeText: noop,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    putImageData: noop, measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
  };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = {
  createElement: (t) => t === 'canvas'
    ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} }
    : { style: {}, appendChild: noop },
  addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} },
};
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
await globalThis.__wbbatchBootBytes(bytes);
console.log('wasm active:', wasmMod.WBB.active());

const eng = new GameEngine(777);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
// 紧密游群：10 人同点
const base = land[100];
const bx = (base % W) + 0.5, by = ((base / W) | 0) + 0.5;
for (let k = 0; k < 10; k++) eng.spawnUnit(R.HUMAN, bx + (k % 5) * 0.8, by + ((k / 5) | 0) * 0.8, { silent: true });
for (let t = 0; t < 3; t++) eng.tick();

const bands = eng.scanBands();
console.log('scanBands kernel path:', JSON.stringify(bands.map((b) => ({ race: b.race, n: b.members.length, cx: b.cx, cy: b.cy }))));

// —— RACE_FLAGS 直读（TS private 仅编译期，运行时可及）——
const WB = wasmMod.WB;
const rf = WB.vRaceFlags;
if (rf) {
  console.log('RACE_FLAGS[0..12] =', Array.from(rf.subarray(0, 13)));
  console.log('F_CIV mask: 检查 RACES[0].isCiv =', (await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'))).RACES[0].isCiv);
} else {
  console.log('vRaceFlags not accessible');
}
// JS 回退对照：关掉 wasm
(wasmMod.WBB).enabled = false;
(wasmMod.WB).enabled = false;
const bandsJs = eng.scanBands();
console.log('scanBands JS fallback:', JSON.stringify(bandsJs.map((b) => ({ race: b.race, n: b.members.length }))));

// ── 深挖：直读 WBB arena 内核输入 ──
(wasmMod.WB).enabled = true;
(wasmMod.WB).active = () => true; // 保持启用
const WBB2 = wasmMod.WBB;
const at = WBB2.at, mem = WBB2.mem, ex = WBB2.ex;
const u8 = (addr) => new Uint8Array(mem, addr, 1)[0];
const i32 = (addr) => new Int32Array(mem, addr, 1)[0];
const rfAddr = at(11);
console.log('RACE_FLAGS[0](human) =', u8(rfAddr), '(need bit2=2 for isCiv)');
// 单位行实读（OFF_URACE=5, OFF_UCIV=4, OFF_UDEAD=14 均为列偏移 id）
const humans = eng.units.filter((u) => u.race === 0);
const s0 = humans[0].slot;
console.log('slot0 =', s0, 'URACE[s0] =', i32(at(5) + s0 * 4), 'UCIV[s0] =', i32(at(4) + s0 * 4), 'UDEAD[s0] =', u8(at(14) + s0));
// 直接调内核并读 BANDT
const r = ex.wb_band_scan(eng.units.length);
console.log('wb_band_scan returns wanderers m =', r);
const btAddr = at(199);
console.log('BANDT count =', new Uint32Array(mem, btAddr, 1)[0]);

// ── 深挖 2：直读 BANDSCR 草稿区定位内核算法分歧 ──
const scr = at(204);
const rd32 = (idx) => i32(scr + idx * 4);
console.log('── scratch 段实读（10 游群者）──');
console.log('m(walkers) =', r);
// 找非空桶
let nonEmpty = 0, samples = [];
for (let i = 0; i < 16384; i++) { const v = rd32(0 + i); if (v !== 0) { nonEmpty++; if (samples.length < 6) samples.push({ slot: i, key: v - 1, head: rd32(16384 + i) }); } }
console.log('非空桶数 =', nonEmpty, '样本 =', JSON.stringify(samples));
// 并查集结果
const roots = [];
for (let wi = 0; wi < r; wi++) roots.push(rd32(36864 + wi));
console.log('PAR[0..10] =', roots.slice(0, 10));
// 分组
const gc = []; for (let g = 0; g < 3; g++) gc.push({ gOR: rd32(45056 + g), gCnt: rd32(49152 + g), gRace: rd32(65536 + g), gRank: rd32(73728 + g) });
console.log('组表[0..3] =', JSON.stringify(gc));
console.log('GOR[root] for each wi:', roots.map((p) => p < 4096 ? rd32(45056 + p) : '?'));
