import AsyncStorage from '@react-native-async-storage/async-storage';
import {trackAppError} from './appStats';
import {getDiagSnapshot, type DiagSnapshot} from './diagnostics/context';

/**
 * 崩溃 / 未处理异常留痕（只写本机，不联网）。
 *
 * 为什么要有：iOS 上「点扫描就闪退」「点登录就闪退」「进编辑器就闪退」在 release 包里没有任何红屏，
 * 用户只能说"闪退了"，我们拿不到任何上下文。这里把 JS 层的最后几条错误落盘，
 * 下一次启动时直接弹「上次闪退」给人看/复制，配合系统 `.ips` 一起定位。
 *
 * 边界（如实）：
 *   · 只能抓 **JS 层**错误与未处理的 Promise；原生段崩溃（SIGSEGV / jetsam）抓不到，
 *     那种必须看 iOS 的 `.ips`；
 *   · 写盘失败一律吞掉 —— 留痕能力绝不许把主流程拖垮。
 */

const KEY = 'diag:errors';
const ROUTE_KEY = 'diag:lastRoute';
const START_KEY = 'diag:lastStart';
const MAX = 20;

export type CrashEntry = {
  at: string;
  kind: 'error' | 'promise' | 'render' | 'stall';
  message: string;
  stack?: string;
  /** 崩溃前最后停留的页面（breadcrumb），没有就不写。 */
  route?: string;
  /** 崩溃时的编辑/页面上下文（正在做哪款表盘、哪一步、哪个目标机型等）。 */
  context?: DiagSnapshot;
};

let installed = false;
let lastRoute = '';
/** 内存缓冲：即使写盘还没落完，进程被杀之前也先在内存里有一份。 */
const buffer: CrashEntry[] = [];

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
  const entry: CrashEntry = {
    at: new Date().toISOString(),
    kind,
    message: String((e && e.message) || e || '未知错误').slice(0, 600),
    stack: String((e && e.stack) || '').slice(0, 4000),
    ...(lastRoute ? {route: lastRoute} : null),
    context: getDiagSnapshot(),
  };
  buffer.unshift(entry);
  if (buffer.length > MAX) buffer.length = MAX;
  void append(entry);
  /* 2026-12-16: also send a bounded summary (max 10 per process) so the admin stats page can see App errors. */
  try {
    trackAppError(entry.kind, entry.message, entry.route || 'app');
  } catch {
    /* ignore */
  }
}

/** 当前页面名（诊断报告用）。 */
export function getCrashRoute(): string {
  return lastRoute;
}

/** 当前页面（breadcrumb）：由导航容器在每次切页时写一次。 */
export function setCrashRoute(name: string): void {
  const next = String(name || '');
  if (!next || next === lastRoute) return;
  lastRoute = next;
  try {
    void AsyncStorage.setItem(ROUTE_KEY, next).catch(() => {});
  } catch {
    /* 忽略 */
  }
}

/** 启动时调用：读回上次的页面名，让崩溃条目带上 route。 */
export async function primeCrashRoute(): Promise<void> {
  try {
    const saved = await AsyncStorage.getItem(ROUTE_KEY);
    if (saved && !lastRoute) lastRoute = String(saved);
  } catch {
    /* 忽略 */
  }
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
      /* FX-2237au：致命错误默认会让进程立刻死，AsyncStorage 的异步写根本来不及。
         这里**晚 350ms** 再交给原处理器，给写盘留出时间；期间界面已经不动了。 */
      if (fatal) {
        setTimeout(() => {
          if (typeof prev === 'function') prev(e, fatal);
        }, 350);
        return;
      }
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

  void primeCrashRoute();
}

/**
 * FX-2237av：卡死看门狗。
 *
 * 站长 2026-12-13：「点从外部导入整个编辑器卡死，也没有抓到日志」——
 * 卡死不是崩溃，`ErrorUtils` 根本不会触发，所以之前什么都拿不到。
 * 这里用一条 500ms 的心跳：JS 线程被同步任务占住时心跳会迟到，
 * 恢复后就能算出「卡了多久」，连同最后页面一起记进同一份日志。
 */
export function installStallWatchdog(): void {
  let last = Date.now();
  /* FX-2237az：进后台时定时器会停，回来一次就报「卡住 2945 秒」（站长看到的假记录）。
     只在 AppState === active 时统计，切回前台时重置计时。 */
  let active = true;
  try {
    const AppStateModule = require('react-native') as {AppState?: {currentState?: string; addEventListener?: (t: string, cb: (s: string) => void) => unknown}};
    const appState = AppStateModule?.AppState;
    if (appState) {
      active = appState.currentState !== 'background';
      appState.addEventListener?.('change', next => {
        active = next === 'active';
        last = Date.now();
      });
    }
  } catch {
    /* 拿不到 AppState 就退化成一直统计 */
  }
  try {
    setInterval(() => {
      const now = Date.now();
      const gap = now - last;
      last = now;
      if (!active) return;
      if (gap >= 3000) {
        recordCrash('stall', {
          message: `界面卡住约 ${Math.round(gap / 1000)} 秒（JS 线程被占住）`,
          stack: '',
        });
      }
    }, 500);
  } catch {
    /* 定时器都起不来就放弃（不影响主流程） */
  }
}

export async function readCrashLog(): Promise<CrashEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as CrashEntry[]) : [];
    const stored = Array.isArray(list) ? list : [];
    /* 内存里还没落盘的也带上（同一次启动内就能看到）。 */
    const seen = new Set(stored.map(item => `${item.at}|${item.message}`));
    return [...buffer.filter(item => !seen.has(`${item.at}|${item.message}`)), ...stored];
  } catch {
    return [...buffer];
  }
}

export async function clearCrashLog(): Promise<void> {
  buffer.length = 0;
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}

/**
 * FX-2237au：「上一次启动之后有没有崩过」。
 * 启动时先写当前时间；下次启动读到的崩溃条目如果晚于这个时间，就说明上次是崩着退出的。
 */
export async function readLastCrashSinceStart(): Promise<CrashEntry | null> {
  try {
    const [rawList, rawStart] = await Promise.all([
      AsyncStorage.getItem(KEY),
      AsyncStorage.getItem(START_KEY),
    ]);
    const list: CrashEntry[] = rawList ? (JSON.parse(rawList) as CrashEntry[]) : [];
    const start = rawStart ? String(rawStart) : '';
    const candidates = [...buffer, ...(Array.isArray(list) ? list : [])];
    const newest = candidates
      .filter(item => item && item.at && (!start || String(item.at) > start))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    return newest ?? null;
  } catch {
    return null;
  }
}

/** 标记「这次启动正常开始了」（在展示上次崩溃之前调用，避免同一条反复弹）。 */
export async function markAppStart(): Promise<void> {
  try {
    await AsyncStorage.setItem(START_KEY, new Date().toISOString());
  } catch {
    /* 忽略 */
  }
}

/**
 * 启动时静默读取「上一次运行留下的卡死/闪退记录」并更新本次启动时间。
 * 只在设置页按需展示，不在启动时弹横幅；内存里保留一份供设置页读取。
 */
let startupCrash: CrashEntry | null = null;
let startupCrashPrimed = false;

export async function primeCrashNotice(): Promise<void> {
  if (startupCrashPrimed) return;
  startupCrashPrimed = true;
  try {
    startupCrash = await readLastCrashSinceStart();
  } catch {
    startupCrash = null;
  }
  await markAppStart();
}

export function getStartupCrash(): CrashEntry | null {
  return startupCrash;
}
