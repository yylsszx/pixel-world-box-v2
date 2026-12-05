/// <reference lib="webworker" />
// ============ 文明皮层 Worker（Cortex Worker） ============
// 全部文明的微型网络住在这一个后台线程里：
//   · 主线程每心跳送一包特征（Transferable 零拷贝），本舱批量推理后回传决策包
//   · 演化结算（世代推进/σ 校正/革新/交流）全部在此完成——主线程零演化开销
//   · IndexedDB 持久化（idb-persist）：client 每 30 心跳 + 页面隐藏时发 save
//   · 「一舱多网」即隔离：每文明独占权重数组与 RNG，无任何共享可变状态——
//     相比每文明一个 Worker（浏览器 Worker 池通常只有 4-16 线程），单舱百网
//     在 µs 级推理下互不干扰且调度开销为零，是「相对独立」的更优工程解。
//   · 协议约定：client 必须等 init 的 ready 回执后再发心跳消息（装载完成才推理）
import { CortexHost, type CxMsgIn, type CxMsgOut } from './cortex-core';
import { loadCxKernel } from './cx-kernel';
import { openCxDb, idbPersist } from './idb-persist';

let host: CortexHost | null = null;
let hostReady: Promise<CortexHost> | null = null;

function ensureHost(): Promise<CortexHost> {
  if (hostReady) return hostReady;
  hostReady = (async () => {
    const db = await openCxDb();
    host = new CortexHost(db ? idbPersist(db) : null);
    return host;
  })();
  return hostReady;
}

function post(m: CxMsgOut): void {
  // Transferable：决策包零拷贝过线
  if (m.t === 'decisions') self.postMessage(m, [m.ids.buffer, m.y.buffer]);
  else self.postMessage(m);
}

async function dispatch(msg: CxMsgIn): Promise<void> {
  const h = await ensureHost();
  // Rust/WASM 内核：init 时按 client 给的 URL 装载（失败 → 宿主自动走 JS 回退）
  if (msg.t === 'init' && msg.wasmUrl) h.setKernel(await loadCxKernel(msg.wasmUrl));
  const out = msg.t === 'init' ? await h.init(msg.worldKey, msg.civs) : h.handle(msg);
  const list = out instanceof Promise ? await out : out;
  for (const m of list) post(m);
}

self.onmessage = (ev: MessageEvent<CxMsgIn>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object' || !('t' in msg)) return;
  if (msg.t === 'infer' || msg.t === 'reward') {
    // 快速路径：宿主必已就绪（client 遵守 ready 回执后心跳的约定）
    void ensureHost().then((h) => {
      const out = h.handle(msg);
      if (out instanceof Promise) void out.then((l) => l.forEach(post));
      else out.forEach(post);
    });
    return;
  }
  void dispatch(msg);
};
