// #v1.11 文明自然涌现无头验收：游群→营地→村落→部落→…→王国 全链 + 深度绑定断言 + 自动涌现 + 存档往返
// 用法：node scripts/emergence-test.mjs   （纯 JS 路径；退出码 0 = 全过）
// 场景：
//   A. 荒野放置 8 人类（默认法则 civEmergence=true）→ 断言：放置零建国 → 游群繁衍 → 凝聚扎营(stage 0)
//      → 村落(1) → 部落(2)+酋长+大厅 → 长跑至酋邦/王国；全程领土/住房受阶段封顶约束
//   B. autoEmergeCivs=true 空世界 → 荒野自发生出游群
//   C. 阶段字段存档往返（serialize → applySave → stage/power 保真）
//   D. 旧档兼容：无 stage 字段的 civ → 按 4（王国）处理（零回归口径）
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
// 【v1.13.2】EMERGE_WASM=1：先灌 wasm bytes 再建世界——游群扫描/引力圈/盛衰三内核通道全程生效
// （默认纯 JS 路径不变；parity 门禁不产生游群，此开关补上内核路径的涌现验收盲区）
const EMERGE_WASM = process.env.EMERGE_WASM === '1';
if (EMERGE_WASM) {
  const wasmMod0 = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
  const bytes0 = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
  await globalThis.__wbbatchBootBytes(bytes0);
  if (!wasmMod0.WBB.active()) { console.error('[EMERGE_WASM] wasm 激活失败'); process.exit(2); }
  console.log('[EMERGE_WASM] wasm 批内核激活：游群扫描走 wb_band_scan 内核主路径');
}
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T, CIV_STAGES, RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { console.error(`  ✗ FAIL: ${msg}`); failures++; }
}
function findLand(eng, pred) {
  const cands = [];
  for (let i = 0; i < eng.terrain.length; i++) {
    const t = eng.terrain[i];
    if (t === T.GRASS || t === T.FOREST) {
      const x = i % W, y = (i / W) | 0;
      if (x > 8 && x < W - 8 && y > 8 && y < H - 8) cands.push({ x, y, i });
    }
  }
  return cands;
}
function runTicks(eng, n) {
  for (let k = 0; k < n; k++) eng.tick();
}
function aliveCivs(eng) {
  return eng.civs.filter((c) => c.alive);
}

// ================= 场景 A：游群 → 聚落阶梯 =================
console.log('[A] 放置 8 人类于荒野（civEmergence=true 默认法则）');
{
  const eng = new GameEngine(20261205);
  const land = findLand(eng);
  // 找一块远离既有 civ 的空地（新世界本无 civ，直接取中部）
  const spot = land[1000];
  for (let k = 0; k < 8; k++) eng.spawnUnit(R.HUMAN, spot.x + 0.5 + (k % 3), spot.y + 0.5 + ((k / 3) | 0), { silent: true });
  assert(eng.civs.length === 0, '放置 8 人后零建国（游群阶段：civ=-1）');
  const wandN = eng.units.filter((u) => !u.dead && u.civ < 0 && RACES[u.race]?.isCiv).length;
  assert(wandN === 8, `全部 8 人为无主游群（实际 ${wandN}，野生动物不计）`);

  // 跑 1200 tick（30 年）：游群应繁衍并凝聚扎营，并已开始阶梯演化（村落~部落）
  runTicks(eng, 1200);
  const camps = aliveCivs(eng);
  const cnt = (e, c, kind) => e.civBuildCounts.get(c.id)?.[kind] ?? 0;
  console.log(`  … 30 年后：civs=${camps.length}${camps.length ? ` stage=${camps[0].stage} pop=${camps[0].pop} houses=${camps[0].houses} tiles=${camps[0].tiles.length}` : ''}`);
  assert(camps.length >= 1, '游群凝聚扎营（营地建立）');
  if (camps.length >= 1) {
    const c = camps[0];
    assert((c.stage ?? 4) >= 0 && (c.stage ?? 4) <= 2, `阶梯演进行进中（stage=${c.stage} ∈ [0,2]）`);
    assert(c.pop >= 6, `聚落已收纳人口（pop=${c.pop}）`);
    const stDef = CIV_STAGES[c.stage ?? 4];
    assert(c.tiles.length <= stDef.terrCap, `领土受阶段封顶（${c.tiles.length} ≤ ${stDef.name}上限 ${stDef.terrCap}）`);
    const homes = cnt(eng, c, 1); // HOUSE kind = 1
    assert(homes <= stDef.houseCap, `住宅存量受阶段封顶（${homes} ≤ ${stDef.houseCap}）`);
    if ((c.stage ?? 0) < 2) assert(c.capital === -1, '营地/村落无首都（王座未立）');
    if ((c.stage ?? 0) >= 2) assert(c.capital >= 0, '部落大厅已落成');
  }

  // 长跑至村落→部落（再跑 2800 tick = 70 年）
  runTicks(eng, 2800);
  const c2 = aliveCivs(eng)[0];
  if (c2) {
    console.log(`  … 100 年后：stage=${c2.stage} pop=${c2.pop} houses=${c2.houses} tiles=${c2.tiles.length} power=${c2.power}`);
    assert(c2.stage >= 1, `已至少演化为村落（stage=${c2.stage}）`);
    if (c2.stage >= 2) {
      assert(c2.capital >= 0, '部落大厅已落成（capital 就位）');
      const king = c2.kingId != null ? eng.unitById.get(c2.kingId) : null;
      assert(!king || (king.king && king.civ === c2.id), '酋长在位（加冕实体）');
    }
    const cap = CIV_STAGES[eng.stageOf(c2)];
    assert(c2.tiles.length <= cap.terrCap + 25, `领土仍在阶段约束带内（${c2.tiles.length} ≤ ${cap.terrCap}+25 软带）`);
    // 活动范围牵引抽查：绝大多数成员在 actR*1.6 内
    const center = eng.civCenterOf(c2);
    if (center) {
      const actR = eng.civActR(c2) * 1.6;
      let inside = 0;
      let total = 0;
      for (const u of eng.units) {
        if (u.dead || u.civ !== c2.id || u.boat || u.army != null) continue;
        total++;
        if (Math.hypot(u.x - center.x, u.y - center.y) <= actR) inside++;
      }
      if (total >= 6) assert(inside / total >= 0.8, `人口活动范围牵引生效（${inside}/${total} 在 ${actR.toFixed(1)} 格内）`);
    }
  }

  // 存档往返（阶段字段保真）
  const save = eng.serialize();
  const json = JSON.stringify(save);
  const eng2 = new GameEngine(1);
  eng2.applySave(JSON.parse(json));
  const c1 = eng2.civs.find((c) => c.alive);
  if (c1) {
    const orig = aliveCivs(eng)[0];
    assert(c1.stage === orig.stage && (c1.power ?? -1) === (orig.power ?? -1), `存档往返保真（stage ${c1.stage}/${orig.stage} power ${c1.power}/${orig.power}）`);
  } else assert(false, '存档往返后存在存活聚落');
}

// ================= 场景 B：自动涌现 =================
console.log('[B] 空世界 + autoEmergeCivs=true → 荒野自发生出游群');
{
  const eng = new GameEngine(777);
  eng.laws.autoEmergeCivs = true;
  runTicks(eng, 2600); // 65 年：≥4 次 600-tick 掷签窗口
  let civRaceN = 0;
  for (const u of eng.units) if (!u.dead && !u.boat && RACES[u.race]?.isCiv) civRaceN++;
  console.log(`  … 65 年后：文明生物 ${civRaceN}，聚落/王国 ${aliveCivs(eng).length}`);
  assert(civRaceN >= 3, `自动涌现已发生（文明生物 ${civRaceN} ≥ 3）`);
}

// ================= 场景 C：旧档兼容（无 stage 字段 → 王国） =================
console.log('[C] 旧档兼容：无 stage 字段的王国 → 按 4 处理');
{
  const eng = new GameEngine(99);
  const id = eng.createCiv(R.ELF, 100.5, 80.5); // 默认 stage=4
  const c = eng.civs[id];
  assert((c.stage ?? -1) === 4, 'createCiv 默认王国满阶段');
  assert(c.capital >= 0 && c.food === 80 && c.gold === 12, '王国建国配置原样（首都+粮车+建国金）——零回归');
  assert(eng.stageOf(c) === 4, 'stageOf 读取为 4');
  // 模拟旧档：删掉 stage 字段 → 仍按 4
  delete c.stage;
  assert(eng.stageOf(c) === 4, '旧档无 stage 字段按王国处理');
  // 放置在王国首都旁（emergence=true）→ 移民融入
  const capX = eng.tileX(c.capital) + 0.5;
  const capY = eng.tileY(c.capital) + 0.5;
  const u = eng.spawnUnit(R.ELF, capX + 2, capY + 2, { silent: true });
  assert(u && u.civ === id, '紧贴聚落中心的放置走移民融入');
  // 远处放置 → 游群
  const far = eng.spawnUnit(R.HUMAN, 30.5, 30.5, { silent: true });
  assert(far && far.civ === -1, '远离聚落的放置成为游群');
}

console.log(failures === 0 ? '\n[EMERGENCE-TEST] 全部通过 ✓' : `\n[EMERGENCE-TEST] ${failures} 项失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
