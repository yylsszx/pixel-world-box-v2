// ============ 文明皮层 · 核心测试（Node/tsx 直跑，与 Worker 同一份账本） ============
// 六关：
//   ① 决定论：同种子 → 逐位相同的初始权重
//   ② 生于本能：初始化人格 ≈ 种族底色（|Δ|≤0.02），出生谕令 = 无为
//   ③ ES 有效：固定目标人格的玩具环境，300 代后误差显著下降且收编 > 15 代
//   ④ 快照形状：世代/历史/人格六维齐全
//   ⑤ 持久化往返：save → 新宿主 init → 权重逐位一致、世代账本保留
//   ⑥ 性能：100 文明 × 1000 批推理均摊 < 50µs/决策（预算 200× 裕量）
// 运行：npx tsx scripts/cortex-test.ts
import {
  CortexHost,
  seedOf,
  type CxPersist,
  type CxRecord,
} from '../src/lib/game/cortex/cortex-core';
import {
  CX_IN,
  CX_OUT,
  CX_PARAMS,
  cxForward,
  cxInit,
  decodePolicy,
  makeScratch,
  mulberry32,
} from '../src/lib/game/cortex/nn';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`  ✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail++;
    console.error(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ---------------- ① 决定论 ----------------
{
  const rngA = mulberry32(12345);
  const rngB = mulberry32(12345);
  const a = cxInit(rngA, [0.7, 0.3, 0.5, 0.6, 0.45, 0.4]);
  const b = cxInit(rngB, [0.7, 0.3, 0.5, 0.6, 0.45, 0.4]);
  let same = a.length === b.length;
  for (let i = 0; same && i < a.length; i++) if (a[i] !== b[i]) same = false;
  check('① 决定论：同种子初始权重逐位一致', same, `${CX_PARAMS} 参数`);
}

// ---------------- ② 生于本能 ----------------
{
  const instinct = [0.72, 0.31, 0.55, 0.62, 0.45, 0.38];
  const w = cxInit(mulberry32(777), instinct);
  // 固定随机特征：验证任意国情下初始人格都 ≈ 本能（输出层近零，人格由偏置决定）
  const x = new Float32Array(CX_IN);
  const rng = mulberry32(31);
  for (let i = 0; i < CX_IN; i++) x[i] = rng() * 2 - 1;
  const p = decodePolicy(cxForward(w, x, makeScratch()));
  const dims: ('war' | 'build' | 'farm' | 'trade' | 'sea' | 'faith')[] = ['war', 'build', 'farm', 'trade', 'sea', 'faith'];
  const errs = dims.map((d, i) => Math.abs(p.persona[d] - instinct[i]));
  check('② 生于本能：初始人格 ≈ 种族底色', Math.max(...errs) <= 0.02, `最大偏差 ${Math.max(...errs).toFixed(4)}`);
  check('② 出生谕令 = 无为', p.directive === 'none', p.directive);
  void CX_PARAMS;
}

// ---------------- ③ ES 有效性 + ④ 快照 + 扩散路径 ----------------
async function main() {
class MemPersist implements CxPersist {
  store = new Map<string, CxRecord[]>();
  async load(wk: string) {
    return this.store.get(wk) ?? [];
  }
  async saveAll(wk: string, recs: CxRecord[]) {
    this.store.set(wk, recs.map((r) => ({ ...r, w: r.w.slice() })));
  }
  async clear(wk: string) {
    this.store.delete(wk);
  }
}

const persist = new MemPersist();
const host = new CortexHost(persist);
const N = 8;
const worldKey = 'test-world';
const seeds = Array.from({ length: N }, (_, i) => ({
  id: i,
  seed: seedOf(worldKey, i),
  instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  born: 0,
  race: i,
}));
await host.init(worldKey, seeds);
host.handle({ t: 'config', diffusion: false }); // 学习性测试关闭交流（目标互异时借鉴即破坏；交流路径单独验证）

// 玩具环境：每文明一个随机目标人格；奖励 = −‖persona−target‖²（+微小噪声）
const rng = mulberry32(4242);
const targets = Array.from({ length: N }, () =>
  dims().map(() => 0.05 + 0.9 * rng())
);
function dims(): ('war' | 'build' | 'farm' | 'trade' | 'sea' | 'faith')[] {
  return ['war', 'build', 'farm', 'trade', 'sea', 'faith'];
}
const xFixed = new Float32Array(CX_IN);
for (let i = 0; i < CX_IN; i++) xFixed[i] = rng() * 2 - 1;

function errOf(id: number): number {
  const d = host.handle({ t: 'infer', ids: Int32Array.of(id), x: xFixed.slice() })[0];
  if (d.t !== 'decisions') throw new Error('bad');
  const p = decodePolicy(d.y);
  const t = targets[id];
  let s = 0;
  dims().forEach((k, j) => {
    s += (p.persona[k] - t[j]) ** 2;
  });
  return Math.sqrt(s / 6);
}
const err0 = Array.from({ length: N }, (_, i) => errOf(i));
// 300 代演化
for (let gen = 0; gen < 300; gen++) {
  const ids = Int32Array.from(seeds.map((s) => s.id));
  const x = new Float32Array(N * CX_IN);
  for (let k = 0; k < N; k++) x.set(xFixed, k * CX_IN);
  const dec = host.handle({ t: 'infer', ids, x })[0];
  if (dec.t !== 'decisions') throw new Error('bad');
  const r = new Float32Array(N);
  const v = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const p = decodePolicy(dec.y.subarray(k * CX_OUT, k * CX_OUT + CX_OUT));
    let s = 0;
    dims().forEach((key, j) => {
      s += (p.persona[key] - targets[k][j]) ** 2;
    });
    r[k] = -s + (rng() - 0.5) * 0.02; // 噪声
  }
  host.handle({ t: 'reward', ids, r, v });
  host.handle({ t: 'advance', ids, year: gen * 10 });
}
const err1 = Array.from({ length: N }, (_, i) => errOf(i));
const avg0 = err0.reduce((a, b) => a + b, 0) / N;
const avg1 = err1.reduce((a, b) => a + b, 0) / N;
check(
  '③ ES 有效：300 代后目标误差显著下降',
  avg1 < avg0 * 0.6,
  `RMSE ${avg0.toFixed(3)} → ${avg1.toFixed(3)}（${((1 - avg1 / avg0) * 100).toFixed(0)}% 改善）`
);
const snap = host.snapshot();
const adopted = snap.civs.reduce((a, c) => a + c.adopted, 0);
check('③ 收编代数 > 15（探索在真正采纳改进）', adopted > 15, `共 ${adopted} 代收编`);
check('③ σ 自适应生效（0.008-0.35 域内）', snap.civs.every((c) => c.sigma >= 0.008 && c.sigma <= 0.35));
check('④ 快照：世代>0 且历史曲线非空', snap.civs.every((c) => c.gen >= 300 || c.revolutions > 0) && snap.civs.some((c) => c.hist.length > 0), `总世代 ${snap.totalGens}`);
check('④ 快照：人格六维在 0.05-0.95', snap.civs.every((c) => dims().every((k) => c.persona[k] >= 0.05 && c.persona[k] <= 0.95)));

// —— 文明交流（集体学习）：同质目标环境下 100 代必触发 ——
{
  const dh = new CortexHost(null);
  await dh.init('diffuse', Array.from({ length: 12 }, (_, i) => ({ id: i, seed: seedOf('diffuse', i), instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: i })));
  dh.handle({ t: 'config', diffusion: true });
  // 强制造就强弱分化：强国奖励高、弱国奖励低
  const ids = Int32Array.from({ length: 12 }, (_, i) => i);
  let diff = 0;
  for (let gen = 0; gen < 100; gen++) {
    const x = new Float32Array(12 * CX_IN);
    dh.handle({ t: 'infer', ids, x });
    const r = Float32Array.from({ length: 12 }, (_, i) => (i < 3 ? 1 : -1));
    const v = new Float32Array(12);
    dh.handle({ t: 'reward', ids, r, v });
    const adv = dh.handle({ t: 'advance', ids, year: gen * 10 })[0];
    if (adv.t === 'advanced') diff += adv.events.filter((e) => e.note === 'diffuse').length;
  }
  check('③ 文明交流路径触发（集体学习）', diff > 0, `100 代共 ${diff} 次借鉴`);
}

// ---------------- ⑤ 持久化往返 ----------------
await host.save();
const recsA = (persist.store.get(worldKey) ?? []).map((r) => ({ ...r, w: r.w.slice() }));
const host2 = new CortexHost(persist);
const ready = await host2.init(worldKey, seeds);
const loaded = ready[0]?.t === 'ready' ? (ready[0] as { loaded: number }).loaded : 0;
check('⑤ 读档：8 文明全部恢复', loaded === N, `loaded=${loaded}`);
const snap2 = host2.snapshot();
const gBefore = snap.civs.map((c) => c.gen).join(',');
const gAfter = snap2.civs.map((c) => c.gen).join(',');
check('⑤ 世代账本保留', gBefore === gAfter, `G=[${gAfter.slice(0, 40)}…]`);
// 字节级往返：save → load → save 两次落盘逐位一致（父代精英完整存活）
await host2.save();
const recsB = persist.store.get(worldKey) ?? [];
const byIdA = new Map(recsA.map((r) => [r.id, r]));
const byteSame = recsB.every((rb) => {
  const ra = byIdA.get(rb.id);
  if (!ra || ra.w.length !== rb.w.length) return false;
  for (let i = 0; i < ra.w.length; i++) if (ra.w[i] !== rb.w[i]) return false;
  return ra.gen === rb.gen && ra.sigma === rb.sigma;
});
check('⑤ 字节级往返：save→load→save 权重/账本逐位一致', byteSame && recsB.length === N);
// 种族不匹配 → 丢弃旧权重
{
  const seedsAlien = [{ ...seeds[0], race: 99 }];
  const h3 = new CortexHost(persist);
  const r3 = await h3.init(worldKey, seedsAlien);
  const l3 = r3[0]?.t === 'ready' ? (r3[0] as { loaded: number; fresh: number }).loaded : -1;
  const f3 = r3[0]?.t === 'ready' ? (r3[0] as { loaded: number; fresh: number }).fresh : -1;
  check('⑤ 种族指纹校验：同位换族不挂旧权重', l3 === 0 && f3 === 1);
}

// ---------------- ⑥ 性能 ----------------
{
  const big = Array.from({ length: 100 }, (_, i) => ({ id: i, seed: seedOf('perf', i), instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: i }));
  const hp = new CortexHost(null);
  await hp.init('perf', big);
  const ids = Int32Array.from(big.map((b) => b.id));
  const xb = new Float32Array(100 * CX_IN);
  for (let i = 0; i < xb.length; i++) xb[i] = rng() * 2 - 1;
  // 预热（JIT）
  for (let i = 0; i < 50; i++) hp.handle({ t: 'infer', ids, x: xb.slice() });
  const t0 = performance.now();
  const ROUNDS = 1000;
  for (let i = 0; i < ROUNDS; i++) hp.handle({ t: 'infer', ids, x: xb.slice() });
  const us = ((performance.now() - t0) * 1000) / (ROUNDS * 100);
  check('⑥ 性能：100 文明批量推理均摊', us < 50, `${us.toFixed(2)} µs/决策（${(100 / ((us * 1e-6) * 100)).toFixed(0)} 文明/ms 吞吐）`);
  const snapP = hp.snapshot();
  check('⑥ 性能：快照含推理耗时统计', snapP.inferUs > 0, `${snapP.inferUs.toFixed(2)} µs`);
}

console.log(`\n文明皮层核心测试：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
}

void main();
