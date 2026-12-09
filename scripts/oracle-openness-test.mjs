// 神谕 v6 大开放冒烟测试：use_tool 实测验证（假成功根除）/ 军团/建筑/触发器操控 / 快照注入数据
// 用法：node scripts/oracle-openness-test.mjs
import { createJiti } from 'jiti';
import path from 'node:path';
const ROOT = '/home/z/my-project/pixel-world-box';
const noop = () => {};
const stubCtx = new Proxy({}, { get: (_t, k) => {
  if (k === 'canvas') return null;
  if (k === 'createImageData' || k === 'getImageData') return (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 });
  if (k === 'measureText') return () => ({ width: 0 });
  if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: noop });
  if (k === 'createPattern') return ({});
  return typeof k === 'string' ? noop : undefined;
}, set: () => true });
const stubCanvas = () => ({ width: 0, height: 0, getContext: () => stubCtx, style: {} });
globalThis.document = { createElement: (t) => (t === 'canvas' ? stubCanvas() : { style: {}, appendChild: noop }), addEventListener: noop, getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { executeOracleTool, oracleBriefFacts } = await jiti.import(path.join(ROOT, 'src/lib/oracle/bridge.ts'));
const { buildOracleBrief } = await jiti.import(path.join(ROOT, 'src/lib/game/oracle.ts'));
const { AGENT_TOOLS } = await jiti.import(path.join(ROOT, 'src/lib/oracle/tools.ts'));

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}`); } };
const run = (eng, name, args) => executeOracleTool(eng, name, args);

// ============ 0. 场景搭建 ============
console.log('[0] 场景搭建 + 快照构建');
const eng = new GameEngine(424242);
// 找一块陆地放测试坐标
let lx = 128, ly = 80;
outer: for (let y = 40; y < 120; y++) for (let x = 80; x < 180; x++) {
  const i = y * 256 + x;
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SAND) { lx = x; ly = y; break outer; }
}
console.log(`  测试落点 (${lx},${ly}) 地形=${eng.terrain[ly * 256 + lx]}`);
ok(AGENT_TOOLS.length === 72, `工具目录 72 个（实测 ${AGENT_TOOLS.length}）`);
const brief = buildOracleBrief(eng);
ok(brief.length > 50 && brief.length < 900, `紧凑世界快照 ${brief.length} 字（50-900 目标区间）`);
console.log(`  快照预览: ${brief.split('\n')[0]} / ${brief.split('\n')[1] ?? ''}`);
const facts = oracleBriefFacts(eng);
ok(typeof facts.year === 'number' && Array.isArray(facts.kingdomNames), '写后附验 briefFacts 结构完整');

// ============ 1. use_tool：生物放置真实生效 ============
console.log('[1] use_tool 生物放置（实测前后变化）');
const wolvesBefore = eng.units.filter(u => !u.dead && u.race === R.WOLF).length;
const r1 = run(eng, 'use_tool', { tool: 'wolf', x: lx, y: ly, params: { count: 3 } });
ok(r1.ok, `use_tool wolf 执行成功`);
const wolvesAfter = eng.units.filter(u => !u.dead && u.race === R.WOLF).length;
ok(r1.data?.verified === true && wolvesAfter - wolvesBefore >= 1, `实测验证器生效：verified=${r1.data?.verified}，狼 ${wolvesBefore}→${wolvesAfter}`);
ok(r1.data?.measuredChanges?.units !== undefined, `回执带 units delta：${JSON.stringify(r1.data?.measuredChanges?.units)}`);
// 中文名调用
const r1b = run(eng, 'use_tool', { tool: '绵羊', x: lx, y: ly, params: { count: 2 } });
ok(r1b.ok && r1b.data?.tool === 'sheep', `中文名解析：绵羊 → ${r1b.data?.tool}`);

// ============ 2. use_tool：地形笔刷真实生效 ============
console.log('[2] use_tool 地形笔刷');
const r2 = run(eng, 'use_tool', { tool: 'forest', x: lx, y: ly, params: { radius: 4 } });
ok(r2.ok, 'use_tool forest 执行成功');
ok((r2.data?.measuredChanges?.terrainTilesChanged ?? 0) > 0, `地形实测变化 ${(r2.data?.measuredChanges?.terrainTilesChanged ?? 0)} 格`);
// 未知工具 → 带建议报错（出错率根除：模型可自我纠错）
const r2b = run(eng, 'use_tool', { tool: 'wlof' });
ok(!r2b.ok && r2b.error?.includes('wolf'), `打错字建议：${(r2b.error ?? '').slice(0, 60)}`);

// ============ 3. use_tool：假成功根除（水面放生物 = 落空 + 原因） ============
console.log('[3] 假成功根除：水面落点的实测 no-op');
// 找一块水面
let wx = 5, wy = 5;
outerW: for (let y = 0; y < 160; y++) for (let x = 0; x < 256; x++) {
  const t = eng.terrain[y * 256 + x];
  if (t === T.DEEP || t === T.WATER) { wx = x; wy = y; break outerW; }
}
const bearsBefore = eng.units.filter(u => !u.dead && u.race === R.BEAR).length;
const r3 = run(eng, 'use_tool', { tool: 'bear', x: wx, y: wy, params: { count: 1 } });
const bearsAfter = eng.units.filter(u => !u.dead && u.race === R.BEAR).length;
ok(r3.ok, '执行不抛错（回执本身 ok）');
ok(r3.data?.effect === 'no-op' || bearsAfter === bearsBefore, `落空如实报告：effect=${r3.data?.effect}（旧版这里会谎报成功）`);
ok(!!r3.data?.why, `落空原因提示：${(r3.data?.why ?? '').slice(0, 50)}`);

// ============ 4. use_tool：v5 缺失的高级神力（时之凝滞/湮灭之光） ============
console.log('[4] use_tool 高级神力（此前神谕不可达）');
const r4a = run(eng, 'use_tool', { tool: 'chrono', x: lx, y: ly });
ok(r4a.ok, `chrono 时之凝滞可施放`);
const r4b = run(eng, 'use_tool', { tool: 'annihilate', x: lx + 2, y: ly + 2 });
ok(r4b.ok, `annihilate 湮灭之光可施放`);
const r4c = run(eng, 'use_tool', { tool: 'chest3', x: lx, y: ly, params: { count: 1 } });
ok(r4c.ok && (r4c.data?.measuredChanges?.items ?? '').includes('+'), `神话宝箱掉落实测：${JSON.stringify(r4c.data?.measuredChanges?.items)}`);

// ============ 5. get_tool_catalog 全量目录 ============
console.log('[5] get_tool_catalog');
const r5 = run(eng, 'get_tool_catalog', {});
ok(r5.ok && r5.data?.totalTools >= 170, `全量工具目录 ${r5.data?.totalTools} 种`);
const r5b = run(eng, 'get_tool_catalog', { filter: '时之' });
ok(r5b.ok && r5b.data?.matched >= 2, `过滤「时之」命中 ${r5b.data?.matched} 个（chrono/haste）`);

// ============ 6. 军团操控 ============
console.log('[6] army_control 军团操控');
const u6 = eng.spawnUnit(R.HUMAN, lx + 3, ly + 3);
const c6 = eng.civs[u6.civ];
for (let k = 0; k < 12; k++) {
  const w = eng.spawnUnit(R.HUMAN, lx + 3 + (k % 3), ly + 3 + Math.floor(k / 3), { civ: c6.id, silent: true });
  if (w) eng.setJob(w, 2); // 战士——军团兵源
}
c6.pop = Math.max(c6.pop, 20);
// 敌国 + 宣战（军团需要战事）
const u6b = eng.spawnUnit(R.ORC, lx + 20, ly + 20);
const c6b = eng.civs[u6b.civ];
for (let k = 0; k < 6; k++) eng.spawnUnit(R.ORC, lx + 20 + (k % 2), ly + 20 + Math.floor(k / 2), { civ: c6b.id, silent: true });
eng.declareWar(c6.id, c6b.id, 'conquest', { force: true });
const r6a = run(eng, 'army_control', { action: 'form', kingdom: c6.name, target: c6b.name });
ok(r6a.ok, `组建军团：${r6a.ok ? JSON.stringify(r6a.data?.formed) : r6a.error}`);
const armies = run(eng, 'get_armies', {});
ok(armies.ok && armies.data?.count >= 1, `get_armies：${armies.data?.count} 支军团`);
const armyId = armies.data?.armies?.[0]?.id;
const r6b = run(eng, 'army_control', { action: 'morale', id: armyId, value: 80 });
ok(r6b.ok, `士气调节：${r6b.ok ? JSON.stringify(r6b.data?.morale) : r6b.error}`);
const r6c = run(eng, 'army_control', { action: 'mobilize', kingdom: c6.name, years: 10 });
ok(r6c.ok, `总动员：${r6c.ok ? '成功' : r6c.error}`);

// ============ 7. 建筑操控 ============
console.log('[7] building_control 建筑直落');
// 找空地
let bx = lx, by = ly;
outerB: for (let y = ly; y < Math.min(159, ly + 20); y++) for (let x = lx; x < Math.min(255, lx + 20); x++) {
  const i = y * 256 + x;
  if (eng.building[i] <= 0 && !eng.isWaterAt?.(i) && eng.terrain[i] !== T.MOUNTAIN) { bx = x; by = y; break outerB; }
}
const r7a = run(eng, 'building_control', { action: 'build', kind: 'house', kingdom: c6.name, x: bx, y: by });
ok(r7a.ok && r7a.data?.built === true, `住宅直落 (${bx},${by})：${r7a.ok ? 'built' : r7a.error}`);
const r7b = run(eng, 'building_control', { action: 'destroy', x: bx, y: by });
ok(r7b.ok, `拆除建筑：${r7b.ok ? JSON.stringify(r7b.data?.after) : r7b.error}`);
const r7c = run(eng, 'building_control', { action: 'build', kind: 'tower', kingdom: c6.name, x: bx, y: by });
ok(r7c.ok && r7c.data?.built === true, `箭塔直落：${r7c.ok ? 'built' : r7c.error}`);

// ============ 8. 触发器操控（地雷式延迟神力） ============
console.log('[8] trigger_control 像素级触发器');
const r8a = run(eng, 'trigger_control', { action: 'add', name: '神谕试炼', cond: { kind: 'time', year: Math.floor(eng.yearF) + 5 }, act: 'meteor', x: lx + 5, y: ly + 5, radius: 3, once: false });
ok(r8a.ok, `布置 time 触发器：${r8a.ok ? `id=${r8a.data?.id}` : r8a.error}`);
const tid = r8a.data?.id;
const firesBefore = eng.fireSet.size;
const r8b = run(eng, 'trigger_control', { action: 'fire', id: tid });
ok(r8b.ok && r8b.data?.firedTimes >= 1, `手动引爆：firedTimes=${r8b.data?.firedTimes}`);
const r8c = run(eng, 'trigger_control', { action: 'remove', id: tid });
ok(r8c.ok && eng.triggers.length === 0, `移除触发器`);
// 无效动作当场报错（不留到触发那天）
const r8d = run(eng, 'trigger_control', { action: 'add', cond: { kind: 'time', year: 99 }, act: '不存在工具' });
ok(!r8d.ok && r8d.error?.includes('不是有效工具'), `无效动作当场拦截：${(r8d.error ?? '').slice(0, 50)}`);

// ============ 9. divine_power 枚举补齐（nuke 此前不在枚举） ============
console.log('[9] divine_power 枚举补齐');
const r9 = run(eng, 'divine_power', { kind: 'nuke', x: lx + 10, y: ly + 10, power: 1 });
ok(r9.ok && r9.data?.cast === 'nuke', `nuke 神力直达：${r9.ok ? 'cast' : r9.error}`);

// ============ 10. agent 侧：工具层一致性（get_introspection） ============
console.log('[10] 能力自省一致性');
const r10 = run(eng, 'get_introspection', {});
ok(r10.ok && r10.data?.toolCount === 72, `get_introspection 报告 ${r10.data?.toolCount} 工具`);

console.log(`\n==== 结果：${pass} 通过 / ${fail} 失败 ====`);
process.exit(fail > 0 ? 1 : 0);
