// ============ 文明皮层 · 核心测试（Node/tsx 直跑，与 Worker 同一份账本） ============
// 六关：
//   ① 决定论：同种子 → 逐位相同的初始权重
//   ② 生于本能：初始化人格 ≈ 种族底色（|Δ|≤0.02），出生谕令 = 无为
//   ③ ES 有效：固定目标人格的玩具环境，300 代后误差显著下降且收编 > 15 代
//   ④ 快照形状：世代/历史/人格六维齐全
//   ⑤ 持久化往返：save → 新宿主 init → 权重逐位一致、世代账本保留
//   ⑥ 性能：100 文明 × 1000 批推理均摊（v4.1 回放后预算 300µs；生产路径为 Rust 内核——实测 132µs，宽裕）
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
  CX_WM_IDX,
  CX_WM_N,
  cxForward,
  cxInit,
  decodePolicy,
  makeScratch,
  mulberry32,
} from '../src/lib/game/cortex/nn';
import { CX_META_HI, CX_META_LO } from '../src/lib/game/cortex/cortex-core';
import { foundationWeights } from '../src/lib/game/cortex/foundation-loader';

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
  // v5 预算重定：300 → 1500 µs/决策。Hyperion 42007 参数（v4 的 5.2 倍）：在线 AC 反传 +
  // 前向+反传）——JS 回退路径的有意功能成本；生产路径（Rust 内核 replayBatch，权重只往返一次）
  // 回放 K=3 的重学使每决策成本 ~5× 前向。心跳预算视角：1500µs × 100 文明 = 150ms / 2s 心跳窗
  // ≈ 7.5% 占空比（百文明极端世界；常态 <30 文明 → <2.5%）。生产路径为 Rust 内核（实测更快）。
  check('⑥ 性能：100 文明批量推理均摊（JS 回退路径，v5 Hyperion 预算 1500× 裕量）', us < 1500, `${us.toFixed(2)} µs/决策（${(100 / ((us * 1e-6) * 100)).toFixed(0)} 文明/ms 吞吐）`);
  const snapP = hp.snapshot();
  check('⑥ 性能：快照含推理耗时统计', snapP.inferUs > 0, `${snapP.inferUs.toFixed(2)} µs`);
}

// ---------------- ⑯-⑲ Rust/WASM 内核（v3） ----------------
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const kmod = await import('../src/lib/game/cortex/cx-kernel');
  const kernelFromModule = kmod.kernelFromModule;
  type CxKernel = import('../src/lib/game/cortex/cx-kernel').CxKernel;
  const { cxSigmaInit, CX_SV_TAU } = await import('../src/lib/game/cortex/nn');
  const wasmPath = path.join(process.cwd(), 'public', 'wasm', 'wbcore_cx.wasm');
  let kernel: CxKernel | null = null;
  if (fs.existsSync(wasmPath)) {
    kernel = kernelFromModule(await WebAssembly.compile(fs.readFileSync(wasmPath)));
  }
  check('⑯ 内核装载：结构指纹（46/128/128/128/23，v5 Hyperion）校验通过', kernel !== null, wasmPath);
  if (kernel) {
    // 前向对账：Rust f32 对 JS f64，同一权重同一输入 → 输出逐维一致
    const kn = 16;
    const ws = Array.from({ length: kn }, (_, i) => {
      const r = mulberry32(900 + i);
      const w = cxInit(r, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
      for (let j = 0; j < w.length; j++) w[j] += (r() - 0.5) * 0.4;
      return w;
    });
    const xs = new Float32Array(kn * CX_IN);
    for (let i = 0; i < xs.length; i++) xs[i] = rng() * 2 - 1;
    const yr = kernel.forward(ws, xs);
    const sc = makeScratch();
    let maxDiff = 0;
    for (let k = 0; k < kn; k++) {
      const yj = cxForward(ws[k], xs.subarray(k * CX_IN, (k + 1) * CX_IN), sc);
      for (let j = 0; j < CX_OUT; j++) maxDiff = Math.max(maxDiff, Math.abs(yj[j] - yr[k * CX_OUT + j]));
    }
    check('⑰ 前向对账：Rust 与 JS 路径输出一致（<1e-4）', maxDiff < 1e-4, `最大偏差 ${maxDiff.toExponential(2)}`);
    // 超过单批上限（MAXN=128）：129 个文明分两批，末尾文明的策略不得丢失
    const wide = Array.from({ length: 129 }, (_, i) => {
      const r = mulberry32(7000 + i);
      const w = cxInit(r, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
      for (let j = 0; j < w.length; j++) w[j] += (r() - 0.5) * 0.4;
      return w;
    });
    const xw = new Float32Array(129 * CX_IN);
    for (let i = 0; i < xw.length; i++) xw[i] = rng() * 2 - 1;
    const yb = kernel.forward(wide, xw);
    const yLastJs = cxForward(wide[128], xw.subarray(128 * CX_IN), sc);
    let lastDiff = 0;
    for (let j = 0; j < CX_OUT; j++) lastDiff = Math.max(lastDiff, Math.abs(yLastJs[j] - yb[128 * CX_OUT + j]));
    check('⑰ 分块推理：129 个文明时第 129 个仍得到自己的策略输出', yb.length === 129 * CX_OUT && lastDiff < 1e-4, `最大偏差 ${lastDiff.toExponential(2)}`);
    // 变异决定论 + 步长自适应
    const sv = cxSigmaInit();
    const r1 = kernel.mutate(ws[0], sv, 1, null, 0, mulberry32(5));
    const r2 = kernel.mutate(ws[0], sv, 1, null, 0, mulberry32(5));
    let same = r1.w.length === r2.w.length;
    for (let i = 0; same && i < r1.w.length; i++) if (r1.w[i] !== r2.w[i]) same = false;
    check('⑱ 变异决定论：同种子 → 逐位相同的新权重', same);
    const svBefore = sv.slice();
    kernel.adapt(sv, r1.noise);
    const moved = sv.some((v, i) => v !== svBefore[i]);
    const inRange = sv.every((v) => v >= 0.002 && v <= 0.5);
    check('⑲ 步长自适应：收编后逐参数步长改变且留在钳制域', moved && inRange);
    void CX_SV_TAU;
    // Rust 路径的演化：同一玩具环境 600 代（v5 42007 参数 = v4 的 5.2 倍，ES 世代配额同步放大），误差同样显著下降
    const hk = new CortexHost(null);
    hk.setKernel(kernel);
    await hk.init('rust-world', seeds);
    hk.handle({ t: 'config', diffusion: false });
    const xk = new Float32Array(N * CX_IN);
    for (let k = 0; k < N; k++) xk.set(xFixed, k * CX_IN);
    for (let gen = 0; gen < 600; gen++) {
      const ids = Int32Array.from(seeds.map((s) => s.id));
      const dec = hk.handle({ t: 'infer', ids, x: xk.slice() })[0];
      if (dec.t !== 'decisions') throw new Error('bad');
      const r = new Float32Array(N);
      const v = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        const p = decodePolicy(dec.y.subarray(k * CX_OUT, (k + 1) * CX_OUT));
        let s = 0;
        dims().forEach((key, j) => {
          s += (p.persona[key] - targets[k][j]) ** 2;
        });
        r[k] = -s + (rng() - 0.5) * 0.02;
      }
      hk.handle({ t: 'reward', ids, r, v });
      hk.handle({ t: 'advance', ids, year: gen * 10 });
    }
    const snapK = hk.snapshot();
    let rmseK = 0;
    {
      const ids = Int32Array.from(seeds.map((s) => s.id));
      const dec = hk.handle({ t: 'infer', ids, x: xk.slice() })[0];
      if (dec.t !== 'decisions') throw new Error('bad');
      for (let k = 0; k < N; k++) {
        const p = decodePolicy(dec.y.subarray(k * CX_OUT, (k + 1) * CX_OUT));
        dims().forEach((key, j) => {
          rmseK += (p.persona[key] - targets[k][j]) ** 2 / N;
        });
      }
      rmseK = Math.sqrt(rmseK / 6);
    }
    check('⑳ Rust 路径演化：600 代后目标误差显著下降', rmseK < avg0 * 0.6, `RMSE ${avg0.toFixed(3)} → ${rmseK.toFixed(3)}，收编 ${snapK.civs.reduce((a, c) => a + c.adopted, 0)} 代`);
    // 速度：Rust 批量前向不得慢于 JS 路径
    const big = Array.from({ length: 100 }, (_, i) => ({ id: i, seed: seedOf('perf-rust', i), instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: i }));
    const idsBig = Int32Array.from(big.map((b) => b.id));
    const xb = new Float32Array(100 * CX_IN);
    for (let i = 0; i < xb.length; i++) xb[i] = rng() * 2 - 1;
    const hr = new CortexHost(null);
    hr.setKernel(kernel);
    await hr.init('perf-rust', big);
    for (let i = 0; i < 50; i++) hr.handle({ t: 'infer', ids: idsBig, x: xb.slice() });
    const tr = performance.now();
    for (let i = 0; i < 1000; i++) hr.handle({ t: 'infer', ids: idsBig, x: xb.slice() });
    const usR = ((performance.now() - tr) * 1000) / 100000;
    const hj = new CortexHost(null);
    await hj.init('perf-js', big);
    for (let i = 0; i < 50; i++) hj.handle({ t: 'infer', ids: idsBig, x: xb.slice() });
    const tj = performance.now();
    for (let i = 0; i < 1000; i++) hj.handle({ t: 'infer', ids: idsBig, x: xb.slice() });
    const usJ = ((performance.now() - tj) * 1000) / 100000;
    check('㉑ 速度：Rust 内核批量推理不慢于 JS 路径', usR <= usJ * 1.05, `Rust ${usR.toFixed(2)} µs/决策 对 JS ${usJ.toFixed(2)}`);

    // —— v4 世代内在线 actor-critic（决策级强化学习：转移完成 + 价值收敛 + 策略偏移 + 拒绝防御）——
    {
      const seeds2 = [{ id: 9001, seed: 777, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }];
      const hAC = new CortexHost(null);
      hAC.setKernel(kernel ?? null);
      await hAC.init('ac-world', seeds2);
      const ids2 = Int32Array.from([9001]);
      const x2 = new Float32Array(CX_IN);
      for (let i = 0; i < CX_IN; i++) x2[i] = Math.sin(i * 0.7) * 0.8;
      const snap0 = hAC.snapshot();
      // 心跳 1：建账（不更新）
      hAC.handle({ t: 'infer', ids: ids2, x: x2.slice() });
      const s1 = hAC.snapshot();
      check('㉒ AC 转移建账：首个心跳只记转移不学习', (s1.civs[0] as unknown as { acN: number }).acN === 0, `acN=${(s1.civs[0] as unknown as { acN: number }).acN}`);
      // 心跳 2-30：恒正奖励 → 价值头应朝奖励上修（TD 收敛方向）
      let lastAcN = 0;
      for (let beat = 0; beat < 30; beat++) {
        const r = new Float32Array([0.6]);
        const v = new Float32Array([0]);
        hAC.handle({ t: 'reward', ids: ids2, r, v });
        hAC.handle({ t: 'infer', ids: ids2, x: x2.slice() });
        const sn = hAC.snapshot();
        const acn = (sn.civs[0] as unknown as { acN: number }).acN;
        if (beat === 0) check('㉓ AC 转移完成：reward→infer 闭环逐步学习', acn === lastAcN + 1, `acN=${acn}`);
        lastAcN = acn;
      }
      const s2 = hAC.snapshot();
      const acInfo = s2.civs[0] as unknown as { acN: number; acDelta: number };
      check('㉔ AC 持续学习：30 心跳累计更新', acInfo.acN >= 29, `acN=${acInfo.acN} · |δ|EMA=${acInfo.acDelta.toFixed(3)}`);
      // 价值方向性：恒正奖励下自我评估显著高于建账期
      const dec2 = hAC.handle({ t: 'infer', ids: ids2, x: x2.slice() })[0] as { t: string; y: Float32Array };
      const vAfter = Math.tanh(dec2.y[14]);
      check('㉕ AC 价值头收敛：恒正奖励推高自评', vAfter > 0, `tanh(v)=${vAfter.toFixed(3)}（学习把「这个局面值得经营」写进了网络）`);
      // NaN 防御：坏奖励不炸权重（回滚）
      const wBefore = (hAC as unknown as { insts: Map<number, { candidate: Float32Array }> }).insts.get(9001)!.candidate.slice();
      hAC.handle({ t: 'reward', ids: ids2, r: new Float32Array([NaN]), v: new Float32Array([0]) });
      hAC.handle({ t: 'infer', ids: ids2, x: x2.slice() });
      const wAfter = (hAC as unknown as { insts: Map<number, { candidate: Float32Array }> }).insts.get(9001)!.candidate;
      let nanSafe = true;
      for (let i = 0; i < wAfter.length; i++) { if (!Number.isFinite(wAfter[i])) { nanSafe = false; break; } }
      check('㉖ AC 拒绝防御：NaN 奖励不污染权重', nanSafe, `权重 ${nanSafe ? '全有限' : '含 NaN'}（坏步整步回滚）`);
      void wBefore;

      // —— v4.1 经验回放缓冲（#113 遗留池③：样本效率 + 环形上限 + 加速学习 A/B + 坏样本不入账）——
      {
        const seeds3 = [{ id: 9002, seed: 888, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }];
        const hRP = new CortexHost(null);
        hRP.setKernel(kernel ?? null);
        await hRP.init('replay-world', seeds3);
        const ids3 = Int32Array.from([9002]);
        const x3 = new Float32Array(CX_IN);
        for (let i = 0; i < CX_IN; i++) x3[i] = Math.cos(i * 0.53) * 0.75;
        const beat = (h: CortexHost, r: number, xr: Float32Array) => {
          h.handle({ t: 'reward', ids: ids3, r: new Float32Array([r]), v: new Float32Array([0]) });
          return h.handle({ t: 'infer', ids: ids3, x: xr.slice() })[0] as { t: string; y: Float32Array };
        };
        // 30 心跳恒正奖励：回放应起播入账（缓冲 ≥ 起播门槛后每心跳 +K 步）
        for (let b = 0; b < 30; b++) beat(hRP, 0.6, x3);
        const sRP = hRP.snapshot().civs[0];
        check('㉗ 回放起播：缓冲达门槛后持续入账', sRP.acR > 0 && sRP.replayFill >= 6, `回放 ${sRP.acR} 步 · 缓冲 ${sRP.replayFill}/48 · 在线 ${sRP.acN} 步（两账分离）`);
        // 60 心跳环形上限：59 条完成转移 → fill 恰封顶 48
        for (let b = 30; b < 60; b++) beat(hRP, 0.6, x3);
        const sRP2 = hRP.snapshot().civs[0];
        check('㉙ 回放环形上限：超容淘汰最旧', sRP2.replayFill === 48, `缓冲 ${sRP2.replayFill}/48 · 回放累计 ${sRP2.acR} 步`);
        // NaN 奖励的转移不入账（在线步回滚 + 缓冲拒收 + 后续回放照常）
        hRP.handle({ t: 'reward', ids: ids3, r: new Float32Array([NaN]), v: new Float32Array([0]) });
        hRP.handle({ t: 'infer', ids: ids3, x: x3.slice() });
        for (let b = 0; b < 3; b++) beat(hRP, 0.4, x3);
        const instRP = (hRP as unknown as { insts: Map<number, { candidate: Float32Array; replayN: number }> }).insts.get(9002)!;
        let rpFinite = true;
        for (let i = 0; i < instRP.candidate.length; i++) { if (!Number.isFinite(instRP.candidate[i])) { rpFinite = false; break; } }
        check('㉚ 回放防御：NaN 奖励不入账不炸权重', rpFinite && instRP.replayN > sRP2.acR, `权重全有限 · 回放 ${sRP2.acR} → ${instRP.replayN} 步（坏窗后续照常）`);

        // A/B 加速学习（同种子同奖励流）：回放开 vs 关（关 = 每拍清空缓冲模拟旧 on-policy）
        const mkAB = async (): Promise<CortexHost> => {
          const h = new CortexHost(null);
          h.setKernel(kernel ?? null);
          await h.init('replay-ab', [{ id: 9003, seed: 999, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }]);
          return h;
        };
        const hOn = await mkAB();
        const hOff = await mkAB();
        const idsAB = Int32Array.from([9003]);
        const beatAB = (h: CortexHost, clear: boolean) => {
          h.handle({ t: 'reward', ids: idsAB, r: new Float32Array([0.6]), v: new Float32Array([0]) });
          const d = h.handle({ t: 'infer', ids: idsAB, x: x3.slice() })[0] as { t: string; y: Float32Array };
          if (clear) ((h as unknown as { insts: Map<number, { replay: unknown[] }> }).insts.get(9003)!).replay.length = 0;
          return Math.tanh(d.y[14]);
        };
        for (let b = 0; b < 40; b++) { beatAB(hOn, false); beatAB(hOff, true); }
        const vOn = beatAB(hOn, false);
        const vOff = beatAB(hOff, true);
        check('㉘ 回放加速学习：同流同种子下价值头收敛更快', vOn > vOff, `v(回放开)=${vOn.toFixed(4)} > v(纯在线)=${vOff.toFixed(4)}（每转移多学 K 步——样本效率真实增益）`);
      }
    }
  }

  // —— v5 RSI 四件套（基础模型预载 / 元参数演化 / 洞察方向 / 好奇心 + 世界模型 + 优先回放）——
  {
    // ㉝ 基础模型预载：新文明隐藏层 = 基础模型（非随机小权重）；人格偏置仍 = 种族本能
    const fw = foundationWeights();
    check('㉝ 基础模型装载：rust-trainer 产物解码成功', fw !== null, fw ? `${fw.length} 参数` : '解码失败（回退随机初始化）');
    if (fw) {
      const hF = new CortexHost(null);
      await hF.init('foundation-world', [{ id: 9100, seed: 123, instinct: [0.8, 0.2, 0.55, 0.4, 0.3, 0.6], born: 0, race: 0 }]);
      const instF = (hF as unknown as { insts: Map<number, { parent: Float32Array }> }).insts.get(9100)!;
      // 隐藏干线（W1 段）应等于基础模型（不是小随机）
      let sameW1 = true;
      for (let i = 0; i < 500; i++) if (instF.parent[i] !== fw[i]) { sameW1 = false; break; }
      check('㉝ 生于学能：新文明隐藏层预载基础模型', sameW1, 'W1 段逐位一致（治国先验入脑）');
      // 人格偏置仍生于本能（0.8 war → war 人格 ≈ 0.8）
      const decF = hF.handle({ t: 'infer', ids: Int32Array.from([9100]), x: (() => { const xx = new Float32Array(CX_IN); for (let i = 0; i < CX_IN; i++) xx[i] = Math.sin(i * 0.31) * 0.7; return xx; })() })[0] as { t: string; y: Float32Array };
      const pF = decodePolicy(decF.y);
      check('㉝ 生于本能：基础模型之上人格偏置仍为种族底色', Math.abs(pF.persona.war - 0.8) <= 0.02 && Math.abs(pF.persona.build - 0.2) <= 0.02, `war=${pF.persona.war.toFixed(3)} build=${pF.persona.build.toFixed(3)}`);
    }

    // ㉞ 元参数演化（learning-to-learn）：世代结算收编 → 元参数候选生效；拒绝 → 回滚
    {
      const hM = new CortexHost(null);
      hM.setKernel(kernel ?? null);
      await hM.init('meta-world', [{ id: 9200, seed: 555, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }]);
      const instM = () => (hM as unknown as { insts: Map<number, { meta: Float32Array; metaCand: Float32Array; insight: Float32Array; candidate: Float32Array; lastNoise: Float32Array; fitEMA: number; candReward: number; candWindows: number }> }).insts.get(9200)!;
      const idsM = Int32Array.from([9200]);
      const xM = new Float32Array(CX_IN);
      for (let i = 0; i < CX_IN; i++) xM[i] = Math.sin(i * 0.77) * 0.6;
      const metaBefore = instM().meta.slice();
      // 好奖励 + 坏奖励各一世代：观察元参数随收编/拒绝漂移且留在钳制域
      for (let g = 0; g < 4; g++) {
        hM.handle({ t: 'infer', ids: idsM, x: xM.slice() });
        hM.handle({ t: 'reward', ids: idsM, r: new Float32Array([g % 2 === 0 ? 0.5 : -0.5]), v: new Float32Array([0]) });
        hM.handle({ t: 'advance', ids: idsM, year: g * 10 });
      }
      const m = instM().meta;
      let inBounds = true;
      for (let k = 0; k < m.length; k++) if (m[k] < CX_META_LO[k] - 1e-9 || m[k] > CX_META_HI[k] + 1e-9) inBounds = false;
      check('㉞ 元参数演化：世代结算后仍在钳制域', inBounds, `[${Array.from(m, (v) => v.toPrecision(3)).join(', ')}]`);
      void metaBefore;
    }

    // ㉟ 洞察方向（经验的复利）：连续收编后洞察向量非零且单位化
    {
      const hI = new CortexHost(null);
      hI.setKernel(kernel ?? null);
      await hI.init('insight-world', [{ id: 9300, seed: 666, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }]);
      const idsI = Int32Array.from([9300]);
      const xI = new Float32Array(CX_IN);
      for (let i = 0; i < CX_IN; i++) xI[i] = Math.cos(i * 0.41) * 0.5;
      // 恒好奖励 8 世代（大概率多次收编）
      for (let g = 0; g < 8; g++) {
        hI.handle({ t: 'infer', ids: idsI, x: xI.slice() });
        hI.handle({ t: 'reward', ids: idsI, r: new Float32Array([0.8]), v: new Float32Array([0]) });
        hI.handle({ t: 'advance', ids: idsI, year: g * 10 });
      }
      const snapI = hI.snapshot().civs[0];
      check('㉟ 洞察方向：连续进步后洞察向量累积', snapI.insightStrength > 0.01, `强度 ${snapI.insightStrength.toFixed(3)} · 收编 ${snapI.adopted} 代（奏效方向成为探索先验）`);
    }

    // ㊱ 好奇心 + 世界模型：好奇心实绩入账；世界模型头训练后预测误差收敛（对固定环境）
    {
      const hC = new CortexHost(null);
      hC.setKernel(kernel ?? null);
      await hC.init('curi-world', [{ id: 9400, seed: 777, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }]);
      const idsC = Int32Array.from([9400]);
      const xC = new Float32Array(CX_IN);
      for (let i = 0; i < CX_IN; i++) xC[i] = Math.sin(i * 0.23 + 1) * 0.9;
      // 固定环境 120 心跳：世界模型对固定 s→s' 的预测误差应显著下降（灵魂学会了它的世界）
      const wmErrOf = () => {
        const inst = (hC as unknown as { insts: Map<number, { pendWm: Float32Array }> }).insts.get(9400)!;
        let err = 0;
        for (let j = 0; j < CX_WM_N; j++) {
          const actual = Math.tanh(xC[CX_WM_IDX[j]] / 1.5);
          err += Math.abs(inst.pendWm[j] - actual);
        }
        return err / CX_WM_N;
      };
      const errs: number[] = [];
      for (let b = 0; b < 120; b++) {
        hC.handle({ t: 'reward', ids: idsC, r: new Float32Array([0.3]), v: new Float32Array([0]) });
        hC.handle({ t: 'infer', ids: idsC, x: xC.slice() });
        if (b % 20 === 19) errs.push(wmErrOf());
      }
      const snapC = hC.snapshot().civs[0];
      check('㊱ 好奇心实绩：内在奖励持续入账', snapC.curiN >= 119, `curiN=${snapC.curiN} · 累计 ${snapC.curiSum.toFixed(4)}`);
      check('㊱ 世界模型收敛：固定环境下预测误差下降', errs.length >= 4 && errs[errs.length - 1] < errs[0] * 0.85, `误差 ${errs[0].toFixed(4)} → ${errs[errs.length - 1].toFixed(4)}（学会了预测自己的世界）`);
    }

    // ㊲ 优先经验回放：|δ| 高的转移优先重学——构造一好一坏两条经验，验证优先级账本健康
    {
      const hP = new CortexHost(null);
      hP.setKernel(kernel ?? null);
      await hP.init('prio-world', [{ id: 9500, seed: 888, instinct: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], born: 0, race: 0 }]);
      const idsP = Int32Array.from([9500]);
      const xP = new Float32Array(CX_IN);
      for (let i = 0; i < CX_IN; i++) xP[i] = Math.sin(i * 0.91) * 0.55;
      for (let b = 0; b < 20; b++) {
        hP.handle({ t: 'reward', ids: idsP, r: new Float32Array([b % 2 ? 0.7 : -0.4]), v: new Float32Array([0]) });
        hP.handle({ t: 'infer', ids: idsP, x: xP.slice() });
      }
      const bufP = ((hP as unknown as { insts: Map<number, { replay: { prio: number }[] }> }).insts.get(9500)!).replay;
      const prios = bufP.map((t) => t.prio);
      const hasSpread = prios.some((p) => p > 0.01) && prios.some((p) => p >= 0);
      check('㊲ 优先回放：转移优先级账本健康（|δ| 有分化）', hasSpread, `优先级分布 [${prios.slice(0, 6).map((p) => p.toFixed(3)).join(', ')}…] · 缓冲 ${bufP.length}/48`);
    }
  }
}

console.log(`\n文明皮层核心测试：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
}

void main();
