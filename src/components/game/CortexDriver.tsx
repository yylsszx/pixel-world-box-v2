'use client';
// ============ CortexDriver：文明皮层心跳驱动（常驻，不随面板开合卸载） ============
// 与 CouncilDriver/CivBrainDriver 同型的常驻驱动：
//   · 每 1s 心跳：注入引擎指针 → cortexClient.heartbeat（取态/奖励/推理/世代结算全在里面）
//   · 面板开 ↔ 全量刷新模式（休眠调度让位给观感）
//   · 页面隐藏/关闭 → 尽力落盘 IndexedDB（演化进度不丢）
//   · 开关/倍率/交流配置 → store 变更即转发 Worker
import { useEffect } from 'react';
import { useGameStore, getEngine } from '@/store/gameStore';
import { cortexClient, setEngineRef } from '@/lib/game/cortex/cortex-client';

export function CortexDriver() {
  useEffect(() => {
    const iv = window.setInterval(() => {
      const eng = getEngine();
      if (!eng) return;
      setEngineRef(eng);
      cortexClient.heartbeat(eng);
    }, 1000);
    const onVis = () => {
      if (document.visibilityState === 'hidden') cortexClient.onHidden();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('beforeunload', onVis);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('beforeunload', onVis);
    };
  }, []);

  // 配置跟随 store（开关/变异倍率/文明交流）
  useEffect(() => {
    const unsub = useGameStore.subscribe((s) => {
      cortexClient.configure({ on: s.cortexOn, sigmaScale: s.cortexSigma, diffusion: s.cortexDiffusion });
      cortexClient.setFullRefresh(s.showCortex || s.mobilePanel === 'cortex');
    });
    // 初次同步（subscribe 只监听后续变化）
    const st = useGameStore.getState();
    cortexClient.configure({ on: st.cortexOn, sigmaScale: st.cortexSigma, diffusion: st.cortexDiffusion });
    cortexClient.setFullRefresh(st.showCortex || st.mobilePanel === 'cortex');
    return unsub;
  }, []);

  return null;
}
