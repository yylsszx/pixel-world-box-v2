// #v1.13.2 启动时序回归：JS 缓冲先建世界 → wasm 后就绪 → bindArena 迁移
// 用法：node scripts/bootorder-bindarena-test.mjs   （退出码 0 = 全过）
//
// 背景（线上 v1.13.0/1 崩溃根因）：浏览器真实启动时序是
//   ① engine.ts 模块加载 → WB/WBB.boot() 发起异步 fetch；
//   ② React 首帧同步 new GameEngine() + generateWorld + spawnAnimals —— unit-store
//      此时必然绑在独立 JS ArrayBuffer（bindJs）；旧实现在 ArenaViews 新增 scar/exil 列时
//      bindArena 的迁移快照漏写两键 → wasm 就绪后首个 ensureWorld 里
//      dst.scar.set(undefined) 抛「Cannot convert undefined or null to object」，
//      且 bw/bh 守卫未推进 → 每帧 wb_init 重初始化 + 重抛（白屏/刷屏/arena 反复清零）。
// parity 门禁（v099-parity-check）在 new GameEngine() 之前就 await 了 wasm bytes——
// 迁移分支（hadJs=true）从未被门禁覆盖，故本脚本补上真实时序的守卫。
import { createJiti } from 'jiti';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const noop = () => {};
const makeRecordingCtx = () => {
  const ctx = {
    canvas: { width: 0, height: 0 },
    save: noop, restore: noop, setTransform: noop, translate: noop, scale: noop, rotate: noop,
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, arc: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, ellipse: noop, quadraticCurveTo: noop, bezierCurveTo: noop,
    setLineDash: noop, clip: noop, rect: noop, strokeRect: noop,
    drawImage: noop, fillText: noop, strokeText: noop,
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)), width: w | 0, height: h | 0 }),
    putImageData: noop, measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
  };
  return new Proxy(ctx, { set: () => true, get: (t, k) => (k in t ? t[k] : noop) });
};
globalThis.document = {
  createElement: (t) => t === 'canvas'
    ? { width: 0, height: 0, getContext: () => makeRecordingCtx(), style: {} }
    : { style: {}, appendChild: noop },
  addEventListener: noop, getElementById: () => null, body: { appendChild: noop, style: {} },
};
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.requestAnimationFrame = noop;
globalThis.requestIdleCallback = noop;
globalThis.window = undefined;

const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { GameEngine } = await jiti.import(path.join(ROOT, 'src/lib/game/engine.ts'));
const { W, H } = await jiti.import(path.join(ROOT, 'src/lib/game/worldSize.ts'));
const { R, T } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));
const wasmMod = await jiti.import(path.join(ROOT, 'src/lib/wasm/wbspatial.ts'));
const USTORE = await jiti.import(path.join(ROOT, 'src/lib/wasm/unit-store.ts'));

let fails = 0;
const ok = (cond, label) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { fails++; console.error(`  ✗ ${label}`); }
};

// ── 阶段一：纯 JS 模式建世界（= 浏览器 engine 构造期，wasm 还在网络上）──
const eng = new GameEngine(20261205);
ok(!USTORE.isArenaBound(), '阶段一：unit-store 绑定 JS 缓冲（wasm 未就绪）');
ok(!wasmMod.WBB.active(), '阶段一：WBB 批内核未激活');

// 放置文明单位 + 野生 + 直接写一列 v1.13 涌现段数据（scar）作为迁移探针
const land = [];
for (let i = 0; i < eng.terrain.length; i++) {
  const t = eng.terrain[i];
  if (t === T.GRASS || t === T.FOREST || t === T.SNOW || t === T.SAND) land.push(i);
}
for (let k = 0; k < 48; k++) {
  const i = land[(k * 37) % land.length];
  const x = (i % W) + 0.5, y = ((i / W) | 0) + 0.5;
  eng.spawnUnit(k % 3 === 0 ? R.HUMAN : k % 3 === 1 ? R.SHEEP : R.WOLF, x, y, { silent: true });
}
const probe = eng.units[0];
USTORE.USCAR[probe.slot] = 0.4242; // v1.13 战创列（旧 bug 的漏写键）
const preId = probe.id, preX = probe.x, preY = probe.y;
const preCount = eng.units.length;
for (let t = 0; t < 40; t++) eng.tick(); // JS 路径跑 40 tick
ok(eng.tickCount === 40 && eng.units.length > 0, `阶段一：JS 路径 40 tick 正常（units=${eng.units.length}）`);

// ── 阶段二：wasm 此刻才就绪（= 浏览器 fetch 完成）→ 迁移必须无异常 ──
const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
await globalThis.__wbbatchBootBytes(bytes);
ok(wasmMod.WBB.active(), '阶段二：WBB 激活');

let threw = null;
const pre = eng.units.map((u) => [u.id, u.x, u.y, u.slot]);
try {
  eng.tick(); // 首个 wasm tick：ensureWorld → bindArena → JS→arena 整列上载
} catch (e) { threw = e; }
ok(threw === null, `阶段二：bindArena 迁移零异常${threw ? `（抛出：${threw.message}）` : ''}`);
ok(USTORE.isArenaBound(), '阶段二：unit-store 已迁移绑定 arena');
ok(USTORE.USCAR[probe.slot] === 0.4242, `阶段二：scar 列迁移保真（探针 ${USTORE.USCAR[probe.slot]} = 0.4242）`);
{
  let lost = 0;
  const byId = new Map(eng.units.map((u) => [u.id, u]));
  for (const [id, x, y] of pre) {
    const u = byId.get(id);
    if (!u) { lost++; continue; } // 一个 tick 内自然死亡理论可能，但 40+ 单位零死亡场景下不应发生
    if (Math.abs(u.x - x) > 3 || Math.abs(u.y - y) > 3) lost++; // 单 tick 位移 >3 格 = 列数据错位
  }
  ok(lost === 0, `阶段二：迁移零数据错位/丢失（${pre.length} 单位逐一核对，异常 ${lost}）`);
}
ok(preId === probe.id && Math.abs(probe.x - preX) <= 40 && Math.abs(probe.y - preY) <= 40, '阶段二：探针单位身份连续（40 tick 位移合理）');

// ── 阶段三：迁移后再跑 200 tick —— wasm 主路径稳定，无后续重初始化/重抛 ──
let postErr = null;
try {
  for (let t = 0; t < 200; t++) eng.tick();
} catch (e) { postErr = e; }
ok(postErr === null, `阶段三：迁移后 200 tick wasm 路径零异常${postErr ? `（${postErr.message}）` : ''}`);
ok(eng.tickCount === 241, `阶段三：tick 推进正常（${eng.tickCount}）`);
ok(eng.units.length > 0, `阶段三：世界存活（units=${eng.units.length}）`);
ok(wasmMod.WBB.active(), '阶段三：WBB 全程无 failed 降级');

if (fails > 0) {
  console.error(`\n[BOOTORDER-TEST] FAIL：${fails} 项断言失败`);
  process.exit(1);
}
console.log('\n[BOOTORDER-TEST] 全部通过 ✓（JS 先行 → wasm 后至 → bindArena 迁移时序守卫）');
