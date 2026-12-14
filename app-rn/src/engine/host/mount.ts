/**
 * mount.ts —— 引擎舱的**按需挂载**开关。
 *
 * 以前 `<EngineHost/>` 常驻在 App 根部：一启动就拉一个隐藏 WebView + 远程 engine.html，
 * 首页/详情根本用不到它，却要付网络、内存和首帧开销 —— 也是低端机卡顿/闪退的来源之一。
 *
 * 现在只有真正调用 `callEngine`（编译 / 登录 / 渲染预览）时才请求挂载；
 * 没进编辑器、没编译时，一个 WebView 都不创建。
 */
let requested = false;
const listeners = new Set<() => void>();

export function requestEngineHost(): void {
  if (requested) return;
  requested = true;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* 单个订阅者异常不影响其它人 */
    }
  }
}

export function subscribeEngineHost(fn: () => void): () => void {
  listeners.add(fn);
  if (requested) fn();
  return () => {
    listeners.delete(fn);
  };
}
