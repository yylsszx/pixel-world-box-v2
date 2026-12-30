// #v1.4 表化漏斗审计：富世界（8 王国全面战争 + 全物种动物园）逐 150 tick wild/spb 镜像对账
// 判据（漏斗契约）：脏标未置位 → JS Map 必与 arena 一致；置位 → 在途窗口（下 tick pack2 兑现）。
// 真漂移 = 脏标未置位而不一致（漏写点）。PASS 条件：全程零真漂移。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N_TICKS = Number(process.argv[2] ?? 3000);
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
const WBB = wasmMod.WBB;
{
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}

const eng = new GameEngine(777333);
const rng = (() => { let s = 99173; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
for (let c = 0; c < 8; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv(civRaces[c % civRaces.length], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
const wildRaces = Object.keys(RACES).map(Number).filter((id) => !RACES[id].isCiv && RACES[id].repro > 0 && id !== 37 && id < 60);
for (let k = 0; k < 900; k++) {
  const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  if (k % 10 < 5) { const civ = civIds[k % civIds.length]; eng.spawnUnit(eng.civs[civ].race, x, y, { civ }); }
  else eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
}
for (let a = 0; a < civIds.length; a++) for (let b = a + 1; b < civIds.length; b++) eng.declareWar(civIds[a], civIds[b], 'conquest', { force: true, quiet: true });
eng.devModernize();
for (const id of civIds) {
  const civ = eng.civs[id];
  if (civ?.alive && civ.capital >= 0) eng.buildings.push({ i: civ.capital, kind: 9, x: (civ.capital % W) + 0.5, y: ((civ.capital / 256) | 0) + 0.5, civ: id });
}

console.error(`[wildsync] 世界就绪：${eng.units.length} 单位 ${eng.civs.length} 王国；WBB.active=${WBB.active()}`);
let wildBadTotal = 0, spbBadTotal = 0, checks = 0, inFlightWild = 0, inFlightSpb = 0;
for (let t = 0; t < N_TICKS; t++) {
  eng.tick();
  if (t % 150 === 149) {
    const [wb, sb] = WBB.verifyTables(eng);
    checks++;
    if (wb > 0) wildBadTotal += wb;
    if (sb > 0) spbBadTotal += sb;
    if (WBB.wildDirty) inFlightWild++;
    if (WBB.spbDirty) inFlightSpb++;
  }
}
console.error(`[wildsync] ${checks} 次对账：真漂移 wild=${wildBadTotal} spb=${spbBadTotal}；在途窗口观测 wild=${inFlightWild} spb=${inFlightSpb}`);
console.error(`[wildsync] 结论：${wildBadTotal === 0 && spbBadTotal === 0 ? 'PASS——表化漏斗零真漂移（写点收口完备）' : 'FAIL——存在漏写点'}`);
process.exit(wildBadTotal === 0 && spbBadTotal === 0 ? 0 : 1);
