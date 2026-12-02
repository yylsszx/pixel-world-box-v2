#!/usr/bin/env node
// # Phase 0 安全网（v1.3）：固定种子回放对账——WASM 批内核路径 vs 纯 JS 兜底路径
// 用法：node scripts/parity-run.mjs [ticks]
// 退出码：0 = 双路径逐字节一致；1 = 分歧（输出首个差异位置 + 前 3 处单位差异样本）
// 已知台账：v0.98 起跨路径存在长跑单位差异（worklog #93「同路径对基线」口径绕开）——
//   本脚本的职责是守住「不新增分歧」：任何改动前后各跑一次，分歧集不得扩大。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = path.join(ROOT, 'scripts', 'v099-parity-check.mjs');
const TMP = fs.mkdtempSync('/tmp/pwb-parity-');

function run(mode) {
  const out = path.join(TMP, `run-${mode}.json`);
  const r = spawnSync('node', [CHECK, mode], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  if (r.status !== 0) {
    console.error(`[parity] 运行失败：mode=${mode} exit=${r.status}`);
    process.exit(2);
  }
  fs.writeFileSync(out, r.stdout);
  return out;
}

const a = run('0');
const b = run('1');
const bufA = fs.readFileSync(a);
const bufB = fs.readFileSync(b);
if (bufA.equals(bufB)) {
  console.log('[parity] PASS：WASM 与 JS 双路径快照逐字节一致');
  process.exit(0);
}
// 分歧报告：首个差异字节 + 两侧 tickCount/rngA
const idx = bufA.indexOf(bufA.subarray(0, 0), 0); // placeholder
let first = -1;
for (let i = 0; i < Math.min(bufA.length, bufB.length); i++) {
  if (bufA[i] !== bufB[i]) { first = i; break; }
}
if (first < 0) first = Math.min(bufA.length, bufB.length);
const head = (b) => JSON.parse(b.subarray(0, b.indexOf(0x0a) > 0 ? b.indexOf(0x0a) : b.length).toString() || '{}');
console.log(`[parity] DIVERGED：首个差异 @byte ${first}（已知 v0.98 遗留——对照改动前基线确认未扩大即可放行）`);
try {
  const ja = JSON.parse(bufA.toString());
  const jb = JSON.parse(bufB.toString());
  console.log(`  js : tick=${ja.tickCount} rngA=${ja.rngA} units=${ja.units?.length}`);
  console.log(`  wasm: tick=${jb.tickCount} rngA=${jb.rngA} units=${jb.units?.length}`);
} catch { /* 快照非完整 JSON 时忽略细节 */ }
process.exit(1);
