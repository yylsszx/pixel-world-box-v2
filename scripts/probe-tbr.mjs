// 探针：pack2 后读 TBR 种族繁衍列（fish=37）与 laws/misc —— 验证 wasm 侧繁衍门输入
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve('/home/z/my-project/repos/pixel-world-box-v2');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop,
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
const { R, T, RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
await globalThis.__wbbatchBootBytes(bytes);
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

const WBB = wasmMod.WBB;
WBB.pack2(eng); // 手动 pack（不 tick）—— 表格灌入
const ex = WBB.ex;
const base = ex.wb_arena_ptr();
const at = (id) => base + ex.wb_off(id);
const mem = ex.memory.buffer;
const tbr = new Float64Array(mem, at(130), 512 * 12); // OFF_TBR=130
const laws = new Uint8Array(mem, at(101), 1)[0]; // OFF_LAWS=101
const misc = new Int32Array(mem, at(148), 32); // OFF_MISC=148
console.log('laws byte:', laws, '(bit1 repro =', (laws & 1) !== 0, ')');
console.log('misc[0] MAX_UNITS:', misc[0], ' misc[1] 野生预算:', misc[1]);
const capJS = eng.wildReproScale * eng.civSlowestRepro();
console.log('JS cap (wildReproScale*civSlowestRepro):', capJS);
for (const rid of [6, 10, 33, 37, 7, 0, 1, 2, 3]) {
  const d = RACES[rid];
  if (!d) continue;
  const jsBase = d.isCiv ? d.repro : Math.min(d.repro, capJS);
  console.log(`race ${rid} (${d.name}) def.repro=${d.repro} JSbase=${jsBase} arenaTBR=${tbr[rid * 12 + 4]}`);
}
// 单位 450 的种族
const u450 = eng.units.find((u) => u.id === 450);
console.log('unit450:', u450 ? `race=${u450.race}(${RACES[u450.race]?.name}) aquatic=${RACES[u450.race]?.aquatic} beachT=${u450.beachT}` : 'not found');
