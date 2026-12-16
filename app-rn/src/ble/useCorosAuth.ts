/**
 * useCorosAuth.ts —— 订阅全 App 唯一的高驰登录态（FX-2320）。
 *
 * 高驰登录密钥保存在本机（auth.ts），冷启动由 AppGate 的 auth.restore() 恢复；
 * 任何页面用这个 hook 都会在恢复/登录/退出后立刻刷新，不再各自缓存一个过期的 loggedIn。
 */
import {useSyncExternalStore} from 'react';
import {auth} from './auth';

export function useCorosLoggedIn(): boolean {
  return useSyncExternalStore(
    fn => auth.subscribe(fn),
    () => auth.getSnapshot(),
    () => auth.getSnapshot(),
  );
}
