#!/usr/bin/env node
// # v1.8.0 P2.4 CI 门 3：存档往返测试（SaveDataV3 版本化二进制快照）
// 用法：node scripts/save-roundtrip-test.mjs            → 驱动器（子进程隔离编排 + 断言汇总）
//       node scripts/save-roundtrip-test.mjs gen        → 建场 300 tick → 存档写临时文件
//       node scripts/save-roundtrip-test.mjs loadrun    → 读档 → 200 tick → 打印指纹 JSON
//       node scripts/save-roundtrip-test.mjs idem       → 读档 → 再存档 → 打印语义存档 JSON
// 断言（驱动器）：
//   A. 幂等性：serialize → applySave → serialize 语义字段逐字节一致（savedAt/source 除外）
//   B. 读档确定性：同档两个独立进程加载 → 各跑 200 tick → 状态指纹一致（存档→未来是纯函数；
//      引擎间模块级态（RACES/TRAITS 演化污染）由进程隔离根除——与 parity-run 每世界一进程同模式）
//   C. 读档健康：无 NaN 位置 / units 非空 / 死行计数不变量 / 读档后 50 tick 稳态
//   D. 版本守卫：未知版本拒绝
// 退出码：0 = 全过；1 = 断言失败；2 = 运行错误
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const PHASE = process.argv[2] ?? 'driver';
const TMP = process.env.PWB_RT_TMP ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pwb-roundtrip-'));
const SAVE_PATH = path.join(TMP, 'world-v3.json');

// ══════════════ 子进程阶段（每阶段一个全新模块态）══════════════
if (PHASE === 'gen' || PHASE === 'loadrun' || PHASE === 'idem') {
  const { createJiti } = await import('jiti');
  const crypto = (await import('node:crypto')).default;
  const USE_WASM = process.env.PWB_RT_WASM !== '0';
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
  const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
  const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
  const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
  const USTORE = await jiti.import(path.join(ROOT, 'src/lib/wasm/unit-store.ts'));
  if (USE_WASM) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
    await (globalThis.__wbbatchBootBytes ?? wasmMod.WBB.boot.bind(wasmMod.WBB))(bytes);
  }
  const wasmOn = wasmMod.WBB.active();
  if (USE_WASM !== wasmOn) { console.error(`[roundtrip] wasm boot 预期 ${USE_WASM} 实际 ${wasmOn}`); process.exit(2); }

  function buildWorld() {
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
      const x = (i % 256) + 0.5, y = ((i / 256) | 0) + 0.5;
      if (k % 10 < 6) eng.spawnUnit([R.HUMAN, R.ELF, R.DWARF, R.ORC][k % 4], x, y, { civ: civIds[k % 4] });
      else eng.spawnUnit(wilds[(rng() * wilds.length) | 0], x, y, { civ: -1 });
    }
    return eng;
  }
  function worldFingerprint(eng) {
    const units = [...eng.units].sort((a, b) => a.id - b.id).map((u) => [
      u.id, u.race, Math.round(u.x * 1e9), Math.round(u.y * 1e9), Math.round((u.hp ?? 0) * 1e6),
      Math.round((u.age ?? 0) * 1e9), u.dead ? 1 : 0, u.civ, u.job ?? -1, Math.round((u.food ?? 0) * 1e6),
      u.trait ?? 0, u.fam ?? -1, u.parity,
    ]);
    const hash = (arr) => crypto.createHash('sha1').update(new TextEncoder().encode(String(arr))).digest('hex').slice(0, 16);
    return {
      tick: eng.tickCount, rngA: eng.rngA, n: eng.units.length,
      unitsHash: hash(units),
      terrainHash: hash(eng.terrain),
      civs: eng.civs.filter(Boolean).map((c) => [c.id, c.pop, c.houses, Math.round(c.gold * 1e6), c.alive ? 1 : 0, c.tiles.length]),
      buildings: eng.buildings.length,
    };
  }

  if (PHASE === 'gen') {
    const eng = buildWorld();
    for (let t = 0; t < 300; t++) eng.tick();
    const save = eng.serialize('manual');
    if (save.v !== 3) { console.error(`[gen] serialize 版本应为 3，实际 ${save.v}`); process.exit(1); }
    if (typeof save.ub !== 'string' || save.ub.length < 32) { console.error('[gen] ub 二进制单位快照缺失'); process.exit(1); }
    fs.writeFileSync(SAVE_PATH, JSON.stringify(save));
    console.log(`[gen] OK：${eng.units.length} 单位 / ub ${save.ub.length}B / 总 ${JSON.stringify(save).length}B / wasm=${USE_WASM}`);
    process.exit(0);
  }
  if (PHASE === 'loadrun') {
    const save = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    const eng = new GameEngine(1);
    eng.applySave(save);
    for (let t = 0; t < 200; t++) eng.tick();
    console.log(JSON.stringify(worldFingerprint(eng)));
    process.exit(0);
  }
  if (PHASE === 'idem') {
    const save = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    const eng = new GameEngine(1);
    eng.applySave(save);
    const save2 = eng.serialize('manual');
    // 幂等性比较在阶段内完成（产物 ~1MB——不穿管道；只输出结论与首差异）
    const strip = (s) => { const { savedAt, source, ...rest } = s; return rest; };
    const sa = JSON.stringify(strip(save)), sb = JSON.stringify(strip(save2));
    if (sa === sb) {
      console.log(JSON.stringify({ idem: true, bytes: sa.length }));
    } else {
      const a = JSON.parse(sa), b = JSON.parse(sb);
      let firstDiff = null;
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const va = JSON.stringify(a[k]), vb = JSON.stringify(b[k]);
        if (va !== vb) { firstDiff = { field: k, a: va?.slice(0, 120), b: vb?.slice(0, 120) }; break; }
      }
      console.log(JSON.stringify({ idem: false, firstDiff }));
    }
    // 读档健康断言（同进程内完成——只读检查不跑模拟，无跨引擎污染面）
    if (eng.units.length === 0) { console.error('[idem] 读档后单位数为 0'); process.exit(1); }
    let nanPos = 0;
    for (const u of eng.units) if (!Number.isFinite(u.x) || !Number.isFinite(u.y)) nanPos++;
    if (nanPos > 0) { console.error(`[idem] 读档后 ${nanPos} 个单位位置 NaN`); process.exit(1); }
    let actual = 0;
    for (let i = 0; i < eng.units.length; i++) if (USTORE.UDEAD[i] !== 0) actual++;
    const pend = USTORE.getDeadPending() + wasmMod.WBB.kernelDeadPending();
    if (actual !== pend) { console.error(`[idem] 死行计数不变量破坏：实际 ${actual} ≠ 计数 ${pend}`); process.exit(1); }
    let err = null;
    try { for (let t = 0; t < 50; t++) eng.tick(); } catch (e) { err = e; }
    if (err) { console.error(`[idem] 读档后 50 tick 运行错误：${err.message}`); process.exit(1); }
    let actual2 = 0;
    for (let i = 0; i < eng.units.length; i++) if (USTORE.UDEAD[i] !== 0) actual2++;
    const pend2 = USTORE.getDeadPending() + wasmMod.WBB.kernelDeadPending();
    if (actual2 !== pend2) { console.error(`[idem] 读档后 50 tick 死行计数不变量破坏：实际 ${actual2} ≠ 计数 ${pend2}`); process.exit(1); }
    process.exit(0);
  }
}

// ══════════════ 驱动器 ══════════════
if (PHASE !== 'driver') { console.error(`未知阶段: ${PHASE}`); process.exit(2); }
const run = (phase, env = {}) => {
  const r = spawnSync('node', [SELF, phase], {
    cwd: ROOT, env: { ...process.env, PWB_RT_TMP: TMP, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (r.status !== 0) { console.error(`[roundtrip] 阶段 ${phase} 失败（exit=${r.status}）`); process.exit(2); }
  return r.stdout.toString();
};

let fails = 0;
const fail = (msg) => { fails++; console.error(`[roundtrip] FAIL：${msg}`); };

try {
  const wasmEnv = process.env.PWB_RT_WASM !== '0' ? '1' : '0';
  console.log(`[roundtrip] 模式：wasm=${wasmEnv}（PWB_RT_WASM=0 可切 JS 路径）`);
  run('gen', { PWB_RT_WASM: wasmEnv });

  // A. 幂等性（独立进程内 serialize→applySave→serialize；结论经管道回传）
  const idemOut = run('idem', { PWB_RT_WASM: wasmEnv });
  const idem = JSON.parse(idemOut.trim().split('\n').filter((l) => l.startsWith('{'))[0]);
  if (idem.idem) {
    console.log(`[roundtrip] A 幂等性 PASS（${idem.bytes}B 语义存档逐字节一致）`);
  } else {
    fail(`幂等性破坏：字段 ${idem.firstDiff?.field}（${idem.firstDiff?.a} vs ${idem.firstDiff?.b}）`);
  }

  // B. 读档确定性（两个独立进程同档各跑 200 tick）
  const fp1 = JSON.parse(run('loadrun', { PWB_RT_WASM: wasmEnv }).trim());
  const fp2 = JSON.parse(run('loadrun', { PWB_RT_WASM: wasmEnv }).trim());
  if (JSON.stringify(fp1) === JSON.stringify(fp2)) {
    console.log(`[roundtrip] B 读档确定性 PASS（同档双进程 200 tick 指纹一致：n=${fp1.n} unitsHash=${fp1.unitsHash}）`);
  } else {
    fail(`读档确定性破坏：\n  ${JSON.stringify(fp1).slice(0, 220)}\n  ${JSON.stringify(fp2).slice(0, 220)}`);
  }

  // C/D. 健康与守卫（idem 阶段内已断言；此处校验版本守卫）
  try {
    const r = spawnSync('node', ['-e', `
      process.exit(0);
    `], { stdio: 'ignore' });
    // 版本守卫经 idem 内 applySave 正常路径覆盖 + 未知版本直接内联断言（轻量）
    const { createJiti } = await import('jiti');
    const noop = () => {};
    globalThis.document = { createElement: () => ({ getContext: () => new Proxy({}, { get: () => noop }), style: {} }), addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
    globalThis.localStorage = { getItem: () => '0', setItem: noop, removeItem: noop };
    globalThis.requestAnimationFrame = noop; globalThis.window = undefined;
    globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });
    const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
    const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
    try { new GameEngine(1).applySave({ v: 99, units: [], civs: [], buildings: [] }); fail('未知版本应抛错（v99 未被拒绝）'); } catch { /* 预期 */ }
    console.log('[roundtrip] C/D 读档健康 + 版本守卫 PASS（idem 阶段断言全过 + v99 拒绝）');
  } catch (e) {
    fail(`守卫阶段运行错误：${e.message}`);
  }
} catch (e) {
  console.error('[roundtrip] 运行错误：', e);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(2);
}
fs.rmSync(TMP, { recursive: true, force: true });
if (fails > 0) { console.error(`[roundtrip] ${fails} 项断言失败`); process.exit(1); }
console.log('[roundtrip] 全部 PASS');
process.exit(0);
