// 精确定位 p2hot 真实成本：复用 v099 引导，跑完世界后隔离计时 pack2 各截面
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
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
await globalThis.__wbbatchBootBytes(bytes);
const { WBB, WP_HOT, WP_SCAL, WP_META } = wasmMod;

const eng = new GameEngine(424299);
const engR = eng;
const { R } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === R.GRASS || t === R.FOREST || t === R.SNOW || t === R.SAND) land.push(i);
}
const rng = (() => { let s = 777; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
for (let c = 0; c < 8; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv(civRaces[c % civRaces.length], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
const wildRaces = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.BOAR, R.CHICKEN, R.COW, R.SNAKE, R.HORSE, R.PIG, R.FISH];
let placed = 0;
for (let k = 0; k < 1200; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  let u;
  if (k % 10 < 6) {
    const civ = civIds[k % civIds.length];
    u = eng.spawnUnit(eng.civs[civ].race, x, y, { civ });
  } else {
    u = eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
  }
  if (u) { u.age = 12 + rng() * 20; placed++; }
}
console.log('spawned', placed, 'civs', eng.civs.length);
for (let t = 0; t < 400; t++) eng.tick();
console.log('tick done, units=', eng.units.length);

// —— 隔离计时：同一世界状态上反复 pack2 各截面 ——
function timeit(name, fn, it = 300) {
  for (let w = 0; w < 30; w++) fn();
  const t0 = performance.now();
  for (let k = 0; k < it; k++) fn();
  const dt = (performance.now() - t0) / it;
  console.log(`${name}: ${(dt * 1000).toFixed(1)}µs`);
  return dt;
}
timeit('pack2(WP_HOT|WP_SCAL)', () => WBB.pack2(eng, false, WP_HOT | WP_SCAL));
timeit('pack2(WP_SCAL)', () => WBB.pack2(eng, false, WP_SCAL));
const WBBany0 = WBB;
timeit('pack2(WP_META)', () => { WBBany0.metaDirty = true; WBB.pack2(eng, false, WP_META); });
// —— 热循环本体逐段：直接复刻引擎循环（读同批单位，写 wasm 视图）——
const WBBany = WBB;
console.log('\n-- 引擎内循环复刻（写 WBB 视图）--');
const vUx = WBBany.vUx, vUy = WBBany.vUy, vUdead = WBBany.vUdead, vUHasPanic = WBBany.vUHasPanic, vUPanic = WBBany.vUPanic;
const Rw = WBBany.row, vUsep = WBBany.vUsep, vUrad = WBBany.vUrad, raceFlyAq = WBBany.raceFlyAq, raceRad = WBBany.raceRad;
const units = eng.units;
const n = units.length;
timeit('复刻全热循环', () => {
  for (let i = 0; i < n; i++) {
    const u = units[i];
    vUx[i] = u.x; vUy[i] = u.y;
    vUdead[i] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) { vUHasPanic[i] = 1; vUPanic[i] = p; } else { vUHasPanic[i] = 0; vUPanic[i] = 0; }
    Rw.tx[i] = u.tx; Rw.ty[i] = u.ty; Rw.hp[i] = u.hp; Rw.cd[i] = u.cd; Rw.age[i] = u.age;
    Rw.fd[i] = u.food ?? NaN; Rw.breath[i] = u.breath;
    Rw.lx[i] = u.lx ?? NaN; Rw.ly[i] = u.ly ?? NaN;
    Rw.hurt[i] = u.hurt ?? 0; Rw.detour[i] = u.detour ?? NaN;
    Rw.inf[i] = u.infected ? 1 : 0; Rw.flip[i] = u.flip ? 1 : 0;
    Rw.chill[i] = u.chill ?? NaN;
    const rRace = u.race;
    vUsep[i] = (raceFlyAq[rRace] === 0 && !u.dead && !u.boat && (u.caravan ?? 0) <= 0
      && (u.grab ?? 0) <= 0 && (u.thrT ?? 0) <= 0 && !u.sleep && u.army == null) ? 1 : 0;
    const mh = u.maxHp;
    vUrad[i] = u.trait === 'giant' ? 0.62 : mh !== undefined && mh >= 300 ? 0.62 : raceRad[rRace];
  }
});
timeit('复刻·仅前 5 扫描列', () => {
  for (let i = 0; i < n; i++) {
    const u = units[i];
    vUx[i] = u.x; vUy[i] = u.y; vUdead[i] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) { vUHasPanic[i] = 1; vUPanic[i] = p; } else { vUHasPanic[i] = 0; vUPanic[i] = 0; }
  }
});
// 单位形状检查：抽样打印 hidden class 稳定性（用 5 个样本的 key 数量一致性近似）
const shapes = new Set();
for (let i = 0; i < n; i += 97) shapes.add(Object.keys(units[i]).length + ':' + units[i].constructor?.name);
console.log('样本形状数（应=1）:', shapes.size, [...shapes].slice(0, 5));
