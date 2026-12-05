// 跨版本读档测试：当前版本引擎 applySave(旧存档) → 跑 frame() N 帧，捕获异常与 tick 计数
// 复刻线上黑屏条件：engine.frame() 每帧抛错 = UPS 0 + 黑屏
// 用法：node scripts/xver-load-test.mjs <save.json> [frames] [useWasm]
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SAVE = process.argv[2];
const FRAMES = parseInt(process.argv[3] || '600', 10);
const USE_WASM = process.argv[4] === '1';

const noop = () => {};
const makeCtx = () => {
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
    ? { width: 0, height: 0, getContext: () => makeCtx(), style: {} }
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
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));

if (USE_WASM) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await globalThis.__wbbatchBootBytes(bytes);
}
const wasmOn = wasmMod.WBB.active();
console.log(`[load] save=${path.basename(SAVE)} wasm=${wasmOn}`);

const data = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
const eng = new GameEngine(123);
try {
  eng.applySave(data);
} catch (e) {
  console.log(`[load] applySave THREW: ${e && e.stack ? e.stack.split('\n').slice(0, 6).join('\n') : e}`);
  process.exit(1);
}
console.log(`[load] applySave OK: units=${eng.units.length} alive=${eng.units.filter((u) => !u.dead).length} civs=${eng.civs.filter((c) => c.alive).length} year=${Math.floor(eng.yearF)} tick=${eng.tickCount}`);

// 跑帧：任何一帧抛错 = 线上黑屏（主循环 try/catch 吞错 → UPS 0 + 永不渲染）
let threw = 0;
let firstErr = null;
let lastTick = -1;
for (let f = 0; f < FRAMES; f++) {
  try {
    eng.frame(50);
    if (eng.tickCount > lastTick) lastTick = eng.tickCount;
  } catch (e) {
    threw++;
    if (!firstErr) firstErr = e;
  }
}
if (threw > 0) {
  console.log(`[load] FAIL: ${threw}/${FRAMES} 帧 engine.frame() 抛错！tick 停在 ${lastTick}`);
  console.log('首个异常:\n' + (firstErr && firstErr.stack ? firstErr.stack.split('\n').slice(0, 10).join('\n') : String(firstErr)));
  process.exit(1);
} else {
  console.log(`[load] PASS: ${FRAMES} 帧全部成功，tick ${lastTick}，year ${Math.floor(eng.yearF)}，units ${eng.units.length}，perf.simUps=${eng.perf.simUps.toFixed(1)}`);
}
