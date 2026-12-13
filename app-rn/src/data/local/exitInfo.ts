/**
 * exitInfo.ts —— 读 Android 系统记录的「上次进程是怎么没的」（FX-2237bd）
 *
 * 站长 2026-12-13：「编辑器一进去就闪退，日志里什么都没有」。
 * 原生崩溃（abort / 被系统杀）走不到 `ErrorUtils`，面包屑也只能停在最后一步。
 * Android 11+ 有 `ApplicationExitInfo`：能读到退出原因（CRASH_NATIVE / LOW_MEMORY / ANR …）
 * 和 tombstone 文本 —— 这一次崩完，下一次打开诊断页就能看到。
 *
 * 只读本应用自己的记录，不联网；拿不到就返回空数组（绝不影响页面）。
 */
import {NativeModules, Platform} from 'react-native';
import RNFS from 'react-native-fs';

export type ExitInfo = {
  /** 毫秒时间戳。 */
  at: number;
  /** 距今多少秒。 */
  agoSec: number;
  reason: number;
  /** CRASH / CRASH_NATIVE / ANR / LOW_MEMORY / SIGNALED … */
  reasonText: string;
  description: string;
  rssKb: number;
  /** 系统给的 tombstone / 堆栈文本（可能为空）。 */
  trace: string;
};

type Bridge = {list?: () => Promise<ExitInfo[]>};

export async function readExitInfo(): Promise<ExitInfo[]> {
  if (Platform.OS !== 'android') return [];
  const bridge = (NativeModules as Record<string, Bridge | undefined>).PyylExitInfo;
  if (!bridge?.list) return [];
  try {
    const rows = await bridge.list();
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** 「12:03:44 · 3 分钟前 · CRASH_NATIVE」。 */export function exitInfoTitle(row: ExitInfo): string {
  const time = new Date(row.at);
  const hh = String(time.getHours()).padStart(2, '0');
  const mm = String(time.getMinutes()).padStart(2, '0');
  const ss = String(time.getSeconds()).padStart(2, '0');
  const ago =
    row.agoSec < 90
      ? `${Math.max(1, Math.round(row.agoSec))} 秒前`
      : row.agoSec < 5400
        ? `${Math.round(row.agoSec / 60)} 分钟前`
        : `${Math.round(row.agoSec / 3600)} 小时前`;
  return `${hh}:${mm}:${ss} · ${ago} · ${row.reasonText || 'UNKNOWN'}`;
}

const JAVA_CRASH_FILE = `${RNFS.DocumentDirectoryPath}/pyyl-java-crash.txt`;

/** 原生（Java）层的崩溃堆栈 —— MainApplication 里的默认异常处理器写下来的。 */
export async function readJavaCrashFile(): Promise<string> {
  try {
    if (!(await RNFS.exists(JAVA_CRASH_FILE))) return '';
    const text = await RNFS.readFile(JAVA_CRASH_FILE, 'utf8');
    return text.slice(0, 20000);
  } catch {
    return '';
  }
}

export async function clearJavaCrashFile(): Promise<void> {
  try {
    if (await RNFS.exists(JAVA_CRASH_FILE)) await RNFS.unlink(JAVA_CRASH_FILE);
  } catch {
    /* 忽略 */
  }
}
