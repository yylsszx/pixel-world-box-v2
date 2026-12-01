// ============ 文明皮层 · IndexedDB 持久化（主线程/Worker 共用） ============
// pwb-cortex # brains：每文明一条记录（权重+世代账本）。
// 无依赖手写 IDB 封装（~60 行）：隐私模式等 IDB 不可用时返回 null → 纯内存降级，
// 演化当场仍可进行，仅刷新后不保留（面板亮「未持久化」徽章）。
import type { CxPersist, CxRecord } from './cortex-core';

const DB_NAME = 'pwb-cortex';
const DB_VER = 1;
const STORE = 'brains';

export function openCxDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VER);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

export function idbPersist(db: IDBDatabase): CxPersist {
  return {
    async load(worldKey) {
      const recs = await new Promise<CxRecord[]>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, 'readonly');
          const rq = tx.objectStore(STORE).getAll();
          rq.onsuccess = () => resolve((rq.result ?? []) as CxRecord[]);
          rq.onerror = () => reject(rq.error);
        } catch (e) {
          reject(e);
        }
      });
      return recs.filter((r) => typeof r.key === 'string' && r.key.startsWith(`${worldKey}#`));
    },
    async saveAll(worldKey, recs) {
      await new Promise<void>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, 'readwrite');
          const st = tx.objectStore(STORE);
          const liveKeys = new Set(recs.map((r) => r.key));
          for (const r of recs) st.put(r);
          // 顺带清仓：同世界已消失文明的记录（灭亡超 14 天的旧账由 savedAt 判定）
          const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
          const rq = st.getAll();
          rq.onsuccess = () => {
            for (const r of rq.result as CxRecord[]) {
              if (typeof r.key === 'string' && r.key.startsWith(`${worldKey}#`) && !liveKeys.has(r.key) && r.savedAt < cutoff) {
                st.delete(r.key);
              }
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        } catch (e) {
          reject(e);
        }
      });
    },
    async clear(worldKey) {
      await new Promise<void>((resolve, reject) => {
        try {
          const tx = db.transaction(STORE, 'readwrite');
          const st = tx.objectStore(STORE);
          const rq = st.getAllKeys();
          rq.onsuccess = () => {
            for (const k of rq.result as IDBValidKey[]) {
              if (typeof k === 'string' && k.startsWith(`${worldKey}#`)) st.delete(k);
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        } catch (e) {
          reject(e);
        }
      });
    },
  };
}
