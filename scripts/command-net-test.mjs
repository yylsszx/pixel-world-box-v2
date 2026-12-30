// #v1.17.1 指挥网络数学自检：策略梯度收敛方向 / 价值回归 / 采样分布 / 权重往返
import { createJiti } from 'jiti';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const CN = await jiti.import(path.join(ROOT, 'src/lib/game/commandNet.ts'));
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ FAIL: ' + n); } };
let seed = 7; const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const shape = { nin: 6, nh: 10, nout: 4 };
const w = CN.createNet(shape, rng, 0.5);
ok(w.length === CN.netParams(shape), `参数布局长度 ${w.length} = ${CN.netParams(shape)}`);
const x = [0.3, -0.5, 0.8, 0.1, -0.2, 0.9];
const f = CN.forwardNet(w, shape, x);
const sumPi = [...f.pi].reduce((a, b) => a + b, 0);
ok(Math.abs(sumPi - 1) < 1e-9, `softmax 归一（Σπ=${sumPi.toFixed(9)}）`);
// 训练：固定 x 下始终奖励动作 2
const before = f.pi[2];
for (let ep = 0; ep < 60; ep++) { const g = CN.forwardNet(w, shape, x); CN.trainStep(w, shape, x, g, [2], 1.0, { lr: 0.08, lrV: 0.02, entCoef: 0.0, gradClip: 3 }); }
const after = CN.forwardNet(w, shape, x);
ok(after.pi[2] > before + 0.15, `策略梯度抬高被奖励动作（π₂ ${before.toFixed(3)} → ${after.pi[2].toFixed(3)}）`);
ok(Math.abs(after.v - 1.0) < 0.35, `价值头回归到奖励（v=${after.v.toFixed(3)}，目标 1.0）`);
// 采样分布近似 π
const cnt = [0, 0, 0, 0]; for (let k = 0; k < 4000; k++) cnt[CN.sampleAction(after.pi, 4, rng)]++;
ok(cnt[2] / 4000 > after.pi[2] - 0.05, `采样频率贴合 π（动作2 实测 ${(cnt[2] / 4000).toFixed(3)} vs π ${after.pi[2].toFixed(3)}）`);
// EMA 传承 + 往返
const w2 = CN.createNet(shape, rng, 0.5); const w3 = Float32Array.from(w2); CN.emaInto(w3, w, 0.5);
const plain = CN.netToPlain(w3); const back = CN.netFromPlain(plain, w3.length);
ok(!!back && back.every((v, i) => Math.abs(v - w3[i]) < 1e-6), 'number[] 往返逐位保真');
ok(CN.netFromPlain([1, 2, 3], w3.length) === undefined, '长度不符的存档权重拒绝');
console.log(fail === 0 ? `\n[COMMAND-NET-TEST] 全部通过 ✓（${pass} 过）` : `\n[COMMAND-NET-TEST] ${fail} 项失败 ✗`);
process.exit(fail ? 1 : 0);
