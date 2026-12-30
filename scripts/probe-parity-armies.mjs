// #v1.4 探针：parity 世界（v099-parity-check 同构布阵）中军团/会战/驰援触发条件的共现概率
// 用途：驰援会战（armyMarch 改道）是否会在 parity 世界改变单位轨迹 → 位等风险评估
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
    setTransform: () => {},
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop, clearRect: noop,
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
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
{
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(bytes);
}

const eng = new GameEngine(992211);
const rng = (() => { let s = 4242; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
const civIds = [];
for (let c = 0; c < 4; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv([R.HUMAN, R.ELF, R.DWARF, R.ORC][c], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
const wilds = [R.SHEEP, R.WOLF, R.DEER, R.BEAR, R.RABBIT, R.CHICKEN, R.COW, R.PIG];
for (let k = 0; k < 220; k++) {
  const i = land[(rng() * land.length) | 0];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
  else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 });
}
{
  const i = land[(rng() * land.length) | 0];
  const bx = (i % W) + 2, by = ((i / W) | 0) + 2;
  for (let k = 0; k < 30; k++) eng.spawnUnit(R.SHEEP, bx + (k % 5) * 0.9, by + ((k / 5) | 0) * 0.9, { civ: -1 });
}

let maxArmies = 0, battleTicks = 0, reinforceTriggers = 0, warDeclared = 0;
const warTick0 = new Map();
for (let t = 0; t < 800; t++) {
  eng.tick();
  const armies = eng.armies;
  maxArmies = Math.max(maxArmies, armies.length);
  const battles = armies.filter((a) => a.state === 'battle');
  if (battles.length > 0) battleTicks++;
  for (const w of eng.warData.values()) if (!warTick0.has(w)) warTick0.set(w, t);
  // 驰援触发条件（与实现同构）：本国 march 态军团，30 格内存在本国 battle 态军团（clashWith 敌对）
  for (const a of armies) {
    if (a.naval || a.state !== 'march') continue;
    for (const o of armies) {
      if (o.civ !== a.civ || o.id === a.id || o.state !== 'battle' || o.clashWith == null) continue;
      const f = armies.find((x) => x.id === o.clashWith);
      if (!f || !eng.atWar(a.civ, f.civ)) continue;
      if (Math.hypot(f.x - a.x, f.y - a.y) < 30) { reinforceTriggers++; break; }
    }
  }
}
warDeclared = warTick0.size;
console.log(`[probe] armiesMax=${maxArmies} battleTicks=${battleTicks}/800 wars=${warDeclared} reinforceTriggerTicks=${reinforceTriggers}`);
console.log(`[probe] 结论：${reinforceTriggers === 0 ? '驰援路径在 parity 世界零触发 → 位等安全' : '驰援路径会触发 → 位等风险，需处置'}`);
