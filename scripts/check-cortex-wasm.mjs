#!/usr/bin/env node
// 皮层内核 WASM 检查（CI 门 2c）
// 用法：node scripts/check-cortex-wasm.mjs [--rebuild]
// 断言：
//   1. 提交的 public/wasm/wbcore_cx.wasm 可实例化，导出齐全，结构指纹与 nn.ts 常量一致；
//   2. --rebuild：rust-cortex 重建产物与提交产物 md5 一致（陈旧 wasm / 工具链漂移零存活）。
// 退出码：0 = 通过；1 = 失败
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_PATH = path.join(ROOT, 'public/wasm/wbcore_cx.wasm');
const REBUILD = process.argv.includes('--rebuild');
const REQUIRED = [
  'cx_abi', 'cx_in', 'cx_out', 'cx_params', 'cx_maxn',
  'cx_bufw', 'cx_bufx', 'cx_bufy', 'cx_bufs', 'cx_bufn',
  'cx_forward', 'cx_valid', 'cx_mutate', 'cx_adapt', 'memory',
];

let fails = 0;
const fail = (msg) => { fails++; console.error(`[cortex-wasm] FAIL：${msg}`); };

const committed = fs.readFileSync(WASM_PATH);
const committedMd5 = crypto.createHash('md5').update(committed).digest('hex');
console.log(`[cortex-wasm] 仓库产物：${committed.length}B md5=${committedMd5}`);

const { instance } = await WebAssembly.instantiate(committed, {});
const ex = instance.exports;
for (const name of REQUIRED) {
  if (typeof ex[name] === 'undefined') fail(`缺失导出符号：${name}`);
}
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const nn = await jiti.import(path.join(ROOT, 'src/lib/game/cortex/nn.ts'));
if (ex.cx_in() !== nn.CX_IN || ex.cx_out() !== nn.CX_OUT || ex.cx_params() !== nn.CX_PARAMS) {
  fail(`结构不一致：wasm ${ex.cx_in()}/${ex.cx_out()}/${ex.cx_params()} ≠ nn.ts ${nn.CX_IN}/${nn.CX_OUT}/${nn.CX_PARAMS}`);
}
if ((ex.cx_abi() >>> 16) !== nn.CX_ARCH_VERSION) {
  fail(`架构指纹不一致：wasm v${ex.cx_abi() >>> 16} ≠ nn.ts v${nn.CX_ARCH_VERSION}（须重建并提交 wbcore_cx.wasm）`);
}
if (fails === 0) console.log(`[cortex-wasm] 结构 ${ex.cx_in()}→${ex.cx_out()}，${ex.cx_params()} 参数，v${ex.cx_abi() >>> 16} ✓`);

if (REBUILD) {
  const r = spawnSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], {
    cwd: path.join(ROOT, 'rust-cortex'), stdio: 'inherit',
  });
  if (r.status !== 0) fail('cargo build 失败');
  else {
    const built = fs.readFileSync(path.join(ROOT, 'rust-cortex/target/wasm32-unknown-unknown/release/wbcortex.wasm'));
    const md5 = crypto.createHash('md5').update(built).digest('hex');
    if (md5 === committedMd5) console.log(`[cortex-wasm] 可复现构建 ✓（md5 ${md5}）`);
    else fail(`可复现构建不一致：重建 ${md5} ≠ 提交 ${committedMd5}（rust-cortex 源码已变更未重建部署——跑 scripts/build-cortex-wasm.sh 并提交产物）`);
  }
}

process.exit(fails > 0 ? 1 : 0);
