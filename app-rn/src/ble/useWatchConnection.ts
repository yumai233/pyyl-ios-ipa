import {useSyncExternalStore} from 'react';
import {watchConnection, type ConnectionSnapshot} from './connection';

/** 订阅唯一的连接状态（扫描列表 / 连接中 / 已连接），任何页面都用这一份。 */
export function useWatchConnection(): ConnectionSnapshot {
  return useSyncExternalStore(
    watchConnection.subscribe,
    watchConnection.getSnapshot,
    watchConnection.getSnapshot,
  );
}
