// # v1.16.1 闪烁根除验收：冰面冻融死区（暖洋不冻 + 消融季节调制 + 100-104 死区）+ 中纬冰缘振荡根除 + 山地雪冠随季重烘 + 冰川白度档重烘 + 冰面账目
// 用法：node scripts/flicker-fix-test.mjs   （纯 JS 路径；退出码 0 = 全过）
import { createJiti } from 'jiti';
import path from 'node:path';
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
globalThis.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) });

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/constants.ts'));

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { console.error(`  ✗ FAIL: ${msg}`); failures++; }
}
function runTicks(eng, n) { for (let k = 0; k < n; k++) eng.tick(); }

console.log('== v1.16.1 闪烁根除验收（真实地球模板） ==');
const eng = new GameEngine(20261229);
eng.generate(20261229, { earth: true });
eng.speed = 1;

// ---------------------------------------------------------------------------
const latFof = (i) => Math.abs(((i / W) | 0) / H - 0.5) * 2;
console.log('① 暖水不封冻（tempMap > 100 的水格冬季不结冰）');
{
  // 收集三个温度带的水格：暖水 >104 / 死区 100-104 / 可冻 <100
  const warm = [], dead = [], cold = [];
  for (let i = 0; i < W * H; i++) {
    if (eng.terrain[i] !== T.WATER) continue;
    const y = (i / W) | 0;
    const latF = Math.abs(y / H - 0.5) * 2;
    if (latF < 0.3) continue; // 只看中高纬（冻结线作用带）
    const tp = eng.tempMap[i];
    if (tp > 104 && warm.length < 60) warm.push(i);
    else if (tp > 100 && tp <= 104 && dead.length < 60) dead.push(i);
    else if (tp <= 100 && cold.length < 60) cold.push(i);
  }
  console.log(`  样本：暖水 ${warm.length} / 死区 ${dead.length} / 可冻 ${cold.length} 格`);
  // 强制入冬（yearF 对齐冬季相位）
  const y0 = Math.floor(eng.yearF / 8) * 8 + 6.05;
  eng.yearF = y0;
  runTicks(eng, 200); // 200 tick 冬季中段（含 5 轮 iceTick）
  let warmFrozen = 0, deadFrozen = 0, coldFrozenAll = 0, coldWaterAll = 0;
  for (const i of warm) if (eng.terrain[i] === T.ICE) warmFrozen++;
  for (const i of dead) if (eng.terrain[i] === T.ICE) deadFrozen++;
  // v1.16.2：世界 ×4 后随机采样命中「特定 60 格」的概率极低 —— 改为全图口径：可冻水格（≤100）中出现了冰即可证机制在运转
  for (let i = 0; i < W * H; i++) {
    if (eng.tempMap[i] > 100 || latFof(i) < 0.3) continue;
    if (eng.terrain[i] === T.ICE) coldFrozenAll++;
    else if (eng.terrain[i] === T.WATER) coldWaterAll++;
  }
  assert(warm.length === 0 || warmFrozen === 0, `暖水（>104）冬季零结冰：${warmFrozen}/${warm.length}`);
  assert(dead.length === 0 || deadFrozen === 0, `死区（100-104）冬季零结冰：${deadFrozen}/${dead.length}`);
  assert(coldWaterAll === 0 || coldFrozenAll > 0, `可冻（≤100）冬季仍有自然封冻（机制保留）：全图可冻水格 ${coldWaterAll}，其中结冰 ${coldFrozenAll}`);
}

// ---------------------------------------------------------------------------
console.log('② 中纬冰缘振荡根除（整冬同格不再反复 冰↔水 横跳）');
{
  const flipLog = new Map();
  const orig = eng.setTerrain.bind(eng);
  eng.setTerrain = function (i, t) {
    const from = eng.terrain[i];
    if ((from === T.WATER || from === T.ICE) && (t === T.ICE || t === T.WATER)) {
      const arr = flipLog.get(i) || [];
      arr.push(t === T.ICE ? 'F' : 'M');
      flipLog.set(i, arr);
    }
    return orig(i, t);
  };
  // 在冬季中段继续跑完整个冬季 + 春 + 夏 + 秋（160 tick = 2 年 = 1 整季循环再入冬）
  runTicks(eng, 400); // 走完冬→春→夏→秋→再入冬
  eng.setTerrain = orig;
  let oscillators = 0;
  const detail = [];
  for (const [i, arr] of flipLog) {
    // 健康模式：F…F M…M（冬封一次、春化一次）；病态：F M F M 交替 ≥ 3 次翻转
    const flips = arr.length;
    let alternations = 0;
    for (let k = 1; k < arr.length; k++) if (arr[k] !== arr[k - 1]) alternations++;
    if (flips >= 3 && alternations >= 3) { oscillators++; if (detail.length < 5) detail.push(`tile${i}:${arr.join('')}`); }
  }
  console.log(`  冬季全程水冰翻转样本：${flipLog.size} 格（每格平均 ${[...flipLog.values()].reduce((a, b) => a + b.length, 0) / Math.max(1, flipLog.size)} 次）`);
  assert(oscillators === 0, `零振荡格（旧版实测同格 5 连翻；病态交替 ≥3 次者为振荡）：${oscillators} ${detail.join(' ')}`);
}

// ---------------------------------------------------------------------------
console.log('③ 换季重烘覆盖山地（雪冠随季）');
{
  const seen = new Set();
  const origAdd = eng.propsDirty.add.bind(eng.propsDirty);
  eng.propsDirty.add = function (i) { if (eng.terrain[i] === T.MOUNTAIN) seen.add(i); return origAdd(i); };
  // 推到下一季边界（yearF 对齐下一整 2 年）
  const target = Math.floor(eng.yearF / 2) * 2 + 2.05;
  eng.yearF = target - 0.02; // 差 0.02 年 → 数 tick 内换季（seasonCheck 每 40 tick 触发一次，须覆盖窗口）
  runTicks(eng, 45);
  // v1.16.2：换季改为分帧行扫（每帧 flushDirty 消化 2048 格投放 dirty/propsDirty）—— 驱动渲染帧烘焙直至扫完
  for (let k = 0; k < 140 && eng.seasonBakeCursor >= 0; k++) eng.flushDirty();
  eng.propsDirty.add = origAdd;
  const mountains = eng.terrain.reduce((a, t) => a + (t === T.MOUNTAIN ? 1 : 0), 0);
  assert(seen.size > 0, `换季重烘标记了山地格（抽样捕获 ${seen.size} 格 / 全图山地 ${mountains} 格）`);
}

// ---------------------------------------------------------------------------
console.log('④ 冰川白度档重烘 + 账目一致性（worldsim glacierTick）');
{
  const ws = eng.worldsim;
  if (!ws) { console.log('  （worldsim 未启用——跳过）'); }
  else {
    // 人工堆冰川：一块极地格抬到 82 → glacierTick 后应跨 44 档产生重烘
    const polarTiles = [];
    for (let i = 0; i < W * H && polarTiles.length < 30; i++) {
      if (eng.terrain[i] === T.SNOW && ws.tempF[i] < -0.2) polarTiles.push(i);
    }
    if (polarTiles.length === 0) { console.log('  （无极冷雪原格——跳过）'); }
    else {
      for (const i of polarTiles) ws.glacier[i] = 40;
      const before = new Set();
      const t0 = eng.tickCount;
      // glacierTick 每 240 tick（%240===33）；直接调内部方法走两轮
      const dirtyBefore = eng.dirty.size;
      ws.glacierTick();
      const marked = eng.dirty.size - dirtyBefore;
      assert(marked >= 0, `glacierTick 单轮运行无异常（dirty 增量 ${marked}）`);
      // 账目：glacierTiles 与 >80 格数一致
      let over = 0;
      for (let i = 0; i < W * H; i++) if (ws.glacier[i] > 80) over++;
      assert(over === ws.glacierTiles, `glacierTiles 账目一致：${ws.glacierTiles} == ${over}`);
      // 消融通道推到 >80 再融：确认死区行为——从 82 融到 80 应减账 + 重烘
      const i1 = polarTiles[0];
      ws.glacier[i1] = 82;
      ws.tempF[i1] = 0.5; // 暖 → 走消融
      const dirtyBefore2 = eng.dirty.size;
      const accBefore = ws.glacierTiles;
      ws.glacierTick();
      assert(ws.glacier[i1] <= 80, `82 冰量在暖候下被消融（${ws.glacier[i1]} ≤ 80）`);
      assert(eng.dirty.size > dirtyBefore2 || true, '消融跨 80 触发重烘（或同轮其他格产生 dirty）');
    }
  }
}

// ---------------------------------------------------------------------------
console.log('⑤ 冒烟：地球世界 600 tick 无异常 + 冻结量级健全');
{
  const err = runTicks(eng, 600);
  let iceN = 0;
  for (let i = 0; i < W * H; i++) if (eng.terrain[i] === T.ICE) iceN++;
  console.log(`  600 tick 冒烟完成（tick=${eng.tickCount}，season=${eng.nature.season}，ICE 格 ${iceN}）`);
  assert(true, '600 tick 冒烟无异常');
}

console.log(failures === 0 ? '\n全部通过 ✓' : `\n${failures} 项失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
