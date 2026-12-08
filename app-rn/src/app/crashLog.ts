import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * 崩溃 / 未处理异常留痕（只写本机，不联网）。
 *
 * 为什么要有：iOS 上「点扫描就闪退」「点登录就闪退」在 release 包里没有任何红屏，
 * 用户只能说"闪退了"，我们拿不到任何上下文。这里把 JS 层的最后几条错误落盘，
 * 设置页可以直接看、复制，配合系统 `.ips` 一起定位。
 *
 * 边界（如实）：
 *   · 只能抓 **JS 层**错误与未处理的 Promise；原生段崩溃（SIGSEGV / jetsam）抓不到，
 *     那种必须看 iOS 的 `.ips`；
 *   · 写盘失败一律吞掉 —— 留痕能力绝不许把主流程拖垮。
 */

const KEY = 'diag:errors';
const MAX = 20;

export type CrashEntry = {
  at: string;
  kind: 'error' | 'promise' | 'render';
  message: string;
  stack?: string;
};

let installed = false;

async function append(entry: CrashEntry): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list: CrashEntry[] = raw ? (JSON.parse(raw) as CrashEntry[]) : [];
    list.unshift(entry);
    await AsyncStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* 留痕失败不影响任何功能 */
  }
}

export function recordCrash(kind: CrashEntry['kind'], error: unknown): void {
  const e = error as {message?: unknown; stack?: unknown} | null;
  void append({
    at: new Date().toISOString(),
    kind,
    message: String((e && e.message) || e || '未知错误').slice(0, 600),
    stack: String((e && e.stack) || '').slice(0, 4000),
  });
}

/** 在 index.js 里、AppRegistry 之前调用一次。 */
export function installCrashLog(): void {
  if (installed) return;
  installed = true;
  const g = global as unknown as {
    ErrorUtils?: {
      getGlobalHandler?: () => ((e: unknown, fatal?: boolean) => void) | undefined;
      setGlobalHandler?: (fn: (e: unknown, fatal?: boolean) => void) => void;
    };
    HermesInternal?: {
      enablePromiseRejectionTracker?: (opts: {
        allRejections: boolean;
        onUnhandled: (id: number, rejection: unknown) => void;
      }) => void;
    };
  };

  try {
    const prev = g.ErrorUtils?.getGlobalHandler?.();
    g.ErrorUtils?.setGlobalHandler?.((e, fatal) => {
      recordCrash('error', e);
      if (typeof prev === 'function') prev(e, fatal);
    });
  } catch {
    /* 没有 ErrorUtils（极老运行时）：忽略 */
  }

  try {
    g.HermesInternal?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, rejection) => recordCrash('promise', rejection),
    });
  } catch {
    /* 非 Hermes：忽略 */
  }
}

export async function readCrashLog(): Promise<CrashEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as CrashEntry[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function clearCrashLog(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}
