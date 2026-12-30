// #v1.6 t633 根因下钻：母亲单位 674 的逐 draw 调用点（js 侧）—— 与内核 22 draw 对账找多出的 1 draw
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '0';
const USE_WASM = MODE === '1';
const T_FOCUS = 633;
const N_TICKS = 634;
const FOCUS_ID = Number(process.env.FOCUS_ID ?? 674);

const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = { canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop, setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, strokeText: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => (USE_WASM ? null : '0'), setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (url) => {
  if (String(url).includes('wbcore.wasm')) { const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')); return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }; }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
};
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

async function main() {
  if (USE_WASM) { const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'))); await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes); }
  const eng = new GameEngine(992211);
  const rng0 = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  const land = [];
  for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i); }
  const civIds = [];
  for (let c = 0; c < 4; c++) { const i = land[(rng0() * land.length) | 0]; civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5)); }
  const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
  for (let k = 0; k < 220; k++) { const i = land[(rng0() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5; if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] }); else eng.spawnUnit(wilds[(rng0() * wilds.length) | 0], x, y, { civ: -1 }); }
  { const i = land[(rng0() * land.length) | 0]; const bx = (i % W) + 2, by = ((i / W) | 0) + 2; for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 }); }

  // —— 仪器：FOCUS_ID 在 T_FOCUS 的逐 draw 调用点 ——
  const draws = [];
  let inFocus = false;
  const origRng = eng.rng;
  eng.rng = function () {
    const v = origRng.call(eng);
    if (inFocus) {
      const st = (new Error()).stack ?? '';
      const lines = st.split('\n').filter((l) => l.includes('at '));
      draws.push([eng.rngA >>> 0, (lines[1] ?? '?').trim().replace(/^at\s+/, '').slice(0, 110), (lines[2] ?? '').trim().replace(/^at\s+/, '').slice(0, 80)]);
    }
    return v;
  };
  const updDesc = Object.getOwnPropertyDescriptor(GameEngine.prototype, 'updateUnit');
  const origUpd = updDesc.value;
  const meta = {};
  GameEngine.prototype.updateUnit = function (u) {
    if (this.tickCount === T_FOCUS && u.id === FOCUS_ID) {
      inFocus = true;
      meta.pre = { x: u.x, y: u.y, hp: u.hp, race: u.race, fam: u.fam, fgn: u.fgn, food: u.food, age: u.age };
      const r = origUpd.call(this, u);
      inFocus = false;
      meta.post = { x: u.x, y: u.y, hp: u.hp, fam: u.fam };
      meta.newborns = this.units.filter((q) => q.id > 1980 && Math.abs(q.x - u.x) < 3 && Math.abs(q.y - u.y) < 3).map((q) => [q.id, q.race, +q.x.toFixed(2), +q.y.toFixed(2)]);
      return r;
    }
    return origUpd.call(this, u);
  };
  for (let t = 0; t < N_TICKS; t++) eng.tick();
  process.stdout.write(JSON.stringify({ mode: USE_WASM ? 'wasm' : 'js', draws, meta, units: eng.units.length, rngA: eng.rngA >>> 0 }));
}
main().catch((e) => { console.error(e); process.exit(1); });
