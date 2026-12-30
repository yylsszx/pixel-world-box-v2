// #v1.13.2 游群涌现双路径对账：同种子同布阵，JS 路径 vs wasm 内核路径，逐段指纹对比
import { createJiti } from 'jiti';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '0';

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
globalThis.localStorage = { getItem: () => (MODE === '1' ? null : '0'), setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
if (MODE === '1') {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await globalThis.__wbbatchBootBytes(bytes);
}
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

const eng = new GameEngine(20261205);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST) {
    const x = i % W, y = (i / W) | 0;
    if (x > 8 && x < W - 8 && y > 8 && y < H - 8) land.push({ x, y });
  }
}
const spot = land[1000];
for (let k = 0; k < 8; k++) eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 3), spot.y + 0.5 + ((k / 3) | 0), { silent: true });

const fingerprints = [];
for (let t = 0; t <= 4000; t += 100) {
  const civs = eng.civs.filter((c) => c.alive).map((c) => `${c.id}:${c.stage}:${c.pop}:${c.houses}:${c.tiles.length}`);
  const units = [...eng.units].sort((a, b) => a.id - b.id).map((u) => `${u.id},${Math.round(u.x * 1e6)},${Math.round(u.y * 1e6)},${u.civ}`).join(';');
  const h = crypto.createHash('sha1').update(units).digest('hex').slice(0, 12);
  fingerprints.push({ t, civs, n: eng.units.length, rngA: eng.rngA, h });
  if (t < 4000) for (let k = 0; k < 100; k++) eng.tick();
}
console.log(JSON.stringify(fingerprints));
