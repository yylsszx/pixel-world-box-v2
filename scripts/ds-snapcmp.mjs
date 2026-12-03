// #v1.5-2 parity 长尾：逐 tick 位级快照对账（diag-drawseq 双模式产物对比）
// 用法：node scripts/ds-snapcmp.mjs /tmp/ds-js.json /tmp/ds-wasm.json [verbose]
import fs from 'node:fs';
const A = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const B = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const verbose = process.argv[4] === 'verbose';
console.log(`js fp=${A.fp}  wasm fp=${B.fp}`);
const sa = A.snapPerTick, sb = B.snapPerTick;
console.log(`ticks: js=${sa.length} wasm=${sb.length}`);
let firstTick = -1;
for (let t = 0; t < Math.min(sa.length, sb.length); t++) {
  const ma = sa[t], mb = sb[t];
  if (ma.rngA !== mb.rngA) { if (firstTick < 0) { console.log(`首分歧 tick=${t} rngA js=${ma.rngA} wasm=${mb.rngA}`); }
    if (!verbose) continue; }
  // 单位对照（id 序）
  const byId = new Map(mb.map((r) => [r[0], r]));
  let diffs = [];
  for (const ra of ma) {
    const rb = byId.get(ra[0]);
    if (!rb) { diffs.push(`单位 ${ra[0]} wasm 缺失`); continue; }
    for (let k = 1; k < ra.length; k++) if (ra[k] !== rb[k]) {
      diffs.push(`单位 ${ra[0]} 列${k}: js=${ra[k]} wasm=${rb[k]} (race=${ra[3]})`);
    }
  }
  for (const rb of mb) if (!ma.some((r) => r[0] === rb[0])) diffs.push(`单位 ${rb[0]} js 缺失 (wasm race=${rb[3]})`);
  if (diffs.length > 0 && (verbose || firstTick < 0)) {
    if (firstTick < 0) firstTick = t;
    console.log(`tick=${t} rngA js=${ma.rngA} wasm=${mb.rngA} 单位差 ${diffs.length} 条：`);
    for (const d of diffs.slice(0, 12)) console.log('   ' + d);
  }
  if (firstTick >= 0 && !verbose) break;
}
if (firstTick < 0) console.log('全部 tick 位等！');
console.log(`首分歧 tick = ${firstTick}`);
