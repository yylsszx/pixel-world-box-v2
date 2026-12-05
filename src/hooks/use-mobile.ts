import * as React from "react"

const MOBILE_BREAKPOINT = 768

function subscribe(callback: () => void) {
  const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
  mql.addEventListener("change", callback)
  return () => mql.removeEventListener("change", callback)
}

// v1.13.1 工具链偏差清偿：useState+effect 镜像 → useSyncExternalStore（外部断点订阅的正解——
// 无 effect 提交期 setState、无首帧 undefined 三态、SSR getServerSnapshot 与旧初始 false 口径一致）
export function useIsMobile() {
  return React.useSyncExternalStore(
    subscribe,
    () => window.innerWidth < MOBILE_BREAKPOINT,
    () => false,
  )
}
