// ============ 权重后处理：bench 实测 + flightDist 修正 + 安装到 src/lib/game ============
// rust-trainer 产物（src_weights_neuro.ts / src_weights_rl.ts）→ 带实测推理基准的最终文件
import { createJiti } from 'jiti';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url);
const W = await jiti.import(path.join(ROOT, 'rust-trainer/src_weights_neuro.ts'));
const RL = await jiti.import(path.join(ROOT, 'rust-trainer/src_weights_rl.ts'));
const policy = await jiti.import(path.join(ROOT, 'src/lib/game/policy.ts'));

const { NEURO_ACC, NEURO_STANCE, NEURO_FLIGHT } = W;
const { NEURO_FLIGHT_RL } = RL;

// —— 反量化前向（与 neuro.ts fwd 同式）——
const dq = (q, s) => { const w = new Float32Array(q.length); for (let i = 0; i < q.length; i++) w[i] = q[i] * s; return w; };
function makeHead(spec) {
  const [nIn, nH1, nH2, nOut] = spec.arch;
  return {
    nIn, nH1, nH2, nOut,
    w1: dq(spec.w1q, spec.sw1), b1: dq(spec.b1q, spec.sb1),
    w2: dq(spec.w2q, spec.sw2), b2: dq(spec.b2q, spec.sb2),
    w3: dq(spec.w3q, spec.sw3), b3: dq(spec.b3q, spec.sb3),
    hid1: new Float32Array(nH1), hid2: new Float32Array(nH2), out: new Float32Array(nOut),
  };
}
function fwd(h, f) {
  for (let t = 0; t < h.nH1; t++) {
    let s = h.b1[t];
    for (let i = 0; i < h.nIn; i++) s += f[i] * h.w1[i * h.nH1 + t];
    h.hid1[t] = Math.tanh(s);
  }
  for (let t = 0; t < h.nH2; t++) {
    let s = h.b2[t];
    for (let i = 0; i < h.nH1; i++) s += h.hid1[i] * h.w2[i * h.nH2 + t];
    h.hid2[t] = Math.tanh(s);
  }
  for (let j = 0; j < h.out.length; j++) {
    let s = h.b3[j];
    for (let t = 0; t < h.nH2; t++) s += h.hid2[t] * h.w3[t * h.out.length + j];
    h.out[j] = s;
  }
  return h.out;
}

// —— 采样器（train-neuro.ts 同分布）——
function mulberry32(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rng = mulberry32(20261206);
const U = (a, b) => a + rng() * (b - a);
const B = (p) => (rng() < p ? 1 : 0);
const sampleExpN = () => (rng() < 0.68 ? U(0, 0.15) : U(0.15, 1));
const sampleHpN = () => { const p = rng(); return p < 0.55 ? U(0.55, 1) : p < 0.85 ? U(0.25, 0.55) : U(0.05, 0.25); };
const sampleFlight = () => {
  const predator = rng() < 0.6;
  return [sampleHpN(), predator ? (rng() < 0.4 ? U(0, 0.4) : U(0.4, 1)) : 0.5, U(0.1, 0.9), U(0.2, 1), Math.min(12, U(0.5, 10)) / 12, B(0.55), rng() < 0.7 ? U(0, 0.33) : U(0.33, 1), B(0.12), sampleExpN()];
};

// —— bench（均摊 20000 次）——
const fAcc = [0.5, 0.3, 0, 1, 0, 0, 1, 0, 0, 1];
const fStance = [0.4, 0.7, 0.6, 1, 0.6, 0.45, 0, 0.6, 0.5, 1, 0, 0.3];
const fFlight = [0.7, 0.4, 0.55, 0.8, 0.3, 1, 0.1, 0, 0.2];
function bench(head, f) {
  const N = 20000;
  // 预热
  for (let i = 0; i < 2000; i++) fwd(head, f);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) fwd(head, f);
  const ns = Number(process.hrtime.bigint() - t0) / N;
  return ns / 1000;
}
const hAcc = makeHead(NEURO_ACC);
const hStance = makeHead(NEURO_STANCE);
const hFlight = makeHead(NEURO_FLIGHT);
const hRl = makeHead(NEURO_FLIGHT_RL);
const usAcc = bench(hAcc, fAcc);
const usStance = bench(hStance, fStance);
const usFlight = bench(hFlight, fFlight);
const usRl = bench(hRl, fFlight);
console.log(`bench µs: acc=${usAcc.toFixed(3)} stance=${usStance.toFixed(3)} flight-bc=${usFlight.toFixed(3)} flight-rl=${usRl.toFixed(3)}`);

// —— flight 教师分布（万样本实测）——
let fight = 0, flee = 0;
for (let i = 0; i < 10000; i++) {
  const f = sampleFlight();
  if (policy.teacherFlight(f) === 1) flee++; else fight++;
}
console.log(`flightDist: [${(fight / 100).toFixed(3)},${(flee / 100).toFixed(3)}]`);

// —— 组装最终文件 ——
let ts = readFileSync(path.join(ROOT, 'rust-trainer/src_weights_neuro.ts'), 'utf8');
ts = ts.replace(
  '  stanceDist: [0.781,0.081,0.110,0.028],\n  flightDist: [0.000,0.000],',
  `  benchUs: { acc: ${usAcc.toFixed(3)}, stance: ${usStance.toFixed(3)}, flight: ${Math.min(usFlight, usRl).toFixed(3)} },\n  stanceDist: [0.781,0.081,0.110,0.028],\n  flightDist: [${(fight / 100).toFixed(3)},${(flee / 100).toFixed(3)}],`,
);
writeFileSync(path.join(ROOT, 'src/lib/game/neuro-weights.ts'), ts);
console.log('→ src/lib/game/neuro-weights.ts');

const ts2 = readFileSync(path.join(ROOT, 'rust-trainer/src_weights_rl.ts'), 'utf8');
writeFileSync(path.join(ROOT, 'src/lib/game/neuro-flight-rl.ts'), ts2);
console.log('→ src/lib/game/neuro-flight-rl.ts');
