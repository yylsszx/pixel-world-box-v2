// #v1.5-2 parity 长尾二期·终极仪器：内核物理逐拍输入转储
// 用法：node scripts/diag-f147c.mjs 1
// 包装 WBB.physicsTick：每拍转储蛇/僵槽位的 arena 输入（UX/UY/USEP/URAD/UDEAD）、
// 所在 cell 的成员清单（CELL_START/CELL_ITEMS）、互推对数与移动清单。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';
const N_TICKS = Number(process.env.N_TICKS ?? 152);
const WATCH_IDS = (process.env.WATCH_IDS ?? "242,1155").split(",").map(Number);
const SKIP_BEFORE = Number(process.env.SKIP_BEFORE ?? 143);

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
globalThis.localStorage = { getItem: () => (USE_WASM ? null : '0'), setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;
globalThis.fetch = async (url) => {
  if (String(url).includes('wbcore.wasm')) {
    const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'));
    return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
};

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

async function main() {
  if (USE_WASM) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
    await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
  }
  const eng = new GameEngine(992211);
  const rng0 = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) {
    const t = eng.terrain[i];
    if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
  }
  const civIds = [];
  for (let c = 0; c < 4; c++) {
    const i = land[(rng0() * land.length) | 0];
    civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
  }
  const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
  for (let k = 0; k < 220; k++) {
    const i = land[(rng0() * land.length) | 0];
    const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
    if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
    else eng.spawnUnit(wilds[(rng0() * wilds.length) | 0], x, y, { civ: -1 });
  }
  {
    const i = land[(rng0() * land.length) | 0];
    const bx = (i % W) + 2, by = ((i / W) | 0) + 2;
    for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 });
  }

  // —— 包装 WBB.physicsTick：逐拍转储内核物理输入 ——
  const WBB = wasmMod.WBB;
  const dumps = [];
  const origPhys = WBB.physicsTick.bind(WBB);
  WBB.physicsTick = (engine) => {
    const r = origPhys(engine);
    if (r < 0 || engine.tickCount < SKIP_BEFORE) return r;
    const priv = WBB; // TS private 运行时可及
    const ex = priv.ex, mem = priv.mem, at = priv.at, NU = priv.nu;
    const W = engine, bw = W.bw, bh = W.bh;
    const F64 = (id, len) => new Float64Array(mem, at(id), len);
    const U8 = (id, len) => new Uint8Array(mem, at(id), len);
    const U32 = (id, len) => new Uint32Array(mem, at(id), len);
    const vUx = F64(0, NU), vUy = F64(1, NU), vDead = U8(14, NU), vUsep = U8(152, NU), vUrad = F64(153, NU);
    const cellStart = U32(9, bw * bh + 1), cellItems = U32(10, NU);
    const info = { tick: engine.tickCount, pairs: r, slots: {} };
    for (const uid of WATCH_IDS) {
      const s = engine.units.findIndex((u) => u.id === uid);
      if (s < 0) continue;
      const x = vUx[s], y = vUy[s];
      const cx = Math.max(0, Math.min(bw - 1, (x / 4) | 0)), cy = Math.max(0, Math.min(bh - 1, (y / 4) | 0));
      const ci = cy * bw + cx;
      const s0 = cellStart[ci], s1 = cellStart[ci + 1];
      const members = [];
      for (let k = s0; k < s1 && k < s0 + 30; k++) {
        const m = cellItems[k];
        members.push([m, +vUx[m].toFixed(4), +vUy[m].toFixed(4), vUsep[m], +vUrad[m].toFixed(3), vDead[m]]);
      }
      info.slots[uid] = { slot: s, x: +x.toFixed(6), y: +y.toFixed(6), usep: vUsep[s], urad: vUrad[s], dead: vDead[s], cell: [cx, cy], ci, cs: [s0, s1], cn: s1 - s0, members };
    }
    // 物理后位置（PHYLIST 同步已由原函数完成——vUx 是物理后的 arena 值；JS 对象已同步）
    info.post = {};
    for (const uid of WATCH_IDS) {
      const s = engine.units.findIndex((u) => u.id === uid);
      if (s >= 0) info.post[uid] = [+vUx[s].toFixed(6), +vUy[s].toFixed(6)];
    }
    dumps.push(info);
    return r;
  };

  for (let t = 0; t < N_TICKS; t++) eng.tick();
  process.stdout.write(JSON.stringify({ dumps }));
}
main().catch((e) => { console.error(e); process.exit(1); });
