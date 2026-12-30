// # v1.3.2 诊断：meta 镜像漂移全量审计（斑马/战士槽位漂移逐列排查）
// 富世界（8 王国混战 + 全物种动物园含斑马 + 贸易商队）长跑 N tick，每 50 tick 一次
// WBB.verifyMeta 全行深度校验（哨兵是抽样，这是全量），漂移现场全字段落盘。
// 用法：node scripts/diag-metadrift.mjs [ticks=3000]
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N_TICKS = Number(process.argv[2] ?? 3000);
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = { canvas: { width: 0, height: 0 }, save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop, fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop, moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop, setLineDash: noop, clip: noop, rect: noop, strokeRect: noop, drawImage: noop, fillText: noop, createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }), putImageData: noop, measureText: () => ({ width: 0 }), createLinearGradient: () => ({ addColorStop: noop }), createRadialGradient: () => ({ addColorStop: noop }), createPattern: () => ({}) };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = { createElement: (t) => t === 'canvas' ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} } : { style: {}, appendChild: noop }, addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} } };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop; globalThis.requestIdleCallback = noop; globalThis.window = undefined;
globalThis.fetch = async (url) => {
  if (String(url).includes('wbcore.wasm')) { const buf = fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')); return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }; }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
};
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
await globalThis.__wbbatchBootBytes(new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm'))));
const { WBB } = wasmMod;
const { R, RACES, JOBS } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

// 漂移现场捕获（verifyMeta 的 console.warn 全量截获）
const driftLog = [];
const origWarn = console.warn;
console.warn = (...args) => {
  if (String(args[0]).includes('verifyMeta')) driftLog.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
  else origWarn(...args);
};

const eng = new GameEngine(772331);
const land = [];
for (let i = 0; i < eng.terrain.length; i++) { const t = eng.terrain[i]; if (t === R.GRASS || t === R.FOREST || t === R.SNOW || t === R.SAND || t === R.HILL) land.push(i); }
const rng = (() => { let s = 99173; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
// —— 8 王国（沿海优先：贸易/渡海/舰队全通路）——
const civRaces = [R.HUMAN, R.ELF, R.DWARF, R.ORC];
const civIds = [];
for (let c = 0; c < 8; c++) {
  const i = land[(rng() * land.length) | 0];
  civIds.push(eng.createCiv(civRaces[c % civRaces.length], (i % W) + 0.5, ((i / W) | 0) + 0.5));
}
// —— 动物园：全野生物种含斑马/狮（捕食-猎物生态全开）——
const wildRaces = Object.keys(RACES).map(Number).filter((id) => !RACES[id].isCiv && RACES[id].repro > 0 && id !== 37 && id < 60);
for (let k = 0; k < 900; k++) {
  const i = land[(rng() * land.length) | 0]; const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  let u;
  if (k % 10 < 5) { const civ = civIds[k % civIds.length]; u = eng.spawnUnit(eng.civs[civ].race, x, y, { civ }); }
  else u = eng.spawnUnit(wildRaces[(rng() * wildRaces.length) | 0], x, y, { civ: -1 });
  if (u) u.age = 6 + rng() * 14;
}
// 斑马与狮专项集群（漂移台账主角：确保种群足够大、成长/被捕食全活跃）
for (let k = 0; k < 40; k++) {
  const i = land[(rng() * land.length) | 0];
  eng.spawnUnit(R.ZEBRA, (i % W) + 0.5 + (rng() - 0.5) * 6, ((i / W) | 0) + 0.5 + (rng() - 0.5) * 6, { civ: -1 });
}
for (let k = 0; k < 12; k++) {
  const i = land[(rng() * land.length) | 0];
  eng.spawnUnit(R.LION ?? 54, (i % W) + 0.5, ((i / W) | 0) + 0.5, { civ: -1 });
}
// —— 全面战争 + 强制工业科技（军团/舰队/战机/贸易全通路）——
for (let a = 0; a < civIds.length; a++) for (let b = a + 1; b < civIds.length; b++) eng.declareWar(civIds[a], civIds[b], 'conquest', { force: true, quiet: true });
eng.devModernize();
// 市场（贸易商队通道）
for (const id of civIds) {
  const civ = eng.civs[id];
  if (civ?.alive && civ.capital >= 0) eng.buildings.push({ i: civ.capital, kind: 9, x: (civ.capital % W) + 0.5, y: ((civ.capital / 256) | 0) + 0.5, civ: id });
}

console.error(`[metadrift] 世界就绪：${eng.units.length} 单位 ${eng.civs.length} 王国；WBB.active=${WBB.active()}`);
let lastDrift = 0;
let sentryWarn = 0;
// —— 决定性判据：逐 tick 全量校验 + 漂移持续性追踪 ——
// 收口在途的写点（touchMeta 已打）：漂移只存活 1 tick（下 tick pack2 兑现 meta 重灌自愈）；
// 真未收口的写点：漂移持续 ≥2 tick（直到无关 touchMeta 撞车才偶然消失）。
const streaks = new Map(); // key "row:field" -> { since, last, unit, samples }
const seen = new Set(); // 本 tick 观测到的 key
const flushStreaks = (tick) => {
  for (const [k, v] of streaks) {
    if (!seen.has(k)) {
      if (v.last - v.since >= 1) console.error(`[metadrift][真漂移] ${k} unit=${v.unit} 持续 ${v.last - v.since + 1} tick（${v.since}→${v.last}）样例=${v.samples[0]}`);
      streaks.delete(k);
    }
  }
};
for (let t = 0; t < N_TICKS; t++) {
  eng.tick();
  if (WBB.stats.sentryWarn > sentryWarn) { sentryWarn = WBB.stats.sentryWarn; }
  seen.clear();
  const before = driftLog.length;
  const d = WBB.verifyMeta(eng);
  if (d > 0) {
    lastDrift = d;
    for (const line of driftLog.slice(before)) {
      const m = line.match(/漂移行 (\d+) unit (\S+) (\{.*\})/);
      if (!m) continue;
      let fields = '';
      try { fields = Object.keys(JSON.parse(m[3])).join(','); } catch { fields = m[3]; }
      const key = `${m[1]}:${fields}`;
      seen.add(key);
      const s = streaks.get(key);
      if (s) { s.last = t; if (line.length < 400) s.samples.push(line); }
      else streaks.set(key, { since: t, last: t, unit: m[2], samples: [line] });
    }
  }
  flushStreaks(t);
}
console.warn = origWarn;
console.log('== meta 漂移全量审计结果 ==');
console.log(`ticks=${N_TICKS} 单位=${eng.units.length} WBB.active=${WBB.active()} batches=${WBB.stats.batches} bails=${WBB.stats.bails} sentryWarn=${sentryWarn}`);
console.log(`全量校验漂移（末次）= ${lastDrift}；verifyMeta 告警累计 = ${driftLog.length}`);
// 漂移字段聚类（"field": 形式匹配；斑马/战士定位用）
const fieldHist = new Map();
for (const line of driftLog) {
  for (const f of ['job', 'trait', 'fam', 'army', 'boat', 'civ', 'race', 'id', 'maxHp', 'maxAge', 'dmg', 'speed', 'kills', 'parity']) {
    if (line.includes(`"${f}":`)) fieldHist.set(f, (fieldHist.get(f) ?? 0) + 1);
  }
}
console.log('漂移字段分布:', [...fieldHist.entries()].sort((a, b) => b[1] - a[1]));
// 种族分布聚类（斑马/战士定位）
const raceHist = new Map();
for (const line of driftLog) {
  const m = line.match(/unit (\S+)/);
  if (m) raceHist.set(m[1], (raceHist.get(m[1]) ?? 0) + 1);
}
console.log('漂移单位名 Top10:', [...raceHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10));
for (const line of driftLog.slice(0, 12)) console.log('  ', line);
if (driftLog.length === 0 && lastDrift === 0) console.log('[PASS] 全量校验零漂移');
