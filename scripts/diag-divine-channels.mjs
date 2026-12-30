// #v1.5.1 神力通道 + 睡眠链内核贯通专项 harness（四通道 × 双模式行为验证）
// 用法：node scripts/diag-divine-channels.mjs <wasm:1|0>
// 通道：①睡眠（内核真停摆——熟睡单位不动不老不索敌）②凝滞（真冻结——不老不饿）
//       ③奔流（批内双心跳——×2 移动/衰老）④抓取（bail 让位 JS 飞行状态机——抛物线位移）
// 夜间通道：frameCount 强推 1500（dayPhase 0.625 ∈ 夜窗 0.545-0.865）
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODE = process.argv[2] ?? '1';
const USE_WASM = MODE === '1';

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
  // 平整草原世界（避免地形干扰位移观察）
  eng.terrain.fill(T.GRASS);
  for (let i = 0; i < eng.terrain.length; i++) if ((i % W) < 8 || (i % W) >= 248 || (i / 256 | 0) < 8 || (i / 256 | 0) >= 248) eng.terrain[i] = T.WATER;

  const results = {};
  const mk = (id) => eng.units.find((u) => u.id === id);

  // ══ 通道① 睡眠（内核真停摆）══
  {
    const civ = eng.createCiv(R.HUMAN, 100.5, 100.5);
    // 派两个村民（错开 parity）：手动入睡
    const a = eng.spawnUnit(R.HUMAN, 100.5, 102.5, { civ });
    const b = eng.spawnUnit(R.HUMAN, 103.5, 102.5, { civ });
    a.sleep = 1; b.sleep = 1;
    // 强推夜间（dayPhase = frameCount/2400 ∈ (0.545,0.865) → frameCount=1500 → 0.625）
    eng.frameCount = 1500;
    const ax0 = a.x, ay0 = a.y, aage0 = a.age, bhp0 = b.hp;
    for (let t = 0; t < 40; t++) eng.tick();
    const A = mk(a.id), B = mk(b.id);
    results.sleep = {
      moved: A ? (Math.abs(A.x - ax0) + Math.abs(A.y - ay0)) : -1,
      aged: A ? +(A.age - aage0).toFixed(4) : -1,
      hpStable: B ? +(B.hp - bhp0).toFixed(2) : -1,
      stillAsleep: A ? !!A.sleep : false,
    };
    eng.frameCount = 0; // 恢复永昼（后续通道不受夜间影响）
    if (A) A.sleep = undefined;
    if (B) B.sleep = undefined;
  }

  // ══ 通道② 凝滞（真冻结：不老不饿不移动）══
  {
    const c = eng.spawnUnit(R.HUMAN, 110.5, 110.5, { civ: -1 });
    eng.spawnUnit(R.HUMAN, 110.5, 110.5, { civ: -1 }); // 邻居（物理推挤对照组）
    c.stasis = 100;
    const age0 = c.age, x0 = c.x, y0 = c.y;
    for (let t = 0; t < 30; t++) eng.tick();
    const C = mk(c.id);
    results.stasis = {
      aged: C ? +(C.age - age0).toFixed(5) : -1,
      moved: C ? +(Math.abs(C.x - x0) + Math.abs(C.y - y0)).toFixed(5) : -1,
      stasisLeft: C ? C.stasis : -1, // 30 tick × 每拍 -2 → 40（js 双心跳同减）
    };
    if (C) C.stasis = undefined;
  }

  // ══ 通道③ 奔流（批内双心跳：移动/衰老 ×2）══
  {
    const d = eng.spawnUnit(R.HUMAN, 120.5, 120.5, { civ: -1 });
    const e = eng.spawnUnit(R.HUMAN, 124.5, 124.5, { civ: -1 }); // 对照（无 haste）
    d.haste = 60; d.tx = 130.5; d.ty = 120.5;
    e.tx = 134.5; e.ty = 124.5;
    const dAge0 = d.age, eAge0 = e.age, dX0 = d.x, eX0 = e.x;
    for (let t = 0; t < 20; t++) eng.tick();
    const D = mk(d.id), E = mk(e.id);
    results.haste = {
      hasteAged: D ? +(D.age - dAge0).toFixed(4) : -1,
      ctrlAged: E ? +(E.age - eAge0).toFixed(4) : -1,
      ratio: D && E ? +((D.age - dAge0) / Math.max(1e-9, E.age - eAge0)).toFixed(2) : -1,
      hasteMoved: D ? +(D.x - dX0).toFixed(3) : -1,
      ctrlMoved: E ? +(E.x - eX0).toFixed(3) : -1,
    };
    if (D) D.haste = undefined;
  }

  // ══ 通道④ 抓取（bail 让位：JS 飞行状态机——抛物线位移 + 落地伤害）══
  {
    const f = eng.spawnUnit(R.HUMAN, 140.5, 140.5, { civ: -1 });
    f.grab = 40; f.thrT = 12; f.thrVx = 0.5; f.thrVy = 0.3; f.thrX0 = f.x; f.thrY0 = f.y;
    const fx0 = f.x, fy0 = f.y, fhp0 = f.hp;
    let bails = 0;
    const origUpd = GameEngine.prototype.updateUnit;
    for (let t = 0; t < 16; t++) {
      const preX = mk(f.id)?.x ?? 0;
      eng.tick();
      if (mk(f.id) && mk(f.id).x !== preX) bails++; // 有位移 = 飞行状态机在跑
    }
    const F = mk(f.id);
    results.grab = {
      flew: F ? +(Math.hypot(F.x - fx0, F.y - fy0)).toFixed(3) : -1,
      hpDrop: F ? +(fhp0 - F.hp).toFixed(2) : -1,
      landed: F ? ((F.grab ?? 0) <= 0 ? 1 : 0) : -1, // 眩晕结束
      movedTicks: bails,
    };
  }

  // ══ 内核健康（bail 计数与批激活——grab 通道应产生少量 bail kind 7）══
  results.kernel = {
    wasmActive: wasmMod.WBB.active(),
    bailKinds: { ...eng.bailKinds },
    units: eng.units.length,
  };
  process.stdout.write(JSON.stringify({ mode: USE_WASM ? 'wasm' : 'js', results }, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });
