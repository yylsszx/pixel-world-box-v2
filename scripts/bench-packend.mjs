// #v1.4 pack_end 隔离微基准：新旧 wasm 二进制同台对比（稀疏清零 + BIDX 指纹 vs 全量重排）
// 用法：node scripts/bench-packend.mjs <wasm 路径> [iterations] [nUnits]
// 直连 WebAssembly：wb_init → 手灌 x/y → 循环 wb_pack_end 计时（无引擎噪声）
import fs from 'node:fs';

const WASM = process.argv[2] ?? 'public/wasm/wbcore.wasm';
const ITERS = Number(process.argv[3] ?? 3000);
const N = Number(process.argv[4] ?? 1200);

const bytes = new Uint8Array(fs.readFileSync(WASM));
const { instance } = await WebAssembly.instantiate(bytes, { env: {} });
const ex = instance.exports;
const BW = 64, BH = 40; // 生产桶网格（世界 256×160，桶 4×4 → 64×40 = 2560 格）
if (ex.wb_init(BW, BH, 4096) !== 1) { console.error('wb_init failed'); process.exit(1); }
const mem = ex.memory.buffer;
const base = ex.wb_arena_ptr();
const at = (id) => base + ex.wb_off(id);
// 直灌单位 x/y（模拟 pack2 后状态：散布全图的活单位）
const ux = new Float64Array(mem, at(0), 4096); // OFF_UX = 0
const OFF_UY = 1;
const uy = new Float64Array(mem, at(OFF_UY), 4096);
let s = 12345;
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const CLUSTERED = process.env.CLUSTER === '1';
for (let i = 0; i < N; i++) {
  if (CLUSTERED) {
    // 簇状分布（真实世界形态：军团/城市/兽群——稀疏清零的主场）；坐标为世界坐标（calc_cell 内÷4）
    const c = (i * 7919) % 12;
    const cx = 20 + (c % 4) * 60, cy = 20 + ((c / 4) | 0) * 45;
    ux[i] = cx + rnd() * 8;
    uy[i] = cy + rnd() * 8;
  } else {
    ux[i] = 1 + rnd() * 254;
    uy[i] = 1 + rnd() * 158;
  }
}
// 预热 + 指令/页缓存就位
for (let i = 0; i < 200; i++) ex.wb_pack_end(N);
// 计时（min-of-batches：取 8 批最小值过滤沙箱噪声）
let best = Infinity;
for (let b = 0; b < 8; b++) {
  const t0 = performance.now();
  for (let i = 0; i < ITERS; i++) ex.wb_pack_end(N);
  const dt = performance.now() - t0;
  if (dt < best) best = dt;
}
const perCall = best / ITERS;
console.log(`[bench-packend] ${WASM.includes('old') ? '旧(v1.3.2)' : '新(v1.4)'} n=${N} iters=${ITERS} → ${perCall.toFixed(4)} ms/call（min-of-8 批）`);
