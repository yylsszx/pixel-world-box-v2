#!/usr/bin/env node
// # v1.8.0 P2.4 CI 门 2：WASM/ABI 同步检查 + 可复现构建
// 用法：node scripts/check-wasm-abi.mjs [--rebuild]
//   --rebuild：先重建（cargo build）再与仓库产物 md5 比对（可复现构建门——CI 装 rust 后启用）
// 断言：
//   1. 提交的 public/wasm/wbcore.wasm 可实例化，且导出全部必需符号；
//   2. wb_version === TS 侧期望值（本脚本与 wbspatial.ts boot 期望成对维护）；
//   3. ACT 事件协议表：内核自描述（wb_act_schema_*）与 TS act-protocol.ts 逐项一致；
//   4. --rebuild：重建产物与提交产物逐字节一致（md5）——陈旧 wasm / 工具链漂移零存活。
// 退出码：0 = 通过；1 = 失败
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_PATH = path.join(ROOT, 'public/wasm/wbcore.wasm');
const REBUILD = process.argv.includes('--rebuild');

/** TS 侧期望的 wb_version（与 src/lib/wasm/wbspatial.ts boot 校验成对——升版必同步） */
const EXPECT_WB_VERSION = 17; // v1.16.2/1.17.0：世界扩容 + 万单位容量（W/H·TILES·MAX_UNITS·MAX_BLD·PHY·PREY 成对）；v1.14.0：NeuroCore-2 双隐层（NEUW 段 2048→6144）；v1.13.0：emerge.rs 三通道 + TACW；v1.10.0：网格改读 BKLX/BKLY tick 顶快照（根因十三） // v1.14.0：NeuroCore-2 双隐层（NEUW 段 2048→6144）；v1.13.0：emerge.rs 三通道 + TACW；v1.10.0：网格改读 BKLX/BKLY tick 顶快照（根因十三）

const REQUIRED_EXPORTS = [
  'wb_version', 'wb_init', 'wb_reset', 'wb_off', 'wb_arena_ptr', 'wb_max_units',
  'wb_units_batch', 'wb_grow', 'wb_pack_end',
  'wb_physics_tick', 'wb_kb_tick', 'wb_redirect', // v1.8.0 A4
  'wb_beach_tick', // v1.9.0：水生搁浅通道内核化
  'wb_atm_step',
  'wb_act_proto', 'wb_act_schema_len', 'wb_act_schema', // v1.8.0 P2.1
  'wb_lut_clear', 'wb_scan', // Stage-1 兼容面（WB 扫描镜像）
  'memory',
];

let fails = 0;
const fail = (msg) => { fails++; console.error(`[wasm-abi] FAIL：${msg}`); };

async function main() {
  if (!fs.existsSync(WASM_PATH)) { fail(`仓库产物缺失：${WASM_PATH}`); process.exit(1); }
  const committed = fs.readFileSync(WASM_PATH);
  const committedMd5 = crypto.createHash('md5').update(committed).digest('hex');
  console.log(`[wasm-abi] 仓库产物：${committed.length}B md5=${committedMd5}`);

  // ── 1/2/3：实例化 + 导出 + 版本 + ACT 协议表 ──
  const { instance } = await WebAssembly.instantiate(committed, {});
  const ex = instance.exports;
  for (const name of REQUIRED_EXPORTS) {
    if (typeof ex[name] === 'undefined') fail(`缺失导出符号：${name}`);
  }
  const ver = ex.wb_version();
  if (ver !== EXPECT_WB_VERSION) {
    fail(`wb_version ${ver} ≠ TS 期望 ${EXPECT_WB_VERSION}（rust-core 与 src/lib/wasm/wbspatial.ts 须成对更新 + 重建）`);
  } else {
    console.log(`[wasm-abi] wb_version = ${ver} ✓`);
  }
  // ACT 协议表（复用 boot 同款校验器——单一真相源）
  const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
  const proto = await jiti.import(path.join(ROOT, 'src/lib/wasm/act-protocol.ts'));
  const err = proto.verifyActProtocol(
    ex.wb_act_proto(),
    ex.wb_act_schema_len(),
    (i) => Number(ex.wb_act_schema(i)),
  );
  if (err) fail(`ACT 协议表不一致：${err}`);
  else console.log(`[wasm-abi] ACT 协议表（v${ex.wb_act_proto()}，${ex.wb_act_schema_len()} 事件）✓`);

  // ── 4：可复现构建（--rebuild）──
  if (REBUILD) {
    const cargoEnv = {
      ...process.env,
      RUSTUP_HOME: process.env.RUSTUP_HOME ?? `${process.env.HOME}/.rustup`,
      CARGO_HOME: process.env.CARGO_HOME ?? `${process.env.HOME}/.cargo`,
      PATH: `${process.env.CARGO_HOME ?? `${process.env.HOME}/.cargo`}/bin:${process.env.PATH}`,
    };
    const r = spawnSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], {
      cwd: path.join(ROOT, 'rust-core'), env: cargoEnv, stdio: 'inherit',
    });
    if (r.status !== 0) { fail('cargo build 失败'); process.exit(fails > 0 ? 1 : 0); }
    const built = fs.readFileSync(path.join(ROOT, 'rust-core/target/wasm32-unknown-unknown/release/wbcore.wasm'));
    const builtMd5 = crypto.createHash('md5').update(built).digest('hex');
    if (builtMd5 === committedMd5) {
      console.log(`[wasm-abi] 可复现构建 ✓（md5 ${builtMd5} 与仓库产物逐字节一致）`);
    } else {
      fail(`可复现构建不一致：重建 ${builtMd5} ≠ 提交 ${committedMd5}（rust-core 源码已变更未重建部署，或工具链漂移——跑 scripts/build-wasm.sh 并提交产物）`);
    }
  } else {
    console.log('[wasm-abi] （--rebuild 未启用：跳过可复现构建比对）');
  }

  if (fails > 0) { console.error(`[wasm-abi] ${fails} 项失败`); process.exit(1); }
  console.log('[wasm-abi] 全部通过');
}
main().catch((e) => { console.error('[wasm-abi] 运行错误：', e); process.exit(1); });
