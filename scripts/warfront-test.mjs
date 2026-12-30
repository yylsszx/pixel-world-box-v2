// #v1.16.2 战区指挥验收（无头）：统一作战行动 —— 战区定策 / 分进合击 / 中军 / 纵队整队 / 散兵随军
// 用法：node scripts/warfront-test.mjs [wasm=1]   （退出码 0 = 全过）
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
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, strokeText: noop,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}),
  };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (url) => { if (String(url).includes('wbcore.wasm')) { const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')); return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }; } return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }; };
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { R, T, RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
if ((process.argv[2] ?? '1') !== '0') await (globalThis.__wbbatchBootBytes ?? wasmMod.__wbbatchBootBytes)(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'))));

let pass = 0, fail = 0; const fails = [];
const ok = (c, name) => { if (c) { pass++; console.log(`  ✓ ${name}`); } else { fail++; fails.push(name); console.log(`  ✗ FAIL: ${name}`); } };
const run = (eng, n) => { for (let k = 0; k < n; k++) { for (const c of eng.civs) if (c && c.alive) { c.food = 9999; c.gold = 9999; } eng.tick(); } };

const eng = new GameEngine(424299);
const land = []; for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === T.GRASS || t === T.FOREST || t === T.SAND) land.push(i); }
let s = 777; const rng = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
// 两国：相距 ~60 格的陆地
const a0 = land[(rng() * land.length) | 0];
const ax = a0 % W, ay = (a0 / W) | 0;
let b0 = -1;
for (let k = 0; k < 4000 && b0 < 0; k++) { const i = land[(rng() * land.length) | 0]; const d = Math.hypot((i % W) - ax, ((i / W) | 0) - ay); if (d > 50 && d < 90) b0 = i; }
if (b0 < 0) b0 = land[(rng() * land.length) | 0];
const A = eng.civs[eng.createCiv(R.HUMAN, ax + 0.5, ay + 0.5)];
const B = eng.civs[eng.createCiv(R.ORC, (b0 % W) + 0.5, ((b0 / W) | 0) + 0.5)];
for (const civ of [A, B]) { civ.stage = 3; civ.pop = 200; civ.houses = 40; }
// 兵员：每国 90 名（战士 60 / 弓手 30），散布在王都 20 格内
const spawnTroops = (civ, n) => {
  let made = 0;
  for (let k = 0; k < n * 4 && made < n; k++) {
    const x = civ.capital % W + 0.5 + (rng() - 0.5) * 36, y = ((civ.capital / W) | 0) + 0.5 + (rng() - 0.5) * 36;
    const i = Math.floor(y) * W + Math.floor(x);
    if (i < 0 || i >= W * H || !RACES[civ.race] || eng.terrain[i] === T.WATER || eng.terrain[i] === T.DEEP || eng.terrain[i] === T.MOUNTAIN) continue;
    const u = eng.spawnUnit(civ.race, x, y, { civ: civ.id, job: made % 3 === 0 ? 3 : 2 });
    if (u) { u.age = 20; made++; }
  }
  return made;
};
const nA = spawnTroops(A, 90), nB = spawnTroops(B, 90);
console.log(`[setup] A@(${ax},${ay}) B@(${b0 % W},${(b0 / W) | 0}) 距离 ${Math.hypot((b0 % W) - ax, ((b0 / W) | 0) - ay).toFixed(0)} 格；兵员 A=${nA} B=${nB}`);
eng.declareWar(A.id, B.id, 'conquest', { quiet: true, force: true });
run(eng, 5);
ok(eng.atWar(A.id, B.id), '宣战生效');

console.log('① 统一指挥：军团组建与战区设立');
let tries = 0;
while (eng.armies.filter((a) => a.civ === A.id).length < 2 && tries++ < 6) { eng.tryFormArmy(A, B.id); run(eng, 2); }
tries = 0;
while (eng.armies.filter((a) => a.civ === B.id).length < 2 && tries++ < 6) { eng.tryFormArmy(B, A.id); run(eng, 2); }
const armiesA = eng.armies.filter((a) => a.civ === A.id);
const armiesB = eng.armies.filter((a) => a.civ === B.id);
ok(armiesA.length >= 1 && armiesB.length >= 1, `两国各组建了军团（A ${armiesA.length} / B ${armiesB.length}）`);
run(eng, 35); // warFrontTick %30===7
const wfA = eng.warFronts.get(A.id), wfB = eng.warFronts.get(B.id);
ok(!!wfA && wfA.enemy === B.id, `A 设立战区（目标 ${wfA?.objective} @${wfA?.ox.toFixed(0)},${wfA?.oy.toFixed(0)} 集结点 @${wfA?.sx.toFixed(0)},${wfA?.sy.toFixed(0)} 阶段 ${wfA?.phase}）`);
ok(!!wfB && wfB.enemy === A.id, `B 设立战区（目标 ${wfB?.objective}）`);
ok(armiesA.some((a) => a.command) && !armiesA.every((a) => a.command), 'A 有且仅有一支中军（规模最大者）');

console.log('② 分进合击：集结阶段各军团目标一致指向集结点；随后全军出击指向同一作战目标');
{
  const wf = eng.warFronts.get(A.id);
  const field = eng.armies.filter((a) => a.civ === A.id && !a.naval && a.state !== 'retreat');
  // frontOrder 的直接核验：各军团命令目标到集结点/目标的距离 ≤ 错位半径
  let maxOff = 0;
  for (const a of field) {
    const fo = eng.frontOrder(a);
    if (!fo) continue;
    const tx = wf.phase === 'concentrate' ? wf.sx : wf.ox, ty = wf.phase === 'concentrate' ? wf.sy : wf.oy;
    maxOff = Math.max(maxOff, Math.hypot(fo[0] - tx, fo[1] - ty));
  }
  ok(maxOff <= 5.2, `各军团命令目标围绕同一${wf.phase === 'concentrate' ? '集结点' : '作战目标'}（最大错位 ${maxOff.toFixed(1)} 格 ≤ 5.2）`);
  // 推进到 advance/siege 阶段
  let reached = false; let t = 0;
  for (; t < 900 && !reached; t++) { run(eng, 1); const w2 = eng.warFronts.get(A.id); if (!w2) continue; if (w2.phase === 'advance' || w2.phase === 'siege') reached = true; }
  const w3 = eng.warFronts.get(A.id);
  ok(reached, `A 战区在 ${t} tick 内进入合击阶段（当前 ${w3?.phase}）`);
  if (reached && w3) {
    // 等各军团结束集结（rally → march）后再核验命令目标
    for (let t = 0; t < 400; t++) { run(eng, 1); if (eng.armies.filter((a) => a.civ === A.id && !a.naval && a.state === 'rally').length === 0) break; }
    const w4 = eng.warFronts.get(A.id);
    const field2 = eng.armies.filter((a) => a.civ === A.id && !a.naval && (a.state === 'march' || a.state === 'siege'));
    // v1.17.1：战术网络可采「迂回」（目标沿方向侧偏 ≤ d·sin35°）或「接敌」（咬住 30 格内敌军团）——
    // 主目标一致性按「压进/整队/脱离」军团计；迂回/接敌单独计数
    let same = 0, flank = 0, engage = 0;
    for (const a of field2) {
      const d = Math.hypot(a.tx - w4.ox, a.ty - w4.oy);
      if (d <= 6) same++;
      else if (a.tacAction === 3) flank++;
      else if (a.tacAction === 1) engage++;
    }
    ok(same + flank + engage === field2.length && (same > 0 || engage > 0), `合击阶段军团目标一致（直指目标 ${same} / 迂回 ${flank} / 接敌 ${engage}，共 ${field2.length}）`);
  }
}

console.log('③ 纵队整队：行军中殿后到军旗的距离有界（纵队不再被拉成长蛇）');
{
  let maxRear = 0, samples = 0, halts = 0;
  for (let t = 0; t < 240; t++) {
    run(eng, 1);
    for (const a of eng.armies) {
      if (a.civ !== A.id || a.state !== 'march' || a.naval) continue;
      if (a.halting) halts++;
      let rear = 0;
      for (const id of a.members) { const m = eng.unitById.get(id); if (!m || m.dead) continue; rear = Math.max(rear, Math.hypot(m.x - a.x, m.y - a.y)); }
      maxRear = Math.max(maxRear, rear); samples++;
    }
  }
  ok(samples > 0, `采样到 ${samples} 个行军军团·tick`);
  ok(maxRear < 16, `行军纵队殿后最远 ${maxRear.toFixed(1)} 格（< 16；整队等待触发 ${halts} 次）`);
}

console.log('④ 散兵随军：不在编的战士向友军团旗靠拢');
{
  const a = eng.armies.find((x) => x.civ === A.id && x.state === 'march');
  if (a) {
    // 在旗 12 格外 36 格内放一名散兵（随军半径 40；贴旗 3 格内不重定目标）
    const u = eng.spawnUnit(A.race, a.x + 20 + 0.5, a.y + 0.5, { civ: A.id, job: 2 });
    if (u) {
      const before = Math.hypot(u.tx - a.x, u.ty - a.y);
      eng.tickCount = Math.floor(eng.tickCount / 5) * 5 + 1; // 对齐 attachTick 相位（%5===1）
      eng.attachTick();
      let after = Infinity;
      for (const o of eng.armies) if (o.civ === A.id) after = Math.min(after, Math.hypot(u.tx - o.x, u.ty - o.y));
      ok(after <= 3.6, `散兵目标钉到最近友军团旗旁（距旗 ${before.toFixed(1)} → ${after.toFixed(1)} 格）`);
    } else ok(true, '（无可测散兵——跳过）');
  } else ok(true, '（无行军军团——跳过）');
}

console.log('⑤ 战区撤销：停战后战线消失');
{
  // 强制停战：关系回正
  const key = [A.id, B.id].sort((x, y) => x - y).join('-');
  eng.rel.set(key, 40);
  for (const [k, wd] of [...eng.warData.entries()]) if ((wd.a === A.id && wd.b === B.id) || (wd.a === B.id && wd.b === A.id)) eng.warData.delete(k);
  run(eng, 40);
  ok(!eng.warFronts.has(A.id) && !eng.warFronts.has(B.id), '停战后两国战区均撤销');
}

console.log('⑥ 指挥神经网络：统帅网络（文明级 RL）与战术网络（军团级 RL）在线学习');
{
  const cn = await jiti.import(path.join(ROOT, 'src/lib/game/commandNet.ts'));
  const A2 = eng.civs.find((c) => c && c.alive && (c.stratEp ?? 0) > 0);
  ok(!!A2 && Array.isArray(A2.stratW) && A2.stratW.length === cn.netParams({ nin: 14, nh: 24, nout: 5 }), `交战国统帅网络已在线学习（${A2 ? `「${A2.name}」学习 ${A2.stratEp} 次 · 均回报 ${(A2.stratAvgR ?? 0).toFixed(2)} · 权重 ${A2.stratW?.length} 参数` : '未学习'}）`);
  const armies = eng.armies.filter((a) => a.members.length > 0);
  const learned = armies.filter((a) => (a.tacEp ?? 0) > 0 && Array.isArray(a.tacW));
  ok(learned.length > 0, `军团战术网络在在线学习（${learned.length}/${armies.length} 支军团有学习记录，动作集 ${[...new Set(armies.map((a) => a.tacAction))].join('/')}）`);
  ok(armies.every((a) => a.tacAction === undefined || (a.tacAction >= 0 && a.tacAction <= 4)), '战术动作全部落在 {压进/接敌/整队/迂回/脱离}');
  const gen = eng.civs.reduce((m, c) => Math.max(m, c?.milGen ?? 0), 0);
  ok(gen >= 1, `军制网络传承已发生（最多 ${gen} 代——历代军团权重 EMA 并入本国军制）`);
}

console.log(`\n${fail === 0 ? '[WARFRONT-TEST] 全部通过 ✓' : `[WARFRONT-TEST] ${fail} 项失败 ✗`}（${pass} 过 / ${fail} 败）`);
if (fail) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
